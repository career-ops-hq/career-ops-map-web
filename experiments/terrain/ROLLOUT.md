# Where driving time helps people find jobs

These measurements describe the local pilot. The [public atlas](../../deploy/origin/ATLAS.md)
groups files differently for delivery. The question is whether someone finds a useful
posting they would miss with their usual radius. A large number of jobs
in a single city does little to answer that question.

## Choose a region

Recompute this report when refreshing the Map catalog. It runs offline
on the same posting and location columns as search. It reads no visitor
data and calls no geocoding service.

```sh
mkdir -p .qa
node experiments/terrain/build/priorities.mjs > .qa/priority.json
node -e 'console.table(require("./.qa/priority.json").countries.slice(0,10))'
node -e 'console.table(require("./.qa/priority.json").areas.sort((a,b)=>b.additional-a.additional).slice(0,20))'
```

The catalog built on 15 December 2026 has 2,446,149 posting IDs. Of
those, 1,425,764 have a mapped city and 1,399,500 have a mapped city
and lack the remote flag. A missing remote flag alone does not establish
a requirement to work on site. Use that last group for planning only.

A candidate origin needs another town in the same country within 100 km
with at least one different posting. The report counts each posting ID once
across eligible origins, including across countries in the cumulative column.

| Country | Postings at eligible origins | Cumulative unique postings |
| --- | ---: | ---: |
| United States | 844,765 | 844,765 |
| India | 112,949 | 957,672 |
| Germany | 69,146 | 1,026,769 |
| United Kingdom | 56,750 | 1,082,842 |
| France | 49,861 | 1,132,411 |

These five countries account for 80.9% of the planning group. This is
a measure of catalog coverage. It cannot tell us where visitors live,
where they want to travel or which journeys are possible.

For the next extract, look at additional jobs around each hub. Each
hub has the largest posting count within 50 km, with ties broken by city
ID. Each row uses a separate union of posting IDs. Regions can overlap.
The 50 km circle is a cheap way to choose a pilot before building roads.

| Selected hub | In city | Within 50 km | Additional |
| --- | ---: | ---: | ---: |
| Washington, DC | 5,283 | 27,441 | 22,158 |
| New York City | 32,947 | 53,173 | 20,226 |
| San Jose, California | 4,777 | 20,384 | 15,607 |
| Dallas | 7,693 | 23,195 | 15,502 |
| San Francisco | 19,015 | 33,582 | 14,567 |
| Paris | 9,826 | 17,857 | 8,031 |
| London | 24,314 | 29,037 | 4,723 |
| Bengaluru | 28,067 | 28,169 | 102 |

The pilot started with Spain and the San Francisco Bay Area, then
expanded to the busiest markets. Include neighbouring states in a
regional graph and validate journeys in both directions. The pilot also
covers many smaller markets where a short radius and a real journey
produce very different options. Keep Las Palmas for disconnected islands,
George Town for crossings, London for dense labels and Bengaluru for
employers that group jobs under a single city name.

For the next catalog, check these hubs again. Watch people find a
relevant job, using the [study outline](EXPLORATION.md). Changes to the
set of jobs can guide that study. They cannot establish user preference.

## Compare actual filters

Include remote jobs with a mapped town in this comparison, as the UI
does when no other filters are active. A posting qualifies once if any
of its towns fits. The origin always qualifies.

Set both local paths as described in [the build guide](BUILD.md).
The first command compares individual cities. The second uses every
origin with driving times in that edition.

```sh
node experiments/terrain/compare.mjs 2510911 2515270 3117735 3128760 5391959 5392171 \
  4140963 5128581 2643743 2988507 1277333 1735106 2640194 2946447
node experiments/terrain/build/comparisons.mjs --summary
```

| Origin | City | 25 km | 30 min | Only in 25 km | Only in 30 min |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sevilla | 372 | 431 | 432 | 0 | 1 |
| Las Palmas de Gran Canaria | 71 | 79 | 80 | 0 | 1 |
| Madrid | 4,827 | 5,447 | 5,512 | 0 | 65 |
| Barcelona | 3,505 | 4,138 | 4,166 | 1 | 29 |
| San Francisco | 20,954 | 27,223 | 29,823 | 202 | 2,802 |
| San Jose | 4,843 | 13,243 | 16,913 | 0 | 3,670 |
| Washington, DC | 5,481 | 17,498 | 19,552 | 80 | 2,134 |
| New York City | 35,361 | 44,324 | 44,086 | 985 | 747 |
| London | 25,228 | 26,850 | 26,122 | 728 | 0 |
| Paris | 10,159 | 16,814 | 16,085 | 854 | 125 |
| Bengaluru | 28,317 | 28,322 | 28,327 | 0 | 5 |
| George Town, Malaysia | 42 | 464 | 392 | 72 | 0 |
| Plymouth, England | 156 | 213 | 214 | 2 | 3 |
| Bonn | 408 | 2,586 | 2,586 | 46 | 46 |

