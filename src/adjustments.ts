// What a goatly branch changes against its base, and whether it keeps the rules that make the
// numbers comparable between versions (README.md, "Branch rules").
import { git } from "./git.ts"
import { KINDS, type Adjustments, type Kind } from "./types.ts"

export const isLockfile = (file: string) =>
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/.test(
    file,
  )

export function commitKind(subject: string): Kind | undefined {
  return /^(dep|config|source): \S/.exec(subject)?.[1] as Kind | undefined
}

/** `git diff --numstat` output as path, added and removed lines; a binary file has none. */
function numstat(output: string): { file: string; added: number; removed: number }[] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [added, removed, file] = line.split("\t")
      return { file: file!, added: Number(added) || 0, removed: Number(removed) || 0 }
    })
}

/** The values that a package.json gives to goatly packages: `npm:goatly@0.4.0`, `0.4.0`, … */
export function goatlySpecs(packageJson: string): string[] {
  const specs: string[] = []
  for (const [, name, value] of packageJson.matchAll(/"([^"]+)":\s*"([^"]*)"/g)) {
    if (/^(@goatly\/|goatly$)/.test(name!) || /(^|[:/@])goatly\b/.test(value!)) specs.push(value!)
  }
  return specs
}

/**
 * The versions of the goatly packages that a lockfile installs. npm names them as
 * `goatly/-/goatly-0.4.0.tgz`, Yarn as `goatly@npm:0.4.0`, and pnpm as `goatly@0.4.0`.
 */
export function lockedVersions(lockfile: string): string[] {
  const found = lockfile.matchAll(
    /(?<![\w-])(?:goatly|@goatly\/[\w-]+)(?:\/-\/[\w-]+-|@npm:|@)(\d+\.\d+\.\d+(?:-[\w.]+)?)/g,
  )
  return [...new Set([...found].map((match) => match[1]!.replace(/\.tgz$/, "")))]
}

/**
 * The adjustments of the branch `tip` against `base`, and the rules that it breaks.
 *
 * Lines are net lines: a workaround that a later commit removes again counts for nothing. Every
 * changed file has the kind of the commits that change it, so the three kinds add up to the diff.
 */
export function inspect(
  repo: string,
  base: string,
  tip: string,
  version: string,
): { adjustments: Adjustments; problems: string[] } {
  const problems: string[] = []
  try {
    git(repo, "merge-base", "--is-ancestor", base, tip)
  } catch {
    problems.push(`the branch does not start from the base commit ${base.slice(0, 12)}`)
  }

  const kinds = new Map<string, Set<Kind>>()
  const commits: Adjustments["commits"] = []
  const log = git(repo, "log", "--reverse", "--format=%H%x09%P%x09%s", `${base}..${tip}`)
  for (const line of log.split("\n").filter(Boolean)) {
    const [sha, parents, subject] = line.split("\t") as [string, string, string]
    const short = sha.slice(0, 7)
    if (parents.includes(" ")) problems.push(`${short} is a merge commit: keep the branch linear`)
    const kind = commitKind(subject)
    if (!kind) {
      problems.push(`${short} "${subject}" must start with dep:, config: or source:`)
      continue
    }
    const commit = { sha, kind, subject: subject.slice(kind.length + 2), added: 0, removed: 0 }
    for (const change of numstat(
      git(repo, "show", "--numstat", "--no-renames", "--format=", sha),
    )) {
      if (isLockfile(change.file)) {
        if (kind !== "dep") problems.push(`${short} changes ${change.file} in a ${kind}: commit`)
        continue
      }
      commit.added += change.added
      commit.removed += change.removed
      kinds.set(change.file, (kinds.get(change.file) ?? new Set()).add(kind))
    }
    commits.push(commit)
  }

  const lines = Object.fromEntries(
    KINDS.map((k) => [k, { added: 0, removed: 0 }]),
  ) as Adjustments["lines"]
  const files = Object.fromEntries(KINDS.map((k) => [k, 0])) as Adjustments["files"]
  for (const change of numstat(git(repo, "diff", "--numstat", "--no-renames", base, tip))) {
    const [kind, ...others] = kinds.get(change.file) ?? []
    if (!kind) continue // a lockfile, or a file of a commit without a kind
    if (others.length) {
      problems.push(
        `${change.file} is changed by ${[kind, ...others].join(": and ")}: commits: use one kind`,
      )
    }
    lines[kind].added += change.added
    lines[kind].removed += change.removed
    files[kind]++
  }

  const tree = git(repo, "ls-tree", "-r", "--name-only", tip).split("\n")
  const specs = tree
    .filter((file) => /(^|\/)package\.json$/.test(file))
    .flatMap((file) => goatlySpecs(git(repo, "show", `${tip}:${file}`)))
  if (specs.length === 0) problems.push("no package.json installs goatly")
  const published = new RegExp(
    `^(npm:(goatly|@goatly/[\\w-]+)@)?${version.replaceAll(".", "\\.")}$`,
  )
  for (const spec of new Set(specs)) {
    if (!published.test(spec)) problems.push(`"${spec}" is not the published version ${version}`)
  }
  // a relock can leave the previous version in place: then two versions of goatly are installed
  for (const file of tree.filter(isLockfile)) {
    const others = lockedVersions(git(repo, "show", `${tip}:${file}`)).filter((v) => v !== version)
    if (others.length) problems.push(`${file} installs goatly ${others.join(" and ")} too`)
  }
  return { adjustments: { commits, lines, files }, problems }
}
