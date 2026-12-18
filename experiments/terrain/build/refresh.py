"""Plan a catalog refresh without reading postings or opening a road graph.

Keep the last successfully built set of public town centres. A town can
lose its last job for a week. Retaining those roads makes them ready when
it returns. The live catalog controls visibility and the time reader checks
coordinates. To drop obsolete centres, start a fresh routing baseline.
"""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re

from drive import neighbourhoods


def centres(snapshot):
    """Validate identities before computing differences or building paths."""
    result = {}
    countries = set()
    for market in snapshot:
        code = market["country"]
        if not re.fullmatch(r"[A-Z]{2}", code) or code in countries:
            raise ValueError("Invalid or repeated country")
        countries.add(code)
        for town in market["towns"]:
            i, lat, lon = town["id"], town["lat"], town["lon"]
            if type(i) is not int or i <= 0 or i in result:
                raise ValueError("Invalid or repeated town")
            if (type(lat) not in (int, float) or type(lon) not in (int, float)
                    or not (-90 <= lat <= 90 and -180 <= lon <= 180)):
                raise ValueError("Invalid coordinates")
            result[i] = (code, lat, lon)
    return result


def group(points):
    markets = defaultdict(list)
    for i, (code, lat, lon) in sorted(points.items()):
        markets[code].append({"id": i, "lat": lat, "lon": lon})
    return dict(sorted(markets.items()))


def touched(towns, changed):
    """Include inbound sources on either side of a partition boundary."""
    # The candidate radius is symmetric. Road times are directed.
    if all(t["id"] in changed for t in towns):
        return {t["id"] for t in towns}
    reached = set()
    for source, neighbours in neighbourhoods(towns, changed):
        if source["id"] in changed:
            reached.add(source["id"])
            reached.update(t["id"] for t in neighbours)
    return reached


def plan(baseline, catalog):
    previous, active = centres(baseline), centres(catalog)
    if not active:
        raise ValueError("Empty catalog snapshot")
    old, new = group(previous), group(previous | active)
    added = active.keys() - previous.keys()
    moved = {i for i in active.keys() & previous.keys() if previous[i] != active[i]}
    changes = defaultdict(set)
    for i in added | moved:
        changes[active[i][0]].add(i)
        if i in previous:
            changes[previous[i][0]].add(i)
    countries = []
    for code, ids in sorted(changes.items()):
        before, after = old.get(code, []), new.get(code, [])
        # The previous neighbourhood matters when a centre moves away.
        # These IDs are for review. Actual reuse also depends on the
        # road edition, snapping and graph boundaries, so rerun the
        # normal partition builder instead of truncating its inputs.
        nearby = touched(before, ids) | touched(after, ids)
        countries.append(dict(country=code, changed=sorted(ids), nearby=sorted(nearby),
                              action="recheck" if after else "retire"))
    summary = dict(active=len(active), retained=len(previous.keys() - active.keys()),
                   added=len(added), moved=len(moved), markets=countries)
    return summary, [dict(country=code, towns=towns) for code, towns in new.items()]


def prepare(baseline, catalog, out):
    summary, snapshot = plan(baseline, catalog)
    out.mkdir()
    selected = {row["country"] for row in summary["markets"]}
    for market in snapshot:
        if market["country"] in selected:
            (out / (market["country"] + ".json")).write_text(json.dumps(market))
    (out / "plan.json").write_text(json.dumps(summary, indent=2))
    (out / "candidate.json").write_text(json.dumps(snapshot, separators=(",", ":")))
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path, help="Last verified snapshot or [] for an initial build")
    parser.add_argument("catalog", type=Path, help="Output of towns.mjs --all")
    parser.add_argument("out", type=Path, help="Fresh local folder")
    args = parser.parse_args()
    summary = prepare(json.loads(args.baseline.read_text()), json.loads(args.catalog.read_text()), args.out)
    print(json.dumps({**summary, "markets": [m["country"] for m in summary["markets"]]}))