At 20,633 of 25,132 origins, changing from 25 km to 30 minutes changes
which jobs appear. In 6,566 the switch both adds and removes postings.
In 86 of those, including Bonn, the count stays the same. In San
Francisco the net increase of 2,600 hides 202 postings lost in the
switch. Use the information button to see the overlap before deciding.

Previewing a limit leaves the results untouched. Switching units applies
the smallest limit that adds a matching job. In this unfiltered sample,
23,307 origins first gain a job at 30 minutes, 1,268 at 45 minutes and
524 at 60 minutes. The other 33 gain none. When no limit adds a job,
the first step is 25 km or 30 minutes. A shared link or explicit choice
takes precedence. Each unit retains its most recent positive limit while
the same city stays open. Search results, saved searches and shared links
keep a single limit.

## Keep the work offline

A full directed matrix for 26,348 towns would require 694,190,756
pairs. The same-country, 100 km test leaves 3,210,746 candidates before
routing. This bound excludes international journeys and unusually long
fast roads. A kilometre limit in search uses the same great-circle
distance. A driving limit uses a validated route in the chosen direction.

The 16 December road edition includes 3,198,737 directed paths in 133
countries and territories. Of these, 1,771,036 connect centres within
an hour in 121 markets. There are 25,132 possible starting towns for
these timed journeys. They contain 1,386,938 of the 1,399,500 postings
in the planning group. Another 289 towns can show a longer route on
inspection in Distance. A missing route gives no evidence that a drive
is possible. Keep the kilometre filter available everywhere.

With the [local build](BUILD.md), the combined time index occupies
9,003,008 bytes. The browser receives one row of times. The compressed
paths for all origins occupy 463,852,632 bytes across 43,727 objects.
The offline binary encoding saved 150,857,964 bytes compared with
gzipped JSON for the same paths. Each trip and vertex was compared
after decoding. Trips over an hour are
stored separately when that saves a meaningful transfer. The browser
never downloads the routing graph. A role change or a new job at an
existing location uses the same paths.

