// Measures a site: the Gatsby baseline and a goatly branch, one after the other on one machine.
//
// `prepare` needs the network (clone, install). `measure` does not: every build and every
// `develop` runs against the replay proxy, cold builds and warm builds alternate between the
// targets, and the result of each number is the median of the runs.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { inspect } from "./adjustments.ts"
import { checkDevelop, restoreSource } from "./develop.ts"
import { checkout, fetchRepo, mirrors, siteWork } from "./git.ts"
import { audit, dependencies } from "./inventory.ts"
import { machine, run, stat, type Run } from "./measure.ts"
import { compare, compareStored, fingerprint, type Fingerprint } from "./parity.ts"
import { phaseOf } from "./phases.ts"
import { startProxy, type Proxy } from "./proxy.ts"
import { WORK, loadResult, nodeBin, writeResult } from "./sites.ts"
import type { Build, Result, Site, Vulnerabilities } from "./types.ts"

export interface Options {
  /** the goatly version to measure next to the baseline; none measures the baseline alone */
  goatly?: string
  runs: number
  /** skip the Gatsby baseline and compare with its stored result */
  reuseBaseline?: boolean
  /** repeat only the develop check, and keep the builds of the stored results */
  developOnly?: boolean
}

export const targetsOf = (options: Options) => [
  ...(options.reuseBaseline ? [] : ["gatsby"]),
  ...(options.goatly ? [`goatly-${options.goatly}`] : []),
]

/** `yarn` and `pnpm` in the version of each site's `packageManager`, through Corepack. */
function packageManagers(): string {
  const bin = path.join(WORK, "bin")
  if (!fs.existsSync(bin)) {
    fs.mkdirSync(bin, { recursive: true })
    try {
      execFileSync("corepack", ["enable", "--install-directory", bin], { stdio: "ignore" })
    } catch {
      console.warn("corepack not found: using the yarn and pnpm on PATH")
    }
  }
  return bin
}

export function siteEnv(site: Site, proxy?: Proxy): NodeJS.ProcessEnv {
  // a site resolves packages from its own node_modules only
  const { NODE_PATH: _, ...inherited } = process.env
  return {
    ...inherited,
    PATH: [packageManagers(), nodeBin(site.node), process.env.PATH].join(path.delimiter),
    CI: "true",
    FORCE_COLOR: "0",
    HUSKY: "0",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    GATSBY_TELEMETRY_DISABLED: "1",
    NODE_USE_ENV_PROXY: "1",
    ...site.env,
    ...proxy?.env,
  }
}

const logFile = (site: Site, target: string) => path.join(siteWork(site), `${target}.log`)

const auditFile = (site: Site, target: string) => path.join(siteWork(site), `${target}.audit.json`)

/** The vulnerabilities that `prepare` counted for this commit, if it did. */
function countedVulnerabilities(site: Site, target: string, commit: string) {
  try {
    const stored = JSON.parse(fs.readFileSync(auditFile(site, target), "utf8"))
    return stored.commit === commit ? (stored.vulnerabilities as Vulnerabilities) : null
  } catch {
    return null
  }
}

/**
 * Checks the target out and runs the manifest's setup commands, once per commit. Then asks for
 * the known vulnerabilities of what is installed, once per day: the builds run without the
 * network, so this is the place for it.
 */
export async function prepare(site: Site, target: string): Promise<string> {
  const repo = fetchRepo(site)
  const { dir, commit } = checkout(site, repo, target)
  mirrors(site) // fetched now, for the builds that run without the network
  const marker = path.join(siteWork(site), `${target}.setup`)
  const state = JSON.stringify([commit, site.setup])
  if (!fs.existsSync(marker) || fs.readFileSync(marker, "utf8") !== state) {
    for (const command of site.setup) {
      console.log(`${site.id} ${target}: ${command}`)
      const { exit } = await run(command, {
        cwd: dir,
        env: siteEnv(site),
        log: logFile(site, target),
      })
      if (exit !== 0) throw new Error(`"${command}" failed, see ${logFile(site, target)}`)
    }
    fs.writeFileSync(marker, state)
  }
  const today = new Date().toISOString().slice(0, 10)
  if (countedVulnerabilities(site, target, commit)?.date !== today) {
    try {
      const vulnerabilities = await audit(dependencies(path.join(dir, site.dir)).packages)
      fs.writeFileSync(auditFile(site, target), JSON.stringify({ commit, vulnerabilities }))
    } catch (error) {
      console.warn(`${site.id} ${target}: no count of vulnerabilities: ${(error as Error).message}`)
    }
  }
  return dir
}

