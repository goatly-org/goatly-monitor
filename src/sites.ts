// Loads the manifests in sites/ and the results in data/, and checks their shape.
import fs from "node:fs"
import path from "node:path"
import type { Result, Site } from "./types.ts"

export const ROOT = path.resolve(import.meta.dirname, "..")
/**
 * Clones, checkouts, logs and certificates. It is next to the repository and not inside it,
 * because a site resolves a package that it does not find in its own node_modules from every
 * directory above it, and so would find the packages of the monitor.
 */
export const WORK = path.resolve(process.env.GOATLY_MONITOR_WORK ?? `${ROOT}-work`)

/** Why the sites cannot build in `dir`, if they cannot. */
export function workProblem(dir = WORK): string | undefined {
  const fix = "set GOATLY_MONITOR_WORK to another directory"
  // gatsby-source-filesystem ignores every file below a directory whose name starts with a dot
  const hidden = dir.split(path.sep).find((part) => part.startsWith("."))
  if (hidden) return `the sites cannot build below "${hidden}" (${dir}): ${fix}`
  for (let above = dir; ; above = path.dirname(above)) {
    const leak = path.join(above, "node_modules")
    if (fs.existsSync(leak))
      return `the sites in ${dir} would resolve packages from ${leak}: ${fix}`
    if (above === path.dirname(above)) return undefined
  }
}

type Shape = "string" | "number" | "string[]" | "object"
const REQUIRED: Record<string, Shape> = {
  name: "string",
  url: "string",
  repo: "string",
  upstream: "string",
  base: "object",
  node: "number",
  dir: "string",
  setup: "string[]",
  relock: "string",
  build: "string",
  develop: "string",
  routes: "string[]",
  pages: "number",
}
const OPTIONAL: Record<string, Shape> = {
  env: "object",
  caches: "string[]",
  clones: "object",
  remote: "string",
  volatile: "string[]",
  hmr: "object",
  pending: "string",
  notes: "string[]",
}

function is(value: unknown, shape: Shape): boolean {
  if (shape === "string[]") return Array.isArray(value) && value.every((v) => typeof v === "string")
  if (shape === "object")
    return typeof value === "object" && value !== null && !Array.isArray(value)
  return typeof value === shape
}

/** The mistakes in a manifest, one per line; empty when it is valid. */
export function manifestErrors(id: string, raw: Record<string, unknown>): string[] {
  const errors: string[] = []
  for (const [key, shape] of Object.entries(REQUIRED)) {
    if (!is(raw[key], shape)) errors.push(`${id}: "${key}" must be a ${shape}`)
  }
  for (const [key, value] of Object.entries(raw)) {
    const shape = OPTIONAL[key] ?? REQUIRED[key]
    if (!shape) errors.push(`${id}: unknown key "${key}"`)
    else if (key in OPTIONAL && !is(value, shape)) errors.push(`${id}: "${key}" must be a ${shape}`)
  }
  // the commits that pin what is measured: the base, and the repositories that the build clones
  type Pin = { branch?: unknown; commit?: unknown } | undefined
  const clones = is(raw.clones, "object") ? (raw.clones as Record<string, Pin>) : {}
  const pins = { base: raw.base as Pin, ...clones }
  for (const [key, pin] of Object.entries(pins)) {
    const name = key === "base" ? "base" : `clones["${key}"]`
    if (pin && !/^[0-9a-f]{40}$/.test(String(pin.commit))) {
      errors.push(
        `${id}: "${name}.commit" must be a full commit hash, not a branch or a short hash`,
      )
    }
    if (pin && typeof pin.branch !== "string")
      errors.push(`${id}: "${name}.branch" must be a string`)
  }
  if (typeof raw.develop === "string" && !raw.develop.includes("{port}")) {
    errors.push(`${id}: "develop" must contain {port}`)
  }
  for (const source of (raw.volatile as string[] | undefined) ?? []) {
    try {
      RegExp(source)
    } catch {
      errors.push(`${id}: "volatile" has an invalid regular expression: ${source}`)
    }
  }
  return errors
}

export function loadSites(only: string[] = []): Site[] {
  const dir = path.join(ROOT, "sites")
  const ids = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -5))
    .sort()
  const unknown = only.filter((id) => !ids.includes(id))
  if (unknown.length)
    throw new Error(`no manifest for ${unknown.join(", ")} (have: ${ids.join(", ")})`)
  const errors: string[] = []
  const sites = ids
    .filter((id) => only.length === 0 || only.includes(id))
    .map((id) => {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8"))
      errors.push(...manifestErrors(id, raw))
      return { id, ...raw } as Site
    })
  if (errors.length) throw new Error(`invalid manifests:\n  ${errors.join("\n  ")}`)
  return sites
}

export const resultFile = (site: string, target: string) =>
  path.join(ROOT, "data", site, `${target}.json`)

export function loadResult(site: string, target: string): Result | undefined {
  const file = resultFile(site, target)
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Result) : undefined
}

/** Every result of a site, the Gatsby baseline first, then the goatly versions in order. */
export function loadResults(site: string): Result[] {
  const dir = path.join(ROOT, "data", site)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as Result)
    .sort((a, b) => compareTargets(a.target, b.target))
}

export function writeResult(result: Result): string {
  const file = resultFile(result.site, result.target)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // lists of numbers on one line
  const json = JSON.stringify(result, null, 2).replace(
    /\[\n\s+([\d.,\s]+?)\n\s+\]/g,
    (_, numbers: string) => `[${numbers.split(/,\s+/).join(", ")}]`,
  )
  fs.writeFileSync(file, json + "\n")
  return file
}

/** "0.10.0" after "0.9.1" */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split(/[.-]/).map(Number))
  for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) - (y![i] ?? 0)
  return a.localeCompare(b)
}

function compareTargets(a: string, b: string): number {
  if (a === "gatsby" || b === "gatsby") return a === b ? 0 : a === "gatsby" ? -1 : 1
  return compareVersions(a.slice(7), b.slice(7))
}

/** The directory of the `node` binary with this major version. */
export function nodeBin(major: number): string {
  if (Number(process.versions.node.split(".")[0]) === major) return path.dirname(process.execPath)
  const candidates = [process.env[`NODE${major}_HOME`], `/opt/node${major}`]
  const nvm = path.join(process.env.NVM_DIR ?? "/opt/nvm", "versions/node")
  if (fs.existsSync(nvm)) {
    const versions = fs.readdirSync(nvm).filter((v) => v.startsWith(`v${major}.`))
    versions.sort((a, b) => compareVersions(b.slice(1), a.slice(1)))
    if (versions[0]) candidates.push(path.join(nvm, versions[0]))
  }
  for (const home of candidates) {
    if (home && fs.existsSync(path.join(home, "bin/node"))) return path.join(home, "bin")
  }
  throw new Error(
    `Node.js ${major} not found. Run the monitor with it, or set NODE${major}_HOME to its directory.`,
  )
}
