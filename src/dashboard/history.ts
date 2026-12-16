// How goatly develops: every measured version next to the versions before it.
//
// Times and memory depend on the machine, and two versions are not always measured on the same
// one. Each version is measured next to Gatsby, which does not change. So the charts show these
// numbers as a share of Gatsby's number from the same machine, and that share compares.
import { PHASES, phaseSeconds } from "../phases.ts"
import type { Result, Site, Stat } from "../types.ts"
import {
  DEPENDENCIES,
  LINES,
  PERFORMANCE,
  choice,
  count,
  gains,
  geomean,
  html,
  percent,
  ratio,
  raw,
  seconds,
  slug,
  totalLines,
  type Metric,
  type Raw,
  type Row,
} from "./html.ts"
import type { Report } from "./report.ts"

const METRICS = [...PERFORMANCE, LINES, ...DEPENDENCIES]
const COLD = PERFORMANCE.find((metric) => metric.id === "cold")!

/**
 * "▼ 8%" against the version before: lower is better for every measure of the page. A change that
 * is not more than `noise`, the spread of the runs, can be chance: it has a hollow arrow and no color.
 */
function delta(before: number, after: number, noise = 0): Raw {
  if (!before) return raw("")
  const change = (after / before - 1) * 100
  if (Math.abs(change) < 0.5) return html`<span class="delta">no change</span>`
  if (Math.abs(change) <= noise * 100)
    return html`<span class="delta">${change < 0 ? "▽" : "△"} ${percent(Math.abs(change))}</span>`
  return html`<span class="delta ${change < 0 ? "better" : "worse"}"
    >${change < 0 ? "▼" : "▲"} ${percent(Math.abs(change))}</span
  >`
}

/**
 * The lowest and the highest share of Gatsby's number that the runs give, in percent. The rounds
 * of a build pair run by run. Other runs do not pair, so they give the widest range.
 */
function spread(metric: Metric, stat: Stat, baseline: Stat): [number, number] {
  const shares =
    metric.rounds && stat.runs.length === baseline.runs.length
      ? stat.runs.map((run, i) => run / baseline.runs[i]!)
      : [stat.min / baseline.max, stat.max / baseline.min]
  const all = [stat.median / baseline.median, ...shares].filter(Number.isFinite)
  return [Math.min(...all) * 100, Math.max(...all) * 100]
}

/** One line of numbers per version: the typical site against Gatsby. */
function scoreboard(reports: Report[]): Raw {
  const columns = ["cold", "warm", "memory", "develop"].map((id) =>
    PERFORMANCE.find((metric) => metric.id === id)!,
  )
  const typical = (metric: Metric, rows: Row[]) => {
    const all = gains(metric, rows)
    if (!all.length) return html`<td class="muted">–</td>`
    const change = ratio(metric, geomean(all), 1)
    return html`<td><b>${change.text}</b><small>${change.word}</small></td>`
  }
  return html`<div class="card scroll">
    <table class="scoreboard">
      <thead>
        <tr>
          <th>Version</th>
          <th>Builds</th>
          <th>develop</th>
          ${columns.map((metric) => html`<th>${metric.label}</th>`)}
          <th>Lines changed</th>
          <th>Packages</th>
          <th>Vulnerabilities</th>
          <th>Same page text</th>
        </tr>
      </thead>
      <tbody>
        ${reports.toReversed().map(({ version, rows }) => {
          const measured = rows.filter((row) => row.goatly)
          const builds = measured.filter((row) => row.goatly!.build.cold.ok)
          const lines = builds
            .filter((row) => row.goatly!.adjustments)
            .map((row) => totalLines(row.goatly!))
            .sort((a, b) => a - b)
          const texts = measured.flatMap((row) =>
            row.goatly!.parity ? [row.goatly!.parity.html] : [],
          )
          const sum = (pick: (text: (typeof texts)[number]) => number) =>
            count(texts.reduce((n, text) => n + pick(text), 0))
          return html`<tr>
            <th><a href="#${slug(version)}">goatly ${version}</a></th>
            <td><b>${builds.length} of ${rows.length}</b><small>sites</small></td>
            <td>
              <b>${builds.filter((row) => row.goatly!.develop.ok).length} of ${rows.length}</b
              ><small>sites</small>
            </td>
            ${columns.map((metric) => typical(metric, measured))}
            ${
              lines.length
                ? html`<td>
                    <b>${count(lines[(lines.length - 1) >> 1]!)}</b><small>median</small>
                  </td>`
                : html`<td class="muted">–</td>`
            }
            ${DEPENDENCIES.map((metric) => typical(metric, measured))}
            ${
              texts.length
                ? html`<td>
                    <b>${sum((text) => text.equal)}</b
                    ><small>of ${sum((text) => text.sampled)} pages</small>
                  </td>`
                : html`<td class="muted">–</td>`
            }
          </tr>`
        })}
      </tbody>
    </table>
  </div>`
}

