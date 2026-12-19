import assert from "node:assert/strict"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { checkDevelop } from "../src/develop.ts"
import type { Site } from "../src/types.ts"

// a development server of three pages: one asks another host, one breaks, one is edited
const server = `
import fs from "node:fs"
import http from "node:http"
const page = (body) => '<div id="___gatsby"><p>' + body + "</p></div>"
const pages = {
  "/": () =>
    page("home") +
    '<link rel="stylesheet" href="https://other.example/a.css" onerror="setTimeout(() => { throw new Error(&quot;no stylesheet&quot;) })">' +
    '<script>fetch("https://other.example/a.json").then((response) => response.json()); fetch("http://other.example/b")</script>',
  "/broken/": () =>
    page("broken") +
    '<script>Promise.reject(new Error("rejected")); throw new Error("boom")</script>',
  "/edited/": () =>
    page("") +
    '<script>setInterval(async () => (document.querySelector("p").textContent = await (await fetch("/text")).text()), 800)</script>',
  "/text": () => fs.readFileSync("text.txt", "utf8"),
}
http
  .createServer((request, response) => {
    const body = pages[request.url]?.()
    response.writeHead(body ? 200 : 404, { "content-type": "text/html" }).end(body)
  })
  .listen(Number(process.argv[2]), "localhost")
`

async function hasBrowser(): Promise<boolean> {
  try {
    const { chromium } = createRequire(import.meta.url)("playwright") as typeof import("playwright")
    await (await chromium.launch()).close()
    return true
  } catch {
    return false
  }
}

test("develop: what a page loses without another host is not an error, what it breaks itself is", async (t) => {
  if (!(await hasBrowser())) return t.skip("Chromium is not installed")
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-develop-"))
  fs.writeFileSync(path.join(cwd, "server.mjs"), server)
  // the edit of a check that was stopped is still in the file
  fs.writeFileSync(path.join(cwd, "text.txt"), "A text monitor-edit-2")
  const site = {
    develop: "node server.mjs {port}",
    routes: ["/", "/broken/", "/missing/"],
    hmr: { file: "text.txt", route: "/edited/", find: "A text" },
  } as Site

  const result = await checkDevelop(site, cwd, process.env, path.join(cwd, "develop.log"), 1)

  assert.deepEqual(
    result.routes.map((route) => [route.path, route.status, route.errors]),
    [
      ["/", 200, []],
      ["/broken/", 200, ["boom", "rejected"]],
      ["/missing/", 404, []],
    ],
  )
  assert.equal(result.ok, false)
  assert.equal(result.error, "/broken/: boom")
  assert.equal(result.firstPageSeconds?.runs.length, 1)
  assert.equal(result.hmrMs?.runs.length, 3)
  assert.equal(fs.readFileSync(path.join(cwd, "text.txt"), "utf8"), "A text")
})
