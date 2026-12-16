// Builds the page: one self-contained HTML file from the manifests in sites/ and the results in
// data/. It shows the newest goatly version next to the Gatsby baseline, and every measured
// version as a history.
import fs from "node:fs"
import path from "node:path"
import { ROOT, compareVersions, loadResults, loadSites } from "../sites.ts"
import { KINDS, type Result, type Site, type Stat } from "../types.ts"

const REPOSITORY = "https://github.com/goatly-org/goatly-monitor"
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8")

const escape = (value: unknown) => String(value).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
/** HTML with every interpolated value escaped; arrays and `raw()` values are inserted as they are. */
class Raw extends String {}
const raw = (value: string) => new Raw(value)
function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  const insert = (value: unknown): string =>
    Array.isArray(value)
      ? value.map(insert).join("")
      : value instanceof Raw
        ? String(value)
        : escape(value ?? "")
  return raw(strings.reduce((out, part, i) => out + insert(values[i - 1]) + part))
}

const count = (n: number) => n.toLocaleString("en-US")
const seconds = (n: number) => `${n < 10 ? n.toFixed(1) : count(Math.round(n))} s`
const megabytes = (n: number) => (n >= 1000 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`)
const single = (n: number): Stat => ({ median: n, min: n, max: n, runs: [n] })

interface Metric {
  id: string
  label: string
  explain: string
  /** the measurement, or null when the step failed or was not measured */
  pick: (result: Result) => Stat | null
  format: (n: number) => string
  /** "faster" and "slower" */
  words: [string, string]
}

/** develop can fail on a later route and still have a start-up time that counts */
const rendersFirstPage = ({ develop }: Result) =>
  develop.routes[0]?.status === 200 && develop.routes[0].errors.length === 0

const METRICS: Metric[] = [
  {
    id: "cold",
    label: "Cold build",
    explain: "The production build without .cache and public, as on a fresh CI machine.",
    pick: (r) => (r.build.cold.ok ? r.build.cold.seconds : null),
    format: seconds,
    words: ["faster", "slower"],
  },
  {
    id: "warm",
    label: "Warm build",
    explain: "The same build again with nothing changed, as on a machine that keeps its cache.",
    pick: (r) => (r.build.warm.ok ? r.build.warm.seconds : null),
    format: seconds,
    words: ["faster", "slower"],
  },
  {
    id: "memory",
    label: "Peak memory",
    explain: "The most memory that all processes of the cold build held at one time (PSS).",
    pick: (r) => (r.build.cold.ok ? r.build.cold.peakMemoryMB : null),
    format: megabytes,
    words: ["less", "more"],
  },
  {
    id: "develop",
    label: "develop start",
    explain:
      "From starting the development server, without a cache, until a browser shows the first page.",
    pick: (r) => (rendersFirstPage(r) ? r.develop.firstPageSeconds : null),
    format: seconds,
    words: ["faster", "slower"],
  },
  {
    id: "hmr",
    label: "Hot update",
    explain: "From saving a source file until the open page shows the edit.",
    pick: (r) => r.develop.hmrMs,
    format: (n) => `${count(Math.round(n))} ms`,
    words: ["faster", "slower"],
  },
  {
    id: "install",
    label: "Install size",
    explain: "The size of every node_modules directory of the repository.",
    pick: (r) => single(r.installMB),
    format: megabytes,
    words: ["smaller", "larger"],
  },
  {
    id: "js",
    label: "JavaScript output",
    explain: "The size of every .js file in the build output, uncompressed.",
    pick: (r) => (r.output ? single(r.output.jsMB) : null),
    format: (n) => `${n.toFixed(1)} MB`,
    words: ["smaller", "larger"],
  },
]

interface Row {
  site: Site
  gatsby?: Result
  /** the newest goatly version */
  goatly?: Result
  /** every goatly version, oldest first */
  versions: Result[]
}

/** "2.2× faster", or "4% slower" for a small difference. */
function ratio(
  metric: Metric,
  gatsby: number,
  goatly: number,
): { text: string; word: string; better: boolean } {
  const better = goatly <= gatsby
  const factor = better ? gatsby / goatly : goatly / gatsby
  const text =
    factor < 1.095
      ? `${Math.round((factor - 1) * 100)}%`
      : `${factor.toFixed(factor < 10 ? 1 : 0)}×`
  return { text, word: metric.words[better ? 0 : 1], better }
}

const geomean = (values: number[]) =>
  Math.exp(values.reduce((sum, v) => sum + Math.log(v), 0) / values.length)

function tip(name: string, metric: Metric, stat: Stat): string {
  const range =
    stat.runs.length > 1
      ? `${metric.format(stat.min)} to ${metric.format(stat.max)} in ${stat.runs.length} runs`
      : "1 run"
  return `${name}|${metric.format(stat.median)}|${range}`
}

function bars(metric: Metric, rows: Row[]): Raw {
  return html`${rows.map(({ site, gatsby, goatly }) => {
    const [before, after] = [gatsby && metric.pick(gatsby), goatly && metric.pick(goatly)]
    if (!before && !after) return ""
    const scale = Math.max(before?.median ?? 0, after?.median ?? 0)
    const bar = (kind: string, result: Result | undefined, stat: Stat | null | undefined) =>
      stat
        ? html`<div
            class="bar ${kind}"
            tabindex="0"
            style="--f:${(stat.median / scale).toFixed(4)}"
            data-tip="${tip(`${kind === "gatsby" ? "Gatsby" : "goatly"} ${result!.version}`, metric, stat)}"
          >
            <i></i>${metric.format(stat.median)}
          </div>`
        : html`<div class="bar none">${result ? `${kind} fails` : "not measured"}</div>`
    const change = before && after ? ratio(metric, before.median, after.median) : undefined
    return html`<div class="row">
      <div class="name">
        <a href="#${site.id}">${site.name}</a><small>${count(site.pages)} pages</small>
      </div>
      <div class="bars">${bar("gatsby", gatsby, before)}${bar("goatly", goatly, after)}</div>
      <div class="ratio">${change ? html`<b>${change.text}</b> ${change.word}` : ""}</div>
    </div>`
  })}`
}

/** One small line chart per site: the metric over the goatly versions, against Gatsby's line. */
function trends(metric: Metric, rows: Row[], versions: string[]): Raw {
  if (versions.length < 2) return raw("")
  const [width, height, left, right, top, bottom] = [240, 96, 4, 52, 10, 18]
  const x = (version: string) =>
    left + (versions.indexOf(version) / (versions.length - 1)) * (width - left - right)
  const charts = rows.map(({ site, gatsby, versions: results }) => {
    const points = results.flatMap((result) => {
      const stat = metric.pick(result)
      return stat ? [{ result, stat }] : []
    })
    const baseline = gatsby && metric.pick(gatsby)
    if (points.length < 2) return ""
    const max = Math.max(baseline?.median ?? 0, ...points.map((p) => p.stat.median)) * 1.08
    const y = (value: number) => top + (1 - value / max) * (height - top - bottom)
    const last = points.at(-1)!
    return html`<div class="trend">
      <b>${site.name}</b>
      <svg
        viewBox="0 0 ${width} ${height}"
        role="img"
        aria-label="${metric.label} of ${site.name} by goatly version"
      >
        <line
          class="axis"
          x1="${left}"
          x2="${width - right}"
          y1="${height - bottom}"
          y2="${height - bottom}"
        />
        ${
          baseline
            ? html`<line
                  class="baseline"
                  x1="${left}"
                  x2="${width - right}"
                  y1="${y(baseline.median)}"
                  y2="${y(baseline.median)}"
                />
                <text x="${width - right + 6}" y="${y(baseline.median) + 4}"
                  >Gatsby ${metric.format(baseline.median)}</text
                >`
            : ""
        }
        <polyline
          points="${points.map((p) => `${x(p.result.version).toFixed(1)},${y(p.stat.median).toFixed(1)}`).join(" ")}"
        />
        ${points.map(
          (p) =>
            html`<circle
              tabindex="0"
              r="4"
              cx="${x(p.result.version).toFixed(1)}"
              cy="${y(p.stat.median).toFixed(1)}"
              data-tip="${tip(`goatly ${p.result.version}`, metric, p.stat)}"
            />`,
        )}
        <text
          class="end"
          x="${width - right + 6}"
          y="${y(last.stat.median) + (baseline && Math.abs(y(last.stat.median) - y(baseline.median)) < 12 ? 16 : 4)}"
        >
          ${metric.format(last.stat.median)}
        </text>
        <text x="${left}" y="${height - 4}">${versions[0]}</text>
        <text x="${width - right}" y="${height - 4}" text-anchor="end">${versions.at(-1)}</text>
      </svg>
    </div>`
  })
  return charts.some(Boolean) ? html`<div class="trends">${charts}</div>` : raw("")
}

function numbers(metrics: Metric[], rows: Row[]): Raw {
  const cell = (metric: Metric, result?: Result) => {
    const stat = result && metric.pick(result)
    return html`<td class="num">${stat ? metric.format(stat.median) : "–"}</td>`
  }
  return html`<details class="table">
    <summary>All numbers as a table</summary>
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>Site</th>
            <th></th>
            ${metrics.map((m) => html`<th class="num">${m.label}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${rows.map(
            ({ site, gatsby, goatly }) =>
              html` <tr>
                  <th rowspan="2">${site.name}</th>
                  <td>Gatsby ${gatsby?.version}</td>
                  ${metrics.map((m) => cell(m, gatsby))}
                </tr>
                <tr>
                  <td>goatly ${goatly?.version}</td>
                  ${metrics.map((m) => cell(m, goatly))}
                </tr>`,
          )}
        </tbody>
      </table>
    </div>
  </details>`
}

const totalLines = (result: Result) =>
  KINDS.reduce(
    (sum, kind) =>
      sum + result.adjustments!.lines[kind].added + result.adjustments!.lines[kind].removed,
    0,
  )

function adjustments(rows: Row[]): Raw {
  const measured = rows.filter((row) => row.goatly?.adjustments)
  const most = Math.max(1, ...measured.map((row) => totalLines(row.goatly!)))
  return html`<div class="card panel on">
    <ul class="legend">
      <li><i class="dep"></i>dep: packages and their settings</li>
      <li><i class="config"></i>config: build configuration</li>
      <li><i class="source"></i>source: the site's own code and content</li>
    </ul>
    ${measured.map(({ site, goatly }) => {
      const { lines } = goatly!.adjustments!
      const [added, removed] = [
        KINDS.reduce((n, k) => n + lines[k].added, 0),
        KINDS.reduce((n, k) => n + lines[k].removed, 0),
      ]
      const parts = KINDS.filter((kind) => lines[kind].added + lines[kind].removed > 0)
      return html`<div class="row">
        <div class="name"><a href="#${site.id}">${site.name}</a></div>
        <div class="wide">
          <div class="seg" style="--f:${(totalLines(goatly!) / most).toFixed(4)}">
            ${parts.map(
              (kind) =>
                html`<i
                  class="${kind}"
                  tabindex="0"
                  style="flex:${lines[kind].added + lines[kind].removed}"
                  data-tip="${kind}|+${lines[kind].added} −${lines[kind].removed}|${goatly!.adjustments!.files[kind]} files"
                ></i>`,
            )}
          </div>
          <small class="muted"
            >${parts.map((kind) => `${kind} +${lines[kind].added} −${lines[kind].removed}`).join(" · ")}</small
          >
        </div>
        <div class="ratio"><b>+${added} −${removed}</b> lines</div>
      </div>`
    })}
  </div>`
}

const chip = (state: "good" | "warn" | "bad" | "none", label: string) =>
  html`<span class="chip ${state}">${label}</span>`

function compatibility(rows: Row[]): Raw {
  return html`<div class="card scroll">
    <table>
      <thead>
        <tr>
          <th>Site</th>
          <th>Build</th>
          <th>develop</th>
          <th>Pages</th>
          <th>Sitemap</th>
          <th>Page text</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(({ site, goatly }) => {
          if (!goatly)
            return html`<tr>
              <th><a href="#${site.id}">${site.name}</a></th>
              <td colspan="5">${chip("none", site.pending ?? "Not measured yet")}</td>
            </tr>`
          const { parity, develop, build } = goatly
          const pages = parity && parity.pages.gatsby === parity.pages.goatly
          return html`<tr>
            <th><a href="#${site.id}">${site.name}</a></th>
            <td>${build.cold.ok ? chip("good", "passes") : chip("bad", "fails")}</td>
            <td>
              ${develop.ok ? chip("good", "passes") : html`${chip("bad", "fails")}<small class="muted">${develop.error}</small>`}
            </td>
            <td>
              ${!parity ? chip("none", "") : pages ? chip("good", count(parity.pages.goatly)) : chip("bad", `${count(parity.pages.goatly)} of ${count(parity.pages.gatsby)}`)}
            </td>
            <td>
              ${!parity?.sitemap ? chip("none", "none") : parity.sitemap.equal ? chip("good", "same URLs") : chip("bad", parity.sitemap.missing + parity.sitemap.extra ? `${parity.sitemap.missing} missing, ${parity.sitemap.extra} extra` : "other URLs")}
            </td>
            <td>
              ${!parity ? chip("none", "") : chip(parity.html.equal === parity.html.sampled ? "good" : "warn", `${parity.html.equal} of ${parity.html.sampled} equal`)}
            </td>
          </tr>`
        })}
      </tbody>
    </table>
  </div>`
}

function steps(result: Result | undefined, kind: string): Raw {
  if (!result?.build.cold.ok) return raw("")
  const top = result.build.cold.steps.slice(0, 6)
  const longest = Math.max(...top.map((step) => step.seconds))
  return html`<div>
    <h3>
      ${kind === "gatsby" ? "Gatsby" : "goatly"} ${result.version}: cold build,
      ${seconds(result.build.cold.seconds.median)}
    </h3>
    <ol class="steps">
      ${top.map(
        (step) =>
          html`<li>
            <span>${step.name}</span><span>${seconds(step.seconds)}</span>
            <i class="${kind}" style="--f:${(step.seconds / longest).toFixed(4)}"></i>
          </li>`,
      )}
    </ol>
  </div>`
}

function siteDetails({ site, gatsby, goatly }: Row): Raw {
  const github = (repo: string, rest: string) => `https://github.com/${repo}/${rest}`
  const branch = goatly ? `goatly-${goatly.version}` : undefined
  const issues = [
    ...(goatly && !goatly.develop.ok ? [`develop fails: ${goatly.develop.error}`] : []),
    ...(goatly?.blocked.length
      ? [`Asks for hosts that are not in the snapshot: ${goatly.blocked.join(", ")}`]
      : []),
    ...(site.notes ?? []),
  ]
  return html`<details class="site card" id="${site.id}">
    <summary>
      <b>${site.name}</b><span>${count(site.pages)} pages</span>
      <span
        >${goatly ? `goatly ${goatly.version}: +${KINDS.reduce((n, k) => n + goatly.adjustments!.lines[k].added, 0)} −${KINDS.reduce((n, k) => n + goatly.adjustments!.lines[k].removed, 0)} lines` : (site.pending ?? "not measured yet")}</span
      >
    </summary>
    <div class="body">
      <div>
        <h3>Site</h3>
        <dl>
          <dt>Live</dt>
          <dd><a href="${site.url}">${site.url.replace("https://", "")}</a></dd>
          <dt>Upstream</dt>
          <dd><a href="${github(site.upstream, "")}">${site.upstream}</a></dd>
          <dt>Base</dt>
          <dd>
            <a class="mono" href="${github(site.repo, `commit/${site.base.commit}`)}"
              >${site.base.commit.slice(0, 12)}</a
            >
            on ${site.base.branch}
          </dd>
          ${
            branch
              ? html`<dt>Branch</dt>
                  <dd>
                    <a
                      class="mono"
                      href="${github(site.repo, `compare/${site.base.commit.slice(0, 12)}...${branch}`)}"
                      >${branch}</a
                    >
                  </dd>`
              : ""
          }
          <dt>Node.js</dt>
          <dd>${(goatly ?? gatsby)?.machine.node ?? site.node}</dd>
          ${
            site.remote
              ? html`<dt>Remote data</dt>
                  <dd>${site.remote}, replayed from a snapshot</dd>`
              : ""
          }
          ${
            (goatly ?? gatsby)
              ? html`<dt>Measured</dt>
                  <dd>${(goatly ?? gatsby)!.date}</dd>`
              : ""
          }
        </dl>
      </div>
      ${
        goatly?.adjustments
          ? html`<div>
              <h3>Changes for goatly ${goatly.version}</h3>
              <ul>
                ${goatly.adjustments.commits.map(
                  (commit) =>
                    html`<li>
                      <span class="kind"><i class="${commit.kind}"></i>${commit.kind}</span>
                      <a href="${github(site.repo, `commit/${commit.sha}`)}">${commit.subject}</a>
                      <span class="muted">+${commit.added} −${commit.removed}</span>
                    </li>`,
                )}
              </ul>
            </div>`
          : ""
      }
      ${steps(gatsby, "gatsby")}${steps(goatly, "goatly")}
      ${
        goatly?.develop.routes.length
          ? html`<div>
              <h3>develop with goatly ${goatly.version}</h3>
              <ul>
                ${goatly.develop.routes.map(
                  (route) =>
                    html`<li>
                      ${route.status === 200 && !route.errors.length ? chip("good", route.path) : chip("bad", route.path)}
                      <span class="muted"
                        >${route.errors[0] ?? (route.status === 200 ? `first request ${seconds(route.seconds)}` : `status ${route.status}`)}</span
                      >
                    </li>`,
                )}
              </ul>
            </div>`
          : ""
      }
      ${
        issues.length
          ? html`<div>
              <h3>Notes</h3>
              <ul>
                ${issues.map((issue) => html`<li>${issue}</li>`)}
              </ul>
            </div>`
          : ""
      }
      ${
        goatly?.parity?.html.different.length
          ? html`<div class="wide">
              <h3>Pages whose text differs from Gatsby's</h3>
              <ul>
                ${goatly.parity.html.different
                  .slice(0, 8)
                  .map(
                    (page) =>
                      html`<li>
                        /${page.path.replace(/index\.html$/, "")}${page.gatsby ? html`<div class="diff">Gatsby: ${page.gatsby}<br />goatly: ${page.goatly}</div>` : ""}
                      </li>`,
                  )}
              </ul>
            </div>`
          : ""
      }
    </div>
  </details>`
}

/** The page for these sites and their results (the Gatsby baseline and the goatly versions). */
export function renderDashboard(sites: Site[], resultsOf: (site: string) => Result[]): string {
  const rows: Row[] = sites.map((site) => {
    const results = resultsOf(site.id)
    const versions = results.filter((result) => result.target !== "gatsby")
    return {
      site,
      gatsby: results.find((result) => result.target === "gatsby"),
      goatly: versions.at(-1),
      versions,
    }
  })
  const versions = [
    ...new Set(rows.flatMap((row) => row.versions.map((result) => result.version))),
  ].sort(compareVersions)
  const latest = versions.at(-1)
  // sites that have not caught up with the newest version show no goatly result
  for (const row of rows) if (row.goatly?.version !== latest) row.goatly = undefined
  // one order everywhere: the sites that run on goatly first, the largest at the top
  rows.sort((a, b) => Number(!a.goatly) - Number(!b.goatly) || b.site.pages - a.site.pages)
  const measured = rows.filter((row) => row.gatsby || row.goatly)
  const metrics = METRICS.filter((metric) =>
    measured.some((row) => row.goatly && metric.pick(row.goatly)),
  )
  const builds = rows.filter((row) => row.goatly?.build.cold.ok)
  const develops = builds.filter((row) => row.goatly!.develop.ok)
  const speedups = (metric: Metric) =>
    measured.flatMap(({ gatsby, goatly }) => {
      const [before, after] = [gatsby && metric.pick(gatsby), goatly && metric.pick(goatly)]
      return before && after ? [before.median / after.median] : []
    })
  const typical = (id: string) => {
    const metric = METRICS.find((m) => m.id === id)!
    const all = speedups(metric)
    return all.length
      ? {
          ...ratio(metric, geomean(all), 1),
          range: `${Math.min(...all).toFixed(1)}× to ${Math.max(...all).toFixed(1)}×`,
        }
      : undefined
  }
  const [cold, memory, develop] = [typical("cold"), typical("memory"), typical("develop")]
  const lines = builds.map((row) => totalLines(row.goatly!)).sort((a, b) => a - b)
  const sample =
    (rows.find((row) => row.goatly) ?? rows.find((row) => row.gatsby))?.goatly ??
    rows.find((row) => row.gatsby)?.gatsby
  // the sites are on different versions of Gatsby: name the version only if it is one
  const gatsbyVersions = new Set(rows.flatMap((row) => (row.gatsby ? [row.gatsby.version] : [])))
  const gatsbyName = gatsbyVersions.size === 1 ? `Gatsby ${[...gatsbyVersions][0]}` : "Gatsby"

  const page = html`<!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>goatly monitor</title>
        <meta
          name="description"
          content="What goatly needs, and what it gains, on real Gatsby sites: the changes to run it, output parity with Gatsby, and build and develop times for each goatly version."
        />
        <link
          rel="icon"
          href="data:image/svg+xml,${encodeURIComponent(read("assets/favicon.svg"))}"
        />
        <style>${raw(read("src/dashboard/style.css"))}
${raw(metrics.map((m) => `#performance:has(#metric-${m.id}:checked) #panel-${m.id}`).join(",") + "{display:block}")}</style>
      </head>
      <body>
        <header class="top">
          <div class="wrap">
            <a class="brand" href="#top"
              >${raw(read("assets/goatly-icon.svg").replace(/ width="\d+" height="\d+"/, ""))}goatly
              <span>monitor</span></a
            >
            <nav>
              <a href="#performance">Performance</a><a href="#changes">Changes</a
              ><a href="#compatibility">Compatibility</a><a href="#sites">Sites</a
              ><a href="#method">Method</a><a href="${REPOSITORY}">GitHub</a>
            </nav>
          </div>
        </header>
        <main class="wrap" id="top">
          <h1>
            ${latest ? html`goatly ${latest} on ${count(rows.length)} real Gatsby sites` : "goatly on real Gatsby sites"}
          </h1>
          <p class="lead">
            Each site is an open-source Gatsby site at a pinned commit. For every goatly release, a
            branch holds only the changes that goatly needs. This page shows how large those changes
            are, whether goatly builds the same pages, and how its builds compare with ${gatsbyName}
            on the same machine.
          </p>

          ${
            latest
              ? html`<div class="tiles">
                  <div class="tile hero card">
                    <span class="label">Cold build, typical site</span>
                    <span class="value">${cold ? `${cold.text} ${cold.word}` : "–"}</span>
                    <span class="sub"
                      >${cold ? `Geometric mean of ${builds.length} sites, from ${cold.range}` : ""}</span
                    >
                  </div>
                  <div class="tile card">
                    <span class="label">Sites that build</span
                    ><span class="value">${builds.length} of ${rows.length}</span>
                    <span class="sub">develop works on ${develops.length}</span>
                  </div>
                  <div class="tile card">
                    <span class="label">Peak build memory</span
                    ><span class="value">${memory ? `${memory.text} ${memory.word}` : "–"}</span>
                    <span class="sub"
                      >${develop ? `develop starts ${develop.text} ${develop.word}` : ""}</span
                    >
                  </div>
                  <div class="tile card">
                    <span class="label">Lines changed per site</span
                    ><span class="value"
                      >${lines.length ? count(lines[(lines.length - 1) >> 1]!) : "–"}</span
                    >
                    <span class="sub"
                      >Median, from ${lines[0]} to ${lines.at(-1)}, without lockfiles</span
                    >
                  </div>
                </div>`
              : ""
          }

          <section id="performance">
            <h2>Performance</h2>
            <p class="intro">
              Gatsby and goatly build the same commit, one after the other, on one machine and
              without the network. Each number is the median of the
              runs.${versions.length > 1 ? " The small charts follow each site over the goatly versions." : ""}
            </p>
            <fieldset class="metrics">
              <legend class="muted">Measure</legend>
              ${metrics.map(
                (metric, i) =>
                  html`<input
                      type="radio"
                      name="metric"
                      id="metric-${metric.id}"
                      value="${metric.id}"
                      ${i === 0 ? raw("checked") : ""}
                    /><label for="metric-${metric.id}">${metric.label}</label>`,
              )}
            </fieldset>
            ${metrics.map(
              (metric) =>
                html`<div class="card panel" id="panel-${metric.id}">
                  <p>${metric.explain}</p>
                  <ul class="legend">
                    <li class="gatsby"><i></i>${gatsbyName}</li>
                    <li class="goatly"><i></i>goatly ${latest}</li>
                  </ul>
                  ${bars(metric, measured)}${trends(metric, measured, versions)}
                </div>`,
            )}
            ${numbers(
              metrics,
              measured.filter((row) => row.gatsby),
            )}
          </section>

          <section id="changes">
            <h2>Changes to run goatly</h2>
            <p class="intro">
              Net lines that the goatly branch changes against the upstream commit, without
              lockfiles. Every commit is one kind, from the least to the most invasive.
            </p>
            ${adjustments(rows)}
          </section>

          <section id="compatibility">
            <h2>Compatibility</h2>
            <p class="intro">
              Does goatly produce the same site? The number of pages and the sitemap must match
              Gatsby's. For a fixed sample of pages, the visible text is compared.
            </p>
            ${compatibility(rows)}
          </section>

          <section id="sites">
            <h2>Sites</h2>
            <p class="intro">
              Where the build time goes, the commits of each branch, and every known gap.
            </p>
            ${rows.map(siteDetails)}
          </section>

          <footer id="method">
            <p>
              <b>Method.</b>
              ${sample ? `Measured on ${sample.machine.cpu}, ${sample.machine.cores} cores, ${sample.machine.memoryGB} GB, ${sample.machine.os}. ` : ""}A
              cold build starts without .cache and public; a warm build repeats it with nothing
              changed. Builds of Gatsby and goatly alternate, and remote data is replayed from a
              recorded snapshot, so both see the same input. Memory is the peak proportional set
              size of the whole process tree. Manifests, raw results and the tools are in
              <a href="${REPOSITORY}">goatly-org/goatly-monitor</a>.
            </p>
          </footer>
        </main>
        <div id="tip" role="status"></div>
        <script>
          ${raw(read("src/dashboard/client.js"))}
        </script>
      </body>
    </html> `
  return String(page)
}

/** Writes dist/index.html from sites/ and data/, and returns its path. */
export function buildDashboard(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, "index.html")
  fs.writeFileSync(file, renderDashboard(loadSites(), loadResults))
  return file
}