interface Point {
  version: string
  /** what the chart draws: the share of Gatsby's number in percent, or the number itself */
  value: number
  /** the spread of the runs as a part of the value: a change that is not larger can be chance */
  noise: number
  tip: string
}

function points(metric: Metric, site: Site, reports: Report[]): Point[] {
  return reports.flatMap(({ version, rows }) => {
    const { gatsby, goatly } = rows.find((row) => row.site.id === site.id) ?? {}
    const stat = goatly && metric.pick(goatly)
    if (!stat) return []
    if (!metric.relative)
      return [
        {
          version,
          value: stat.median,
          noise: 0,
          tip: `goatly ${version}|${metric.format(stat.median)}|${metric.detail?.(goatly!) ?? ""}`,
        },
      ]
    const baseline = gatsby && metric.pick(gatsby)
    if (!baseline?.median) return []
    const share = (stat.median / baseline.median) * 100
    const [low, high] = spread(metric, stat, baseline)
    const runs = percent(low) === percent(high) ? "" : `, runs ${percent(low)} to ${percent(high)}`
    return [
      {
        version,
        value: share,
        noise: (high - low) / share,
        tip: `goatly ${version}|${percent(share)} of Gatsby|${metric.format(stat.median)}, Gatsby ${metric.format(baseline.median)}${runs}`,
      },
    ]
  })
}

