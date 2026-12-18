# City detail and driving time

The explorer gives a nearby town a name and a real job to inspect.
The list is authoritative. A city pin is a town centre. A nearby river,
station, office district or company logo does not locate a workplace.
[Design and evaluation notes](EXPLORATION.md) explain the intended user
journey and what we still need to learn from people.

The [offline build guide](BUILD.md) covers regional checkpoints, the
optional world background and how to stage only changes. The
[rollout report](ROLLOUT.md) gives measured coverage, storage and
transfer sizes from one dated snapshot.

## Try it locally

Use a configured copy of the map catalog. The normal build has no runtime
dependency on driving data, a cartographic service or a route planner.
The local variables below are ignored on the canonical public site.
The [public release](../../deploy/origin/ATLAS.md) pins a validated
`MAP_ATLAS_DIR` and an HTTPS `MAP_ATLAS_ORIGIN` together.
Leave both `MAP_SITE_ORIGIN` and `MAP_API_ORIGIN` unset for local review.

```sh
MAP_CONTEXT_DIR="$PWD/.qa/sights" \
MAP_DRIVE_TIMES="$PWD/.qa/drive-es.json" \
node server.mjs 3323 --story-trial
```

Open `/map#explore?country=ES&city=3117735&view=jobs` for Madrid or
`/map#explore?country=GB&city=2643743&view=jobs` for London. With the regional
US table loaded, `/map#explore?country=US&city=5391959&drive=30&view=jobs`
opens San Francisco with a 30-minute driving limit.

For a prepared worldwide edition, also set `MAP_WORLD_DIR` to the
extension paired with that exact `MAP_CONTEXT_DIR`. The latter remains
the frozen set of bundled areas. Both are independent of job filters.

- **Map detail** toggles the geographic background independently of
  travel. You can compare times with the background switched off.
  Coverage of towns, geographic detail and driving estimates can differ.
- The city card shows an actual posting. Use **Next** or the arrow
  keys to browse other jobs. A card for a different town also
  shows the town and the selected unit of travel. Its mint dot marks a
  town centre. Hover a nearby dot or press and hold on a touch screen.
  A sample opens without changing the search. A town without a sample
  offers an explicit action to explore that town instead.
