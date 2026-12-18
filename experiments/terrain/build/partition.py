"""Assign origins once, then cut overlapping road extracts for large countries.

Each part can be built, checked and retried independently. The *input towns*
for drive.py remain the country catalogue so a suburb on the far side of
a partition can still be a destination. This tool neither downloads roads
nor invokes a live routing service.
"""
import argparse
import json
from math import asin, cos, degrees, isfinite, pi, radians, sin
from pathlib import Path
import re


def bounds(points, km):
    """Enclose the great-circle neighbourhood of every departure point.

    The default 175 km includes a margin beyond the 100 km search horizon
    for road detours. An extract is not proof of connectivity. Keep both
    sides of the date line together if a region reaches the meridian.
    """
    if not points or not isfinite(km) or not 100 < km <= 500:
        raise ValueError("Provide some centres and more than 100 km of road coverage")
    lat = [p["lat"] for p in points]
    lon = [p["lon"] for p in points]
    if not all(-90 <= y <= 90 for y in lat) or not all(-180 <= x <= 180 for x in lon):
        raise ValueError("Bad town coordinates")
    phi = radians(max(map(abs, lat)))
    arc = km / 6371
    dx = 180 if phi + arc >= pi / 2 else degrees(asin(sin(arc) / cos(phi)))
    west, east = min(lon) - dx, max(lon) + dx
    if west < -180 or east > 180:
        west, east = -180, 180
    return [west, max(-90, min(lat) - degrees(arc)), east, min(90, max(lat) + degrees(arc))]


def partition(points, regions, served=()):
    """Half-open boxes share their edges. Reject accidental gaps and overlaps."""
    if not regions or any(not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", name) for name in regions):
        raise ValueError("Invalid region names")
    for w, s, e, n in regions.values():
        if not (-180 <= w < e <= 180 and -90 <= s < n <= 90):
            raise ValueError("Invalid region box")
    parts = {name: [] for name in regions}
    ids = {p["id"] for p in points}
    if len(ids) != len(points) or set(served) - ids:
        raise ValueError("Invalid origin list")
    for p in points:
        if p["id"] in served:
            continue
        def inside(box):
            w, s, e, n = box
            return (w <= p["lon"] and (p["lon"] < e or e == p["lon"] == 180)
                    and s <= p["lat"] and (p["lat"] < n or n == p["lat"] == 90))
        owners = [key for key, box in regions.items() if inside(box)]
        if len(owners) != 1:
            raise ValueError(f"Expected exactly one owner for {p['id']}, got {owners}")
        parts[owners[0]].append(p)
    return {name: part for name, part in parts.items() if part}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--towns", type=Path, required=True)
    parser.add_argument("--regions", type=Path, required=True, help="Name to [west, south, east, north] JSON")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--km", type=float, default=175, help="Road margin around each origin")
    parser.add_argument("--reuse", action="append", type=Path, default=[], help="Keep an existing JSON table")
    args = parser.parse_args()
    edition = json.loads(args.towns.read_text())
    points = edition["towns"]
    by_id = {p["id"]: p for p in points}
    served = set()
    for previous in args.reuse:
        table = json.loads(previous.read_text())
        if table.get("schema") != 1 or table.get("country") != edition["country"]:
            raise ValueError("Previous table must match this market")
        for town, lat, lon, links in table["rows"]:
            if (town not in by_id or (lat, lon) != (by_id[town]["lat"], by_id[town]["lon"])
                    or (links and town in served)):
                raise ValueError("Mismatched or duplicated previous origin")
            if links:
                served.add(town)
    regions = json.loads(args.regions.read_text())
    parts = partition(points, regions, served)
    cuts = [{"output": name + ".osm.pbf", "bbox": bounds(part, args.km)}
            for name, part in parts.items()]
    args.out.mkdir(parents=True)
    for name, part in parts.items():
        (args.out / (name + ".json")).write_text(json.dumps(sorted(p["id"] for p in part)))
        print(name, len(part), "origins")
    # osmium extract accepts this file directly. Its .pbf names are relative
    # to the working directory from which the extract command is run.
    (args.out / "extracts.json").write_text(json.dumps({"extracts": cuts}, indent=2) + "\n")


if __name__ == "__main__":
    main()
