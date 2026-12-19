// The phases of a build. Gatsby and goatly report their steps under different names
// ("Building production JavaScript and CSS bundles", "build JavaScript and HTML renderer"), so
// each step is sorted into one of six phases that both tools have, and the builds compare phase
// by phase. A step of a plugin runs inside one of these steps and is not counted again.
import type { Build } from "./types.ts"

export interface Phase {
  id: string
  label: string
  explain: string
  /** the names of the steps of this phase */
  steps: RegExp
}

export const PHASES: Phase[] = [
  {
    id: "setup",
    label: "Setup",
    explain: "Load the configuration and the plugins, and open the cache.",
    steps:
      /^(open and validate gatsby-configs|load gatsby config|load plugins|compile gatsby files|onPreInit|initialize cache|copy gatsby files|onPreBootstrap|Compiling Gatsby Functions|delete .+ from previous builds|Clean up stale nodes)$/,
  },
  {
    id: "data",
    label: "Data",
    explain: "Source and transform the nodes, build the schema, and create the pages.",
    steps:
      /^(source and transform nodes|building schema|createSchemaCustomization|createPages|createPagesStatefully|onPreExtractQueries|onPostBootstrap|Checking for changed pages|Cleaning up stale page-data|Execute page configs)$/,
  },
  {
    id: "bundles",
    label: "Bundles",
    explain: "Bundle JavaScript and CSS for the browser, and the renderer for the HTML.",
    steps:
      /^(Building production JavaScript and CSS bundles|Building HTML renderer|Caching Webpack compilations|build JavaScript and HTML renderer .+)$/,
  },
  {
    id: "pages",
    label: "Queries and HTML",
    explain: "Extract and run the queries, and write the page data and the static HTML.",
    steps:
      /^(extract queries from components|write out (requires|redirect data)|run static queries|run page queries|run queries in workers|run page queries and build static HTML|Writing page-data\.json .+|stitching slices|Building static HTML for pages|build static HTML for pages|Merge worker state|Rewriting compilation hashes|Generating GraphQL and TypeScript types)$/,
  },
  {
    id: "jobs",
    label: "Image jobs",
    explain:
      "Process images and other jobs of the plugins. They run next to the other phases: Gatsby reports the whole time, goatly the time that the build waits for them at the end.",
    steps: /^(Running .+ jobs|Waiting for jobs to finish)$/,
  },
  {
    id: "post",
    label: "After the build",
    explain: "onPostBuild of the plugins: sitemap, redirects, service worker.",
    steps: /^onPostBuild$/,
  },
]

export const phaseOf = (step: string) => PHASES.find((phase) => phase.steps.test(step))

/**
 * Seconds of each phase of a build. Phases can run at the same time (goatly bundles while it runs
 * the queries), so their sum can be more than the time of the build.
 */
export function phaseSeconds(build: Build): Record<string, number> {
  const seconds = Object.fromEntries(PHASES.map((phase) => [phase.id, 0]))
  for (const step of build.steps) {
    const phase = phaseOf(step.name)
    if (phase) seconds[phase.id]! += step.seconds
  }
  return seconds
}