The [Valhalla matrix API](https://valhalla.github.io/valhalla/api/matrix/api-reference/)
lets the offline builder use the same rules across countries.
[OpenTimes](https://github.com/dfsnow/opentimes) offers precomputed US
Census travel times. Using that source would require a tested mapping
from Census points to Map centres and a check of its free-flow assumptions.
[Venn](https://www.venn.careers/smart-job-search/) is an example of a
job search built around commute limits. Here the available precision is
a town centre. Never promise a trip to a particular office or a departure
time.

## Storage in the worldwide trial

The visible street background and the job catalog can change independently.
Here are compressed object sizes in bytes for one release. Only the server
reads the separate time index. Source files, working space, retained older
releases, the app, logos and the job catalog are excluded.

| Component | Objects | Bytes |
| --- | ---: | ---: |
| Individual cells with detail | 279,333 | 865,528,455 |
| Grouped cells near catalogued towns | 103,805 | 1,367,359,436 |
| Geographic lookup sheets | 256 | 129,612 |
| Road paths | 43,727 | 463,852,632 |
| Public object bodies | 427,121 | 2,696,870,135 |
| Private time index | 1 | 9,003,008 |
| Combined | | 2,705,873,143 |

The background uses four zoom levels. Adding detail beyond current
hiring areas cost 378,837,054 bytes over the regional edition. Grouping
cells even in those extra areas would bring the total to about 3.84 GB.
A fresh local reconstruction of the global extension reproduced the same
content address, coverage plane and object inventory. Staging against
the retained inventory required zero object writes.

### Adding a town

Two tests removed one town from Spain, rebuilt the baseline and then
added it back with the original road graph and checkpoints. Repeating
the whole calculation independently gave identical time tables and route
files. The background stayed unchanged.

| Town restored | Changed origin networks | New road objects | Compressed bytes | Cached / full build |
| --- | ---: | ---: | ---: | ---: |
| Valladolid | 9 | 10 | 40,755 | 2.6 s / 32.3 s |
| Madrid | 48 | 62 | 458,861 | 7.6 s / 35.0 s |

These are local matrix runs on one machine with a prepared graph. Allow
separately for graph preparation, packing and publication. A normal job
refresh in towns already covered keeps all those files.

### What the browser actually loaded

We opened 70 cities across 40 countries and territories in fresh Chromium
contexts at each viewport. After opening a city, the test changed the
time limit or returned to City 304 times per viewport across those visits.
These are compressed response bodies for geographic detail, directories
and road geometry in bytes. The last column includes the initial visit.

| Viewport | Mean at open | Median at open | 95th percentile at open | Mean after exploring |
| --- | ---: | ---: | ---: | ---: |
| 390 × 844 | 114,141 | 96,576 | 254,356 | 228,086 |
| 1600 × 950 | 238,819 | 198,346 | 535,300 | 444,074 |

The mean route payload was 9,494 bytes. Changing the time limit reused
that origin's geometry. These figures exclude search results, images,
application files and HTTP headers. They describe a fixed test sample.
They cannot predict billed function time or the actual visitor mix.

A second local test opened Madrid, London and San Francisco in each of
mobile Chromium, mobile WebKit and desktop Firefox. All nine cases used
zero additional map and route body bytes in a fresh tab and again after
restarting with the same browser profile. A temporary WebKit session
without persistent caching downloaded the data again. Cache eviction,
private browsing, another device or a different map edition can cause a
new transfer. Job results are refreshed separately.

### Origins with no current postings

We added 424 public GeoNames population centres in Spain with at least
10,000 inhabitants and no entry in the catalog dictionary. Some centres
are districts. They represent possible starting points, not individual
households. The sample is useful for testing the service before there
is a local job. It gives no evidence about where users live.

| Estimated drive | Additional origins with access | Distinct destinations with jobs | Distinct eligible postings |
| --- | ---: | ---: | ---: |
| 30 minutes | 380 | 380 | 13,192 |
| 45 minutes | 420 | 422 | 13,458 |
| 60 minutes | 423 | 440 | 13,776 |

The last two columns are unions across all candidate origins. Postings
marked remote were excluded. The 100 km, same-market limit still applies.
These estimates describe trips between centres with no live traffic.

The [private reserve](BUILD.md#prepare-additional-origins-privately)
grew from 458 to 882 centres and from 14,448 to 51,450 directed candidate
pairs. The expanded SQLite file occupied 288,641,024 bytes locally.
Selecting all 882 centres would increase the compressed road objects from
3,526,456 to 10,275,660 bytes. Exporting just the original 458 produced
the same time index and identical keys for all 630 road objects.

In a local repeat, the exporter reused all 458 cached networks in 0.35 s.
Selecting Vitoria-Gasteiz as an additional centre reused 416 rows and
took 2.37 s. The resulting release needed 80 new road objects totalling
446,548 bytes. Each browser only requests the origin being explored.

The reserve pilot uses one route calculation per directed pair. Against
the earlier matrix for the original Spanish centres, 64 rounded times
changed, including 7, 5 and 6 differences in eligibility at 30, 45 and
60 minutes respectively. Treat migration between algorithms as a new
edition. The worldwide preview still uses the original matrix.

## Release checks

- Version each source extract, the routing rules and the city dictionary.
  Publish disjoint origin sets with complete destination coverage. Keep the
  previous edition for rollback. Share the dated town-to-town table with
  other search clients to avoid repeating the road build.
- Compare all radius results with the preview off. Verify all driving
  budgets by independently taking the union of city posting IDs. Check
  that an unsupported area still has the distance picker. Reopen a
  saved search and a public-style link on the same local edition.
- In this run the parity check exercised 101,684 radius selections at
  25,421 origins, 75,396 driving budgets and 935,900 preview examples.
  These checks validate filter logic. They do not measure traffic or
  validate a specific commute.
- Verify the [credit and downloads](README.md#attribution-and-release),
  the [HTTPS deployment](../../deploy/origin/verify-atlas.mjs) and both
  social image sizes. Search and social counts use the same time table.
  Public images do not contain the optional street or route drawings.
  Only the explicit release settings enable the atlas on a public site.
