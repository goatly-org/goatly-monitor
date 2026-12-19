import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { audit, dependencies, inRange } from "../src/inventory.ts"

test("lists the installed packages that a site depends on", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-"))
  const add = (dir: string, manifest: object) => {
    fs.mkdirSync(path.join(repo, dir), { recursive: true })
    fs.writeFileSync(path.join(repo, dir, "package.json"), JSON.stringify(manifest))
  }
  add("site", {
    name: "site",
    dependencies: { a: "^1.0.0", "@scope/b": "^1.0.0", gatsby: "npm:goatly@0.5.0" },
    devDependencies: { c: "workspace:*" },
    optionalDependencies: { "not-installed": "^1.0.0" },
  })
  add("site/node_modules/a", { name: "a", version: "1.0.0", dependencies: { d: "^1.0.0" } })
  // a nested version wins over the one above it
  add("site/node_modules/a/node_modules/d", { name: "d", version: "1.0.0" })
  add("site/node_modules/d", { name: "d", version: "2.0.0" })
  add("site/node_modules/@scope/b", {
    name: "@scope/b",
    version: "1.2.3",
    dependencies: { d: "^2.0.0" },
    devDependencies: { "only-for-b": "^1.0.0" },
  })
  add("site/node_modules/only-for-b", { name: "only-for-b", version: "1.0.0" })
  // an alias is listed under the name of the package that is installed
  add("site/node_modules/gatsby", { name: "goatly", version: "0.5.0" })
  // a package of the repository: followed to what it needs, and not listed
  add("packages/c", { name: "c", version: "0.0.0", dependencies: { e: "^3.0.0" } })
  fs.symlinkSync(path.join(repo, "packages/c"), path.join(repo, "site/node_modules/c"))
  add("node_modules/e", { name: "e", version: "3.0.0" })

  assert.deepEqual(dependencies(path.join(repo, "site")), {
    direct: 5,
    packages: ["@scope/b@1.2.3", "a@1.0.0", "d@1.0.0", "d@2.0.0", "e@3.0.0", "goatly@0.5.0"],
  })
})

test("matches versions against the ranges of advisories", () => {
  const cases: [string, string, boolean][] = [
    ["4.17.20", "<4.17.21", true],
    ["4.17.21", "<4.17.21", false],
    ["4.17.23", ">=4.0.0 <=4.17.23", true],
    ["3.9.0", ">=4.0.0 <=4.17.23", false],
    ["1.2.5", "<0.2.4 || >=1.0.0 <1.2.6", true],
    ["0.9.0", "<0.2.4 || >=1.0.0 <1.2.6", false],
    ["2.0.0", "= 2.0.0", true],
    ["2.0.0", "*", true],
    // a prerelease comes before its release, and its numbers compare as numbers
    ["1.0.0-beta.2", "<1.0.0", true],
    ["1.0.0", "<1.0.0-rc.1", false],
    ["1.0.0-rc.1", ">=1.0.0-beta.11", true],
    ["1.0.0-beta.2", ">=1.0.0-beta.11", false],
    ["not a version", "<1.0.0", false],
  ]
  for (const [version, range, expected] of cases)
    assert.equal(inRange(version, range), expected, `${version} in ${range}`)
})

test("counts each advisory once, by severity", async () => {
  const asked: Record<string, string[]>[] = []
  const vulnerabilities = await audit(
    ["a@1.0.0", "a@2.0.0", "@scope/b@1.0.0"],
    async (versions) => {
      asked.push(versions)
      return {
        a: [
          // one advisory with two ranges
          { url: "advisory/1", severity: "high", vulnerable_versions: "<1.5.0" },
          { url: "advisory/1", severity: "high", vulnerable_versions: ">=2.0.0 <2.0.1" },
          // names no installed version
          { url: "advisory/2", severity: "low", vulnerable_versions: "<0.5.0" },
        ],
        "@scope/b": [{ url: "advisory/3", severity: "critical", vulnerable_versions: "*" }],
      }
    },
  )
  assert.deepEqual(asked, [{ a: ["1.0.0", "2.0.0"], "@scope/b": ["1.0.0"] }])
  assert.deepEqual(
    { ...vulnerabilities, date: "" },
    { date: "", critical: 1, high: 1, moderate: 0, low: 0, packages: 3 },
  )
})
