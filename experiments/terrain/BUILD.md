# Preparing driving data offline

This is an optional build step for the [explorer](README.md).
For the public build, follow the [atlas release guide](../../deploy/origin/ATLAS.md)
after preparing a complete inventory and index.
The web process needs the compact table and the prepared files. It never
starts a router. Run all commands from the repository root with the local
catalog configured and the build environment active.

## Keep the road graph for updates

Start from a dated, verified [Geofabrik extract](https://download.geofabrik.de/technical.html).
Use matching editions for disjoint areas. Keep track of the download URL,
published digest and source date. Leave enough free space for the raw
source, temporary files, graph and finished data. Start with one region.

```sh
mkdir -p .qa/roads
node experiments/terrain/build/towns.mjs ES > .qa/roads/es.json
python -B - <<'PY' > .qa/roads/valhalla-es.json
import json, sys
sys.path.insert(0, "experiments/terrain/build")
from drive import config
print(json.dumps(config(".qa/roads/tiles-es")))
PY
mkdir .qa/roads/tiles-es
valhalla_build_tiles -c .qa/roads/valhalla-es.json \
  .qa/spain.osm.pbf .qa/canary-islands.osm.pbf
```

Run the next step only after a successful graph build. Pick an unused
output name for each run. Keep the same checkpoint directory for updates,
including after an interrupted build.

```sh
python -B experiments/terrain/build/drive.py --tiles .qa/roads/tiles-es \
  --towns .qa/roads/es.json --out .qa/roads/es-v1.json --as-of 2026-12-16 \
  --routes --workers 4 --cache .qa/roads/cache-es
node experiments/terrain/check-roads.mjs .qa/roads/es-v1.json
node experiments/terrain/build/pack-drive.mjs --defer --compact .qa/roads/es-v1.json
```

- **Same towns and roads**. Refresh the job catalog alone. Role,
  employer, logo, posting and count changes need no routing work.
- **Changed town list or coordinates**. Export all centres again and
  rerun the matrix command. The key checks graph tile bytes, router
  version, country, build code, the origin and its ordered candidate
  list. A changed destination invalidates the rows that could reach it,
  including its former neighbours. A changed graph invalidates the
  entire partition. Build each partition with its own checkpoint path.
- **Recovery**. Each worker writes a row and its compressed road network
  in one atomic replacement. A missing or damaged checkpoint is a miss.
  Deleting these local checkpoints only costs rebuild time. Never serve
  them. Use a fresh output stem so an incomplete edition cannot silently
  replace one already in use.

Each worker owns one native [Valhalla](https://valhalla.github.io/valhalla/api/matrix/api-reference/)
actor and its tile cache. Choose the worker count according to available
memory. The parent collects small rows and content keys in any order,
then sorts the edition. With one worker and no cache the simple serial
path remains available for comparisons.

### When a town gets its first job

Keep a separate snapshot of the centres used to build the roads. On the
first build use an empty JSON array for `centres.json`. On each refresh
run the following checks before starting any route calculations.

```sh
node experiments/terrain/build/towns.mjs --all > .qa/roads/latest.json
python -B experiments/terrain/build/refresh.py \
  .qa/roads/centres.json .qa/roads/latest.json .qa/roads/review
```

- `plan.json` lists added and moved IDs and neighbours affected at both
  ends. With no changed markets and unchanged router inputs, keep the
  existing road edition. Job counts and availability come from search.
- For each market marked `recheck`, use the generated country file with
  the normal graph and cache. Check partition membership, including any
  neighbours in other partitions. `nearby` is a review list. Restricting
  destinations to that list could drop valid connections. A country
  marked `retire` has no remaining centres in the new baseline.
- Verify results in both directions. Rebuild the private time index and
  [stage the changes](#dry-run-the-object-transfer). Only promote
  `candidate.json` as the next `centres.json` with that verified release.
  Keep the old snapshot alongside the matching assets for rollback.

Centres without current jobs remain in the routing baseline so returning
towns cost nothing to reconnect. Search only shows current locations.
A move to different coordinates or a different country invalidates the
old location. To remove retired IDs permanently, build a fresh baseline.
The optional [global layer](#prepare-a-world-background-once) stays
unchanged throughout a catalog refresh.

### Prepare additional origins privately

A town may be a useful starting point before a local employer posts a
job. To test that idea without enlarging the live catalog, prepare a
private reserve for a single market. Use the same graph for every run.
Copy `es.json` to `es-expanded.json` and append public centres to its
`towns` array. Use a unique positive integer `id` and numeric `lat` and
`lon` for each. Keep existing IDs and coordinates unchanged. Never add
addresses or visitor locations.

```sh
python -B experiments/terrain/build/reserve.py .qa/roads/es-private.sqlite \
  --tiles .qa/roads/tiles-es --towns .qa/roads/es-expanded.json \
  --as-of 2026-12-16 --workers 4
python -B experiments/terrain/build/reserve.py .qa/roads/es-private.sqlite \
  --towns .qa/roads/es.json --export .qa/roads/es-selected.json \
  --cache .qa/roads/es-selected-cache
node experiments/terrain/check-roads.mjs .qa/roads/es-selected.json
node experiments/terrain/build/pack-drive.mjs --defer --compact .qa/roads/es-selected.json
```

Preparation retains earlier centres and computes missing directed pairs
within 100 km between centres matched to roads. Compare `matched` with
`centres` before measuring coverage. Unmatched centres disappear from
exports. Individual Valhalla routes can differ from the batch matrix.
Compare time bands and road geometry before switching estimators.

- Use one writer. Resume an interrupted preparation with the same inputs.
  An unfinished reserve cannot be exported. A changed or restored
  centre or a change in street access invalidates both directions.
  A new graph, routing version, market or date needs a fresh reserve.
- Export reads local records without opening the graph. Prepare any new
  or moved centres first. The selection must yield at least one road.
  Use a fresh stem for `.json`, `.routes` and `.drive`. Pass the same
  `--cache` directory on repeat exports. Preparation rejects this flag.
  The `reused` count measures pairs during preparation
  and origin rows during export. Keep the database, unselected routes,
  checkpoints and reports off the public host.
- To measure coverage, export the **expanded** selection as a separate
  local JSON file. Run the command below against that file. Keep this
  analysis separate from the smaller selection prepared for serving.

```sh
python -B experiments/terrain/build/reserve.py .qa/roads/es-private.sqlite \
  --towns .qa/roads/es-expanded.json --export .qa/roads/es-analysis.json
node experiments/terrain/build/origins.mjs .qa/roads/es-analysis.json --catalog
```

Only road rows with IDs absent from the catalog are candidate origins.
Destinations must match the catalog ID, country and coordinates exactly.
At each inclusive limit (30, 45 and 60 minutes), `rows` counts distinct
non-remote postings and destination towns per origin. `totals` deduplicates
both across origins and counts origins reaching at least one posting.
Empty rows remain visible. Use a complete market edition to avoid counting
destination-only rows as evidence of poor access.

For a synthetic test, replace `--catalog` with a local JSON file containing
a `towns` array of `{id, country, lat, lon, ids}`. Set `ids` to the list of
non-remote posting IDs for each known centre, including `[]` for centres
with none. Keep this input private.

### Enable places of departure locally

Use this optional step when people live outside the towns in the jobs
catalog. Work from the repository root with the usual catalog inputs,
a prepared background (`MAP_CONTEXT_DIR`) and the current base driving
table (`MAP_DRIVE_TIMES`). Keep the graph, town list, catalog and
supplement together as a versioned set. The example uses a local copy
of the [GeoNames cities1000 archive](https://download.geonames.org/export/dump/)
and a Spanish market exported as `.qa/roads/es.json`.

```sh
BUILD=experiments/terrain/build
PILOT="$PWD/.qa/roads/departures-es"
mkdir -p "$PILOT"
python -B "$BUILD/departures.py" \
  --cities data/geo/cities1000.zip --catalog .qa/roads/es.json \
  --min-population 10000 --towns "$PILOT/expanded.json" --names "$PILOT/names.json"
```

The population threshold is a pilot choice. Original catalog towns keep
their coordinates. The names file contains the additional public town
centres and their display aliases. Review names and duplicate IDs before
continuing. If needed, prepare the reserve with the expanded towns and
the matching graph as in the previous section. Skip preparation when
the same centres and road graph are already in the reserve.

```sh
python -B "$BUILD/reserve.py" .qa/roads/es-private.sqlite \
  --towns "$PILOT/expanded.json" --destinations .qa/roads/es.json \
  --export "$PILOT/starts.json" --cache "$PILOT/cache"
node experiments/terrain/check-roads.mjs "$PILOT/starts.json"
node "$BUILD/pack-drive.mjs" --defer --compact "$PILOT/starts.json"
export MAP_ORIGIN_DRIVES="$PILOT/starts.drive"
unset MAP_COMMUTE_MENU
node "$BUILD/commute-menu.mjs" "$PILOT/menu.json" "$PILOT/names.json"
export MAP_COMMUTE_MENU="$PILOT/menu.json"
node experiments/terrain/check-departures.mjs "$PILOT/starts.json" "$PILOT/names.json"
node server.mjs 3323 --story-trial
```

`--destinations` exports directed journeys from the additional origins
to current workplaces. Keep `starts.routes/` next to `starts.drive`.
Existing town files stay unchanged. Building the menu reads all the
covered regions once offline, so starting a web process can leave
unused SQLite regions unopened. Write a fresh menu for each edition.
It records the catalog version, routing dates, known cities with time
coverage and the allowed departure names. The main and supplemental
tables are checked separately. Do not mix town lists and geometries
from different editions, even when their dates match.

The check independently collects job IDs for each supported limit
and compares their union with the search results. It includes shared
postings and remote roles with a listed location. Check for zero failures
and review the number of eligible origins. The earlier analysis command
uses a different population of non-remote jobs.

In a second terminal with Playwright available, set `CITY_HOST` to the
local server. The first two checks use Valdemoro and a Spanish catalog
with matching jobs in adjacent towns. The last check uses San Francisco
and its driving table.

```sh
export CITY_HOST=http://127.0.0.1:3323
node experiments/terrain/check-origin-search.mjs chromium desktop
node experiments/terrain/check-origin-search.mjs webkit mobile
node experiments/terrain/check-drive-zoom.mjs
```

When a town gains a job, include it in the next regular catalog and
rebuild the menu and affected routes. Old `from-<id>` links resolve
to the regular city when available. To return to the base preview,
unset `MAP_COMMUTE_MENU` and `MAP_ORIGIN_DRIVES` together and restart.
The reserve and the new artifacts remain private.

### Check geometry separately from time

When building roads, compare the length along the original vertices to
the [matrix distance](https://valhalla.github.io/valhalla/api/matrix/api-reference/).
A mismatch greater than 1.5% and 75 metres triggers one retry with
the same routing options and a single destination. This catches rare
backtracking in a batch without rejecting real detours over a bridge.
The single journey must pass the same endpoint and length checks.
If it changes the rounded time, a separate local [route calculation](https://valhalla.github.io/valhalla/api/route/api-reference/)
must confirm both length and the new five-minute band. Only then are
both the time and line replaced. On the Texas extract this changed
Live Oak to Selma from 5 to 10 minutes. Both still qualify at 30.
Inspect `Corrected drive` and `Omitting inconsistent road` warnings.
An unresolved conflict excludes that pair from time and road data.
The straight-line search is independent. There is no live retry.

A matrix can also bill the time *and* distance of an unnecessary turn.
If a line returns to a vertex after at least 3 km, the builder checks
that pair on its own. It keeps the original unless the alternative
removes the loop, saves at least 1 km and one minute, and the separate
route agrees with its distance and time band. Look for `Verified shorter
drive` in the build log. A 13 km loop between Sunman and Dillsboro,
Indiana, put the latter in the 45-minute results. Both individual
calculations took about 26½ minutes, so it now appears at 30 minutes.
A turnaround forced by the road layout can be legitimate. Never edit
vertices or guess a new duration from the apparent length of a line.

Use `--routes` to build the user-facing time table. A preliminary
time-only run cannot perform the check against road vertices.

Compare two uncompressed source editions to check changes in either
direction. This report separates changes in the displayed time from
changes in the sets of destinations at 30, 45 and 60 minutes.

```sh
node experiments/terrain/build/changes.mjs .qa/roads/es-v1.json .qa/roads/es-v2.json --same-limits
```

With `--same-limits`, added, removed or moved towns and changes to any
limit's destination set give exit status 1. A time change within the same
limits can pass. For intentional changes, omit the flag and review the
reported additions, removals and examples.

### Disconnected islands

[Valhalla's matrix preflight](https://github.com/valhalla/valhalla/blob/master/src/loki/matrix_action.cc)
can reject a complete group with error 170 if it spans disconnected
networks. The offline configuration disables this all-or-nothing check
(`loki.use_connectivity`). The router still needs a drivable path with
ferries excluded. Disconnected pairs have no time and no road geometry.
Compare a sample of mixed groups against separate routes and check
nearby islands before accepting an edition. A missing pair is different
from an exception, a malformed row or a warning. Those errors interrupt
the build so the incomplete matrix cannot be published.

## Partition large markets

Keep source, road graph and checkpoints in local scratch space. One way
to shrink a source before cutting it is [osmium tags-filter](https://docs.osmcode.org/osmium/latest/osmium-tags-filter.html).
Retain referenced objects, their tags, and restriction relations. Compare
against an unfiltered sample for each new source before relying on it.
This example is for a driving graph only.

```sh
osmium tags-filter .qa/us.osm.pbf \
  w/highway w/route=ferry,shuttle_train w/ferry w/railway=rail \
  r/type=restriction,route,connectivity,destination_sign r/restriction \
  'r/restriction:*' r/route=road r/type=route_master -o .qa/us-ways.osm.pbf
node experiments/terrain/build/towns.mjs US > .qa/roads/us.json
printf '%s\n' '{"west":[-180,-90,-100,90],"east":[-100,-90,180,90]}' > .qa/roads/regions.json
python -B experiments/terrain/build/partition.py --towns .qa/roads/us.json \
  --regions .qa/roads/regions.json --out .qa/roads/parts
osmium extract -s complete_ways -c .qa/roads/parts/extracts.json \
  -d .qa/roads .qa/us-ways.osm.pbf
```

The two boxes illustrate the input format. Use smaller boxes on a
workstation, separating outlying islands before drawing a continental
bounding box. Boxes use [west, south, east, north] in degrees with the
east and north boundaries exclusive. Each origin must have exactly one
owner. Optionally add `--reuse prior.json` for each previously verified
region you will still serve. Rebuild that region when its neighbourhood
changes. A reused origin still participates as a destination.

[osmium extract](https://docs.osmcode.org/osmium/latest/osmium-extract.html)
gets a separate, padded box for the roads of each region. It includes a
175 km margin by default so a drive to a town within 100 km has room for
detours. This cannot guarantee every road lies inside the extract.
Inspect border cases before publishing. Build a graph per extract, then
pass `--origins .qa/roads/parts/east.json` and the **whole country**
town file to the matching matrix command. Destination-only rows validate
their coordinates. They cannot enable a departure outside the region.

## What to keep

| Artifact | Consumer | Purpose |
| --- | --- | --- |
| `es-v1.drive` | Search process | A checked directory, coordinates and three bytes per directed time |
| `es-v1.routes/<key>` | Browser, on demand | A shared road network for one origin and an optional supplement for longer trips |
| `es-v1.json` | Operator | Rebuild, comparison and ownership checks |
| `index.json` and `z-x-y` | Map worker and image renderer | Optional prepared geographic context |
| Raw inputs, tiles, checkpoints | Build machine | Local updates only |

A directory row stores the cumulative end offset and an optional
geometry key. Each link stores a 20-bit destination index and a four-bit
band of five minutes. The packer reads back every row before writing
the file. The loader checks a SHA-256 digest on startup and reads one
origin at query time. Moved towns fail their coordinate check. An
unavailable time filter has a separate error from a missing illustration.

The geometry builder splits paths at junctions before simplifying in
metres. It deduplicates repeated directed arcs and identical drawn
strokes. A trip stores ordered references to these arcs. The map projects
only the selected examples, draws their union once and synchronises a
pulse at each fork. A small independent canvas handles the animation,
so an idle browser need not redraw the base map. Pausing motion or using
reduced motion leaves static roads.

### Defer longer trips

The `--defer` option on `pack-drive.mjs` separates geometry used only
when inspecting a longer drive in Distance. A supplement can refer to
arcs in the initial response. It is loaded on demand, at most once for
the current origin. The packer compares the reconstructed trips with
the originals and skips splits that would save less than 4 KiB on
the first request. Use the resulting `.drive` file with that edition's
`.routes` directory. The source JSON still refers to the original files.
The static staging command below selects just the files in the loaded
index. Copying the entire build directory wastes storage.

The optional `--compact` flag stores the arc coordinates and junctions in
a binary stream beginning with `RTE1`. Every trip must reconstruct exactly,
including its directed arcs and time band. Keep the original JSON and its
referenced geometry for rebuilds. The browser accepts either encoding.

### Open regions on demand

For a large edition, package the server time index separately from the
static files. This is optional. It uses Node's built-in SQLite support.
Give each region a unique name made of letters, digits, underscores and
dashes starting with a letter or digit. Put all the `.drive` files in
one directory. Use a fresh filename for each release.

```sh
export MAP_DRIVE_TIMES="$PWD/.qa/roads/es-v1.drive:$PWD/.qa/roads/gb-v1.drive"
node experiments/terrain/build/index-drive.mjs .qa/roads/driving-v1.sqlite
MAP_DRIVE_TIMES="$PWD/.qa/roads/driving-v1.sqlite" \
  node experiments/terrain/build/availability.mjs
```

The builder rejects duplicate origin IDs or road keys, checks the database
and publishes it atomically. Use that single SQLite path for
`MAP_DRIVE_TIMES` in the preview server. Keep `MAP_CONTEXT_DIR` configured.
Leave `.routes` folders alongside the database to serve geometry from
the local preview. The static staging command still takes the original
list of `.drive` files. Keep the database private.

The process opens metadata read-only. The first request for a town reads
one regional table and checks its checksum. Repeated searches reuse that
region. Each query still checks both endpoint coordinates against the
loaded job catalog. A failed region leaves the others usable. The search
index contains no job records or visitor data. The browser continues to
request its compressed geometry separately.

## Plan geographic coverage independently

Generate the set of boxes before acquiring an extract. The optional
arguments are the path to existing boxes (or a dash for none) and the
list of countries. Omitting the list selects every catalogued town.
These commands only read local data.

```sh
node experiments/terrain/build/plan-cells.mjs - GB ES > .qa/areas.json
node experiments/terrain/build/plan-cells.mjs .qa/areas.json US > .qa/next.json
```

The planner adds 108 km of context around the selected centres. This is
independent of the 175 km buffer for routing. At each display level the
packer merges the requested cells into disjoint rectangles per market.
Neighbouring countries can reuse a cell on disk. A small directory in the
page locates bounded, static coverage files. A country or city view loads
a file once per tab. The job filter and road overlays work even if that
request fails. The map only downloads the visible cells.

To refresh the local geography, point the packer at the previous
**unbundled** directory. Supply the same set of gazetteers if you want
to preserve the existing landmark labels. Choose a worker count to fit
available memory.

```sh
python -B experiments/terrain/build/pack.py .qa/work .qa/sights-v2 .qa/areas.json \
  .qa/ES.zip .qa/GB.zip --reuse-from .qa/sights --workers 4
```

The private `.cell-checkpoints` file records one row per completed cell.
The packer reuses a tile only when its decoded input, extra labels, tool
versions, build code and compressed output digest match. A previous run
can be incomplete. Missing rows and damaged outputs are rebuilt. For a
directory built before checkpoints, omit `--reuse-from` on the first run.
Continue using a fresh destination every time. Keep this file local.

## Fewer static requests

Optionally run the following command after the [geography build](README.md).

```sh
node experiments/terrain/build/bundle-cells.mjs --compact .qa/sights .qa/sights-bundled
```

Point `MAP_CONTEXT_DIR` at the new directory. With `--compact` the build
can encode cells more densely while keeping every original coordinate
and label. Uniform land or water can be reconstructed from the index
without requesting a file. The build retains single cells for staging
and adds gzipped pairs and 2×2 blocks with a four-byte
little-endian length before each decoded cell. The worker groups only
cells already requested for the viewport and absent from its cache.
A missing block (HTTP 404) falls back to single cells. When a settled
view would exceed 40 cells even at the coarsest level, the ordinary
country map remains visible until the camera moves closer. Bundling
costs storage, so compare request count **and** transferred bytes on
the target devices.

### Retain streets when adding places

When extending an existing bundled edition, pass the previous verified
staging directory to **both** commands. This is separate from the Python
checkpoint. That checkpoint saves CPU, while this step saves object writes
and keeps working URLs in browser caches.

```sh
node experiments/terrain/build/bundle-cells.mjs --compact .qa/sights-next .qa/bundled-next .qa/release-a
MAP_CONTEXT_DIR="$PWD/.qa/bundled-next" \
  node experiments/terrain/build/stage-static.mjs .qa/release-delta .qa/release-a
```

All assets in an aligned 2×2 square must match the previous compressed
digests and share a single version. Otherwise the entire square gets a
new address. The most common directory becomes the default. The optional
`versions` entries in `index.json` map the top-left cell of each exception
to its directory. The worker receives only exceptions in the market being
viewed. This also covers a border where only one of four cells is visible.
Use the new bundled directory for the release, even if its default prefix
happens to be the same as before. Keep the current inventory for the next
release. Never plan a delta from a partial upload.

For a future static host, preserve the versioned `/map-urban/` paths and
the content keys under `/map-roads/`. Set `Content-Encoding: gzip` and
serve road and cell data as binary and geographic indexes as JSON.
Route cache hits directly
to immutable objects. Keep the previous assets until the previous page
and response caches have expired. Keep the search index, source manifests
and router off the public path. Validate attribution and data distribution
terms as described in the [release checklist](README.md#attribution-and-release).

## Prepare a world background once

The regional build is useful on its own. For coverage beyond current
hiring areas, freeze the **bundled** directory and extend it from the
same dated source. The local input must be a gzip MVT PMTiles extract
covering every remaining XYZ address at zooms 7 through 10, including
open water. Its maximum zoom must be 10. Run with the Python `pmtiles`
package and the same simplification tools and landmark files as the
regional build. The following example uses two gazetteers.

```sh
python -B experiments/terrain/build/world_source.py \
  --urban .qa/sights-bundled --pmtiles .qa/low.pmtiles \
  --out .qa/outside --landmarks .qa/ES.zip .qa/GB.zip --workers 4
node experiments/terrain/build/world.mjs \
  .qa/sights-bundled .qa/outside .qa/world
export MAP_CONTEXT_DIR="$PWD/.qa/sights-bundled"
export MAP_WORLD_DIR="$PWD/.qa/world"
```

The Python step simplifies repeated ocean tiles only once per zoom,
preserving location-specific labels. It rejects missing addresses and
writes a private `world.idx` bound to the exact regional manifest. The
Node step prepares the static objects, one private coverage byte per
address and 256 small geographic directories. Overlapping margins let
many nearby views share a directory. Inside the original footprint
the same single cells and bundles are still used. Elsewhere the browser
requests visible single cells only. The maximum of 40 visible cells per
view still applies. All four levels use Web Mercator.

Keep both directories together. A catalog change alone never needs a
new world build. Rebuild the extension when changing the base map,
labels or bundled footprint. If the private index is missing, damaged
or from another edition, the preview can still use the regional layer.
Staging must pass before publishing. Keep `world.idx`, `index.json`,
`coverage.bin`, intermediate data and the road graph off the public host.

## Dry-run the object transfer

This regional example keeps the map fixed and replaces the Spanish road
table with the selected export above. Include every unchanged region in
both lists for a larger release. For worldwide coverage, set `MAP_WORLD_DIR`
to the matching extension instead of unsetting it. Use a fresh directory
for each run. Nothing here uploads data or changes a deployment.

```sh
export MAP_CONTEXT_DIR="$PWD/.qa/sights-bundled"
unset MAP_WORLD_DIR
export MAP_DRIVE_TIMES="$PWD/.qa/roads/es-v1.drive"
node experiments/terrain/build/stage-static.mjs .qa/release-a
export MAP_DRIVE_TIMES="$PWD/.qa/roads/es-selected.drive"
node experiments/terrain/build/stage-static.mjs .qa/release-b .qa/release-a
```

The first run produces a full set. The optional second argument is a
**retained** prior edition. The next run decodes the tiles, checks each
block against the single cells, validates the road networks and lists the
new immutable keys in `objects/`. Check `writeCount` and `writeBytes` for
the delta. Both are zero on an identical repeat. Keep old objects available
when applying a delta. Use a full export when changing storage or recovering
from accidental deletions.

This is the input inventory for the public packer. Use a complete export
to build an atlas. Keep `objects/`, `headers.json` and `inventory.ndjson`
with the operator. Publish only the output of the separate
[static staging command](../../deploy/origin/stage-atlas.mjs), which
groups cells for delivery and omits the duplicated local blocks. The totals count compressed object bodies. They exclude HTTP
headers, file system overhead, the app bundle, and the private index.
The latter must be switched together with the application after the
assets are available.

## Check a finished edition

Configure `MAP_CONTEXT_DIR` and `MAP_DRIVE_TIMES` as in the
[local setup](README.md). Then run the following commands.

```sh
node experiments/terrain/build/availability.mjs
node experiments/terrain/check-catalog.mjs ES --served
node experiments/terrain/check-pulses.mjs chromium desktop
node experiments/terrain/check-pulses.mjs webkit mobile
node experiments/terrain/check-viewport.mjs webkit
node experiments/terrain/check-coverage.mjs chromium
```

The last four commands need the preview server, the San Francisco road
edition and Playwright. Set `CITY_HOST` for a different local origin. Check
the [rollout notes](ROLLOUT.md) for counting rules. A posting in several
towns counts once. Jobs at a town with estimates and jobs newly reachable
from another origin are different quantities.

## Measure city visits

Start the local server with both layers enabled and set `CITY_HOST` to
its origin. Use the same town IDs and minute limits across editions. Choose
towns where that drive reaches a second town with jobs and a verified route.

```sh
export CITY_HOST=http://127.0.0.1:3323
node experiments/terrain/check-traffic.mjs mobile ES/3117735/45 US/5391959/30 GB/2643743/60
node experiments/terrain/check-traffic.mjs desktop ES/3117735/45 US/5391959/30 GB/2643743/60
```

Each sample opens a clean Chromium context, switches to the full map on
mobile, then tries 45, 60 and 30 minutes, City and 60 minutes again. It
skips a button that's already selected. The output shows the opening
transfer and the cumulative transfer including those changes. The test
requires a single origin geometry download for this sequence. A longer
trip explicitly inspected in Distance can need an additional file.

These are compressed response bodies from the geographic context and
roads. Exclude HTML, scripts, headers, search results and job assets when
comparing these figures. Each sample has equal weight. To model traffic,
multiply the relevant mean by expected cold city openings for that device.
Check cache reuse, requests reaching the origin and dynamic function time
separately before projecting provider costs.

For the worldwide edition also run `node experiments/terrain/check-world.mjs chromium`.
This opens several sites outside the original city coverage, crosses a
longitude boundary, and checks reuse when returning to an earlier view.

### Measure a return visit

Export `MAP_CONTEXT_DIR` and `MAP_DRIVE_TIMES` for the samples below.
With only the Spanish edition loaded, omit the GB and US samples.
Choose cities with both map detail and visible roads at the given limit.
Install `playwright-core` and the selected browser (Chrome by default for
Chromium, configurable with `CHROME_CHANNEL`). The check ignores `CITY_HOST`
and starts its own loopback server on an unused port (1024–65535).

```sh
unset MAP_SITE_ORIGIN MAP_API_ORIGIN
node experiments/terrain/check-revisit.mjs 3340 webkit mobile ES/3117735/45 GB/2643743/60
node experiments/terrain/check-revisit.mjs 3340 chromium mobile ES/3117735/45 US/5391959/30
node experiments/terrain/check-revisit.mjs 3340 firefox desktop ES/3117735/45 US/5391959/30
node experiments/terrain/check-revisit.mjs 3340 webkit mobile ES/3117735/45 --restart
```

The check uses an isolated, temporary browser profile for each sample.
It closes the tab and opens a new one at the same city and zoom. This
drops the map worker and the page's own caches. The test requires the
same resource paths and zero `warm` bytes for map and road responses
measured at the server. Add `--restart` to close the browser, reopen the same
profile and measure disk reuse. The same paths must reappear. The check
reports `reopened` bytes and `reopenedRequests` without requiring zero.
Compare them with `cold` and `coldRequests`. Private browsing, disabled
caching, a new asset version or eviction can all lead to another download.
