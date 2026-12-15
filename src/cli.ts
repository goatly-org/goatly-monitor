#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { parseArgs } from "node:util"
import { inspect } from "./adjustments.ts"
import { measure, missingRoutes, prepare, siteEnv, targetsOf, type Options } from "./bench.ts"
import { buildDashboard } from "./dashboard/index.ts"
import { checkDevelop } from "./develop.ts"
import { fetchRepo, goatlyVersions, siteWork, targetRef } from "./git.ts"
import { run } from "./measure.ts"
import { newVersion } from "./new-version.ts"
import { fingerprint } from "./parity.ts"
import { startProxy } from "./proxy.ts"
import { ROOT, loadResults, loadSites, workProblem } from "./sites.ts"

const USAGE = `goatly-monitor: what goatly needs, and what it gains, on real Gatsby sites

  monitor check [site…] [--goatly x.y.z]     do the goatly branches keep the branch rules?
  monitor bench [site…] --goatly x.y.z       measure Gatsby and goatly, write data/
                [--runs 3] [--reuse-baseline]
  monitor develop [site…] [--goatly x.y.z]   try the development server alone
  monitor record <site>                      record the remote data of a site's build
  monitor setup [site…] [--goatly x.y.z]     clone and install the sites, as bench does first
  monitor new-version x.y.z [site…]          start the branches of a new goatly version
  monitor dashboard                          build the page from data/ into dist/
  monitor validate                           check the manifests and the results

Sites are the manifests in sites/. Without a site, a command takes every site.`

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    goatly: { type: "string" },
    runs: { type: "string", default: "3" },
    "reuse-baseline": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
})
const [command, ...args] = positionals
const options: Options = {
  goatly: values.goatly,
  runs: Number(values.runs),
  reuseBaseline: values["reuse-baseline"],
}
/** the sites a command works on: the named ones, or all that have a goatly branch */
const sites = (names: string[]) => loadSites(names).filter((site) => names.length || !site.pending)

/**
 * Runs `monitor measure` in a network namespace that has only the loopback interface, so that
 * nothing reaches the network past the replay proxy. Returns false where that is not possible.
 */
function measureOffline(names: string[]): boolean {
  const loopback = `{ ip link set lo up 2>/dev/null || python3 -c 'import fcntl, socket, struct; fcntl.ioctl(socket.socket(), 0x8914, struct.pack("16sH", b"lo", 1))'; }`
  if (spawnSync("unshare", ["-rn", "sh", "-c", loopback]).status !== 0) return false
  const flags = [
    ...(options.goatly ? ["--goatly", options.goatly] : []),
    ...(options.reuseBaseline ? ["--reuse-baseline"] : []),
    "--runs",
    String(options.runs),
  ]
  const self = [process.execPath, import.meta.filename, "measure", ...names, ...flags]
  const { status } = spawnSync(
    "unshare",
    ["-rn", "sh", "-c", `${loopback} && exec "$@"`, "sh", ...self],
    {
      stdio: "inherit",
      env: { ...process.env, GOATLY_MONITOR_OFFLINE: "netns" },
    },
  )
  if (status !== 0) process.exit(status ?? 1)
  return true
}

if (["bench", "measure", "setup", "develop", "record", "new-version"].includes(command ?? "")) {
  const problem = workProblem()
  if (problem) throw new Error(problem)
}