function summarize(runs: Run[]): Build {
  const seconds = stat(runs.map((r) => r.seconds))
  const typical = runs.toSorted((a, b) => a.seconds - b.seconds)[(runs.length - 1) >> 1]!
  return {
    ok: runs.every((r) => r.exit === 0),
    seconds,
    peakMemoryMB: runs[0]!.peakMemoryMB === null ? null : stat(runs.map((r) => r.peakMemoryMB!)),
    // every step of a phase, and the longest steps of the plugins
    steps: [
      ...typical.steps.filter((step) => phaseOf(step.name) && step.seconds >= 0.05),
      ...typical.steps.filter((step) => !phaseOf(step.name) && step.seconds >= 0.5).slice(0, 8),
    ].sort((a, b) => b.seconds - a.seconds),
  }
}

/** Megabytes of every node_modules directory of the checkout. */
function installSize(root: string): number {
  const found = execFileSync("find", [root, "-name", "node_modules", "-prune", "-print0"])
  if (!found.length) return 0
  const total = execFileSync("du", ["-sck", "--exclude=.cache", "--files0-from=-"], {
    input: found,
  })
  return Math.round(Number(/(\d+)\s+total\s*$/.exec(total.toString())?.[1] ?? 0) / 1024)
}

function installedVersion(cwd: string): string {
  const require = createRequire(path.join(cwd, "package.json"))
  return JSON.parse(fs.readFileSync(require.resolve("gatsby/package.json"), "utf8")).version
}

/**
 * Builds the baseline with the network and records what the build fetches into snapshots/<site>.
 * Says where the manifest and the build disagree.
 */
export async function record(site: Site): Promise<void> {
  const cwd = path.join(await prepare(site, "gatsby"), site.dir)
  const proxy = await startProxy(site.id, "record", mirrors(site))
  for (const cache of [".cache", "public"]) {
    fs.rmSync(path.join(cwd, cache), { recursive: true, force: true })
  }
  const log = path.join(siteWork(site), "record.log")
  console.log(`${site.id}: recording the remote data of "${site.build}"`)
  const { exit } = await run(site.build, { cwd, env: siteEnv(site, proxy), log })
  await proxy.close(exit !== 0)
  if (exit !== 0) throw new Error(`the build failed, see ${log}`)
  const unreachable = proxy.blocked.size ? `; not reachable: ${[...proxy.blocked].join(", ")}` : ""
  console.log(`recorded snapshots/${site.id}${unreachable}`)
  const output = path.join(cwd, "public")
  const { pages } = fingerprint(output, []).output
  if (pages !== site.pages) console.log(`the build has ${pages} pages: "pages" is ${site.pages}`)
  const missing = missingRoutes(site, output)
  if (missing.length) console.log(`the build has no page for the routes ${missing.join(", ")}`)
}

/** The manifest's routes that are not pages of the build in `output`. */
export function missingRoutes(site: Site, output: string): string[] {
  const isFile = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()
  return site.routes.filter(
    (route) => !isFile(path.join(output, route)) && !isFile(path.join(output, route, "index.html")),
  )
}

