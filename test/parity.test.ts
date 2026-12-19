import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { compare, compareStored, fingerprint, pageText, samplePages } from "../src/parity.ts"

function site(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-"))
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), content)
  }
  return dir
}

const page = (body: string) =>
  `<!DOCTYPE html><html><head><title>T</title><style>p{}</style></head><body><div id="___gatsby">${body}</div><script>window.x=1</script></body></html>`
const sitemap = (...urls: string[]) =>
  `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`

test("page text ignores markup, scripts, entities and volatile text", () => {
  assert.equal(
    pageText(
      page("<h1>Tom &amp; Jerry&#x27;s</h1>\n<p>caf&#233; <!-- note --> built 5 minutes ago</p>"),
      [/\d+ minutes ago/g],
    ),
    "T Tom & Jerry's café built",
  )
  assert.equal(pageText('<p data-a="1">a</p><noscript><img></noscript><p>b</p>'), "a b")
  assert.equal(pageText("<p>wo\0\0rd</p>"), "word")
})

test("the sample is stable and holds the home page and the 404 page", () => {
  const pages = Array.from({ length: 200 }, (_, i) => `p${i}/index.html`).concat(
    "index.html",
    "404.html",
  )
  const sample = samplePages(pages)
  assert.equal(sample.length, 40)
  assert.ok(sample.includes("index.html") && sample.includes("404.html"))
  assert.deepEqual(samplePages(pages.toReversed()), sample)
})

test("equal sites, whatever the markup", () => {
  const gatsby = fingerprint(
    site({
      "index.html": page("<h1>Home</h1>"),
      "a/index.html": page("<p>A</p>"),
      "page-data/index/page-data.json": "{}",
      "page-data/a/page-data.json": "{}",
      "page-data/app-data.json": "{}",
      "app.js": "x".repeat(2 ** 20),
      "sitemap-index.xml":
        "<sitemapindex><sitemap><loc>https://x/sitemap-0.xml</loc></sitemap></sitemapindex>",
      "sitemap-0.xml": sitemap("https://x/", "https://x/a/"),
    }),
  )
  const goatly = fingerprint(
    site({
      "index.html": page('<h1 class="b">Home</h1>'),
      "a/index.html": page("<p>A</p>"),
      "page-data/index/page-data.json": "{}",
      "page-data/a/page-data.json": "{}",
      "sitemap-0.xml": sitemap("https://x/a/", "https://x/"),
    }),
    [],
    Object.keys(gatsby.output.sample),
  )
  assert.equal(gatsby.output.pages, 2)
  assert.equal(gatsby.output.htmlFiles, 2)
  assert.equal(gatsby.output.jsMB, 1)
  assert.deepEqual(gatsby.output.sitemap, goatly.output.sitemap)
  assert.equal(gatsby.output.sitemap?.urls, 2)
  const parity = compare(gatsby, goatly)
  assert.deepEqual(parity.pages, { gatsby: 2, goatly: 2 })
  assert.deepEqual(parity.sitemap, { equal: true, missing: 0, extra: 0, examples: [] })
  assert.deepEqual(parity.html, { sampled: 2, equal: 2, different: [] })
  assert.deepEqual(compareStored(gatsby.output, goatly), parity)
})

test("reports a missing page, another text and another sitemap", () => {
  const gatsby = fingerprint(
    site({
      "index.html": page("<h1>Home</h1><p>The same start of the text, then Gatsby's end</p>"),
      "a/index.html": page("<p>A</p>"),
      "sitemap.xml": sitemap("https://x/", "https://x/a/"),
    }),
  )
  const goatly = fingerprint(
    site({
      "index.html": page("<h1>Home</h1><p>The same start of the text, then another end</p>"),
      "sitemap.xml": sitemap("https://x/", "https://x/b/"),
    }),
    [],
    Object.keys(gatsby.output.sample),
  )
  const parity = compare(gatsby, goatly)
  assert.deepEqual(parity.sitemap, {
    equal: false,
    missing: 1,
    extra: 1,
    examples: ["- https://x/a/", "+ https://x/b/"],
  })
  assert.equal(parity.html.equal, 0)
  assert.deepEqual(
    parity.html.different.map((d) => d.path),
    ["a/index.html", "index.html"],
  )
  assert.equal(parity.html.different[0]!.goatly, "(no such page)")
  assert.match(parity.html.different[1]!.gatsby, /then Gatsby's end$/)
  assert.match(parity.html.different[1]!.goatly, /then another end$/)
  assert.equal(compareStored(gatsby.output, goatly).html.equal, 0)
})
