"""Build one market's expanded centres and extra departure names offline."""
import argparse
from io import TextIOWrapper
import json
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from refresh import centres


FEATURES = {"PPL", "PPLA", "PPLA2", "PPLA3", "PPLA4", "PPLA5", "PPLC"}


def local_name(country, town_id, original):
    # GeoNames alternate names mix languages, historic names and noisy variants.
    # Only use the parts explicitly listed in the local display name.
    name = "Vitoria-Gasteiz" if (country, town_id) == ("ES", 3104499) else original
    parts = [part.strip() for part in original.split(" / ")]
    aliases = dict.fromkeys([original, *parts])
    return name, [alias for alias in aliases if alias and alias != name]


def departures(cities, catalog, minimum):
    if type(minimum) is not int or minimum < 0:
        raise ValueError("Expected a nonnegative population threshold")
    if not isinstance(catalog, dict) or not isinstance(catalog.get("towns"), list):
        raise ValueError("Expected a market with a towns array")
    known = centres([catalog])
    country = catalog["country"]
    extra = {}
    with ZipFile(cities) as archive:
        if archive.namelist().count("cities1000.txt") != 1:
            raise ValueError("Expected exactly one cities1000.txt")
        with archive.open("cities1000.txt") as stream, TextIOWrapper(stream, encoding="utf-8") as rows:
            for number, line in enumerate(rows, 1):
                fields = line.rstrip("\r\n").split("\t")
                if len(fields) != 19:
                    raise ValueError(f"Invalid cities1000.txt row {number}")
                if fields[8] != country or fields[6] != "P" or fields[7] not in FEATURES:
                    continue
                town_id = int(fields[0])
                # The catalog owns its coordinates even when GeoNames has moved.
                if town_id in known:
                    continue
                population = int(fields[14])
                original = fields[1].strip()
                lat, lon = float(fields[4]), float(fields[5])
                if (town_id <= 0 or not original or population < 0
                        or not (-90 <= lat <= 90 and -180 <= lon <= 180)):
                    raise ValueError(f"Invalid departure on row {number}")
                if population < minimum:
                    continue
                if town_id in extra:
                    raise ValueError(f"Repeated departure on row {number}")
                name, aliases = local_name(country, town_id, original)
                extra[town_id] = dict(id=town_id, country=country, name=name, region=fields[10],
                                      lat=round(lat, 5), lon=round(lon, 5), aliases=aliases,
                                      population=population)
    names = [extra[i] for i in sorted(extra)]
    towns = [dict(id=i, lat=lat, lon=lon) for i, (_, lat, lon) in known.items()]
    towns.extend(dict(id=p["id"], lat=p["lat"], lon=p["lon"]) for p in names)
    towns.sort(key=lambda p: p["id"])
    return dict(country=country, towns=towns), names


def write_outputs(outputs):
    # Exclusive creation also protects the inputs and catches aliased paths.
    # Remove only files created by this run if the second output fails.
    created = []
    try:
        for path, data in outputs:
            with path.open("x", encoding="utf-8", newline="\n") as stream:
                created.append(path)
                json.dump(data, stream, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
                stream.write("\n")
    except BaseException:
        for path in created:
            path.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cities", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--min-population", type=int, required=True)
    parser.add_argument("--towns", type=Path, required=True)
    parser.add_argument("--names", type=Path, required=True)
    args = parser.parse_args()
    try:
        market = json.loads(args.catalog.read_text(encoding="utf-8"))
        expanded, names = departures(args.cities, market, args.min_population)
        write_outputs([(args.towns, expanded), (args.names, names)])
    except (BadZipFile, KeyError, TypeError, ValueError, OSError) as error:
        parser.error(str(error))
