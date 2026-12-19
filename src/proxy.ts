// A record/replay HTTP(S) proxy: the Gatsby baseline and every goatly branch of a site build
// with the same remote data, and without the network. A snapshot is snapshots/<site>/index.json
// (request → status, headers, body file) plus one Brotli-compressed file per body.
//
// The site's tools reach it through HTTPS_PROXY (Node: NODE_USE_ENV_PROXY). It ends the TLS
// connection itself, with certificates of its own authority (<work>/ca), which the tools trust
// through NODE_EXTRA_CA_CERTS and SSL_CERT_FILE.
//
// Two kinds of requests are not answered from the snapshot as they are:
// - A request that contains today's date matches the recording of another day ("<today>").
// - A repository that the build clones is too large for a snapshot. git gets it from a local
//   copy at a pinned commit (the manifest's "clones").
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import { Duplex } from "node:stream"
import path from "node:path"
import tls from "node:tls"
import zlib from "node:zlib"
import { ROOT, WORK } from "./sites.ts"

interface Entry {
  status: number
  headers: Record<string, string | string[]>
  /** the body's file name; none for an empty body */
  body?: string
}

export interface Proxy {
  /** the environment that sends a command's requests through the proxy */
  env: Record<string, string>
  /** hosts that were asked for and are not in the snapshot */
  blocked: Set<string>
  /** stops the proxy and, when recording, writes the snapshot, unless it is to be discarded */
  close: (discard?: boolean) => Promise<void>
}

export const snapshotDir = (site: string) => path.join(ROOT, "snapshots", site)

const openssl = (args: string[], input?: string) =>
  execFileSync("openssl", args, { input, stdio: ["pipe", "pipe", "ignore"] })

/** The monitor's certificate authority, created on first use. */
function authority(): { dir: string; cert: string } {
  const dir = path.join(WORK, "ca")
  const cert = path.join(dir, "ca.pem")
  if (!fs.existsSync(cert)) {
    fs.mkdirSync(dir, { recursive: true })
    openssl(["genrsa", "-out", path.join(dir, "ca.key"), "2048"])
    openssl(["genrsa", "-out", path.join(dir, "host.key"), "2048"])
    // prettier-ignore
    openssl(["req", "-x509", "-new", "-key", path.join(dir, "ca.key"), "-out", cert, "-days", "3650",
      "-subj", "/CN=goatly-monitor", "-addext", "basicConstraints=critical,CA:TRUE",
      "-addext", "keyUsage=critical,keyCertSign"])
  }
  return { dir, cert }
}

const contexts = new Map<string, tls.SecureContext>()
function contextFor(host: string): tls.SecureContext {
  let context = contexts.get(host)
  if (!context) {
    const { dir, cert } = authority()
    const key = path.join(dir, "host.key")
    const extensions = path.join(dir, `${host}.ext`)
    fs.writeFileSync(extensions, `subjectAltName=DNS:${host}\n`)
    const request = openssl(["req", "-new", "-key", key, "-subj", `/CN=${host}`]).toString()
    // prettier-ignore
    const signed = openssl(["x509", "-req", "-CA", cert, "-CAkey", path.join(dir, "ca.key"),
      "-set_serial", `0x${createHash("sha256").update(host).digest("hex").slice(0, 16)}`,
      "-days", "825", "-extfile", extensions], request)
    fs.rmSync(extensions)
    context = tls.createSecureContext({ key: fs.readFileSync(key), cert: signed })
    contexts.set(host, context)
  }
  return context
}

const HOP_BY_HOP = /^(connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade)$/
/** the response headers that a snapshot keeps: what clients act on, nothing that changes per request */
const KEPT =
  /^(content-(type|encoding|disposition|language|range)|location|link|etag|last-modified|cache-control|x-(total|page|per-page|next|prev)[\w-]*)$/
const DECODERS: Record<string, (body: Buffer) => Buffer> = {
  gzip: zlib.gunzipSync,
  deflate: zlib.inflateSync,
  br: zlib.brotliDecompressSync,
}

function readBody(stream: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on("data", (chunk: Buffer) => chunks.push(chunk))
    stream.on("end", () => resolve(Buffer.concat(chunks)))
    stream.on("error", reject)
  })
}

