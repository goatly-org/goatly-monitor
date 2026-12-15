import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { parseSteps, run, start, stat } from "../src/measure.ts"

const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "monitor-")), "run.log")
const options = { cwd: os.tmpdir(), env: process.env, log }

test("median, range and runs", () => {
  assert.deepEqual(stat([3, 1, 2]), { median: 2, min: 1, max: 3, runs: [3, 1, 2] })
  assert.equal(stat([1, 2, 3, 10]).median, 2.5)
})

test("reads the steps of Gatsby's and goatly's output, longest first", () => {
  const output = [
    "success load plugins - 0.812s",
    "info something else",
    "success run page queries - 60.932s - 21022/21022 345.01/s",
    "success Building static HTML for pages - 9.300s - 21022/21022 2260/s",
    "success run page queries - 1.068s - 3/3",
    "        ├─ █--- persist data for the query workers - 0.400s (0%)",
  ].join("\n")
  assert.deepEqual(parseSteps(output), [
    { name: "run page queries", seconds: 62 },
    { name: "Building static HTML for pages", seconds: 9.3 },
    { name: "load plugins", seconds: 0.812 },
  ])
})

test("measures a command and the processes it starts", async () => {
  const script = `const a = Buffer.alloc(64 << 20, 1); console.log("success allocate - 0.250s"); setTimeout(() => process.exit(a.length ? 3 : 0), 1600)`
  const result = await run(`node -e '${script}' & wait $!`, options)
  assert.equal(result.exit, 3)
  assert.ok(result.seconds >= 0.6 && result.seconds < 10)
  assert.deepEqual(result.steps, [{ name: "allocate", seconds: 0.25 }])
  if (result.peakMemoryMB !== null)
    assert.ok(result.peakMemoryMB >= 64, `peak ${result.peakMemoryMB} MB`)
  assert.match(fs.readFileSync(log, "utf8"), /success allocate/)
})

test("stops a command that keeps running, with its children", async () => {
  const running = start(
    `node -e 'console.log("ready"); setInterval(() => {}, 1000)' & wait`,
    options,
  )
  while (!running.output().includes("ready"))
    await new Promise((resolve) => setTimeout(resolve, 50))
  const result = await running.stop()
  assert.notEqual(result.exit, 0)
})
