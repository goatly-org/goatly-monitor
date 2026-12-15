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

test("shows the newest goatly version against Gatsby", () => {
  const results: Record<string, Result[]> = {
    [first.id]: [result(first, "gatsby", 120), result(first, "goatly-0.4.0", 40)],
    [second.id]: [
      result(second, "gatsby", 100),
      result(second, "goatly-0.4.0", 104, {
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
  assert.match(page, new RegExp(`goatly 0\\.4\\.0 on ${sites.length} real Gatsby sites`))
  assert.match(page, /<b>3\.0×<\/b> faster/)
  assert.match(page, /<b>4%<\/b> slower/)
  assert.match(page, /2 of \d+<\/span>\s*<span class="sub">develop works on 1</)
  assert.match(page, /useTranslation is not a function/)
  assert.match(page, /install goatly &#60;as&#62; gatsby/, "text from results is escaped")
  assert.match(page, /build &#60;HTML&#62;/)
  assert.doesNotMatch(page, /class="trends"/, "no history with one version")
  // sites without a result are listed, with the reason from their manifest
  assert.ok(page.includes(pending.name) && page.includes("Uses MDX 1 &#38; more"))
})

test("draws each site's history once two versions are measured", () => {
  const results: Record<string, Result[]> = {
    [first.id]: [
      result(first, "gatsby", 120),
      result(first, "goatly-0.4.0", 40),
      result(first, "goatly-0.5.0", 30),
      result(first, "goatly-0.10.0", 25),
    ],
    [second.id]: [result(second, "gatsby", 100), result(second, "goatly-0.4.0", 104)],
  }
  const page = renderDashboard(sites, (site) => results[site] ?? [])
  assert.match(page, /goatly 0\.10\.0 on/, "0.10.0 is newer than 0.5.0")
  assert.match(page, /<b>4\.8×<\/b> faster/)
  assert.equal(
    page.match(/class="trend"/g)?.length,
    6,
    "one chart per metric with data, for the site with a history",
  )
  assert.match(page, /data-tip="goatly 0\.5\.0\|30 s\|/)
  // the site that has no branch for the newest version yet shows no goatly numbers
  assert.doesNotMatch(page, /\|104 s\|/)
})

test("renders without any result", () => {
  assert.match(
    renderDashboard(sites, () => []),
    /goatly on real Gatsby sites/,
  )
})
