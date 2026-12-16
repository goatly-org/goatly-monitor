import assert from "node:assert/strict"
import { test } from "node:test"
import { renderDashboard } from "../src/dashboard/index.ts"
import { loadSites } from "../src/sites.ts"
import type { Result, Site } from "../src/types.ts"

const one = (n: number) => ({
  median: n,
  min: n * 0.97,
  max: n * 1.04,
  runs: [n * 1.04, n, n * 0.97],
})

/** A result as `bench` writes it, from a few numbers. */
export function result(
  site: Site,
  target: string,
  cold: number,
  changes: Partial<Result> = {},
): Result {
  const goatly = target !== "gatsby"
  const build = (seconds: number, memory: number) => ({
    ok: true,
    seconds: one(seconds),
    peakMemoryMB: one(memory),
    steps: [
      { name: "source and transform nodes", seconds: seconds * 0.1 },
      { name: "run page queries", seconds: seconds * 0.6 },
      { name: "build <HTML>", seconds: seconds * 0.2 },
    ],
  })
  return {
    schema: 1,
    site: site.id,
    target,
    version: goatly ? target.slice(7) : "5.16.1",
    commit: "c".repeat(40),
    base: site.base.commit,
    date: "2026-12-15",
    machine: { cpu: "Test CPU", cores: 4, memoryGB: 16, os: "Linux", node: "22.23.5" },
    offline: "netns",
    blocked: [],
    installMB: goatly ? 900 : 1400,
    dependencies: { direct: 24, installed: goatly ? 900 : 1800 },
    vulnerabilities: {
      date: "2026-12-15",
      critical: goatly ? 0 : 1,
      high: goatly ? 4 : 9,
      moderate: 5,
      low: 1,
      packages: goatly ? 8 : 12,
    },
    build: { cold: build(cold, goatly ? 900 : 2600), warm: build(cold / 4, goatly ? 500 : 1500) },
    develop: {
      ok: true,
      firstPageSeconds: one(cold / 8),
      routes: [{ path: "/", status: 200, seconds: 0.2, errors: [] }],
      hmrMs: null,
    },
    output: {
      pages: site.pages,
      htmlFiles: site.pages,
      sizeMB: 120,
      jsMB: 4.2,
      sitemap: { urls: site.pages, hash: "abc" },
      sample: {},
    },
    ...(goatly && {
      parity: {
        pages: { gatsby: site.pages, goatly: site.pages },
        sitemap: { equal: true, missing: 0, extra: 0, examples: [] },
        html: { sampled: 40, equal: 40, different: [] },
      },
      adjustments: {
        commits: [
          {
            sha: "d".repeat(40),
            kind: "dep",
            subject: "install goatly <as> gatsby",
            added: 2,
            removed: 1,
          },
        ],
        lines: {
          dep: { added: 2, removed: 1 },
          config: { added: 7, removed: 1 },
          source: { added: 0, removed: 0 },
        },
        files: { dep: 1, config: 1, source: 0 },
      },
    }),
    ...changes,
  }
}

const [first, second] = loadSites() as [Site, Site]
// a site that has no goatly branch yet
const pending: Site = { ...first, id: "new-site", name: "New site", pending: "Uses MDX 1 & more" }
const sites = [...loadSites(), pending]

/** A goatly result with the Gatsby result of the same session inside, as `bench` writes it. */
const session = (site: Site, version: string, gatsby: number, goatly: number, changes = {}) =>
  result(site, `goatly-${version}`, goatly, {
    baseline: result(site, "gatsby", gatsby),
    ...changes,
  })

/** The report of one version: the part of the page that its tab shows. */
function report(page: string, version: string): string {
  const start = page.indexOf(`<div class="report" data-version="${version}"`)
  assert.notEqual(start, -1, `a report of goatly ${version}`)
  const end = page.indexOf('<div class="report"', start + 1)
  return page.slice(start, end === -1 ? page.indexOf("<footer") : end)
}