/** One small line chart per site: the measure over the goatly versions. */
function trends(metric: Metric, sites: Site[], reports: Report[]): Raw {
  const versions = reports.map((report) => report.version)
  const format = metric.relative ? percent : metric.format
  const [width, height, left, right, top, bottom] = [240, 96, 4, 56, 10, 18]
  const x = (version: string) =>
    left + (versions.indexOf(version) / Math.max(1, versions.length - 1)) * (width - left - right)
  const charts = sites.map((site) => {
    const line = points(metric, site, reports)
    if (!line.length) return ""
    const most = Math.max(...line.map((point) => point.value))
    // Gatsby's line, where it does not flatten goatly's: 100% of itself, or its own number
    const newest = reports.at(-1)!.rows.find((row) => row.site.id === site.id)?.gatsby
    const gatsby = metric.relative
      ? 100
      : metric.id !== "lines" && newest && metric.pick(newest)?.median
    const reference = gatsby && gatsby <= most * 3 ? gatsby : undefined
    const max = Math.max(most, reference ?? 0) * 1.1 || 1
    const y = (value: number) => top + (1 - value / max) * (height - top - bottom)
    const [previous, last] = [line.at(-2), line.at(-1)!]
    const close = reference !== undefined && Math.abs(y(last.value) - y(reference)) < 12
    const end = close ? y(reference!) + (last.value > reference! ? -12 : 12) : y(last.value)
    return html`<div class="trend">
      <b>${site.name}</b
      >${previous ? delta(previous.value, last.value, Math.max(previous.noise, last.noise)) : ""}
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
          reference
            ? html`<line
                  class="baseline"
                  x1="${left}"
                  x2="${width - right}"
                  y1="${y(reference)}"
                  y2="${y(reference)}"
                />
                <text x="${width - right + 6}" y="${y(reference) + 4}"
                  >Gatsby${metric.relative ? "" : ` ${format(reference)}`}</text
                >`
            : ""
        }
        <polyline
          points="${line.map((point) => `${x(point.version).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ")}"
        />
        ${line.map(
          (point) =>
            html`<circle
              tabindex="0"
              r="4"
              cx="${x(point.version).toFixed(1)}"
              cy="${y(point.value).toFixed(1)}"
              data-tip="${point.tip}"
            />`,
        )}
        <text class="end" x="${width - right + 6}" y="${(end + 4).toFixed(1)}">
          ${format(last.value)}
        </text>
        <text x="${left}" y="${height - 4}">${versions[0]}</text>
        <text x="${width - right}" y="${height - 4}" text-anchor="end">${versions.at(-1)}</text>
      </svg>
    </div>`
  })
  return html`<div class="trends">${charts}</div>`
}

/**
 * The phases of the cold build, one line per site and version. A phase counts as a share of
 * Gatsby's whole cold build on the same machine, so that the versions compare.
 */
function phases(sites: Site[], reports: Report[]): Raw {
  const shown = reports.slice(-5)
  const groups = sites.flatMap((site) => {
    const lines = shown.flatMap(({ version, rows }) => {
      const { gatsby, goatly } = rows.find((row) => row.site.id === site.id) ?? {}
      if (!gatsby?.build.cold.ok || !goatly?.build.cold.ok) return []
      const whole = gatsby.build.cold.seconds.median
      const measured = phaseSeconds(goatly.build.cold)
      // a phase has one number, so the spread of the whole build stands in for its own
      const [low, high] = spread(COLD, goatly.build.cold.seconds, gatsby.build.cold.seconds)
      const noise = (high - low) / ((goatly.build.cold.seconds.median / whole) * 100)
      const share = (id: string) => (measured[id]! / whole) * 100
      return [{ version, whole, measured, noise, share }]
    })
    return lines.length ? [{ site, lines }] : []
  })
  if (!groups.length) return raw("")
  return html`<h3 class="sub">Cold build by phase</h3>
    <p class="intro">
      The phases of goatly's cold build, version by version. Each number is the share of Gatsby's
      whole cold build of the same site and machine, and the arrow compares with the version before
      (hollow where the change is not larger than the spread of the build). Phases can overlap, so
      their sum can be more than the build.
    </p>
    <div class="card scroll">
      <table class="phases">
        <thead>
          <tr>
            <th>Site</th>
            <th>goatly</th>
            ${PHASES.map((phase) => html`<th title="${phase.explain}">${phase.label}</th>`)}
          </tr>
        </thead>
        ${groups.map(({ site, lines }) => {
          const scale = Math.max(...lines.flatMap((l) => PHASES.map((p) => l.share(p.id)))) || 1
          return html`<tbody>
            ${lines.map(
              (line, i) =>
                html`<tr>
                  ${i === 0 ? html`<th rowspan="${lines.length}">${site.name}</th>` : ""}
                  <td class="mono">${line.version}</td>
                  ${PHASES.map((phase) => {
                    const [share, before] = [line.share(phase.id), lines[i - 1]?.share(phase.id)]
                    const time = line.measured[phase.id]!
                    // a phase of less than half a second moves by chance
                    const steady = time >= 0.5 && (lines[i - 1]?.measured[phase.id] ?? 0) >= 0.5
                    return html`<td>
                      <div
                        class="bar goatly"
                        tabindex="0"
                        style="--f:${(share / scale).toFixed(4)}"
                        data-tip="goatly ${line.version}: ${phase.label}|${seconds(time)}|${percent(share)} of Gatsby's cold build of ${seconds(line.whole)}"
                      >
                        <i></i>${time < 0.05 ? "–" : percent(share)}
                      </div>
                      ${
                        before !== undefined && steady
                          ? delta(before, share, Math.max(lines[i - 1]!.noise, line.noise))
                          : ""
                      }
                    </td>`
                  })}
                </tr>`,
            )}
          </tbody>`
        })}
      </table>
    </div>`
}

/** The section "Development over time", for reports from the oldest to the newest version. */
export function renderHistory(sites: Site[], reports: Report[]): Raw {
  if (!reports.length) return raw("")
  const metrics = METRICS.filter((metric) =>
    reports.some(({ rows }) => rows.some((row) => row.goatly && metric.pick(row.goatly))),
  )
  const several = reports.length > 1
  const results = (site: Site): Result[] =>
    reports.flatMap(({ rows }) => rows.find((row) => row.site.id === site.id)?.goatly ?? [])
  const measured = sites.filter((site) => results(site).length)
  return html`<section id="history" class="switch">
    <h2>Development over time</h2>
    <p class="intro">
      ${several ? `The ${reports.length} versions of goatly that were measured` : "The one version of goatly that was measured so far"},
      the newest first. Each number compares the typical site with Gatsby: the geometric mean of the
      sites that have a result.
    </p>
    ${scoreboard(reports)}
    ${
      several
        ? html`<h3 class="sub">Each site, version by version</h3>
            <p class="intro">
              Lower is better for every measure. A time or a size in memory is drawn as its share of
              Gatsby's number from the same machine, because two versions are not always measured on
              the same machine. The arrow compares the newest version with the one before. A hollow
              arrow marks a change that is not larger than the spread of the runs, so it can be
              chance.
            </p>
            ${choice(
              "history",
              "Measure",
              metrics.map((metric) => ({ value: metric.id, label: metric.label })),
            )}
            ${metrics.map(
              (metric) =>
                html`<div class="card panel" data-panel="${metric.id}">
                  <p>${metric.explain}</p>
                  ${trends(metric, measured, reports)}
                </div>`,
            )}
            ${phases(measured, reports)}`
        : ""
    }
  </section>`
}
