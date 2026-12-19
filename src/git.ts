// The proof repositories: one clone per site in <work>/<site>/repo, one worktree per target.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { WORK, compareVersions } from "./sites.ts"
import type { Site } from "./types.ts"

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 }).trimEnd()
}

export const siteWork = (site: Site) => path.join(WORK, site.id)

/** Clones the site's repository, or fetches its branches, and returns the clone. */
export function fetchRepo(site: Site): string {
  const repo = path.join(siteWork(site), "repo")
  if (!fs.existsSync(repo)) {
    fs.mkdirSync(path.dirname(repo), { recursive: true })
    git(WORK, "clone", "--no-checkout", `https://github.com/${site.repo}.git`, repo)
  }
  git(repo, "fetch", "--prune", "--no-tags", "origin", "+refs/heads/*:refs/remotes/origin/*")
  return repo
}

/** The versions x.y.z that have a goatly-x.y.z branch, oldest first. */
export function goatlyVersions(repo: string): string[] {
  return git(repo, "for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/goatly-*")
    .split("\n")
    .map((ref) => ref.replace("origin/goatly-", ""))
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version))
    .sort(compareVersions)
}

/**
 * The base commit for "gatsby". For "goatly-x.y.z", the local branch if `new-version` started
 * one, with the commits that are not pushed yet, or else the pushed branch.
 */
export function targetRef(site: Site, repo: string, target: string): string {
  if (target === "gatsby") return site.base.commit
  return (
    git(repo, "for-each-ref", "--format=%(refname)", `refs/heads/${target}`) || `origin/${target}`
  )
}

/**
 * A checkout of the target at <work>/<site>/<target>: the base commit for "gatsby", the pushed
 * branch for "goatly-x.y.z", or that branch as `new-version` left it, with work in progress.
 */
export function checkout(
  site: Site,
  repo: string,
  target: string,
): { dir: string; commit: string } {
  const dir = path.join(siteWork(site), target)
  const head = () => git(dir, "rev-parse", "HEAD")
  if (fs.existsSync(dir) && git(dir, "branch", "--show-current") === target)
    return { dir, commit: head() }
  const commit = git(repo, "rev-parse", `${targetRef(site, repo, target)}^{commit}`)
  if (!fs.existsSync(dir)) git(repo, "worktree", "add", "--detach", dir, commit)
  else if (head() !== commit) git(dir, "checkout", "--detach", commit)
  return { dir, commit }
}

/**
 * Local copies of the repositories that the site's build clones, by URL: bare repositories with
 * `branch` at the pinned commit. The proxy answers git from them (see serveGit in proxy.ts).
 */
export function mirrors(site: Site): Record<string, string> {
  const copies: Record<string, string> = {}
  for (const [url, { branch, commit }] of Object.entries(site.clones ?? {})) {
    const dir = (copies[url] = path.join(siteWork(site), "clones", `${commit}.git`))
    if (fs.existsSync(dir)) continue
    const part = `${dir}.part`
    fs.rmSync(part, { recursive: true, force: true })
    fs.mkdirSync(part, { recursive: true })
    git(part, "init", "--bare", "--quiet")
    git(part, "fetch", "--quiet", "--depth", "1", url, commit)
    git(part, "update-ref", `refs/heads/${branch}`, "FETCH_HEAD")
    git(part, "symbolic-ref", "HEAD", `refs/heads/${branch}`)
    fs.renameSync(part, dir)
  }
  return copies
}