test("reports one goatly version against Gatsby", () => {
  const results: Record<string, Result[]> = {
    [first.id]: [result(first, "gatsby", 120), session(first, "0.4.0", 120, 40)],
    [second.id]: [
      result(second, "gatsby", 100),
      session(second, "0.4.0", 100, 104, {
        develop: {
          ok: false,
          firstPageSeconds: null,
          routes: [],
          hmrMs: null,
          error: "/: useTranslation is not a function",
        },
      }),
    ],
  }
  const page = renderDashboard(sites, (site) => results[site] ?? [])
  assert.match(page, new RegExp(`goatly on ${sites.length} real Gatsby sites`))
  assert.match(page, /<b>3\.0×<\/b> faster/)
  assert.match(page, /<b>4%<\/b> slower/)
  assert.match(page, /2 of \d+<\/span>\s*<span class="sub">develop works on 1</)
  assert.match(page, /useTranslation is not a function/)
  assert.match(page, /install goatly &#60;as&#62; gatsby/, "text from results is escaped")
  assert.match(page, /build &#60;HTML&#62;/)
  // 1,800 packages and 16 advisories with Gatsby, 900 and 10 with goatly
  assert.match(page, /<b>2\.0×<\/b> fewer/)
  assert.match(page, /<b>1\.6×<\/b> fewer/)
  assert.match(page, /\|10\|4 high, 5 moderate, 1 low, in 8 packages, on 2026-12-15"/)
  // the phases of both tools, from the names of their steps
  assert.match(page, /data-tip="Gatsby 5\.16\.1: Queries and HTML\|72 s\|"/)
  assert.match(page, /data-tip="goatly 0\.4\.0: Data\|4\.0 s\|"/)
  assert.doesNotMatch(page, /class="trends"/, "no history with one version")
  // sites without a result are listed, with the reason from their manifest
  assert.ok(page.includes(pending.name) && page.includes("Uses MDX 1 &#38; more"))
})

test("follows each site from version to version", () => {
  const results: Record<string, Result[]> = {
    [first.id]: [
      // the newest baseline is from a faster machine than the one of 0.4.0 and 0.5.0
      result(first, "gatsby", 100),
      session(first, "0.4.0", 120, 40),
      session(first, "0.5.0", 120, 30),
      session(first, "0.10.0", 100, 20),
    ],
    [second.id]: [result(second, "gatsby", 100), session(second, "0.4.0", 100, 104)],
  }
  const page = renderDashboard(sites, (site) => results[site] ?? [])
  // one tab and one report for each version, the newest first: 0.10.0 is newer than 0.5.0
  assert.deepEqual(
    [...page.matchAll(/class="report" data-version="([^"]+)"/g)].map((match) => match[1]),
    ["0.10.0", "0.5.0", "0.4.0"],
  )
  assert.match(page, /<input[^>]+name="version"[^>]+value="v0-10-0"[^>]+checked/)
  assert.match(page, /#versions:has\(> \.choice input\[value="v0-5-0"\]:checked\) > #v0-5-0/)
  // each version compares with the Gatsby baseline of its own session
  assert.match(report(page, "0.10.0"), /<b>5\.0×<\/b> faster/)
  assert.match(report(page, "0.5.0"), /<b>4\.0×<\/b> faster/)
  assert.match(report(page, "0.4.0"), /<b>4%<\/b> slower/)
  // the site that has no branch for the newest version shows no goatly numbers there
  assert.doesNotMatch(report(page, "0.10.0"), /\|104 s\|/)

  const history = page.slice(
    page.indexOf('<section id="history"'),
    page.indexOf('<section id="versions"'),
  )
  assert.equal(
    history.match(/class="trend"/g)?.length,
    2 * 9,
    "one chart per measure with data and site, also for a site with one version",
  )
  // 20 s of 100 s after 30 s of 120 s: a share of Gatsby, so a faster machine does not count
  assert.match(history, /data-tip="goatly 0\.5\.0\|25% of Gatsby\|30 s, Gatsby 120 s"/)
  assert.match(history, /data-tip="goatly 0\.10\.0\|20% of Gatsby\|20 s, Gatsby 100 s"/)
  assert.match(history, /class="delta better"\s*>▼ 20%</)
  assert.match(history, /data-tip="goatly 0\.10\.0: Queries and HTML\|12 s\|12% of Gatsby/)
})

test("marks a change that is not larger than the spread of the runs", () => {
  const noisy = session(first, "0.5.0", 120, 36)
  // goatly was slow in the first round only: 38% of Gatsby there, 30% and 31% in the other rounds
  noisy.build.cold.seconds = { median: 36, min: 36, max: 48, runs: [48, 36, 36] }
  const results: Record<string, Result[]> = {
    [first.id]: [result(first, "gatsby", 120), session(first, "0.4.0", 120, 40), noisy],
  }
  const page = renderDashboard(sites, (site) => results[site] ?? [])
  assert.match(page, /\|30% of Gatsby\|36 s, Gatsby 120 s, runs 30% to 38%"/)
  // the cold build went from 33% to 30% of Gatsby, which is less than the spread of 8 points
  assert.match(page, /class="delta"\s*>▽ 10%</)
  // the warm build has equal rounds, so the same change counts there
  assert.match(page, /class="delta better"\s*>▼ 10%</)
})

test("renders without any result", () => {
  const page = renderDashboard(sites, () => [])
  assert.match(page, /goatly on real Gatsby sites/)
  assert.match(page, /No version of goatly is measured yet/)
})
