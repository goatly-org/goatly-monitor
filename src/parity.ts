// Does goatly build the same site? Compares a build's output (the `public` directory) with the
// Gatsby baseline's: the number of pages, the sitemap, and the visible text of a sample of pages.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { Output, Parity } from "./types.ts"

const SAMPLE = 40
const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16)

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
}

/**
 * What a reader sees of a page: its text without markup, scripts, styles and volatile parts.
 * NUL characters go too, because a browser drops them from the text.
 */
export function pageText(html: string, volatile: RegExp[] = []): string {
  let text = html
    .replaceAll("\0", "")
    .replace(/<(script|style|noscript|template)\b[^>]*>.*?<\/\1\s*>/gis, " ")
    .replace(/<!--.*?-->/gs, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (entity, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? entity
      const code =
        name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity
    })
  for (const pattern of volatile) text = text.replace(pattern, " ")
  return text.replace(/\s+/g, " ").trim()
}

/** The same pages for every build: the home page, the 404 page and those with the lowest hash. */
export function samplePages(pages: string[], count = SAMPLE): string[] {
  const fixed = ["index.html", "404.html"].filter((page) => pages.includes(page))
  const rest = pages
    .filter((page) => !fixed.includes(page))
    .map((page) => [hash(page), page] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(0, count - fixed.length)
    .map(([, page]) => page)
  return [...fixed, ...rest].sort()
}

export interface Fingerprint {
  output: Output
  /** the sampled pages' text and the sitemap's URLs, for a comparison that shows the difference */
  texts: Record<string, string>
  urls: string[]
}

/**
 * Measures a build's output. `sample` is the baseline's choice of pages; without it the build
 * chooses (the baseline itself).
 */
export function fingerprint(dir: string, volatile: RegExp[] = [], sample?: string[]): Fingerprint {
  const files = fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
    )
  let bytes = 0
  let js = 0
  for (const file of files) {
    const { size } = fs.statSync(path.join(dir, file))
    bytes += size
    if (file.endsWith(".js")) js += size
  }
  const html = files.filter((file) => file.endsWith(".html"))
  const pageData = files.filter((file) => /^page-data\/.*\/?page-data\.json$/.test(file))

  const urls = new Set<string>()
  for (const file of files.filter((file) => /(^|\/)sitemap[^/]*\.xml$/.test(file))) {
    const xml = fs.readFileSync(path.join(dir, file), "utf8")
    if (xml.includes("<sitemapindex")) continue
    for (const [, url] of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) urls.add(url!)
  }
  const sorted = [...urls].sort()

  const texts: Record<string, string> = {}
  for (const page of sample ?? samplePages(html)) {
    const file = path.join(dir, page)
    texts[page] = fs.existsSync(file) ? pageText(fs.readFileSync(file, "utf8"), volatile) : ""
  }
  const megabytes = (size: number) => Number((size / 2 ** 20).toFixed(1))
  return {
    output: {
      pages: pageData.length,
      htmlFiles: html.length,
      sizeMB: megabytes(bytes),
      jsMB: megabytes(js),
      sitemap: sorted.length ? { urls: sorted.length, hash: hash(sorted.join("\n")) } : null,
      sample: Object.fromEntries(Object.entries(texts).map(([page, text]) => [page, hash(text)])),
    },
    texts,
    urls: sorted,
  }
}

/** The text around the first difference of two page texts. */
function firstDifference(a: string, b: string): [string, string] {
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  const from = Math.max(0, start - 40)
  const cut = (text: string) => (from ? "…" : "") + text.slice(from, start + 80)
  return [cut(a), cut(b)]
}

export function compare(gatsby: Fingerprint, goatly: Fingerprint): Parity {
  const theirs = new Set(goatly.urls)
  const ours = new Set(gatsby.urls)
  const missing = gatsby.urls.filter((url) => !theirs.has(url))
  const extra = goatly.urls.filter((url) => !ours.has(url))
  const different: Parity["html"]["different"] = []
  for (const [page, text] of Object.entries(gatsby.texts)) {
    const other = goatly.texts[page] ?? ""
    if (other === text) continue
    const [before, after] = firstDifference(text, other)
    different.push({ path: page, gatsby: before, goatly: other ? after : "(no such page)" })
  }
  const sampled = Object.keys(gatsby.texts).length
  return {
    pages: { gatsby: gatsby.output.pages, goatly: goatly.output.pages },
    sitemap: gatsby.output.sitemap && {
      equal: missing.length + extra.length === 0,
      missing: missing.length,
      extra: extra.length,
      examples: [
        ...missing.slice(0, 5).map((url) => `- ${url}`),
        ...extra.slice(0, 5).map((url) => `+ ${url}`),
      ],
    },
    html: { sampled, equal: sampled - different.length, different },
  }
}

/** Parity with a baseline that was measured earlier: only its hashes are known. */
export function compareStored(stored: Output, goatly: Fingerprint): Parity {
  const different = Object.entries(stored.sample)
    .filter(([page, hash]) => goatly.output.sample[page] !== hash)
    .map(([page]) => ({ path: page, gatsby: "", goatly: "" }))
  const sampled = Object.keys(stored.sample).length
  return {
    pages: { gatsby: stored.pages, goatly: goatly.output.pages },
    sitemap: stored.sitemap && {
      equal: stored.sitemap.hash === goatly.output.sitemap?.hash,
      missing: 0,
      extra: 0,
      examples: [],
    },
    html: { sampled, equal: sampled - different.length, different },
  }
}