/** The stream as it was before `first` was read from it. */
function withFirstBytes(socket: Duplex, first: Buffer): Duplex {
  const whole = new Duplex({
    read: () => void socket.resume(),
    write: (chunk, encoding, done) => void socket.write(chunk, encoding, done),
    final: (done) => void socket.end(done),
    destroy: (error, done) => {
      socket.destroy()
      done(error)
    },
  })
  whole.push(first)
  socket.on("data", (chunk) => whole.push(chunk) || socket.pause())
  socket.on("end", () => whole.push(null)).on("close", () => whole.destroy())
  return whole
}

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex")

/** The request as the snapshot names it: a build asks for "up to today" on any day. */
function requestKey(method: string, url: URL, body: Buffer): string {
  const now = new Date()
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
  const today = new Set([now.toISOString().slice(0, 10), local.toISOString().slice(0, 10)])
  let href = url.href
  for (const date of today) href = href.replaceAll(date, "<today>")
  return `${method} ${href}${body.length ? ` ${sha(body).slice(0, 16)}` : ""}`
}

/** Answers git's requests for a repository from the local copy in `repo` (git http-backend). */
function serveGit(
  repo: string,
  route: string,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): void {
  const [pathname, query = ""] = route.split("?")
  const backend = spawn("git", ["http-backend"], {
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: path.dirname(repo),
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: `/${path.basename(repo)}${pathname}`,
      QUERY_STRING: query,
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers["content-type"] ?? "",
      HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
      GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
    },
    stdio: ["pipe", "pipe", "ignore"],
  })
  request.pipe(backend.stdin)
  // the answer is CGI: header lines, an empty line, then the body, which can be a whole pack
  let head = Buffer.alloc(0)
  const readHead = (chunk: Buffer) => {
    head = Buffer.concat([head, chunk])
    const end = head.indexOf("\r\n\r\n")
    if (end < 0) return
    backend.stdout.off("data", readHead)
    const headers = Object.fromEntries(
      head
        .subarray(0, end)
        .toString()
        .split("\r\n")
        .map((line) => line.split(/:\s*(.*)/s).slice(0, 2)),
    )
    const { Status: status = "200", ...rest } = headers
    response.writeHead(Number.parseInt(status), rest)
    response.write(head.subarray(end + 4))
    backend.stdout.pipe(response)
  }
  backend.stdout.on("data", readHead)
  backend.on("error", () => response.destroy())
  backend.on("close", () => response.headersSent || response.writeHead(502).end())
}

/**
 * Starts the proxy for a site. `clones` are the repositories that git gets from a local copy:
 * the directory of each, by URL.
 */