- **Distance** and **Drive time** share one selector, job card, results
  list and camera. Switching units applies the last positive limit
  chosen in that city. The first switch picks the smallest limit that
  adds a matching job. When none does, it uses the first step, 25 km
  or 30 minutes. An explicit selection or shared URL always wins.
  Use **City** to remove either limit for towns with postings.
  An [additional departure point](BUILD.md#enable-places-of-departure-locally)
  has no listings of its own. It always needs a positive limit. Try
  “ingeniero de datos a 45 minutos en coche desde Valdemoro” in the
  Spanish pilot. Confirm the search to apply the role, town and time.
  The information button compares the current results with the other
  tab. It shows jobs in both, added and left out. A posting with several
  cities can match both searches through different locations.
- A request like “camarero en las afueras de Londres” or “waiter near
  London, UK” offers a 25 km radius for confirmation. It includes the
  centre. The map cannot identify an exact boundary for the outskirts.
  You can keep the original words instead. The extra count compares
  unique postings with those in the city, even for multi-site jobs.
  Explicit supported distances and driving times take precedence.
- Hover or focus 30, 45 or 60 minutes to preview reachable towns.
  **City** is quiet at rest. Each longer preview emphasizes new
  destinations while retaining context. Both modes try to label a town
  with new jobs in the outer band. A click or tap commits the
  search. A plus sign counts postings added to the current selection.
  A minus sign counts jobs that would drop out. **Same jobs** means
  the jobs themselves match, even if a posting names several towns.
- Selecting a time frames the departure and reachable workplaces in
  the space left by the job card and controls. Hovering over a different
  limit keeps the camera still. Pan or zoom to inspect the route.
  Selecting the active time again restores the frame without searching.
  Wider maps can show more destinations across different directions.
- The gold ring marks straight-line distance. Mint lines follow roads,
  with a thicker branch for the workplace on the card. The outlined
  button identifies the mode and the solid button identifies the limit.
  Both remain readable with motion paused. In forced-colour mode the
  controls use opaque system surfaces and outline the active values.
- A few representative drives get a continuous stroke and a pulse.
  The pulse follows a shared road once and branches at the junction.
  Inspecting a pin isolates its route. **Distance** shows one trip at a
  time, to the featured job or the pin being inspected. If a valid
  destination has no road geometry, the dotted ruler
  measures straight-line distance. The list includes all matching
  postings even when many towns share one label area.
- Applying a filter changes the address and result list. Opening the
  list, saving a job, navigating back and reloading work in both units.
  The local hash stores the chosen time in `drive`. Only a distance
  receives a circle. Driving times are estimated between centres.
- **Drive time** is available for origins with a validated local table,
  even when a specific query has no nearby matches. A regional build
  can cover just a few origins in a country. If an old search requests
  a time limit after the table is removed, the explorer explains the
  change and opens the first page of city results. It retains the role
  and employer. A temporary outage keeps the original query for retry.
  Count-only API calls return HTTP 422 when the origin lacks coverage,
  so saved alerts cannot quietly substitute a different set of jobs.
- Verify sharing and both PNG sizes against this same local server.
  The generated social links use the public domain. The public deployment
  needs the matching road edition before sharing a drive search there.
  [Rollout and reproducible measurements](ROLLOUT.md) cover that handoff.

## Rebuild only what changed

| Change | Work needed |
| --- | --- |
| New titles, logos, vacancies, counts or keyword filters | Update the catalog and rebuild its versioned departure menu if present. Reuse unchanged road and map files. The server selects fresh examples from matching postings. |
| Town with no remaining jobs | Retain its routes in the [routing baseline](BUILD.md#when-a-town-gets-its-first-job). Search hides absent jobs. |
| A town was added or moved | Reuse the world background. Export centres and check both directions. With `--cache` and unchanged router inputs, recompute affected neighbourhoods only. |
| Road network substantially changed | Choose a dated regional road extract and rebuild graph and matrix. |
| New visual coverage or changed landmarks | Repack the affected geography. No routing work required. |

Use the platform path separator to serve multiple driving tables together.
On macOS or Linux, set
`MAP_DRIVE_TIMES="$PWD/.qa/drive-es.json:$PWD/.qa/drive-bay.json"`.
The server validates the country, town ID and coordinates at both ends.
A missing or moved centre loses just the affected links. A malformed
file is skipped. Two tables claiming the same origin disable that origin
to prevent an incomplete local table silently overriding another. Keep the
extracts, graph and generated editions outside Git and the public asset tree.

With many regions, [open regions on demand](BUILD.md#open-regions-on-demand)
using one read-only SQLite file. The server reads only the region it needs
and validates the same driving table on first use.

## Build the driving table

Install optional build tools in a local virtual environment. The tested
routing package is [pyvalhalla](https://pypi.org/project/pyvalhalla/).
The graph builder is needed offline only. Keep the environment active so
that `valhalla_build_tiles` is on the executable path.

```sh
mkdir -p .qa
python3 -m venv .qa/geo-env
source .qa/geo-env/bin/activate
python -m pip install pyvalhalla==3.9.3
node experiments/terrain/build/towns.mjs ES > .qa/centres.json
```

Get dated OpenStreetMap PBF extracts from Geofabrik for
[Spain](https://download.geofabrik.de/europe/spain.html) and the separate
[Canary Islands](https://download.geofabrik.de/africa/canary-islands.html).
Use matching editions, check the published digests and put them under
`.qa/`. The sample date is the source snapshot. It is not a departure
date. Supply fresh output paths.

```sh
python -B experiments/terrain/build/drive.py \
  --pbf .qa/spain.osm.pbf .qa/canary-islands.osm.pbf \
  --towns .qa/centres.json --as-of 2026-12-16 --out .qa/drive-es.json \
  --workers 4 --routes
node experiments/terrain/check-roads.mjs .qa/drive-es.json
node experiments/terrain/build/pack-drive.mjs --defer --compact .qa/drive-es.json
```

Alternatively replace `--pbf ...` with `--tiles PATH_TO_ROUTING_GRAPH`
to reuse compatible [Valhalla](https://valhalla.github.io/valhalla/api/matrix/api-reference/)
tiles. The PBF path builds temporary tiles with three threads and needs
free scratch space. Regional extracts must cover the roads between towns.
Trips near missing borders may have incomplete routes. Avoid overlapping
extracts and check route quality before adding new markets.

### Limit a regional build to selected hubs

Use a dated [Northern California extract](https://download.geofabrik.de/north-america/us/california/norcal.html)
with both hubs in the same run to cover their shared suburbs. Select the
coverage separately from the destination horizon.

```sh
node experiments/terrain/build/towns.mjs US > .qa/centres-us.json
python -B experiments/terrain/build/drive.py \
  --pbf .qa/norcal.osm.pbf --towns .qa/centres-us.json \
  --origin 5391959 --origin 5392171 --km 50 \
  --as-of 2026-12-16 --out .qa/drive-bay.json --workers 4 --routes
```

With a hub but no `--km`, only that hub can start a search. Here any
catalog city within 50 km of either hub can be an origin. Allow road
coverage well beyond that boundary. Destinations can be up to 100 km
from **each** origin. Rows outside the chosen origin area contain only
coordinates for validation. They cannot enable a time filter on their own.

The builder prunes pairs beyond the same 100 km great-circle horizon as the
distance filter. It routes **from** each origin in batches of at most 128
destinations. It considers streets within 150 m, so a one-way street
beside a pedestrian square need not trap all outbound journeys. Valhalla
can also fall back to a more distant road if none is close enough.
The builder rejects missing journeys, snaps over 750 m from either
centre and non-positive times. Only drives up to one hour enter the
time filters. A longer valid road can still illustrate a destination
in **Distance**. Driving uses the road model without live traffic,
timetables, parking, transfers or ferries. Times round **up** to five
minutes. Direction matters. Strokes illustrate journeys between centres.
They cannot locate individual workplaces or provide turn-by-turn guidance.
The visitor never needs to share a precise starting point.

[Offline build notes](BUILD.md) explain checkpointing, geographic
partitions, compression, static file delivery and route validation.

The server validates the static file at startup. A search worker receives
one small row of times for the selected city. Its existing pass over
matching cards checks the shortest drive and the nearest distance
independently. These may refer to different towns for one vacancy.
A posting qualifies as additional only if it is reachable and absent
from the current results. One posting listed in multiple towns contributes
once. Different catalog IDs remain different postings, even if an
employer has reused the same URL. Previewing a limit uses the current
response. Switching units reuses a page only when the intersection
proves that both selections contain exactly the same jobs. Equal
counts alone are insufficient. A change to a different set of jobs
goes through the ordinary search cache.

A confirmed time filter that adds jobs can start fetching roads during
the camera approach. The early fetch is skipped for data-saving browsers,
a collapsed map, **City** and **Distance**. These views load roads only
as needed. The browser reuses an origin's geometry across limits. Large
networks can store trips over one hour separately until a visitor inspects
one of those destinations. No route planning runs on a page request.

### How examples are chosen

The search scan keeps one candidate per town. It favours a match
outside smaller radii, then a recent publication date and a stable ID.
Twelve nearby towns get first choice. If a driving table is available,
each additional timed town allows one more slot, up to 56 in total.
The other slots favour the towns that would add the most jobs in at
least one of the six views. This keeps major hubs visible even across
a dense ring of suburbs. The same selection works at every limit.

The card starts with the first eligible result. Up to six nearby towns
can then contribute a job each before the remaining page examples.
The queue checks both the posting's inclusion and the selected office's
own distance or time. It skips repeated posting IDs, employers and known
source links. Selecting **Next** uses the existing response. Opening
an example outside the current page requests that full posting in its
town, checks its ID and workplace, and leaves the original search intact.
The destination stroke highlights the chosen job and shares the same
pulse schedule as the other roads.

A shared posting can be marked as already present. Availability warnings
and exact placeholder titles are skipped as automatic suggestions. The
list still includes them. Logos are applied after selection. A local
monogram works if a logo is missing. A job opens only after a deliberate
action. Inspecting a town without a sample uses the local count and
travel details. It never requests more postings on hover.

## Build the urban layer

The preview uses small, dated [Protomaps regional extracts](https://docs.protomaps.com/basemaps/downloads).
Get an extract for each box with the [pmtiles CLI](https://docs.protomaps.com/pmtiles/cli).
Clip on the build machine or request just these areas from a compatible
archive. This example uses a local source and a single small Madrid box.
The CLI is separate from the Python reader with the same name.

```sh
python -m pip install shapely==2.2.0 pmtiles==3.8.2
npm install --prefix experiments/terrain/build --no-save --no-package-lock --ignore-scripts @mapbox/vector-tile@3.0.0 pbf@5.2.1
printf '%s\n' '{"ES":[[-4.0,40.13,-3.3,40.81]]}' > .qa/coverage.json
pmtiles extract "$BASEMAP" .qa/madrid.pmtiles --bbox=-4.05,40.08,-3.25,40.86 --maxzoom=10
python -B experiments/terrain/build/urban.py \
  --coverage .qa/coverage.json --out .qa/sights \
  --pmtiles .qa/madrid.pmtiles --landmarks .qa/ES.zip
```

Replace the example bounds with the desired coverage. For the two-country
pilot the coverage file was as follows.

```json
{
  "ES": [[-10.5,35,4.95,44.65], [-18.95,26.8,-12.7,30.1]],
  "GB": [[-8.75,49.05,2.52,59.29], [-8.2,58.4,0.2,61.25]]
}
```

Supply multiple extracts after `--pmtiles`. Include every cell intersecting
each box at zooms 7 through 10. A small margin on the extract helps at
tile edges. This build expects gzip-compressed MVT with extent 4096.
Optionally pass original [GeoNames country ZIPs](https://www.geonames.org/export/)
such as `ES.zip` and `GB.zip` after `--landmarks`. These supply a few public
places, ranked in part by the number of alternate names. This is a rough
heuristic for recognisability. It says nothing about popularity or vacancies.

If local gzipped XYZ files named `z-x-y` are already available, bypass the
archive reader. Use fresh output directories for each step.

```sh
node experiments/terrain/build/read-cells.mjs .qa/raw .qa/filtered
python -B experiments/terrain/build/pack.py .qa/filtered .qa/sights .qa/coverage.json .qa/ES.zip .qa/GB.zip
```

### Data format and rendering

The server reads `index.json` in the configured directory. It contains
`countries`, a content-addressed `path` and `grids` keyed by zoom.
Each rectangle is an inclusive tuple `[minX, minY, maxX, maxY, countryCode]`
in XYZ coordinates. Geometry changes produce a new path. Each cell is named
`z-x-y` and compressed with gzip.

Each original geometry record contains four unsigned varints for class, type,
extent (4096) and path count. Each path starts with its vertex count and
continues with pairs of zigzag-encoded x and y deltas from a local origin.
Classes 1, 2, 6 and 7 are water, vegetation, ocean and land polygons.
Classes 3, 4 and 5 are waterways and two levels of road lines. Classes
8–11 describe residential land, other built areas, airports and runways.
Class 0 stores label kind, local x and y, rank, UTF-8 byte length and text.
Keep the class order in `build/pack.py` and `paint.js` in sync.

The optional compact format starts with bytes `12, 1`. Its decoder
restores the original paths before drawing. An extra mask after the
country can replace exact unbroken land and water cells. In worldwide
mode the map worker loads a small geographic directory when a view needs
detail. The full coverage grid stays on the server. Open water can then
be drawn without fetching any geometry.

The browser worker receives the projection, market, path and grid. It
keeps up to 104 decoded cells and downloads up to five blocks at once.
A pan discards the old frame request immediately. Transfers already in
progress can serve the next view for up to 400 ms, including when a single
visible cell belongs to a larger block. Each reuse requires a matching
version and counts toward the same five slots. Closing the layer cancels
transfers. On a zoom change over 3%, allow 165 ms for another tap before
requesting a different scale. This never delays the camera or job pins.

The worker moves to a coarser grid if a view would need more than 40
cells, down to zoom 7. A previous frame can be reused during gestures.
The worker keeps a small margin of terrain where the same cells extend
beyond the viewport. It softens the outer edge once before handing the
bitmap to the browser. The margin never triggers another tile request.
A fresh orthographic projection follows once the camera settles. Job
markers and geographic labels share a collision check. Unsupported regions
and browsers retain the base map. Missing geometry must never prevent a
search, city change or share.

## Attribution and release

The city view displays an interactive copyright link. On the full map
it stays available as an information button after the initial credit.
**Code and licenses** lists the sources and links to the adapted public
map files and driving estimates for the selected edition.
Protomaps and road data use [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).
Landmark names and positions use [GeoNames](https://www.geonames.org/export/)
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The eight local [Maki icon paths](https://github.com/mapbox/maki) are CC0.

Follow the [OSMF attribution guidelines](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines)
when changing the overlay or exporting images. The public social image
renderer uses the original geographic outlines and omits the detailed
urban and route drawings. A future exporter that includes those layers
must include the appropriate credit on the image itself. The [release
guide](../../deploy/origin/ATLAS.md) covers verification and distribution.

## Verification

The standalone checks use synthetic data. They require neither a road
graph nor a network connection.

```sh
node --test experiments/terrain/*.test.mjs test/country-overview.test.mjs
python3 -B -m unittest discover -s experiments/terrain/build -p 'test_*.py'
```

With the operator's catalog, exercise each listed town and all four
radii. The parity check compares counts and the first page of posting IDs
with and without previews. It also recomputes additional posting counts
independently using unions of the underlying city indexes. For browser
checks run the local preview separately, with Madrid driving coverage,
compatible Playwright browsers and matching jobs for Data engineer.
The fallback test uses a town without a driving table, with a matching
Data engineer posting and a working share URL. Override
`CITY_UNSERVED=GE/611717/tbilisi/Tbilisi` if the catalog changes.
The image check reads the current coverage. The browser test induces
one HTTP 503 to verify the retry button. Run profiles sequentially to
stay within the normal per-visitor request budget.

```sh
MAP_CONTEXT_DIR="$PWD/.qa/sights" MAP_DRIVE_TIMES="$PWD/.qa/drive-es.json" \
  node experiments/terrain/check-catalog.mjs ES
MAP_CONTEXT_DIR="$PWD/.qa/sights" MAP_DRIVE_TIMES="$PWD/.qa/drive-bay.json" \
  node experiments/terrain/check-catalog.mjs US --served
# Exercise a fresh renderer with Madrid detail followed by standard Paris.
MAP_CONTEXT_DIR="$PWD/.qa/sights" MAP_DRIVE_TIMES="$PWD/.qa/drive-es.json" \
  node experiments/terrain/check-posters.mjs
CITY_HOST=http://127.0.0.1:3323 node experiments/terrain/check.mjs chromium desktop
CITY_HOST=http://127.0.0.1:3323 node experiments/terrain/check.mjs webkit mobile
```

For high-density cities, test measuring limits, switching units, a failed
road download, touch exploration and the stationary animation. Include
`--deferred` when the Bay Area is packed with `--defer`. The
`--distance-only` check also needs Albacete and Yecla in Spain.

```sh
node experiments/terrain/check-pulses.mjs chromium desktop --profile --deferred --distance-only
node experiments/terrain/check-pulses.mjs webkit mobile --deferred
node experiments/terrain/check-viewport.mjs webkit GB 2643743
node experiments/terrain/check-coverage.mjs chromium
```

The viewport check includes a 320 × 480 split view, with and without the
recenter button. Each visible map action should have a 44px touch target
clear of its neighbours. Run it in Chromium to check forced colours too.

[Measure transfer](BUILD.md#measure-city-visits) separately. Run these
browser checks in sequence on one preview to stay within the same request
budgets as an ordinary visitor.

With the preview variables unset, check the regular experience too.

```sh
VICINITY=desktop node experiments/story/check.mjs 3361 --in-process --story-trial
VICINITY=mobile node experiments/story/check.mjs 3361 --in-process --story-trial
node experiments/story/check.mjs 3361 --in-process --story-trial
```

For manual review, hover a small pin or hold it on touch, compare another
radius, pan, then clear the city. The map should stay in place until
**Fit country** is requested. Repeat in Las Palmas to check that returning
to the country overview restores the island inset. Switch to **Drive time**
and verify no town on a different island is offered as a drive. In San
Francisco check San Rafael and Redwood City when comparing 25 km and
30 minutes. Test a new search and Back with a multi-location job.
