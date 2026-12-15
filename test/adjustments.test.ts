import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { commitKind, goatlySpecs, inspect, isLockfile } from "../src/adjustments.ts"

/** A repository with a base commit, and one commit per entry: subject → files (null deletes). */
function repository(commits: [string, Record<string, string | null>][]): {
  repo: string
  base: string
} {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-"))
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: repo, encoding: "utf8" },
    ).trim()
  git("init", "-q", "-b", "main")
  const commit = (subject: string, files: Record<string, string | null>) => {
    for (const [file, content] of Object.entries(files)) {
      if (content === null) fs.rmSync(path.join(repo, file))
      else fs.writeFileSync(path.join(repo, file), content)
    }
    git("add", "-A")
    git("commit", "-q", "-m", subject)
    return git("rev-parse", "HEAD")
  }
  const base = commit("upstream", {
    "package.json": '{\n  "dependencies": {\n    "gatsby": "5.16.1"\n  }\n}\n',
    "package-lock.json": "{}\n",
    "gatsby-config.js": "module.exports = {}\n",
    "index.md": "one\ntwo\n",
  })
  for (const [subject, files] of commits) commit(subject, files)
  return { repo, base }
}

const goatly = (version: string) =>
  `{\n  "dependencies": {\n    "gatsby": "npm:goatly@${version}"\n  }\n}\n`

test("commit kinds and lockfiles", () => {
  assert.equal(commitKind("dep: install goatly"), "dep")
  assert.equal(commitKind("source: fix a page"), "source")
  assert.equal(commitKind("fix: a page"), undefined)
  assert.equal(commitKind("config:no space"), undefined)
  assert.ok(isLockfile("pnpm-lock.yaml") && isLockfile("packages/docs/package-lock.json"))
  assert.ok(!isLockfile("package.json"))
})

test("net lines by kind, without lockfiles", () => {
  const { repo, base } = repository([
    [
      "dep: install goatly 0.4.0 as gatsby",
      { "package.json": goatly("0.4.0"), "package-lock.json": '{"a":1}\n{"b":2}\n' },
    ],
    ["config: add a Vite setting", { "gatsby-config.js": "module.exports = {\n  vite: {},\n}\n" }],
    ["source: fix the page", { "index.md": "one\n2\n" }],
  ])
  const { adjustments, problems } = inspect(repo, base, "HEAD", "0.4.0")
  assert.deepEqual(problems, [])
  assert.deepEqual(adjustments.lines, {
    dep: { added: 1, removed: 1 },
    config: { added: 3, removed: 1 },
    source: { added: 1, removed: 1 },
  })
  assert.deepEqual(adjustments.files, { dep: 1, config: 1, source: 1 })
  assert.deepEqual(
    adjustments.commits.map((c) => [c.kind, c.subject, c.added, c.removed]),
    [
      ["dep", "install goatly 0.4.0 as gatsby", 1, 1],
      ["config", "add a Vite setting", 3, 1],
      ["source", "fix the page", 1, 1],
    ],
  )
})

test("a workaround that a later commit removes counts for nothing", () => {
  const { repo, base } = repository([
    ["dep: install goatly 0.5.0 as gatsby", { "package.json": goatly("0.5.0") }],
    ["config: add a workaround", { "gatsby-config.js": "module.exports = { vite: {} }\n" }],
    ["config: remove the workaround", { "gatsby-config.js": "module.exports = {}\n" }],
  ])
  const { adjustments, problems } = inspect(repo, base, "HEAD", "0.5.0")
  assert.deepEqual(problems, [])
  assert.deepEqual(adjustments.lines.config, { added: 0, removed: 0 })
  assert.equal(adjustments.commits.length, 3)
})

test("reports the rules that a branch breaks", () => {
  const { repo, base } = repository([
    ["install goatly", { "package.json": goatly("0.4.0") }],
    ["config: relock", { "package-lock.json": "{ }\n", "index.md": "1\ntwo\n" }],
    ["source: fix the page", { "index.md": "1\n2\n" }],
  ])
  const { problems } = inspect(repo, base, "HEAD", "0.4.1")
  assert.equal(problems.length, 4)
  assert.match(problems[0]!, /"install goatly" must start with dep:, config: or source:/)
  assert.match(problems[1]!, /changes package-lock\.json in a config: commit/)
  assert.match(problems[2]!, /index\.md is changed by config: and source: commits/)
  assert.match(problems[3]!, /"npm:goatly@0\.4\.0" is not the published version 0\.4\.1/)
})

test("a branch must start from the base commit", () => {
  const { repo, base } = repository([["dep: install goatly", { "package.json": goatly("0.4.0") }]])
  const other = execFileSync("git", ["commit-tree", "-m", "unrelated", `${base}^{tree}`], {
    cwd: repo,
    encoding: "utf8",
  }).trim()
  assert.match(
    inspect(repo, other, "HEAD", "0.4.0").problems[0]!,
    /does not start from the base commit/,
  )
})

test("finds goatly in package.json", () => {
  const specs = goatlySpecs(
    '{"gatsby": "npm:goatly@0.4.0", "gatsby-plugin-mdx": "npm:@goatly/mdx@0.4.0", "@goatly/image": "^0.4.0", "x": "file:../goatly.tgz", "react": "19.0.0"}',
  )
  assert.deepEqual(specs, [
    "npm:goatly@0.4.0",
    "npm:@goatly/mdx@0.4.0",
    "^0.4.0",
    "file:../goatly.tgz",
  ])
})