export async function startProxy(
  site: string,
  mode: "record" | "replay",
  clones: Record<string, string> = {},
): Promise<Proxy> {
  const dir = snapshotDir(site)
  const indexFile = path.join(dir, "index.json")
  const index: Record<string, Entry> =
    mode === "replay" && fs.existsSync(indexFile)
      ? JSON.parse(fs.readFileSync(indexFile, "utf8"))
      : {}
  const blocked = new Set<string>()
  // the monitor's own way out, which may be through a proxy of the machine
  const agents = {
    "http:": new http.Agent({ proxyEnv: process.env }),
    "https:": new https.Agent({ proxyEnv: process.env }),
  }
  const targets = new WeakMap<Duplex, string>()

  async function fetchUpstream(
    method: string,
    url: URL,
    headers: http.IncomingHttpHeaders,
    body: Buffer,
  ) {
    const forwarded = Object.fromEntries(
      Object.entries(headers).filter(
        ([name]) => !HOP_BY_HOP.test(name) && name !== "accept-encoding",
      ),
    )
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).request(url, {
        method,
        headers: { ...forwarded, host: url.host, "accept-encoding": "gzip, br" },
        agent: agents[url.protocol as "https:"],
      })
      request.on("response", resolve).on("error", reject).end(body)
    })
    const responseHeaders: Entry["headers"] = {}
    for (const [name, value] of Object.entries(response.headers)) {
      if (value !== undefined && KEPT.test(name)) responseHeaders[name] = value
    }
    let content = await readBody(response)
    const decode = DECODERS[String(responseHeaders["content-encoding"])]
    if (decode) {
      content = decode(content)
      delete responseHeaders["content-encoding"]
    }
    const entry: Entry = { status: response.statusCode ?? 502, headers: responseHeaders }
    if (content.length) {
      entry.body = `${sha(content).slice(0, 32)}.br`
      fs.mkdirSync(dir, { recursive: true })
      const options = { params: { [zlib.constants.BROTLI_PARAM_SIZE_HINT]: content.length } }
      fs.writeFileSync(path.join(dir, entry.body), zlib.brotliCompressSync(content, options))
    }
    return entry
  }

  async function handle(request: http.IncomingMessage, response: http.ServerResponse) {
    // inside a tunnel the request has only a path; a plain proxy request has the whole URL
    const url = new URL((targets.get(request.socket) ?? "") + request.url)
    const clone = Object.keys(clones).find((remote) => url.href.startsWith(`${remote}/`))
    if (clone) return serveGit(clones[clone]!, url.href.slice(clone.length), request, response)
    const body = await readBody(request)
    const key = requestKey(request.method!, url, body)
    let entry = index[key]
    if (!entry && mode === "record") {
      try {
        entry = index[key] = await fetchUpstream(request.method!, url, request.headers, body)
      } catch (error) {
        console.error(`record: ${key}: ${(error as Error).message}`)
      }
    }
    if (!entry) {
      blocked.add(url.host)
      response.writeHead(504, { "content-type": "text/plain" }).end(`not in the snapshot: ${key}\n`)
      return
    }
    const content = entry.body
      ? zlib.brotliDecompressSync(fs.readFileSync(path.join(dir, entry.body)))
      : Buffer.alloc(0)
    response.writeHead(entry.status, { ...entry.headers, "content-length": content.length })
    response.end(request.method === "HEAD" ? undefined : content)
  }

  const onRequest = (request: http.IncomingMessage, response: http.ServerResponse) => {
    handle(request, response).catch((error: Error) => {
      response.writeHead(502, { "content-type": "text/plain" }).end(`${error.message}\n`)
    })
  }
  // requests that arrive inside a CONNECT tunnel: HTTPS, or plain HTTP from clients that tunnel it
  const inner = http.createServer(onRequest)
  const server = http.createServer(onRequest)
  // a client may use a connection again after a long step of the build: do not close it first
  inner.keepAliveTimeout = server.keepAliveTimeout = 30 * 60_000
  const tunnels = new Set<Duplex>()
  server.on("connect", (request, socket: Duplex) => {
    const [host] = request.url!.split(":")
    tunnels.add(socket)
    // a client that hangs up is not the proxy's failure
    socket.on("error", () => socket.destroy()).on("close", () => tunnels.delete(socket))
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
    socket.once("data", (first: Buffer) => {
      const encrypted = first[0] === 0x16 // a TLS handshake
      const plain = withFirstBytes(socket, first)
      const stream = encrypted
        ? new tls.TLSSocket(plain as never, { isServer: true, secureContext: contextFor(host!) })
        : plain
      stream.on("error", () => stream.destroy())
      targets.set(stream, `${encrypted ? "https" : "http"}://${request.url}`)
      inner.emit("connection", stream)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const { cert } = authority()

  return {
    blocked,
    // prettier-ignore
    env: {
      HTTP_PROXY: address, HTTPS_PROXY: address, http_proxy: address, https_proxy: address,
      NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1",
      GLOBAL_AGENT_HTTP_PROXY: address, GLOBAL_AGENT_HTTPS_PROXY: address,
      GLOBAL_AGENT_NO_PROXY: "localhost,127.0.0.1,::1",
      npm_config_proxy: address, npm_config_https_proxy: address, YARN_HTTPS_PROXY: address,
      NODE_USE_ENV_PROXY: "1", NODE_EXTRA_CA_CERTS: cert, SSL_CERT_FILE: cert,
      CURL_CA_BUNDLE: cert, GIT_SSL_CAINFO: cert, REQUESTS_CA_BUNDLE: cert,
    },
    close: async (discard = false) => {
      server.closeAllConnections()
      for (const tunnel of tunnels) tunnel.destroy()
      await new Promise((resolve) => server.close(resolve))
      if (mode !== "record" || discard) return
      // a new recording replaces the snapshot: drop the bodies that it no longer uses
      const sorted = Object.fromEntries(Object.entries(index).sort(([a], [b]) => (a < b ? -1 : 1)))
      const used = new Set(Object.values(sorted).map((entry) => entry.body))
      fs.mkdirSync(dir, { recursive: true })
      for (const file of fs.readdirSync(dir)) {
        if (file.endsWith(".br") && !used.has(file)) fs.rmSync(path.join(dir, file))
      }
      fs.writeFileSync(indexFile, JSON.stringify(sorted, null, 2) + "\n")
    },
  }
}
