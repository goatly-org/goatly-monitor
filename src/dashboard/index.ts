// Builds the page: one self-contained HTML file from the manifests in sites/ and the results in
// data/. It starts with how goatly develops from version to version, and has one report for each
// version: every site next to the Gatsby baseline that was measured with it.
import fs from "node:fs"
import path from "node:path"
import { ROOT, compareVersions, loadResults, loadSites } from "../sites.ts"
import type { Result, Site } from "../types.ts"
import { renderHistory } from "./history.ts"
import { DEPENDENCIES, LINES, PERFORMANCE, choice, count, html, raw, slug } from "./html.ts"
import { renderReport, type Report } from "./report.ts"

const REPOSITORY = "https://github.com/goatly-org/goatly-monitor"
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8")

/** The page for these sites and their results (the Gatsby baseline and the goatly versions). */
export function renderDashboard(sites: Site[], resultsOf: (site: string) => Result[]): string {
  // one order everywhere: the largest site at the top
  const all = sites
    .toSorted((a, b) => b.pages - a.pages)
    .map((site) => {
      const results = resultsOf(site.id)
      return {
        site,
        gatsby: results.find((result) => result.target === "gatsby"),
        versions: results.filter((result) => result.target !== "gatsby"),
      }
    })
  const versions = [
    ...new Set(all.flatMap(({ versions }) => versions.map((result) => result.version))),
  ].sort(compareVersions)
  const reports: Report[] = versions.map((version) => ({
    version,
    rows: all
      .map(({ site, gatsby, versions }) => {
        const goatly = versions.find((result) => result.version === version)
        // the baseline that was measured with this version, and the newest one for a site without
        return { site, gatsby: goatly?.baseline ?? gatsby, goatly }
      })
      // the sites that run on this version first
      .sort((a, b) => Number(!a.goatly) - Number(!b.goatly)),
  }))
  // the CSS that shows the panel of a checked radio button, for the measures and the versions
  const panels = [...PERFORMANCE, LINES, ...DEPENDENCIES]
    .map(
      (metric) =>
        `.switch:has(> .choice input[value="${metric.id}"]:checked) > .panel[data-panel="${metric.id}"]`,
    )
    .concat(
      versions.map(
        (version) =>
          `#versions:has(> .choice input[value="${slug(version)}"]:checked) > #${slug(version)}`,
      ),
    )

  const page = html`<!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>goatly monitor</title>
        <meta
          name="description"
          content="What goatly needs, and what it gains, on real Gatsby sites: the changes to run it, output parity with Gatsby, and build and develop times for each goatly version."
        />
        <link
          rel="icon"
          href="data:image/svg+xml,${encodeURIComponent(read("assets/favicon.svg"))}"
        />
        <style>${raw(read("src/dashboard/style.css"))}
${raw(`${panels.join(",")}{display:block}`)}</style>
      </head>
      <body>
        <header class="top">
          <div class="wrap">
            <a class="brand" href="#top"
              >${raw(read("assets/goatly-icon.svg").replace(/ width="\d+" height="\d+"/, ""))}goatly
              <span>monitor</span></a
            >
            <nav>
              <a href="#history">Over time</a><a href="#versions">Versions</a
              ><a href="#method">Method</a><a href="${REPOSITORY}">GitHub</a>
            </nav>
          </div>
        </header>
        <main class="wrap" id="top">
          <h1>
            ${versions.length ? `goatly on ${count(sites.length)} real Gatsby sites` : "goatly on real Gatsby sites"}
          </h1>
          <p class="lead">
            Each site is an open-source Gatsby site at a pinned commit. For every goatly release, a
            branch holds only the changes that goatly needs. This page follows goatly from version
            to version: how large those changes are, whether goatly builds the same pages, and how
            its builds compare with Gatsby on the same machine.
          </p>

          ${renderHistory(
            all.map(({ site }) => site),
            reports,
          )}

          <section id="versions">
            <h2>Version by version</h2>
            ${
              reports.length
                ? html`<p class="intro">
                      The full report of each version of goatly, next to the Gatsby baseline that
                      was measured with it.
                    </p>
                    ${choice(
                      "version",
                      "goatly",
                      versions.toReversed().map((version) => ({
                        value: slug(version),
                        label: version,
                      })),
                    )}
                    ${reports.toReversed().map(renderReport)}`
                : html`<p class="intro">No version of goatly is measured yet.</p>
                    <ul>
                      ${all.map(
                        ({ site }) =>
                          html`<li>
                            <a href="${site.url}">${site.name}</a>, ${count(site.pages)}
                            pages${site.pending ? `: ${site.pending}` : ""}
                          </li>`,
                      )}
                    </ul>`
            }
          </section>

          <footer id="method">
            <p>
              <b>Method.</b>
              A cold build starts without .cache and public; a warm build repeats it with nothing
              changed. Builds of Gatsby and goatly alternate on one machine, and remote data is
              replayed from a recorded snapshot, so both see the same input. Memory is the peak
              proportional set size of the whole process tree. Two versions of goatly are not always
              measured on the same machine, so their times compare through Gatsby, which is measured
              again with each version. Packages are the installed versions that a site's
              package.json needs, and vulnerabilities are the advisories that npm audit reports for
              them on the day of the measurement. Manifests, raw results and the tools are in
              <a href="${REPOSITORY}">goatly-org/goatly-monitor</a>.
            </p>
          </footer>
        </main>
        <div id="tip" role="status"></div>
        <script>
          ${raw(read("src/dashboard/client.js"))}
        </script>
      </body>
    </html> `
  return String(page)
}

/** Writes dist/index.html from sites/ and data/, and returns its path. */
export function buildDashboard(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, "index.html")
  fs.writeFileSync(file, renderDashboard(loadSites(), loadResults))
  return file
}
