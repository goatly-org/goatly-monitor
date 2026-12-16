<p align="center">
  <img src="assets/goatly-icon.svg" alt="" width="72" />
</p>

# goatly-monitor

What [goatly](https://github.com/goatly-org/goatly) needs, and what it gains, on real Gatsby sites.

Seven open source Gatsby sites are pinned at one commit each. For every goatly version, a
`goatly-x.y.z` branch of each site holds only the changes that goatly needs to run it. The monitor
measures that branch next to the Gatsby baseline, on the same machine and without the network, and
records four things:

- **Adjustments**: the lines a site has to change, split into dependencies, configuration, and
  sources.
- **Compatibility**: whether the production build and the development server work, and whether the
  output is the same as Gatsby's (pages, sitemap, page text).
- **Performance**: cold and warm build time, the time of each phase of the build, peak memory, time
  to the first page and to a hot update in develop, install size, and JavaScript output.
- **Dependencies**: the packages that the site installs, and the known vulnerabilities in them.

**[Open the dashboard](https://goatly-org.github.io/goatly-monitor/)**. It starts with how goatly
develops from version to version, and has one report for each version.

## Sites

| Site                                               | Proof repository                                                                           | Pages  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------ |
| [freeCodeCamp](https://www.freecodecamp.org/learn) | [proof_freeCodeCamp](https://github.com/goatly-org/proof_freeCodeCamp)                     | 19,500 |
| [Jenkins plugin site](https://plugins.jenkins.io)  | [proof_jenkins-plugin-site](https://github.com/goatly-org/proof_jenkins-plugin-site)       | 10,900 |
| [PostHog](https://posthog.com)                     | [proof_posthog.com](https://github.com/goatly-org/proof_posthog.com)                       | 3,900  |
| [eBPF](https://ebpf.io)                            | [proof_ebpf.io-website](https://github.com/goatly-org/proof_ebpf.io-website)               | 2,300  |
| [TypeScript](https://www.typescriptlang.org)       | [proof_TypeScript-Website](https://github.com/goatly-org/proof_TypeScript-Website)         | 400    |
| [Helsinki Design System](https://hds.hel.fi)       | [proof_helsinki-design-system](https://github.com/goatly-org/proof_helsinki-design-system) | 300    |
| [CMS Design System](https://design.cms.gov)        | [proof_cmsgov-design-system](https://github.com/goatly-org/proof_cmsgov-design-system)     | 100    |

## Use

The monitor is TypeScript that Node.js runs as it is (22.21 or later), with no runtime
dependencies. It needs `git`, `openssl`, Corepack, and the Node.js version of each site's manifest
(found as the running Node.js, in `NODE<major>_HOME`, in `/opt/node<major>`, or in nvm).

```sh
pnpm install
pnpm monitor check                                     # do the goatly branches keep the rules?
pnpm monitor bench jenkins-plugin-site --goatly 0.4.0  # measure one site, write data/
pnpm monitor dashboard                                 # build dist/index.html from data/
```

| Command                            | What it does                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| `check [site…] [--goatly x.y.z]`   | Tests the goatly branches against the [branch rules](#branch-rules).         |
| `bench [site…] --goatly x.y.z`     | Measures Gatsby and goatly and writes `data/<site>/`. `--runs 3` by default. |
| `develop [site…] [--goatly x.y.z]` | Tries the development server alone and writes no result.                     |
| `record <site>`                    | Records what a site's build fetches from the network into `snapshots/`.      |
| `new-version x.y.z [site…]`        | Starts the branches of a new goatly version.                                 |
| `dashboard`                        | Builds the page from `data/` into `dist/`.                                   |
| `validate`                         | Checks the manifests and the results.                                        |

`bench --reuse-baseline` measures goatly alone and compares it with the stored baseline.
`bench --develop-only` repeats the develop check and keeps the builds of the stored results.

The monitor clones, installs, and builds the sites in `../goatly-monitor-work`, a directory next to
the repository (`GOATLY_MONITOR_WORK` sets another one). It is not inside the repository, because
a site must not find the monitor's own packages.

## How a measurement works

1. **Prepare** (with network). The monitor clones the proof repository, checks out the baseline
   (the manifest's base commit) and the goatly branch as two worktrees, and runs the manifest's
   `setup` commands in each. Then it counts the packages that the site's `package.json` needs, as
   they are installed, and asks the npm registry for the advisories that name them (the data of
   `npm audit`, for npm, Yarn, and pnpm alike).
2. **Measure** (without network). The builds run in a network namespace that has only the loopback
   interface. A proxy in that namespace replays the remote data of the build from
   `snapshots/<site>/`, so Gatsby and goatly get byte-identical data, and a request with no
   recording fails and is reported. A repository that a build clones is served from a local copy at
   the commit that the manifest pins (`clones`). Where a namespace is not available (macOS), the
   proxy alone keeps the network out.
3. **Rounds.** Each round builds every target cold (no `.cache`, no `public`) and then warm (both
   kept). The targets alternate, so a slow minute on the machine affects both. The result of each
   number is the median of the rounds, and the range is kept.
4. **Develop.** The development server starts from an empty cache, and the monitor takes the time
   until Chromium has rendered the first page. It repeats this as often as the builds, but a start
   that takes longer than five minutes is measured once. Then it opens the manifest's `routes` and
   fails a route that returns an error, shows the error overlay, throws, or renders nothing. Last,
   it edits a source file three times and takes the time until the open page shows each edit. The
   browser has no other hosts: a request to one gets an empty answer, and a promise that a page
   then leaves rejected does not fail the route. Routes that need no other host are the better
   sample.
5. **Parity.** Page count, the sitemap's URL set, and the visible text of 40 pages (home, 404, and
   38 picked by a hash of the path) are compared with the baseline's.

`monitor record <site>` builds the baseline with the network and writes the snapshot. `bench`
does this first for a site that has no snapshot in the repository. That is the case for PostHog:
its API data contains community profiles and posts, so its snapshot is not committed.

Peak memory is the highest proportional set size (PSS) of the build's whole process tree, sampled
once per second.

Gatsby and goatly name the steps of a build differently, so [`src/phases.ts`](src/phases.ts) sorts
them into six phases that both have: setup, data, bundles, queries and HTML, image jobs, and the
time after the build. Phases can overlap, so they do not add up to the build time.

Advisories grow with time. Compare vulnerability counts only between results of the same day, as
Gatsby and goatly are inside one result.

## Manifests

A site is one file in `sites/`. [`src/types.ts`](src/types.ts) documents every field.

```jsonc
{
  "name": "Jenkins plugin site",
  "repo": "goatly-org/proof_jenkins-plugin-site", // holds the goatly-x.y.z branches
  "upstream": "jenkins-infra/plugin-site",
  "base": { "branch": "main", "commit": "d289b83…" }, // baseline, and start of every branch
  "node": 22,
  "dir": "plugins/plugin-site", // the Gatsby site in the repository
  "setup": ["yarn install --immutable"], // not measured
  "build": "yarn build",
  "develop": "yarn gatsby develop -p {port}",
  "routes": ["/", "/git/", "/ui/search/"], // develop must serve these
  "pages": 10930, // pages of the baseline
  // the hot update check puts a marker after `find` and waits for it on the page at `route`
  "hmr": { "file": "src/components/PluginPageLayout.jsx", "find": "Maintainers", "route": "/git/" },
  "remote": "Plugin data from updates.jenkins.io…", // replayed from snapshots/
}
```

To move a base commit, change the manifest, start the goatly branch again from the new commit, and
measure with a new baseline in the same pull request.

## Results

`data/<site>/goatly-x.y.z.json` is one goatly version, and `data/<site>/gatsby.json` is the newest
baseline. Both have the same shape ([`Result`](src/types.ts)). A goatly result also has `parity`,
`adjustments`, and `baseline`: the Gatsby result that was measured with it. The dashboard is built
from these files and nothing else.

Two versions of goatly are not always measured on the same machine, so their times and memory do
not compare as they are. Gatsby does not change, and each version is measured next to it. The
dashboard therefore compares versions by their share of the baseline inside the same result.
Compare absolute numbers only between results whose `machine` is the same.

A share has a spread, because the runs of one session differ. The rounds of a build alternate
between Gatsby and goatly, so each round gives one share. The dashboard draws a hollow arrow for a
change between two versions that is not larger than this spread: such a change can be chance.

## Branch rules

`monitor check` and CI test every `goatly-x.y.z` branch:

- It starts from the manifest's base commit and has no merge commits.
- Each commit is one kind, named in its subject: `dep:`, `config:`, or `source:`.
- Lockfiles change only in `dep:` commits. They are not counted as adjustments.
- A file has one kind in all commits that change it.
- Every goatly package is pinned to the published version `x.y.z`, and no lockfile installs
  another version of one.

The branch holds no stubs and no cached data. Remote data comes from the monitor's snapshot.

## A new goatly version

```sh
pnpm monitor new-version 0.5.0           # branch goatly-0.5.0 from goatly-0.4.0, bump, relock
# in ../goatly-monitor-work/<site>/goatly-0.5.0: fix what breaks, remove obsolete workarounds
pnpm monitor check --goatly 0.5.0
pnpm monitor bench --goatly 0.5.0
```

`new-version` warns when a lockfile still installs the previous version. npm does this when a
`package.json` overrides `gatsby`: then move the goatly packages in the lockfile by hand. Yarn 4
does not resolve a release on its first day, so the `relock` command of a Yarn site approves the
goatly packages (`YARN_NPM_PREAPPROVED_PACKAGES`).

Then push the branches to the proof repositories and open a pull request here with the new files
in `data/`. The **Measure** workflow does the last two steps on GitHub runners, one site per
runner, and opens that pull request (this needs Settings > Actions > General > Allow GitHub Actions
to create and approve pull requests).

## Repository

```
sites/        one manifest per site
data/         results, one file per site and target
snapshots/    recorded remote data, replayed during builds
src/          the monitor (cli, bench, proxy, parity, adjustments, inventory, phases, dashboard)
test/         unit tests (node --test)
```

`pnpm test`, `pnpm typecheck`, `pnpm lint`, and `pnpm fmt:check` run in CI. Pushes to `main` publish
the dashboard with GitHub Pages (Settings > Pages > Source: GitHub Actions).

## License

[MIT](LICENSE)
