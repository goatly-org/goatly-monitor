import assert from "node:assert/strict"
import { exec } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import { after, test } from "node:test"
import { promisify } from "node:util"
import zlib from "node:zlib"
import { snapshotDir, startProxy } from "../src/proxy.ts"

const SITE = "_proxy-test"
after(() => fs.rmSync(snapshotDir(SITE), { recursive: true, force: true }))

// what a site does at build time: a GET, a POST and a request that nothing answers
const client = `
const get = await fetch(process.env.ORIGIN + "/plugins?page=1").then((r) => r.text())
const post = await fetch(process.env.ORIGIN + "/graphql", { method: "POST", body: "{ plugins }" }).then((r) => r.text())
const missing = await fetch(process.env.CLOSED).then((r) => r.status)
console.log(JSON.stringify({ get, post, missing }))
`
async function build(env: Record<string, string>) {
  const { stdout } = await promisify(exec)(`node --input-type=module -e '${client}'`, {
    env: { ...process.env, ...env },
    timeout: 15000,
  })
  return JSON.parse(stdout)
}

const listen = (server: http.Server) =>
  new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`),
    )
  })

test("replays what it recorded, and nothing else", async (t) => {
  let requests = 0
  const upstream = http.createServer((request, response) => {
    requests++
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      response.writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "set-cookie": "a=b",
      })
      response.end(zlib.gzipSync(JSON.stringify({ url: request.url, body })))
    })
  })
  t.after(() => upstream.close())
  const ORIGIN = await listen(upstream)
  const unused = http.createServer()
  const CLOSED = await listen(unused)
  await new Promise((resolve) => unused.close(resolve))
  // the proxy's environment exempts local addresses: not here, where the upstream is local
  const local = { NO_PROXY: "", no_proxy: "", ORIGIN, CLOSED }
  const expected = {
    get: '{"url":"/plugins?page=1","body":""}',
    post: '{"url":"/graphql","body":"{ plugins }"}',
    missing: 504,
  }

  const recording = await startProxy(SITE, "record")
  try {
    assert.deepEqual(await build({ ...recording.env, ...local }), expected)
  } finally {
    await recording.close()
  }
  assert.deepEqual([...recording.blocked], [new URL(CLOSED).host])
  assert.equal(requests, 2)
  const index = JSON.parse(fs.readFileSync(`${snapshotDir(SITE)}/index.json`, "utf8"))
  assert.equal(Object.keys(index).length, 2)
  const entry = index[`GET ${ORIGIN}/plugins?page=1`]
  assert.deepEqual(entry.headers, { "content-type": "application/json" })
  assert.equal(
    zlib.brotliDecompressSync(fs.readFileSync(`${snapshotDir(SITE)}/${entry.body}`)).toString(),
    expected.get,
  )

  const replaying = await startProxy(SITE, "replay")
  try {
    assert.deepEqual(await build({ ...replaying.env, ...local }), expected)
  } finally {
    await replaying.close()
  }
  assert.equal(requests, 2)
})
