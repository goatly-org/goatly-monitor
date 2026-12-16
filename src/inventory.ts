// What a site depends on: the packages that its package.json names and all that those need, as
// they are installed, and the known vulnerabilities of these packages. The same count for every
// package manager, because it reads node_modules as Node.js does.
import fs from "node:fs"
import path from "node:path"
import type { Vulnerabilities } from "./types.ts"

const manifest = (dir: string) =>
  JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>

/** Where Node.js finds the package `name` from `dir`: in node_modules there or above. */
function find(name: string, dir: string): string | undefined {
  for (let at = dir; ; at = path.dirname(at)) {
    const candidate = path.join(at, "node_modules", name)
    if (path.basename(at) !== "node_modules" && fs.existsSync(path.join(candidate, "package.json")))
      return fs.realpathSync(candidate)
    if (at === path.dirname(at)) return undefined
  }
}

/**
 * The packages that the package in `dir` depends on. `direct` counts the names in its
 * package.json. `packages` has `name@version` of every installed package that these need,
 * themselves included. Packages of the same repository (workspaces) are followed and not listed.
 */
export function dependencies(dir: string): { direct: number; packages: string[] } {
  const root = fs.realpathSync(dir)
  const seen = new Set([root])
  const packages = new Set<string>()
  let direct = 0
  for (let queue = [root], at; (at = queue.pop());) {
    const { name, version, ...fields } = manifest(at)
    if (at.includes(`${path.sep}node_modules${path.sep}`)) packages.add(`${name}@${version}`)
    const kinds = ["dependencies", "optionalDependencies", "peerDependencies"]
    if (at === root) kinds.push("devDependencies")
    const names = new Set(kinds.flatMap((kind) => Object.keys(fields[kind] ?? {})))
    if (at === root) direct = names.size
    for (const dependency of names) {
      // an optional or a peer dependency can be absent
      const found = find(dependency, at)
      if (found && !seen.has(found)) {
        seen.add(found)
        queue.push(found)
      }
    }
  }
  return { direct, packages: [...packages].sort() }
}

type Version = { numbers: number[]; pre: (string | number)[] }

function parse(version: string): Version | undefined {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(version)
  if (!match) return undefined
  return {
    numbers: [1, 2, 3].map((part) => Number(match[part] ?? 0)),
    pre: match[4]?.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part)) ?? [],
  }
}

/** The order of two versions by the rules of semantic versioning. */
function order(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++)
    if (a.numbers[i] !== b.numbers[i]) return a.numbers[i]! - b.numbers[i]!
  // a release comes after its prereleases
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const [x, y] = [a.pre[i], b.pre[i]]
    if (x === y) continue
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1
    if (typeof x === "number" && typeof y === "number") return x - y
    if (typeof x !== typeof y) return typeof x === "number" ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

/**
 * Is the version in the range? Takes the ranges of the advisory database: comparators with
 * `<`, `<=`, `>`, `>=` or `=`, sets of them (">=4.0.0 <4.17.21"), and alternatives with `||`.
 */
export function inRange(version: string, range: string): boolean {
  const parsed = parse(version.trim())
  if (!parsed) return false
  return range.split("||").some((alternative) =>
    alternative
      .replace(/([<>=])\s+/g, "$1")
      .trim()
      .split(/\s+/)
      .every((comparator) => {
        if (comparator === "" || comparator === "*") return true
        const [, operator, bound] = /^(<=|>=|<|>|=)?(.+)$/.exec(comparator)!
        const limit = parse(bound!)
        if (!limit) return false
        const difference = order(parsed, limit)
        if (operator === "<") return difference < 0
        if (operator === "<=") return difference <= 0
        if (operator === ">") return difference > 0
        if (operator === ">=") return difference >= 0
        return difference === 0
      }),
  )
}

const ADVISORIES = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk"
const SEVERITIES = ["critical", "high", "moderate", "low"] as const
interface Advisory {
  url: string
  severity: string
  vulnerable_versions: string
}

/** The advisories that name one of the versions, by package: one request for 500 packages. */
async function advisories(versions: Record<string, string[]>): Promise<Record<string, Advisory[]>> {
  const names = Object.keys(versions)
  const found: Record<string, Advisory[]> = {}
  for (let from = 0; from < names.length; from += 500) {
    const part = Object.fromEntries(names.slice(from, from + 500).map((n) => [n, versions[n]]))
    const response = await fetch(ADVISORIES, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(part),
    })
    if (!response.ok) throw new Error(`the advisory database answered ${response.status}`)
    Object.assign(found, await response.json())
  }
  return found
}

/**
 * Counts the known vulnerabilities of the packages (`name@version`): the advisories of the
 * GitHub Advisory Database that name an installed version, as `npm audit` gets them from the
 * registry. An advisory counts once, however many versions of its package are installed.
 */
export async function audit(
  packages: string[],
  ask: typeof advisories = advisories,
): Promise<Vulnerabilities> {
  const versions: Record<string, string[]> = {}
  for (const entry of packages) {
    const at = entry.lastIndexOf("@")
    ;(versions[entry.slice(0, at)] ??= []).push(entry.slice(at + 1))
  }
  const counted = new Map<string, string>()
  const affected = new Set<string>()
  for (const [name, list] of Object.entries(await ask(versions))) {
    for (const advisory of list) {
      const hit = (versions[name] ?? []).filter((v) => inRange(v, advisory.vulnerable_versions))
      if (!hit.length) continue
      counted.set(advisory.url, advisory.severity)
      for (const version of hit) affected.add(`${name}@${version}`)
    }
  }
  const count = (severity: string) => [...counted.values()].filter((s) => s === severity).length
  return {
    date: new Date().toISOString().slice(0, 10),
    critical: count("critical"),
    high: count("high"),
    moderate: count("moderate"),
    // "info" and what else the database may say
    low: counted.size - SEVERITIES.slice(0, 3).reduce((sum, s) => sum + count(s), 0),
    packages: affected.size,
  }
}
