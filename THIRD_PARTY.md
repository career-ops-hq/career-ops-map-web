# Attributions and distribution boundaries

## Geography

- [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) provides public-domain country boundaries at [1:50m](https://www.naturalearthdata.com/downloads/50m-cultural-vectors/50m-admin-0-countries-2/) and [administrative subdivisions at 1:10m](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-admin-1-states-provinces/). The map uses the [country GeoJSON](data/geo/world.geojson), rounded land rings, sampled globe points and simplified subdivision geometry. Administrative outlines are approximate.
- [GeoNames](https://www.geonames.org/export/) provides names, identifiers and coordinates under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [regional table](data/geo/regions.txt) comes from [admin1CodesASCII.txt](https://download.geonames.org/export/dump/admin1CodesASCII.txt). The fictional catalog uses a small selection of [cities1000](https://download.geonames.org/export/dump/cities1000.zip) coordinates, with names normalized and coordinates rounded. The subdivision lookup combines administrative identifiers with the Natural Earth outlines.
- [Place parsing](data/places.mjs) comes from the career-ops search-store contract, with its [MIT notice](data/LICENSE).

## Interface

- The raster flag sheets are rendered from [flag-icons 7.8.0](https://github.com/lipis/flag-icons) by Panayiotis Lipiridis. See the [MIT notice](public/flags-LICENSE.txt).
- The agent icons come from [LobeHub Icons](https://github.com/lobehub/lobe-icons). See the [MIT notice](experiments/story/agents/LICENSE).
- The included fonts use the SIL Open Font License 1.1. See [Inter](public/fonts/OFL.txt), [Instrument Serif](public/fonts/OFL-Instrument.txt) and [JetBrains Mono](public/fonts/OFL-jetbrains-mono.txt).
- The career-ops identity identifies this project. Product names and trademarks remain with their respective owners. Use of an icon does not imply endorsement.

## Inputs outside the source release

The production catalog, employer logos, banners, descriptive metadata, audit files, contributor portraits and soundtrack are separate inputs. No soundtrack, video or provider library of employer marks is distributed here. The demo draws its own sample marks. Review the rights and attribution requirements of any material you add to a deployment.

For pinned npm dependencies, see the [lockfile](package-lock.json) and each package’s license.
