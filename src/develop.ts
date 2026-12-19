// Does `develop` work, and how fast? Starts the development server, waits until a browser shows
// the first page, then loads the site's sample routes and edits a source file while a page is open.
import fs from "node:fs"
import { createRequire } from "node:module"
import net from "node:net"
import path from "node:path"
import type { Browser } from "playwright"
import { start, stat, type Run } from "./measure.ts"
import type { Develop, Site } from "./types.ts"

const FIRST_PAGE_TIMEOUT = 20 * 60_000
/** The browser reaches only this machine: see `openPage`. */
const LOCAL_ONLY = ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"]
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const line = (text: string) => text.split("\n")[0]!.slice(0, 200)

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

/**
 * The HTTP status of a page, or 0 when the server does not answer. A server may close a
 * connection that fetch is about to use again, so a request that fails is repeated.
 */
async function status(url: string, attempts = 3): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url)
      await response.arrayBuffer()
      return response.status
    } catch {
      if (attempt >= attempts) return 0
      await sleep(300)
    }
  }
}

/** Playwright's Chromium, when it is installed: without it, pages are only fetched. */
async function launchBrowser(): Promise<Browser | undefined> {
  try {
    const { chromium } = createRequire(import.meta.url)("playwright") as typeof import("playwright")
    return await chromium.launch({ args: LOCAL_ONLY })
  } catch {
    return undefined
  }
}

/**
 * A page of a browser that has no other hosts, so that a site behaves the same with a network
 * and without one: a build is measured without a network, `monitor develop` runs with one. A
 * request to another host gets an empty answer. A stylesheet or a script from there then counts
 * as loaded, which Gatsby needs to apply a hot update of a site that imports such a stylesheet.
 * What cannot be answered (plain HTTP, a preflight, a WebSocket) fails at once. `asked` tells
 * whether the page made a request to another host. `errors` and `rejected` have the messages of
 * its uncaught errors and of the promises that it left rejected.
 */
async function openPage(browser: Browser) {
  const page = await browser.newPage()
  let asked = false
  page.on("request", (request) => {
    asked ||= /^https?:\/\/(?!localhost[:/])/.test(request.url())
  })
  const types: Record<string, string> = { Stylesheet: "text/css", Script: "text/javascript" }
  const session = await page.context().newCDPSession(page)
  session.on("Fetch.requestPaused", ({ requestId, resourceType }) => {
    const headers = [
      { name: "access-control-allow-origin", value: "*" },
      { name: "content-type", value: types[resourceType] ?? "text/plain" },
    ]
    session
      .send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: headers })
      .catch(() => {}) // the page is gone
  })
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] })
  // from the browser, not from the page: its own event does not fire for every rejection that
  // a request causes
  const errors = new Set<string>()
  const rejected = new Set<string>()
  session.on("Runtime.exceptionThrown", ({ exceptionDetails: thrown }) => {
    const promise = thrown.text.includes("(in promise)")
    const { description, value } = thrown.exception ?? {}
    const message =
      description?.replace(/^\w+: /, "") ??
      String(value ?? thrown.text.replace(/^Uncaught( \(in promise\))? ?(\w+: )?/, ""))
    ;(promise ? rejected : errors).add(line(message) || "an error without a message")
  })
  await session.send("Runtime.enable")
  return { page, asked: () => asked, errors, rejected }
}

/** Opens a page and waits until React has rendered it. */
async function render(browser: Browser, url: string): Promise<void> {
  const { page } = await openPage(browser)
  try {
    await page.goto(url, { waitUntil: "load", timeout: 300_000 })
    await page.waitForFunction(
      () => document.getElementById("___gatsby")?.hasChildNodes(),
      undefined,
      { timeout: 120_000 },
    )
  } finally {
    await page.close()
  }
}

/**
 * Loads a route and returns what broke: uncaught errors, Vite's error overlay, an empty page.
 * A promise that a page leaves rejected after it asked for another host (a fetch of data that
 * did not come) is not the development server's failure, and neither is an overlay that reports
 * it.
 */
async function browse(browser: Browser, url: string): Promise<string[]> {
  const { page, asked, errors, rejected } = await openPage(browser)
  try {
    await page.goto(url, { waitUntil: "load", timeout: 120_000 })
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {})
    const state = await page.evaluate(() => ({
      empty: !document.getElementById("___gatsby")?.hasChildNodes(),
      overlay: document.querySelector("vite-error-overlay")?.shadowRoot?.querySelector(".message")
        ?.textContent,
    }))
    const expected = asked() ? [...rejected] : []
    const broken = asked() ? [...errors] : [...errors, ...rejected]
    if (state.overlay && !expected.some((message) => state.overlay!.includes(message)))
      broken.push(`error overlay: ${line(state.overlay)}`)
    if (state.empty) broken.push("the page rendered nothing")
    return [...new Set(broken)]
  } catch (error) {
    return [line((error as Error).message)] // the page did not load
  } finally {
    await page.close()
  }
}