/** Runs the builds and `develop` of the prepared targets and writes data/<site>/<target>.json. */
export async function measure(site: Site, options: Options): Promise<Result[]> {
  const repo = path.join(siteWork(site), "repo")
  const targets = targetsOf(options)
  const proxy = await startProxy(site.id, "replay", mirrors(site))
  const env = siteEnv(site, proxy)
  const volatile = (site.volatile ?? []).map((source) => new RegExp(source, "gi"))
  const node = execFileSync("node", ["--version"], { env, encoding: "utf8" }).trim().slice(1)
  const cwd = (target: string) => path.join(siteWork(site), target, site.dir)

  // the hosts that each target asked for in vain
  const blocked = new Map(targets.map((target) => [target, new Set<string>()]))
  const collectBlocked = (target: string) => {
    for (const host of proxy.blocked) blocked.get(target)!.add(host)
    proxy.blocked.clear()
  }

  try {
    for (const target of targets) restoreSource(site, cwd(target))
    const builds = new Map(
      targets.map((target) => [target, { cold: [] as Run[], warm: [] as Run[] }]),
    )
    for (let round = 1; round <= (options.developOnly ? 0 : options.runs); round++) {
      for (const target of targets) {
        const { cold, warm } = builds.get(target)!
        if (cold.some((r) => r.exit !== 0)) continue // a build that failed once is not repeated
        const settings = { cwd: cwd(target), env, log: logFile(site, target) }
        for (const cache of [".cache", "public", ...(site.caches ?? [])]) {
          fs.rmSync(path.join(cwd(target), cache), { recursive: true, force: true })
        }
        cold.push(await run(site.build, settings))
        console.log(`${site.id} ${target}: cold build ${round}: ${describe(cold.at(-1)!)}`)
        if (cold.at(-1)!.exit !== 0) {
          collectBlocked(target)
          continue
        }
        warm.push(await run(site.build, settings))
        console.log(`${site.id} ${target}: warm build ${round}: ${describe(warm.at(-1)!)}`)
        collectBlocked(target)
      }
    }

    // the baseline chooses the sample of pages that every target is compared on
    const baseline = loadResult(site.id, "gatsby")
    const prints = new Map<string, Fingerprint>()
    for (const target of targets) {
      const output = path.join(cwd(target), "public")
      if (options.developOnly || !builds.get(target)!.cold.every((r) => r.exit === 0)) continue
      const sample =
        target === "gatsby"
          ? undefined
          : Object.keys((prints.get("gatsby")?.output ?? baseline?.output)?.sample ?? {})
      prints.set(target, fingerprint(output, volatile, sample))
    }

    if (prints.has("gatsby")) {
      const missing = missingRoutes(site, path.join(cwd("gatsby"), "public"))
      if (missing.length)
        throw new Error(`${site.id}: Gatsby builds no page for the routes ${missing.join(", ")}`)
    }

    const results: Result[] = []
    let gatsby: Result | undefined
    for (const target of targets) {
      const { cold, warm } = builds.get(target)!
      const dir = path.join(siteWork(site), target)
      const commit = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: dir,
        encoding: "utf8",
      }).trim()
      const stored = options.developOnly ? loadResult(site.id, target) : undefined
      if (options.developOnly && stored?.commit !== commit)
        throw new Error(
          `${site.id} ${target}: there is no result of ${commit.slice(0, 12)} to keep`,
        )
      console.log(`${site.id} ${target}: develop`)
      const develop = await checkDevelop(
        site,
        cwd(target),
        env,
        logFile(site, target),
        options.runs,
      )
      collectBlocked(target)
      const print = prints.get(target)
      const result: Result = stored
        ? { ...stored, develop }
        : {
            schema: 1,
            site: site.id,
            target,
            version: installedVersion(cwd(target)),
            commit,
            base: site.base.commit,
            date: new Date().toISOString().slice(0, 10),
            machine: machine(node),
            offline: process.env.GOATLY_MONITOR_OFFLINE === "netns" ? "netns" : "proxy",
            blocked: [...blocked.get(target)!].sort(),
            installMB: installSize(dir),
            dependencies: counted(dependencies(cwd(target))),
            vulnerabilities: countedVulnerabilities(site, target, commit),
            build: { cold: summarize(cold), warm: summarize(warm.length ? warm : cold) },
            develop,
            output: print?.output ?? null,
          }
      if (!stored && target !== "gatsby") {
        const theirs = prints.get("gatsby")
        if (print && theirs) result.parity = compare(theirs, print)
        else if (print && baseline?.output) result.parity = compareStored(baseline.output, print)
        result.adjustments = inspect(
          repo,
          site.base.commit,
          result.commit,
          options.goatly!,
        ).adjustments
      }
      // a goatly result keeps the Gatsby result of its session: the one that it compares with
      if (target === "gatsby") gatsby = result
      else if (stored?.baseline)
        result.baseline = {
          ...stored.baseline,
          develop: gatsby?.develop ?? stored.baseline.develop,
        }
      else result.baseline = gatsby ?? baseline
      console.log(`${site.id} ${target}: ${writeResult(result)}`)
      results.push(result)
    }
    return results
  } finally {
    await proxy.close()
  }
}

const counted = ({ direct, packages }: ReturnType<typeof dependencies>) => ({
  direct,
  installed: packages.length,
})

const describe = (r: Run) =>
  `${r.exit === 0 ? "" : `FAILED (exit ${r.exit}) after `}${r.seconds} s, ${r.peakMemoryMB ?? "?"} MB`
