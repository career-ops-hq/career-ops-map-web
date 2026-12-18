# Attributions and distribution boundaries

## Geography

- [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) provides public-domain country boundaries at [1:50m](https://www.naturalearthdata.com/downloads/50m-cultural-vectors/50m-admin-0-countries-2/) and [administrative subdivisions at 1:10m](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-admin-1-states-provinces/). The map uses the [country GeoJSON](data/geo/world.geojson), rounded land rings, sampled globe points and simplified subdivision geometry. Administrative outlines are approximate.
- [GeoNames](https://www.geonames.org/export/) provides names, identifiers and coordinates under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [regional table](data/geo/regions.txt) comes from [admin1CodesASCII.txt](https://download.geonames.org/export/dump/admin1CodesASCII.txt). The fictional catalog uses a small selection of [cities1000](https://download.geonames.org/export/dump/cities1000.zip) coordinates, with names normalized and coordinates rounded. The subdivision lookup combines administrative identifiers with the Natural Earth outlines.
- [Place parsing](data/places.mjs) comes from the career-ops search-store contract, with its [MIT notice](data/LICENSE).

## Optional city map and driving estimates

- © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/) applies to the adapted geographic database. City features are extracted and simplified from [Protomaps](https://docs.protomaps.com/basemaps/downloads). Road geometry and approximate town-to-town times are calculated offline with [Valhalla](https://valhalla.github.io/valhalla/) from dated [Geofabrik](https://download.geofabrik.de/) road extracts.
- Selected landmark names, town identifiers and centre positions are adapted from [GeoNames](https://www.geonames.org/export/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The landmark symbols use [Maki](https://github.com/mapbox/maki) paths under CC0.
- On a deployment using these features, open **Code and licenses** on the map for the matching downloadable files, checksums and machine-readable travel times. The [release guide](deploy/origin/ATLAS.md) describes the format and display requirements. Preserve these source notices and the database licence when redistributing an atlas. The MIT licence covers the original software.

## Interface

- The raster flag sheets are rendered from [flag-icons 7.8.0](https://github.com/lipis/flag-icons) by Panayiotis Lipiridis. See the [MIT notice](public/flags-LICENSE.txt).
- The agent icons come from [LobeHub Icons](https://github.com/lobehub/lobe-icons). See the [MIT notice](experiments/story/agents/LICENSE).
- The included fonts use the SIL Open Font License 1.1. See [Inter](public/fonts/OFL.txt), [Instrument Serif](public/fonts/OFL-Instrument.txt) and [JetBrains Mono](public/fonts/OFL-jetbrains-mono.txt).
- The career-ops identity identifies this project. Product names and trademarks remain with their respective owners. Use of an icon does not imply endorsement.

## Inputs outside the source release

The production catalog, employer logos, banners, descriptive metadata, audit files, contributor portraits and soundtrack are separate inputs. No soundtrack, video or provider library of employer marks is distributed here. The demo draws its own sample marks. Review the rights and attribution requirements of any material you add to a deployment.

For pinned npm dependencies, see the [lockfile](package-lock.json) and each package’s license.
