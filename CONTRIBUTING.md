# Contributing to career-ops Map

Start with Node.js 26 and npm. Run commands from the repository root.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run demo
```

Open [the local map](http://127.0.0.1:3211/map). The demo copies the source into a temporary directory, builds a synthetic catalog and runs the normal HTTP and search code there. Restart it after editing a file. You do not need a tunnel, GitHub credentials, Vercel access or a data provider.

## Where to start

| Change | Files | Behavior to check |
| --- | --- | --- |
| Suggestions | [Model](experiments/entities/model.js) and [input controller](experiments/entities/search.js) | Submit before and after the menu loads. Preserve literal queries and let the visitor resolve ambiguous suggestions. |
| Filters and ranking | [Filters](filters.mjs), [entities](entity-filters.mjs), [ranking](search-ranking.mjs) | Use bound SQL parameters. Keep totals, chip labels and shared URLs consistent. Count a posting once per scope. |
| Request lifecycle | [Browser controller](public/app.js), [data](public/data.js), [workers](search-service.mjs), [cache](cache.mjs) | Only the latest search can update the screen. Avoid cancelling work shared by a second request. |
| Selection | [Local store](public/selection-store.js), [review](public/shortlist.js), [map](public/selection-map.js) | Deduplicate by original posting. Keep the selection out of analytics, network requests and shared links. Test unavailable storage. |
| Globe and cities | [Projection](public/earth.js), [cities](public/cities.js), [nearby search](experiments/story/vicinity.js) | Drag and zoom with an active selection. Verify label hit regions, lighting and nearby totals. |
| Story | [Navigation](experiments/story/navigation.js), [flights](experiments/story/flights.js), [finale](experiments/story/closing.js) | Test both directions, discrete mouse wheel, keyboard, touch, reduced motion and return from the explorer. |
| Links and previews | [URL state](public/links.js), [metadata](sharing.mjs), [image worker](poster-worker.mjs) | Reload a shared URL and inspect both its HTML and generated image. |
| Demand reporting | [Classifier](search-demand.mjs), [counters](map-insights.mjs), [reader](usage-report.mjs) | Use an ephemeral key and a fake destination. Keep every output free of typed text, identifiers and selected jobs. |

Browser scripts are assembled in order. Review [the HTML](public/index.html) and [the story assembly](map-experience.mjs) before moving a helper or changing shared state. The files under `experiments/story` and `experiments/entities` include code used by the live application.

## Targeted tests

| Command | What it exercises |
| --- | --- |
| `npm run test:search` | Synthetic ranking, interpretation and suggestion fixtures |
| `npm run test:unit` | Search, map state, geographic controls, local storage, HTTP and private reports |
| `npm run test:story` | Camera, closing scene, score comparisons, pulse and icon behavior |
| `npm run test:demo` | The application handler against a disposable SQLite catalog, including geography, company pages and social images |
| `npm run test:demo-ui` | The story and search on mobile and desktop with a simulated DOM and native Canvas |
| `node --test test/selection.test.mjs` | Selection, deduplication and transfer |
| `node --test test/usage.test.mjs test/pageviews.test.mjs` | Search thresholds, encryption, consent signals, report rendering, the single map page view and URL redaction |

For changes to interaction or speed, also test in a browser. Record the browser, viewport, input method and motion settings. The simulated DOM does not measure hardware frame rates or Safari’s dynamic browser chrome. For search changes, add a small fixture with the exact expected order, number of matches and selected filters.

## Data and deployment

For changes to the intake or publication contract, update [ARCHITECTURE.md](ARCHITECTURE.md) and the affected runbook alongside a regression test. Describe how to verify and reverse the change. Use fictional sources in committed fixtures. Keep real inputs and operational evidence outside the repository.

The [demo catalog generator](test/demo-catalog.mjs) is an executable example of the tables and asset relationships expected by the map. Add synthetic fixtures there when an example needs another city or search case. Avoid production records, credentials, personal information, artwork from employers and private reports in issues, pull requests and fixtures.

The remaining commands support maintainers who run an independent catalog. `npm run test:catalog` expects a configured edition with real-world distributions. The ingestion and refresh tools accept a locally supplied registry publication and reviewed place and brand inputs. They require a separate edition and data files, including the operating country's reference table and a GeoNames cities archive. The source release omits the private inputs. Configure `MAP_CATALOG_ROOT`, `MAP_CATALOG_RECEIPT`, `MAP_CATALOG_PUBLICATIONS` and `MAP_CATALOG_SUMMARIES` for your own data source. Keep a working edition until the next one has passed validation.

The [operator notes](deploy/origin/README.md) describe a specific deployment topology. The production container uses a pinned edition and a matching prebuilt bundle. Optional audio requires both codecs, and the contributor gallery requires a reviewed local portrait index. Keep deployment archives separate from the public tree. The [demand guide](MEDICION-MAPA.md) explains how to work with encrypted weekly summaries without exposing the private key.

### Check a prepared search release

After setting the edition, cache, origins and bundle as described in the operator notes, run these checks from the repository root. They use the local catalog. Keep any reports outside version control.

```sh
node experiments/launch/markets.mjs
node experiments/launch/lights.mjs
node experiments/launch/order.mjs > .qa/title-order.json
```

The market check compares the browser’s first page with the full query. The lights check compares each example role with the first 40 cities in the complete list. To compare rankings across two builds of the same edition, pass the first report as an argument to `order.mjs` on the second build. The report measures wording and order. Fit depends on the individual candidate.

The [intent](experiments/launch/intent.mjs) and [shortlist](experiments/launch/decision.mjs) scenarios use reference markets and example searches that require a matching catalog. To replay them with the same-origin server in process, run the following for both `mobile` and `desktop`. The clipboard and browser storage are simulated.

```sh
for size in mobile desktop
do
  for scenario in INTENT DECISION
  do
    env MAP_PUBLIC_CONTAINER=1 ENTITIES=1 ROUTES="$size" "$scenario=1" node experiments/story/check.mjs 3304 --public-container --in-process
  done
done
```

To regenerate geographical assets, use `node build-globe.mjs` for country points. For subdivisions, provide the Natural Earth Admin 1 archive and the GeoNames admin2Codes.txt file to `python3 subdivisions.py path/to/ne_10m_admin_1_states_provinces.zip path/to/admin2Codes.txt`. Review the generated geometry and attribution before committing. The derived administrative crosswalk is local.

## Submitting a change

Describe the user-visible outcome, reproduction steps and tests run. Include a small and a large viewport for visual changes. If you measured speed, include the workload, Node version, memory use and comparison baseline. Use fictional examples in recordings. Explain any intentional changes to ranking or data coverage.
