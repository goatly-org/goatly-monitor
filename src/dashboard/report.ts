// The report of one goatly version: every site next to the Gatsby baseline that was measured
// with it. The page has one report per version, and shows the one whose tab is chosen.
import { PHASES, phaseSeconds } from "../phases.ts"
import { KINDS, type Result, type Stat } from "../types.ts"
import {
  DEPENDENCIES,
  PERFORMANCE,
  chip,
  choice,
  count,
  gains,
  geomean,
  html,
  ratio,
  raw,
  seconds,
  slug,
  tip,
  totalLines,
  type Metric,
  type Raw,
  type Row,
} from "./html.ts"

export interface Report {
  version: string
  rows: Row[]
}

function bars(id: string, metric: Metric, rows: Row[]): Raw {
  return html`${rows.map(({ site, gatsby, goatly }) => {
    const [before, after] = [gatsby && metric.pick(gatsby), goatly && metric.pick(goatly)]
    if (!before && !after) return ""
    const scale = Math.max(before?.median ?? 0, after?.median ?? 0) || 1
    const bar = (kind: string, result: Result | undefined, stat: Stat | null | undefined) =>
      stat
        ? html`<div
            class="bar ${kind}"
            tabindex="0"
            style="--f:${(stat.median / scale).toFixed(4)}"
            data-tip="${tip(`${kind === "gatsby" ? "Gatsby" : "goatly"} ${result!.version}`, metric, result!, stat)}"
          >
            <i></i>${metric.format(stat.median)}
          </div>`
        : html`<div class="bar none">${result ? `${kind} fails` : "not measured"}</div>`
    const change = before && after ? ratio(metric, before.median, after.median) : undefined
    return html`<div class="row">
      <div class="name">
        <a href="#${id}-${site.id}">${site.name}</a><small>${count(site.pages)} pages</small>
      </div>
      <div class="bars">${bar("gatsby", gatsby, before)}${bar("goatly", goatly, after)}</div>
      <div class="ratio">${change ? html`<b>${change.text}</b> ${change.word}` : ""}</div>
    </div>`
  })}`
}