switch (values.help ? "help" : command) {
  case "check": {
    let failed = false
    for (const site of sites(args)) {
      const repo = fetchRepo(site)
      const version = options.goatly ?? goatlyVersions(repo).at(-1)
      if (!version) throw new Error(`${site.repo} has no goatly branch`)
      const { adjustments, problems } = inspect(
        repo,
        site.base.commit,
        targetRef(site, repo, `goatly-${version}`),
        version,
      )
      const { dep, config, source } = adjustments.lines
      const lines = (kind: { added: number; removed: number }) => `+${kind.added} −${kind.removed}`
      console.log(
        `${problems.length ? "✗" : "✓"} ${site.id} goatly-${version}: dep ${lines(dep)}, config ${lines(config)}, source ${lines(source)}`,
      )
      for (const problem of problems) console.log(`    ${problem}`)
      failed ||= problems.length > 0
    }
    process.exitCode = failed ? 1 : 0
    break
  }

  case "bench": {
    if (!options.goatly && options.reuseBaseline) throw new Error("--reuse-baseline needs --goatly")
    const chosen = sites(args)
    for (const site of chosen) for (const target of targetsOf(options)) await prepare(site, target)
    const names = chosen.map((site) => site.id)
    if (!measureOffline(names)) {
      console.warn(
        "no network namespace (unshare -rn): only the replay proxy keeps the network out",
      )
      for (const site of chosen) await measure(site, options)
    }
    break
  }

  case "setup":
    for (const site of sites(args))
      for (const target of targetsOf(options)) await prepare(site, target)
    break

  // `develop` alone, to try a branch or the routes of a manifest: writes no result
  case "develop": {
    let failed = false
    for (const site of sites(args)) {
      const proxy = await startProxy(site.id, "replay")
      for (const target of targetsOf(options)) {
        const cwd = path.join(await prepare(site, target), site.dir)
        const log = path.join(siteWork(site), `${target}.log`)
        const develop = await checkDevelop(site, cwd, siteEnv(site, proxy), log, 1)
        const first = develop.firstPageSeconds
          ? `first page ${develop.firstPageSeconds.median} s`
          : ""
        const hmr = develop.hmrMs ? `, hot update ${develop.hmrMs.median} ms` : ""
        console.log(`${develop.ok ? "✓" : "✗"} ${site.id} ${target}: ${first}${hmr}`)
        if (develop.error) console.log(`    ${develop.error}`)
        failed ||= !develop.ok
      }
      await proxy.close()
    }
    process.exitCode = failed ? 1 : 0
    break
  }

  // the part of `bench` that runs without the network
  case "measure":
    for (const site of sites(args)) await measure(site, options)
    break

  case "record": {
    const [site] = loadSites(args.slice(0, 1))
    if (args.length !== 1 || !site) throw new Error("record takes one site")
    const cwd = path.join(await prepare(site, "gatsby"), site.dir)
    const proxy = await startProxy(site.id, "record")
    for (const cache of [".cache", "public"])
      fs.rmSync(path.join(cwd, cache), { recursive: true, force: true })
    const log = path.join(siteWork(site), "record.log")
    const { exit } = await run(site.build, { cwd, env: siteEnv(site, proxy), log })
    await proxy.close()
    if (exit !== 0) throw new Error(`the build failed, see ${log}`)
    const unreachable = proxy.blocked.size
      ? `; not reachable: ${[...proxy.blocked].join(", ")}`
      : ""
    console.log(`recorded snapshots/${site.id}${unreachable}`)
    // what the manifest says about the baseline
    const output = path.join(cwd, "public")
    const { pages } = fingerprint(output, []).output
    if (pages !== site.pages) console.log(`the build has ${pages} pages: "pages" is ${site.pages}`)
    const missing = missingRoutes(site, output)
    if (missing.length) console.log(`the build has no page for the routes ${missing.join(", ")}`)
    break
  }

  case "new-version": {
    const [version, ...names] = args
    if (!version || !/^\d+\.\d+\.\d+$/.test(version))
      throw new Error("new-version takes a version x.y.z")
    for (const site of sites(names)) {
      const dir = await newVersion(site, version)
      console.log(`${site.id}: goatly-${version} is ready in ${path.relative(process.cwd(), dir)}`)
    }
    console.log(`\nNext, for each site: make the build and develop pass (commits: dep:, config: or source:),
remove the workarounds that ${version} no longer needs, run "monitor bench <site> --goatly ${version}",
then push the branch and open a pull request here with the new files in data/.`)
    break
  }

  case "dashboard":
    console.log(buildDashboard(path.join(ROOT, "dist")))
    break

  case "validate": {
    const all = loadSites()
    const problems = all.flatMap((site) =>
      loadResults(site.id)
        .filter(
          (result) =>
            result.schema !== 1 || result.site !== site.id || result.base !== site.base.commit,
        )
        .map(
          (result) =>
            `data/${site.id}/${result.target}.json was not measured on the manifest's base commit`,
        ),
    )
    for (const problem of problems) console.error(problem)
    console.log(
      `${all.length} manifests, ${all.reduce((n, site) => n + loadResults(site.id).length, 0)} results`,
    )
    process.exitCode = problems.length ? 1 : 0
    break
  }

  default:
    console.log(USAGE)
    process.exitCode = command && command !== "help" ? 1 : 0
}
