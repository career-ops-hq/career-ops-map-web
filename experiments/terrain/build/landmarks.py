"""Select a few public landmarks without artwork or requests per city.

Consume an offline GeoNames country archive. Names remain in the source
language. Alternate spellings help prioritize established local references,
but are not a measure of visitor counts or popularity.
"""
from collections import defaultdict
from io import TextIOWrapper
from math import asinh, floor, pi, radians, tan
from pathlib import Path
import re
import unicodedata
from zipfile import ZipFile

# Geographical features only. A commercial building is never evidence
# of a vacancy there. Keep this table independent of the job catalogue.
FEATURES = {
    "BDG": "bridge", "CSTL": "castle", "PAL": "castle",
    "STDM": "stadium", "MUS": "museum", "UNIV": "college",
    "MNMT": "sight", "ARCH": "sight", "CH": "sight", "TOWR": "sight",
    "TMPL": "sight", "OPRA": "sight", "OBPT": "sight",
}


def points(archive: Path):
    country = archive.stem
    if not re.fullmatch(r"[A-Z]{2}", country):
        raise ValueError("Expected the original GeoNames country file, e.g. ES.zip")
    with ZipFile(archive) as source, source.open(country + ".txt") as member:
        for line in TextIOWrapper(member, encoding="utf-8"):
            row = line.rstrip("\n").split("\t")
            if len(row) < 9 or row[8] != country or row[6] != "S":
                continue
            icon = FEATURES.get(row[7])
            if not icon:
                continue
            names = {name.casefold() for name in row[3].split(",") if name.strip()}
            name = unicodedata.normalize("NFC", row[1]).strip()
            if (not names or not 2 <= len(name) <= 42 or
                    any(unicodedata.category(c).startswith("C") for c in name)):
                continue
            lat, lon = map(float, row[4:6])
            if -85 < lat < 85 and -180 <= lon < 180:
                yield lon, lat, icon, name, min(90, len(names))


def anchors(archives, keys):
    labels = defaultdict(list)
    for archive in archives:
        for lon, lat, icon, name, rank in points(archive):
            for z in (9, 10):
                # Small map views need only the most distinctive references.
                if z == 9 and rank < 4:
                    continue
                x = (lon / 360 + .5) * 2**z
                y = (1 - asinh(tan(radians(lat))) / pi) * 2**(z-1)
                key = f"{z}-{floor(x)}-{floor(y)}"
                if key not in keys:
                    continue
                u = floor((x - floor(x)) * 4096)
                v = floor((y - floor(y)) * 4096)
                labels[key].append((icon, u, v, name, rank))
    # Bound tile size even for very dense cities. At most one candidate
    # per small square. Final placement happens against the actual job pins.
    result = {}
    for key, places in labels.items():
        seen = set()
        chosen = []
        for p in sorted(places, key=lambda a: (-a[4], a[3], a[1], a[2])):
            tile = (p[1] // 96, p[2] // 96)
            if tile not in seen:
                seen.add(tile)
                chosen.append(p)
                if len(chosen) == 40:
                    break
        result[key] = chosen
    return result
