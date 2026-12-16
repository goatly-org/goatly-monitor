// Starts the branch of a new goatly version: goatly-x.y.z from the previous goatly branch, with
// the goatly packages updated in one `dep:` commit. The fixes that the new version needs, and the
// removal of workarounds that it makes unnecessary, are left to its author.
import fs from "node:fs"
import path from "node:path"
import { isLockfile, lockedVersions } from "./adjustments.ts"
import { siteEnv } from "./bench.ts"
import { fetchRepo, git, goatlyVersions, siteWork } from "./git.ts"
import { run } from "./measure.ts"
import { compareVersions } from "./sites.ts"
import type { Site } from "./types.ts"

/** `npm:goatly@0.4.0`, `npm:@goatly/mdx@0.4.0` and `"goatly": "0.4.0"` with the new version. */
export function bump(packageJson: string, previous: string, version: string): string {
  const old = previous.replaceAll(".", "\\.")
  return packageJson
    .replace(new RegExp(`(npm:(?:goatly|@goatly/[\\w-]+)@)${old}(?=")`, "g"), `$1${version}`)
    .replace(new RegExp(`("(?:goatly|@goatly/[\\w-]+)":\\s*")${old}(?=")`, "g"), `$1${version}`)
}

export async function newVersion(site: Site, version: string): Promise<string> {
  const repo = fetchRepo(site)
  const branch = `goatly-${version}`
  const versions = goatlyVersions(repo)
  if (versions.includes(version)) throw new Error(`${site.repo} already has ${branch}`)
  const previous = versions.findLast((v) => compareVersions(v, version) < 0)
  if (!previous) throw new Error(`${site.repo} has no goatly branch before ${version}`)

  const dir = path.join(siteWork(site), branch)
  git(repo, "worktree", "add", "-b", branch, dir, `origin/goatly-${previous}`)
  try {
    const manifests = git(dir, "grep", "-l", "goatly", "--", "package.json", "*/package.json")
    for (const file of manifests.split("\n")) {
      const text = fs.readFileSync(path.join(dir, file), "utf8")
      fs.writeFileSync(path.join(dir, file), bump(text, previous, version))
    }
    const log = path.join(siteWork(site), `${branch}.log`)
    // npm writes some lockfiles in full only on a second run: repeat until nothing changes
    for (let attempt = 0, before = ""; attempt < 3; attempt++) {
      const { exit } = await run(site.relock, { cwd: dir, env: siteEnv(site), log })
      if (exit !== 0) throw new Error(`"${site.relock}" failed, see ${log}`)
      const after = git(dir, "diff")
      if (after === before) break
      before = after
    }
    git(dir, "commit", "--all", "--no-verify", "--message", `dep: update goatly to ${version}`)
    // npm can keep the previous version next to the new one when a package.json has overrides
    const stale = git(dir, "ls-files")
      .split("\n")
      .filter(isLockfile)
      .filter((file) =>
        lockedVersions(fs.readFileSync(path.join(dir, file), "utf8")).some((v) => v !== version),
      )
    if (stale.length)
      console.warn(
        `${site.id}: ${stale.join(", ")} still installs goatly ${previous}. Move its goatly packages to ${version} by hand and amend the commit.`,
      )
  } catch (error) {
    // leave nothing behind, so that the command can run again
    git(repo, "worktree", "remove", "--force", dir)
    git(repo, "branch", "--delete", "--force", branch)
    throw error
  }
  return dir
}