/** Takes the edit of a hot update check that was stopped out of the source file. */
export function restoreSource(site: Site, cwd: string): void {
  if (!site.hmr) return
  const file = path.join(cwd, site.hmr.file)
  const source = fs.readFileSync(file, "utf8")
  const restored = source.replace(/ monitor-edit-\d+/g, "")
  if (restored !== source) fs.writeFileSync(file, restored)
}

/**
 * Edits the source file three times, a second apart, while a page is open, and times how long the
 * page takes to show each edit: a marker that is put after `find`, where the page renders it as
 * text.
 */
async function hotUpdate(
  browser: Browser,
  origin: string,
  cwd: string,
  hmr: NonNullable<Site["hmr"]>,
) {
  const file = path.join(cwd, hmr.file)
  const source = fs.readFileSync(file, "utf8")
  if (!source.includes(hmr.find)) throw new Error(`"${hmr.find}" is not in ${hmr.file}`)
  const { page } = await openPage(browser)
  try {
    await page.goto(origin + hmr.route, { waitUntil: "load", timeout: 120_000 })
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {})
    const times: number[] = []
    for (let edit = 1; edit <= 3; edit++) {
      const marker = `monitor-edit-${edit}`
      await sleep(1000) // file watchers drop a change that follows another within milliseconds
      const started = performance.now()
      fs.writeFileSync(file, source.replace(hmr.find, `${hmr.find} ${marker}`))
      await page
        .waitForFunction((text) => document.body.innerText.includes(text), marker, {
          polling: "raf",
          timeout: 60_000,
        })
        .catch(() => {
          throw new Error(`the page did not show an edit of ${hmr.file} within 60 seconds`)
        })
      times.push(Math.round(performance.now() - started))
    }
    return stat(times)
  } finally {
    fs.writeFileSync(file, source)
    await page.close()
  }
}

export async function checkDevelop(
  site: Site,
  cwd: string,
  env: NodeJS.ProcessEnv,
  log: string,
  runs: number,
): Promise<Develop> {
  const result: Develop = { ok: false, firstPageSeconds: null, routes: [], hmrMs: null }
  restoreSource(site, cwd)
  const browser = await launchBrowser()
  const seconds: number[] = []
  let hmrError: string | undefined
  try {
    // a start that takes longer than five minutes is measured once
    for (let run = 0; run < runs && (seconds[0] ?? 0) <= 300; run++) {
      // an empty cache: the directory stays, because Gatsby 4 does not start without it
      fs.rmSync(path.join(cwd, ".cache"), { recursive: true, force: true })
      fs.mkdirSync(path.join(cwd, ".cache"))
      const origin = `http://localhost:${await freePort()}`
      const started = performance.now()
      const server = start(site.develop.replace("{port}", new URL(origin).port), { cwd, env, log })
      let stopped: Run | undefined
      void server.done.then((run) => (stopped = run))
      try {
        const first = origin + site.routes[0]
        while ((await status(first, 1)) !== 200) {
          if (stopped) {
            const how = stopped.exit === null ? "was stopped" : `ended with code ${stopped.exit}`
            const why = lastError(server.output())
            throw new Error(`develop ${how} before it served a page${why ? `: ${why}` : ""}`)
          }
          if (performance.now() - started > FIRST_PAGE_TIMEOUT)
            throw new Error("no page after 20 minutes")
          await sleep(200)
        }
        // a developer waits until the page is on the screen, not until the server answers
        if (browser) await render(browser, first).catch(() => {})
        seconds.push(Number(((performance.now() - started) / 1000).toFixed(2)))
        if (run > 0) continue // later runs only repeat the start-up time

        for (const route of site.routes) {
          const requested = performance.now()
          const code = await status(origin + route)
          const took = Number(((performance.now() - requested) / 1000).toFixed(2))
          const errors = browser && code === 200 ? await browse(browser, origin + route) : []
          result.routes.push({ path: route, status: code, seconds: took, errors })
        }
        if (browser && site.hmr) {
          try {
            result.hmrMs = await hotUpdate(browser, origin, cwd, site.hmr)
          } catch (error) {
            hmrError = line((error as Error).message)
          }
        }
      } finally {
        await server.stop()
      }
    }
    result.firstPageSeconds = stat(seconds)
    const broken = result.routes.find((route) => route.status !== 200 || route.errors.length)
    result.ok = !broken && !hmrError
    const errors = [
      broken && `${broken.path}: ${broken.errors[0] ?? `status ${broken.status}`}`,
      hmrError,
      !browser && "pages were fetched, not opened: Playwright is not installed",
    ].filter(Boolean)
    if (errors.length) result.error = errors.join("; ")
  } catch (error) {
    result.error = (error as Error).message
  } finally {
    await browser?.close()
  }
  return result
}

/** The last error line of a tool's output. */
function lastError(output: string): string | undefined {
  return output
    .split("\n")
    .findLast((line) => /^\s*(error\b|Error:)/i.test(line) && !/\bWarning:/.test(line))
    ?.trim()
    .slice(0, 200)
}