/** A choice of measures, and for each one a panel with the bars of every site. */
function measures(id: string, name: string, metrics: Metric[], rows: Row[], legend: Raw): Raw {
  return html`${choice(
    `${id}-${name}`,
    "Measure",
    metrics.map((metric) => ({ value: metric.id, label: metric.label })),
  )}
  ${metrics.map(
    (metric) =>
      html`<div class="card panel" data-panel="${metric.id}">
        <p>${metric.explain}</p>
        ${legend}${bars(id, metric, rows)}
      </div>`,
  )}`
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

/** The cold build of every site by phase: Gatsby's bar above goatly's, on one scale per site. */
function phases(id: string, rows: Row[]): Raw {
  const built = rows.flatMap(({ site, gatsby, goatly }) =>
    gatsby?.build.cold.ok && goatly?.build.cold.ok
      ? [
          {
            site,
            gatsby: phaseSeconds(gatsby.build.cold),
            goatly: phaseSeconds(goatly.build.cold),
            versions: [gatsby.version, goatly.version],
          },
        ]
      : [],
  )
  if (!built.length) return raw("")
  const bar = (kind: string, name: string, value: number, scale: number) =>
    html`<div
      class="bar ${kind}"
      tabindex="0"
      style="--f:${(value / scale).toFixed(4)}"
      data-tip="${name}|${seconds(value)}|"
    >
      <i></i>${value < 0.05 ? "–" : seconds(value)}
    </div>`
  return html`<h3 class="sub">Cold build by phase</h3>
    <p class="intro">
      Where the time of the cold build goes. Gatsby and goatly name their steps differently, so the
      steps are sorted into six phases that both have. Phases can overlap: goatly bundles while it
      runs the queries, and image jobs run next to the other phases. Each site has a scale of its
      own.
    </p>
    <div class="card scroll">
      <table class="phases">
        <thead>
          <tr>
            <th>Site</th>
            ${PHASES.map((phase) => html`<th title="${phase.explain}">${phase.label}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${built.map(({ site, gatsby, goatly, versions }) => {
            const scale = Math.max(...Object.values(gatsby), ...Object.values(goatly)) || 1
            return html`<tr>
              <th><a href="#${id}-${site.id}">${site.name}</a></th>
              ${PHASES.map(
                (phase) =>
                  html`<td>
                    ${bar("gatsby", `Gatsby ${versions[0]}: ${phase.label}`, gatsby[phase.id]!, scale)}
                    ${bar("goatly", `goatly ${versions[1]}: ${phase.label}`, goatly[phase.id]!, scale)}
                  </td>`,
              )}
            </tr>`
          })}
        </tbody>
        <tfoot>
          <tr>
            <th>Typical site</th>
            ${PHASES.map((phase) => {
              // a phase that takes no time in one of the tools has no ratio
              const both = built.filter(
                (b) => b.gatsby[phase.id]! >= 0.5 && b.goatly[phase.id]! >= 0.5,
              )
              if (both.length < 2) return html`<td class="muted">–</td>`
              const change = ratio(
                PERFORMANCE[0]!,
                geomean(both.map((b) => b.gatsby[phase.id]! / b.goatly[phase.id]!)),
                1,
              )
              return html`<td>
                <b>${change.text}</b> ${change.word}<small class="muted"
                  >${both.length} sites</small
                >
              </td>`
            })}
          </tr>
        </tfoot>
      </table>
    </div>`
}

function adjustments(id: string, rows: Row[]): Raw {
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
        <div class="name"><a href="#${id}-${site.id}">${site.name}</a></div>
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

function compatibility(id: string, rows: Row[]): Raw {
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
              <th><a href="#${id}-${site.id}">${site.name}</a></th>
              <td colspan="5">${chip("none", site.pending ?? "Not measured with this version")}</td>
            </tr>`
          const { parity, develop, build } = goatly
          const pages = parity && parity.pages.gatsby === parity.pages.goatly
          return html`<tr>
            <th><a href="#${id}-${site.id}">${site.name}</a></th>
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

function siteDetails(id: string, { site, gatsby, goatly }: Row): Raw {
  const github = (repo: string, rest: string) => `https://github.com/${repo}/${rest}`
  const branch = goatly ? `goatly-${goatly.version}` : undefined
  const issues = [
    ...(goatly && !goatly.develop.ok ? [`develop fails: ${goatly.develop.error}`] : []),
    ...(goatly?.blocked.length
      ? [`Asks for hosts that are not in the snapshot: ${goatly.blocked.join(", ")}`]
      : []),
    ...(site.notes ?? []),
  ]
  return html`<details class="site card" id="${id}-${site.id}">
    <summary>
      <b>${site.name}</b><span>${count(site.pages)} pages</span>
      <span
        >${goatly ? `goatly ${goatly.version}: +${KINDS.reduce((n, k) => n + goatly.adjustments!.lines[k].added, 0)} −${KINDS.reduce((n, k) => n + goatly.adjustments!.lines[k].removed, 0)} lines` : (site.pending ?? "not measured with this version")}</span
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
                  <dd>
                    ${(goatly ?? gatsby)!.date}${goatly && gatsby && gatsby.date !== goatly.date ? `, Gatsby ${gatsby.date}` : ""}
                  </dd>`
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

/** "3.5× faster" for the typical site, with the range of all sites. */
function typical(metric: Metric, rows: Row[]) {
  const all = gains(metric, rows)
  return all.length
    ? {
        ...ratio(metric, geomean(all), 1),
        sites: all.length,
        range: `${Math.min(...all).toFixed(1)}× to ${Math.max(...all).toFixed(1)}×`,
      }
    : undefined
}

export function renderReport({ version, rows }: Report): Raw {
  const id = slug(version)
  const measured = rows.filter((row) => row.goatly)
  const builds = measured.filter((row) => row.goatly!.build.cold.ok)
  const develops = builds.filter((row) => row.goatly!.develop.ok)
  const metric = (name: string) => [...PERFORMANCE, ...DEPENDENCIES].find((m) => m.id === name)!
  const [cold, memory, develop, packages, vulnerabilities] = [
    "cold",
    "memory",
    "develop",
    "packages",
    "vulnerabilities",
  ].map((name) => typical(metric(name), measured))
  const lines = builds.map((row) => totalLines(row.goatly!)).sort((a, b) => a - b)
  // the sites are on different versions of Gatsby: name the version only if it is one
  const gatsbyVersions = new Set(rows.flatMap((row) => (row.gatsby ? [row.gatsby.version] : [])))
  const gatsbyName = gatsbyVersions.size === 1 ? `Gatsby ${[...gatsbyVersions][0]}` : "Gatsby"
  const legend = html`<ul class="legend">
    <li class="gatsby"><i></i>${gatsbyName}</li>
    <li class="goatly"><i></i>goatly ${version}</li>
  </ul>`
  const performance = PERFORMANCE.filter((m) => measured.some((row) => m.pick(row.goatly!)))
  const dependencies = DEPENDENCIES.filter((m) => measured.some((row) => m.pick(row.goatly!)))
  const sample = measured[0]?.goatly
  const dates = [...new Set(measured.map((row) => row.goatly!.date))].sort()

  return html`<div class="report" data-version="${version}" id="${id}">
    <div class="tiles">
      <div class="tile hero card">
        <span class="label">Cold build, typical site</span>
        <span class="value">${cold ? `${cold.text} ${cold.word}` : "–"}</span>
        <span class="sub"
          >${cold ? `Than Gatsby: geometric mean of ${cold.sites} sites, from ${cold.range}` : ""}</span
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
        <span class="sub">${develop ? `develop starts ${develop.text} ${develop.word}` : ""}</span>
      </div>
      <div class="tile card">
        <span class="label">Lines changed per site</span
        ><span class="value">${lines.length ? count(lines[(lines.length - 1) >> 1]!) : "–"}</span>
        <span class="sub"
          >${lines.length ? `Median, from ${count(lines[0]!)} to ${count(lines.at(-1)!)}, without lockfiles` : ""}</span
        >
      </div>
      <div class="tile card">
        <span class="label">Known vulnerabilities</span
        ><span class="value"
          >${vulnerabilities ? `${vulnerabilities.text} ${vulnerabilities.word}` : "–"}</span
        >
        <span class="sub"
          >${packages ? `${packages.text} ${packages.word} installed packages` : ""}</span
        >
      </div>
    </div>

    <section id="${id}-performance" class="switch">
      <h2>Performance</h2>
      <p class="intro">
        Gatsby and goatly ${version} build the same commit, one after the other, on one machine and
        without the network. Each number is the median of the runs.
      </p>
      ${measures(id, "measure", performance, measured, legend)}
      ${numbers([...performance, ...dependencies], measured)} ${phases(id, measured)}
    </section>

    <section id="${id}-changes">
      <h2>Changes to run goatly</h2>
      <p class="intro">
        Net lines that the goatly branch changes against the upstream commit, without lockfiles.
        Every commit is one kind, from the least to the most invasive.
      </p>
      ${adjustments(id, rows)}
    </section>

    <section id="${id}-dependencies" class="switch">
      <h2>Dependencies</h2>
      <p class="intro">
        What the site installs with Gatsby and with goatly: the packages, and the known
        vulnerabilities in them.
      </p>
      ${measures(id, "dependencies", dependencies, measured, legend)}
    </section>

    <section id="${id}-compatibility">
      <h2>Compatibility</h2>
      <p class="intro">
        Does goatly produce the same site? The number of pages and the sitemap must match Gatsby's.
        For a fixed sample of pages, the visible text is compared.
      </p>
      ${compatibility(id, rows)}
    </section>

    <section id="${id}-sites">
      <h2>Sites</h2>
      <p class="intro">
        Where the build time goes, the commits of each branch, and every known gap.
      </p>
      ${rows.map((row) => siteDetails(id, row))}
    </section>
    ${
      sample
        ? html`<p class="session">
            goatly ${version} was measured
            ${dates.length > 1 ? `from ${dates[0]} to ${dates.at(-1)}` : `on ${dates[0]}`}, on
            ${sample.machine.cpu}, ${sample.machine.cores} cores, ${sample.machine.memoryGB} GB,
            ${sample.machine.os}.
          </p>`
        : ""
    }
  </div>`
}
