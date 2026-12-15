import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { bump } from "../src/new-version.ts"
import {
  compareVersions,
  loadResults,
  loadSites,
  manifestErrors,
  workProblem,
} from "../src/sites.ts"

test("every manifest is valid", () => {
  const sites = loadSites()
  assert.ok(sites.length >= 7)
  assert.equal(new Set(sites.map((site) => site.repo)).size, sites.length)
})

test("every result belongs to its manifest", () => {
  for (const site of loadSites()) {
    for (const result of loadResults(site.id)) {
      assert.equal(result.site, site.id)
      assert.equal(
        result.base,
        site.base.commit,
        `${site.id} ${result.target} was measured on another base`,
      )
      if (result.target === "gatsby")
        assert.equal(result.output?.pages, site.pages, `${site.id}: "pages" in the manifest`)
    }
  }
})

test("names what is wrong with a manifest", () => {
  const errors = manifestErrors("x", {
    name: "X",
    base: { branch: "main", commit: "abc123" },
    develop: "gatsby develop",
    color: "red",
    volatile: ["("],
    clones: { "https://example.com/docs.git": { branch: "main", commit: "main" } },
  })
  assert.ok(errors.includes('x: "repo" must be a string'))
  assert.ok(
    errors.includes('x: "base.commit" must be a full commit hash, not a branch or a short hash'),
  )
  assert.ok(errors.some((error) => error.includes('clones["https://example.com/docs.git"].commit')))
  assert.ok(errors.includes('x: "develop" must contain {port}'))
  assert.ok(errors.includes('x: unknown key "color"'))
  assert.ok(errors.some((error) => error.includes("invalid regular expression")))
})

test("orders versions by number", () => {
  assert.deepEqual(["0.10.0", "0.4.0", "1.0.0", "0.4.1"].sort(compareVersions), [
    "0.4.0",
    "0.4.1",
    "0.10.0",
    "1.0.0",
  ])
})

test("updates goatly packages in package.json, and nothing else", () => {
  const before =
    '{"gatsby": "npm:goatly@0.4.0", "gatsby-plugin-mdx": "npm:@goatly/mdx@0.4.0", "@goatly/image": "0.4.0", "react": "0.4.0", "x": "npm:goatly@0.4.01"}'
  const after =
    '{"gatsby": "npm:goatly@0.5.0", "gatsby-plugin-mdx": "npm:@goatly/mdx@0.5.0", "@goatly/image": "0.5.0", "react": "0.4.0", "x": "npm:goatly@0.4.01"}'
  assert.equal(bump(before, "0.4.0", "0.5.0"), after)
})

test("refuses a work directory in which the sites would build wrongly", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-work-"))
  t.after(() => fs.rmSync(tmp, { recursive: true }))
  assert.ok(!workProblem(path.join(tmp, "sites"))?.includes(tmp))
  assert.match(workProblem(path.join(tmp, ".cache", "sites"))!, /below "\.cache"/)
  fs.mkdirSync(path.join(tmp, "node_modules"))
  assert.ok(
    workProblem(path.join(tmp, "sites"))!.includes(`from ${path.join(tmp, "node_modules")}`),
  )
})
