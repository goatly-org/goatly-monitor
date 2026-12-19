// The two file formats of the monitor: a site's manifest (sites/<id>.json) and a measurement
// (data/<site>/<target>.json). docs: README.md, "Manifests" and "Results".

/** What a commit of a goatly branch changes: dependencies, build configuration or site sources. */
export type Kind = "dep" | "config" | "source"
export const KINDS: Kind[] = ["dep", "config", "source"]

export interface Site {
  /** the manifest's file name */
  id: string
  name: string
  /** the public site that the repository builds */
  url: string
  /** the proof repository that holds the goatly-x.y.z branches, as owner/name */
  repo: string
  /** the repository it was forked from, as owner/name */
  upstream: string
  /** the upstream commit that the Gatsby baseline and every goatly branch start from */
  base: { branch: string; commit: string }
  /** major version of Node.js */
  node: number
  /** the Gatsby site's directory in the repository */
  dir: string
  /** shell commands that install and prepare the site, run in the repository root; not measured */
  setup: string[]
  /** shell command that rewrites the lockfile after a change of package.json, in the root */
  relock: string
  /** the production build, run in `dir` */
  build: string
  /** the development server, run in `dir`; `{port}` is the port to listen on */
  develop: string
  env?: Record<string, string>
  /** caches outside .cache and public that a cold build deletes, relative to `dir` */
  caches?: string[]
  /** pages that `develop` must serve without errors */
  routes: string[]
  /** pages of the Gatsby baseline */
  pages: number
  /**
   * Repositories that the build clones, by URL (gatsby-source-git). The monitor serves each one
   * from a local copy with `branch` at the pinned commit, so every build gets the same files.
   */
  clones?: Record<string, { branch: string; commit: string }>
  /** what the build fetches from the network, if anything: replayed from snapshots/<id> */
  remote?: string
  /** regular expressions for page text that differs between any two builds ("5 minutes ago") */
  volatile?: string[]
  /**
   * An edit that the open page must show: a marker is put after `find` in `file` (relative to
   * `dir`), at a place where the page at `route` renders it as text.
   */
  hmr?: { file: string; find: string; route: string }
  /** why the site has no goatly branch yet */
  pending?: string
  notes?: string[]
}

/** median, range and every run of one number */
export interface Stat {
  median: number
  min: number
  max: number
  runs: number[]
}

export interface Build {
  ok: boolean
  seconds: Stat
  /** peak proportional set size of the process tree; null where /proc is missing */
  peakMemoryMB: Stat | null
  /** the steps that the tool reported in the median run, longest first */
  steps: { name: string; seconds: number }[]
}

export interface Develop {
  ok: boolean
  /** from the start of the command, without a cache, until a browser has rendered the first route */
  firstPageSeconds: Stat | null
  routes: { path: string; status: number; seconds: number; errors: string[] }[]
  /** from saving a source file until the open page shows the edit */
  hmrMs: Stat | null
  /** why it failed, in one line */
  error?: string
}

export interface Output {
  pages: number
  htmlFiles: number
  sizeMB: number
  jsMB: number
  /** number of URLs in the sitemap and a hash of the sorted list */
  sitemap: { urls: number; hash: string } | null
  /** hash of the visible text of the sampled pages, by path */
  sample: Record<string, string>
}

export interface Parity {
  pages: { gatsby: number; goatly: number }
  /** URLs that only Gatsby's sitemap has, and that only goatly's has; null without a sitemap */
  sitemap: { equal: boolean; missing: number; extra: number; examples: string[] } | null
  html: {
    sampled: number
    equal: number
    different: { path: string; gatsby: string; goatly: string }[]
  }
}

export interface Adjustments {
  commits: { sha: string; kind: Kind; subject: string; added: number; removed: number }[]
  /** net lines against the base, without lockfiles */
  lines: Record<Kind, { added: number; removed: number }>
  files: Record<Kind, number>
}

/**
 * Known vulnerabilities of a site's dependencies on `date`: the advisories of the GitHub
 * Advisory Database that name an installed version, by severity.
 */
export interface Vulnerabilities {
  date: string
  critical: number
  high: number
  moderate: number
  low: number
  /** installed packages that an advisory names */
  packages: number
}

export interface Machine {
  cpu: string
  cores: number
  memoryGB: number
  os: string
  node: string
}

export interface Result {
  schema: 1
  site: string
  /** "gatsby" or "goatly-x.y.z" */
  target: string
  /** the version of gatsby or goatly that the site installed */
  version: string
  commit: string
  base: string
  date: string
  machine: Machine
  /** how the network was kept out: a network namespace, or only the replay proxy */
  offline: "netns" | "proxy"
  /** hosts that the site asked for and the snapshot does not hold */
  blocked: string[]
  installMB: number
  /** packages that the site's package.json names, and all that are installed for them */
  dependencies: { direct: number; installed: number }
  /** null where the advisory database was not asked */
  vulnerabilities: Vulnerabilities | null
  build: { cold: Build; warm: Build }
  develop: Develop
  output: Output | null
  /** goatly targets only */
  parity?: Parity
  adjustments?: Adjustments
  /**
   * The Gatsby result that this one is compared with: measured next to it on the same machine,
   * or the stored one with --reuse-baseline. Ratios to it compare versions of goatly that were
   * measured on different machines.
   */
  baseline?: Result
}
