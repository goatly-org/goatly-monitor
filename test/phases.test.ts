import assert from "node:assert/strict"
import { test } from "node:test"
import { phaseSeconds } from "../src/phases.ts"
import type { Build } from "../src/types.ts"

const build = (steps: Record<string, number>) =>
  ({ steps: Object.entries(steps).map(([name, seconds]) => ({ name, seconds })) }) as Build

test("sorts the steps of Gatsby and of goatly into the same phases", () => {
  const gatsby = phaseSeconds(
    build({
      "load plugins": 1,
      "compile gatsby files": 2,
      "source and transform nodes": 10,
      // a step of a plugin runs inside "source and transform nodes"
      "fetch plugins info": 8,
      "building schema": 3,
      createPages: 4,
      "Building production JavaScript and CSS bundles": 40,
      "Building HTML renderer": 20,
      "run queries in workers": 30,
      "Writing page-data.json and slice-data.json files to public directory": 1,
      "Building static HTML for pages": 5,
      "Running gatsby-plugin-sharp.IMAGE_PROCESSING jobs": 60,
      onPostBuild: 2,
    }),
  )
  assert.deepEqual(gatsby, { setup: 3, data: 17, bundles: 60, pages: 36, jobs: 60, post: 2 })

  const goatly = phaseSeconds(
    build({
      "load gatsby config": 0.5,
      "source and transform nodes": 6,
      createPages: 2,
      "build JavaScript and HTML renderer (Vite + Rolldown)": 9,
      "run page queries and build static HTML": 12,
      "Waiting for jobs to finish": 20,
    }),
  )
  assert.deepEqual(goatly, { setup: 0.5, data: 8, bundles: 9, pages: 12, jobs: 20, post: 0 })
})
