// What every part of the page shares: safe HTML, number formats, and the measures.
import { KINDS, type Result, type Site, type Stat, type Vulnerabilities } from "../types.ts"

const escape = (value: unknown) => String(value).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
/** HTML with every interpolated value escaped; arrays and `raw()` values are inserted as they are. */
export class Raw extends String {}
export const raw = (value: string) => new Raw(value)
export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  const insert = (value: unknown): string =>
    Array.isArray(value)
      ? value.map(insert).join("")
      : value instanceof Raw
        ? String(value)
        : escape(value ?? "")
  return raw(strings.reduce((out, part, i) => out + insert(values[i - 1]) + part))
}

export const count = (n: number) => n.toLocaleString("en-US")
export const seconds = (n: number) => `${n < 10 ? n.toFixed(1) : count(Math.round(n))} s`
export const megabytes = (n: number) =>
  n >= 1000 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`
export const percent = (n: number) => `${n < 9.95 ? n.toFixed(1) : Math.round(n)}%`
const single = (n: number): Stat => ({ median: n, min: n, max: n, runs: [n] })

/** A version as a part of an id: "0.5.0" is "v0-5-0". */
export const slug = (version: string) => `v${version.replaceAll(".", "-")}`

export interface Metric {
  id: string
  label: string
  explain: string
  /** the measurement, or null when the step failed or was not measured */
  pick: (result: Result) => Stat | null
  format: (n: number) => string
  /** "faster" and "slower" */
  words: [string, string]
  /**
   * A time or a size in memory: it depends on the machine. Versions of goatly that were measured
   * on different machines compare by their share of the Gatsby baseline of the same machine.
   */
  relative?: boolean
  /**
   * Measured in rounds that alternate between Gatsby and goatly, so run 1 of goatly pairs with
   * run 1 of Gatsby: both had the machine in the same state.
   */
  rounds?: boolean
  /** the third line of a tooltip, in place of the range of the runs */
  detail?: (result: Result) => string
}

/** develop can fail on a later route and still have a start-up time that counts */
const rendersFirstPage = ({ develop }: Result) =>
  develop.routes[0]?.status === 200 && develop.routes[0].errors.length === 0

export const advisories = (v: Vulnerabilities) => v.critical + v.high + v.moderate + v.low
const severities = (v: Vulnerabilities) =>
  (["critical", "high", "moderate", "low"] as const)
    .filter((severity) => v[severity])
    .map((severity) => `${v[severity]} ${severity}`)
    .join(", ")

export const totalLines = (result: Result) =>
  KINDS.reduce(
    (sum, kind) =>
      sum + result.adjustments!.lines[kind].added + result.adjustments!.lines[kind].removed,
    0,
  )

export const PERFORMANCE: Metric[] = [
  {
    id: "cold",
    label: "Cold build",
    explain: "The production build without .cache and public, as on a fresh CI machine.",
    pick: (r) => (r.build.cold.ok ? r.build.cold.seconds : null),
    format: seconds,
    words: ["faster", "slower"],
    relative: true,
    rounds: true,
  },
  {
    id: "warm",
    label: "Warm build",
    explain: "The same build again with nothing changed, as on a machine that keeps its cache.",
    pick: (r) => (r.build.warm.ok ? r.build.warm.seconds : null),
    format: seconds,
    words: ["faster", "slower"],
    relative: true,
    rounds: true,
  },
  {
    id: "memory",
    label: "Peak memory",
    explain: "The most memory that all processes of the cold build held at one time (PSS).",
    pick: (r) => (r.build.cold.ok ? r.build.cold.peakMemoryMB : null),
    format: megabytes,
    words: ["less", "more"],
    relative: true,
    rounds: true,
  },
  {
    id: "develop",
    label: "develop start",
    explain:
      "From starting the development server, without a cache, until a browser shows the first page.",
    pick: (r) => (rendersFirstPage(r) ? r.develop.firstPageSeconds : null),
    format: seconds,
    words: ["faster", "slower"],
    relative: true,
  },
  {
    id: "hmr",
    label: "Hot update",
    explain: "From saving a source file until the open page shows the edit.",
    pick: (r) => r.develop.hmrMs,
    format: (n) => `${count(Math.round(n))} ms`,
    words: ["faster", "slower"],
    relative: true,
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

export const DEPENDENCIES: Metric[] = [
  {
    id: "packages",
    label: "Installed packages",
    explain:
      "The packages that the site's package.json names and all that these need, as they are installed. Each version of a package counts once.",
    pick: (r) => single(r.dependencies.installed),
    format: count,
    words: ["fewer", "more"],
    detail: (r) => `${r.dependencies.direct} named in package.json`,
  },
  {
    id: "vulnerabilities",
    label: "Known vulnerabilities",
    explain:
      "Advisories of the GitHub Advisory Database that name an installed version of these packages, as npm audit gets them. They grow with time, so compare counts of the same day.",
    pick: (r) => (r.vulnerabilities ? single(advisories(r.vulnerabilities)) : null),
    format: count,
    words: ["fewer", "more"],
    detail: (r) =>
      `${severities(r.vulnerabilities!) || "none"}, in ${count(r.vulnerabilities!.packages)} packages, on ${r.vulnerabilities!.date}`,
  },
]

export const LINES: Metric = {
  id: "lines",
  label: "Lines changed",
  explain:
    "Net lines that the goatly branch changes against the upstream commit, without lockfiles.",
  pick: (r) => (r.adjustments ? single(totalLines(r)) : null),
  format: count,
  words: ["fewer", "more"],
  detail: (r) =>
    KINDS.map(
      (kind) =>
        `${kind} +${r.adjustments!.lines[kind].added} −${r.adjustments!.lines[kind].removed}`,
    ).join(", "),
}

/** One site in one version of goatly, next to the Gatsby baseline of the same measurement. */
export interface Row {
  site: Site
  gatsby?: Result
  goatly?: Result
}

/** "2.2× faster", or "4% slower" for a small difference. */
export function ratio(
  metric: Metric,
  gatsby: number,
  goatly: number,
): { text: string; word: string; better: boolean } {
  if (!gatsby || !goatly)
    return {
      text: count(goatly),
      word: gatsby === goatly ? "as before" : `after ${count(gatsby)}`,
      better: goatly <= gatsby,
    }
  const better = goatly <= gatsby
  const factor = better ? gatsby / goatly : goatly / gatsby
  const text =
    factor < 1.095
      ? `${Math.round((factor - 1) * 100)}%`
      : `${factor.toFixed(factor < 10 ? 1 : 0)}×`
  return { text, word: metric.words[better ? 0 : 1], better }
}

export const geomean = (values: number[]) =>
  Math.exp(values.reduce((sum, v) => sum + Math.log(v), 0) / values.length)

/** Gatsby's number divided by goatly's, for every site that has both and none of them is zero. */
export const gains = (metric: Metric, rows: Row[]) =>
  rows.flatMap(({ gatsby, goatly }) => {
    const [before, after] = [gatsby && metric.pick(gatsby), goatly && metric.pick(goatly)]
    return before?.median && after?.median ? [before.median / after.median] : []
  })

/** The text of a tooltip: name, value and a detail, which the page's script shows. */
export function tip(name: string, metric: Metric, result: Result, stat: Stat): string {
  const detail = metric.detail
    ? metric.detail(result)
    : stat.runs.length > 1
      ? `${metric.format(stat.min)} to ${metric.format(stat.max)} in ${stat.runs.length} runs`
      : ""
  return `${name}|${metric.format(stat.median)}|${detail}`
}

export const chip = (state: "good" | "warn" | "bad" | "none", label: string) =>
  html`<span class="chip ${state}">${label}</span>`

/** Radio buttons that look like tabs. The page's CSS shows the panel of the one that is checked. */
export function choice(name: string, legend: string, options: { value: string; label: string }[]) {
  return html`<fieldset class="choice">
    <legend class="muted">${legend}</legend>
    ${options.map(
      ({ value, label }, i) =>
        html`<input
            type="radio"
            name="${name}"
            id="${name}-${value}"
            value="${value}"
            ${i === 0 ? raw("checked") : ""}
          /><label for="${name}-${value}">${label}</label>`,
    )}
  </fieldset>`
}
