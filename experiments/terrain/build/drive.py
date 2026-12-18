"""Build a static city-to-city driving table. Only this offline step needs OSM.

The algorithm queries one origin at a time, keeping destinations out to the
explorer's own 100 km horizon. Snap checks reject towns outside a regional
extract. Do not treat missing places or missing paths as zero-minute drives.
"""
import argparse
from datetime import date
import json
from math import asin, ceil, cos, hypot, isfinite, radians, sin, sqrt
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from road_shapes import quantize, write_network
from row_cache import Checkpoints, graph_key


def distance(a, b):
    # Match the search horizon in search-geography.mjs, including near
    # the date line. These are metres, used only to prune pairs and
    # validate snaps. Never convert a straight line to a driving time.
    h = (sin(radians(a["lat"] - b["lat"]) / 2) ** 2 +
         cos(radians(a["lat"])) * cos(radians(b["lat"])) *
         sin(radians(a["lon"] - b["lon"]) / 2) ** 2)
    return 12742000 * asin(sqrt(min(1, h)))


def close_enough(point, lat, lon):
    return distance(point, {"lat": lat, "lon": lon}) <= 750


def valid_drive(a, b, leg):
    # A regional extract can snap an out-of-bounds destination to a road
    # many km away. Check both ends of each directed journey independently.
    t = leg.get("time")
    return (t is not None and isfinite(t) and t > 0
            and close_enough(a, leg["begin_lat"], leg["begin_lon"])
            and close_enough(b, leg["end_lat"], leg["end_lon"]))


def band(a, b, leg):
    if not valid_drive(a, b, leg) or leg["time"] > 3600:
        return None
    return 5 * ceil(leg["time"] / 300)


def locate(actor, points, country=None):
    """Keep centres in this extract. Do not start a car on an isolated track.

    A GeoNames centre can fall beside a parking aisle, a field track or
    an unconnected service road. Only reconsider these if the first snap
    has no usable commute in either direction. Never move the town itself.
    """
    for p in points:
        result, = actor.locate({"locations": [location(p)], "costing": "auto", "verbose": True})
        edges = [edge for edge in result.get("edges") or ()
                 if close_enough(p, edge["correlated_lat"], edge["correlated_lon"])]
        if not edges:
            continue
        service_only = all(edge.get("edge", {}).get("classification", {}).get("classification")
                           == "service_other" for edge in edges)
        if service_only and country is not None and try_street(actor, p, country):
            yield dict(p, street=True)
        else:
            yield p


def location(p):
    # A town centre can land on a one-way dead end at the edge of a
    # pedestrian area (Sitges, for example). Let the router consider
    # nearby streets in either direction. band() still checks both snaps.
    loc = {"lat": p["lat"], "lon": p["lon"], "radius": 150}
    if p.get("street"):
        # The alternate must be an ordinary street. A motorway running
        # through a town may be nearby but have no local entrance.
        loc["search_filter"] = {"min_road_class": "residential", "max_road_class": "primary"}
    return loc


def try_street(actor, point, country):
    """Confirm a useful alternative, without relaxing the endpoint or ferry rules.

    Check the full candidate neighbourhood so partitioning does not turn a
    destination-only town into a false gap. Start with the nearest towns.
    The two quick one-to-many probes usually finish after the first group.
    """
    candidates = sorted((distance(point, p), p["id"], p) for p in country
                        if abs(point["lat"] - p["lat"]) <= 1 and p["id"] != point["id"])
    if not candidates or candidates[0][0] > 25000:
        return False

    def connects(p, group, reverse=False):
        a, b = [location(p)], [location(t) for t in group]
        data = actor.matrix({"sources": b if reverse else a, "targets": a if reverse else b,
                             "costing": "auto", "costing_options": {"auto": {"exclude_ferries": True}},
                             "units": "kilometers"})
        if data.get("warnings"):
            raise ValueError(f"Check access options: {data['warnings']}")
        rows = data["sources_to_targets"]
        if len(rows) != (len(group) if reverse else 1) or any(
                len(r) != (1 if reverse else len(group)) for r in rows):
            raise ValueError("Incomplete street access probe")
        for i, t in enumerate(group):
            x, y = (i, 0) if reverse else (0, i)
            leg = rows[x][y]
            if (leg["from_index"], leg["to_index"]) != (x, y):
                raise ValueError("Unexpected street access order")
            begin, end = (t, p) if reverse else (p, t)
            if band(begin, end, leg):
                return True
        return False

    close = [p for d, _, p in candidates if d <= 100000]
    def groups(towns):
        # Most candidates have a link to their nearest few neighbours.
        # Avoid routing to 128 towns just to establish that they do.
        yield towns[:4]
        for i in range(4, len(towns), 128):
            yield towns[i:i + 128]

    if any(connects(point, group) for group in groups(close)):
        return False
    street = dict(point, street=True)
    near = [p for d, _, p in candidates if d <= 25000]
    if not any(connects(street, group) for group in groups(near)):
        return False
    return not any(connects(point, group, reverse=True) for group in groups(close))


def subset(points, hubs, km):
    """Keep publishable origins separate from their 100 km destination halo."""
    if not hubs:
        return points, None
    by_id = {p["id"]: p for p in points}
    if set(hubs) - by_id.keys() or not (0 <= km <= 500):
        raise ValueError("Invalid origin or region size")
    # Use the same great-circle formula for both cuts, including across
    # the date line. A second hub may overlap the first.
    anchors = [by_id[i] for i in set(hubs)]
    pool = [p for p in points if any(distance(p, a) <= (km + 100) * 1000 for a in anchors)]
    centres = [p for p in pool if any(distance(p, a) <= km * 1000 for a in anchors)]
    candidates = [p for p in pool if any(distance(p, a) <= 100000 for a in centres)]
    return candidates, {p["id"] for p in centres}


def neighbourhoods(points, origins):
    """Yield directed searches, including empty rows for destination-only towns."""
    ordered = sorted(points, key=lambda p: p["lat"])
    left = 0
    for a in ordered:
        if origins is not None and a["id"] not in origins:
            # Endpoints participate in coordinate checks only. Their own
            # 100 km neighbourhood extends beyond this build's boundary.
            yield a, []
            continue
        while ordered[left]["lat"] < a["lat"] - 1:
            left += 1
        nearby = []
        for i in range(left, len(ordered)):
            b = ordered[i]
            if b["lat"] > a["lat"] + 1:
                break
            if a["id"] != b["id"] and distance(a, b) <= 100000:
                nearby.append(b)
        yield a, nearby


def regional_points(points, ids):
    """A partition owns its origins, but every origin keeps its full horizon.

    Never cut the set of destinations at a state border or a tile edge. We
    do this on the full country catalogue before consulting a regional graph.
    """
    if not ids or any(type(i) is not int for i in ids) or len(set(ids)) != len(ids):
        raise ValueError("Expected distinct integer origin IDs")
    origins = set(ids)
    if origins - {p["id"] for p in points}:
        raise ValueError("Unknown origin")
    needed = origins.copy()
    for _, nearby in neighbourhoods(points, origins):
        needed.update(p["id"] for p in nearby)
    return [p for p in points if p["id"] in needed], origins


def consistent_shape(leg):
    """Compare the full-resolution line with the distance the router charged.

    Do this before rounding and simplification. A few dense matrices return
    a backtracking line past a motorway exit even when the reported route
    length is correct. Straight-line distance cannot detect this. A real
    detour around a bay should pass as long as it agrees with the router.
    """
    km = leg.get("distance")
    if km is None or not isfinite(km) or km < 0:
        return False
    shape = leg.get("shape")
    if not isinstance(shape, dict) or shape.get("type") != "LineString":
        return False
    points = shape.get("coordinates")
    if not points or len(points) < 2:
        return False
    # Short segments between consecutive road vertices. Allow for the
    # router's earth radius, rounding and very short snapped approaches.
    x, y = points[0]
    length = 0
    for u, v in points[1:]:
        dx = abs(u - x)
        if dx > 180:
            dx = 360 - dx
        length += hypot(dx * cos(radians((v + y) / 2)), v - y)
        x, y = u, v
    return abs(radians(length) * 6371 - km) <= max(.075, .015 * km)


def confirmed_by_route(actor, a, b, leg, request):
    """Check a changed time band against a direct drive with the same options."""
    result = actor.route({
        "locations": [location(a), location(b)],
        "costing": request["costing"], "costing_options": request["costing_options"],
        "units": request["units"],
    })
    summary = result.get("trip", {}).get("summary", {})
    seconds, km = summary.get("time"), summary.get("length")
    if (result.get("warnings") or not seconds or not isfinite(seconds) or seconds < 0
            or not km or not isfinite(km) or km < 0):
        return False
    return (ceil(seconds / 300) == ceil(leg["time"] / 300)
            and abs(leg["distance"] - km) <= max(.075, .015 * km))


def individual_drive(actor, a, b, request):
    """Retry one destination with exactly the same routing options."""
    result = actor.matrix({**request, "targets": [location(b)]})
    if result.get("warnings"):
        return None
    (single,), = result["sources_to_targets"]
    if (single["from_index"] == single["to_index"] == 0
            and valid_drive(a, b, single) and consistent_shape(single)):
        return single
    return None


def checked_journey(actor, a, b, leg, request):
    if consistent_shape(leg):
        return leg
    # Batches can return a duration for one path and vertices for another.
    # Retry only that pair. If even the rounded time changes, require a
    # direct route to confirm both distance and time before replacing both.
    if len(request["targets"]) > 1:
        single = individual_drive(actor, a, b, request)
        if single:
            before, after = band(a, b, leg), band(a, b, single)
            if before == after:
                print(f"Recovered road {a['id']} -> {b['id']} in the same time band", flush=True)
                return single
            if confirmed_by_route(actor, a, b, single, request):
                print(f"Corrected drive {a['id']} -> {b['id']} from {before} to {after}", flush=True)
                return single
    print(f"Omitting inconsistent road {a['id']} -> {b['id']}", flush=True)
    return None


def long_loop(points):
    """Flag a return to the same metre after at least 3 km of driving."""
    # The set test skips the second traversal for ordinary routes. A
    # large distance around a bay without revisiting a vertex is fine.
    if len(points) == len(set(points)):
        return False
    start = {points[0]: 0}
    metres = 0
    x, y = points[0]
    for u, v in points[1:]:
        dx = abs(x - u)
        metres += 1.11195 * hypot(min(dx, 36000000 - dx) * cos(radians((y + v) / 200000)), y - v)
        if metres - start.setdefault((u, v), metres) >= 3000:
            return True
        x, y = u, v
    return False


def review_loop(actor, a, b, leg, request, path):
    # A matrix can charge for a needless turn as well as draw it. For
    # example Sunman to Dillsboro contained a 13 km loop. A legal turn
    # can also be necessary. Never edit the line or subtract time by hand.
    if len(request["targets"]) > 1 and leg["distance"] >= 3 and long_loop(path):
        single = individual_drive(actor, a, b, request)
        if (single and single["distance"] <= leg["distance"] - 1
                and single["time"] <= leg["time"] - 60):
            alternative = quantize(single["shape"])
            if not long_loop(alternative) and confirmed_by_route(actor, a, b, single, request):
                print(f"Verified shorter drive {a['id']} -> {b['id']} "
                      f"from {band(a, b, leg)} to {band(a, b, single)}", flush=True)
                return single, alternative
    return leg, path


def journey_row(actor, a, nearby, with_routes):
    """Always calculate a complete origin in one process, never per branch."""
    durations, journeys = [], []
    # No start time, transit, traffic feed, live server or ferry links.
    # Keep the query bounded even around very dense capitals.
    for start in range(0, len(nearby), 128):
        group = nearby[start:start + 128]
        request = {"sources": [location(a)], "targets": [location(b) for b in group],
                   "costing": "auto", "costing_options": {"auto": {"exclude_ferries": True}},
                   "units": "kilometers"}
        # The travel band and geometry must describe the very same
        # itinerary. A second route call could choose a different road.
        if with_routes:
            request["shape_format"] = "geojson"
        data = actor.matrix(request)
        if data.get("warnings"):
            raise ValueError(f"Check routing options: {data['warnings']}")
        legs, = data["sources_to_targets"]
        if len(legs) != len(group):
            raise ValueError("Incomplete matrix")
        for i, (b, leg) in enumerate(zip(group, legs)):
            if leg["to_index"] != i or leg["from_index"] != 0:
                raise ValueError("Unexpected matrix order")
            if not valid_drive(a, b, leg):
                continue
            if with_routes:
                leg = checked_journey(actor, a, b, leg, request)
                if leg is None:
                    continue
                leg, path = review_loop(actor, a, b, leg, request, quantize(leg["shape"]))
            minutes = band(a, b, leg)
            if minutes:
                durations.append([b["id"], minutes])
            # The distance tab also covers valid roads over one hour.
            # Preserve their geometry for inspection only. A null band
            # never enters the search matrix or any drive-time totals.
            if not with_routes:
                continue
            if len(path) < 2:
                continue
            for place, (x, y) in ((a, path[0]), (b, path[-1])):
                if not close_enough(place, y / 100000, x / 100000):
                    raise ValueError(f"Unexpected road endpoint for {place['id']}")
            journeys.append((b["id"], minutes, path))
    return [a["id"], a["lat"], a["lon"], sorted(durations)], journeys


def matrix(actor, points, origins=None, save_routes=None):
    rows = []
    for a, nearby in neighbourhoods(points, origins):
        row, journeys = journey_row(actor, a, nearby, save_routes is not None)
        # A town can have real roads within 100 km but no destination
        # inside an hour. Distance can still trace the requested journey.
        if journeys:
            save_routes(a["id"], journeys)
        rows.append(row)
    return sorted(rows)


def init_builder(settings, folder, centres, cache):
    # A native actor owns its own tile cache. Construct it *after* spawn,
    # never copy native threads or file descriptors from the parent.
    from valhalla import Actor
    global builder
    builder = Actor(settings), folder, centres, cache


def build_origin(task):
    actor, folder, centres, cache = builder
    a, nearby = task
    try:
        if nearby and cache:
            previous = cache.lookup(a, nearby, folder)
            if previous:
                return *previous, True
        row, journeys = journey_row(actor, a, nearby, folder is not None)
        # Keep high-resolution road shapes local to the worker. Only the small
        # row and content key cross the process boundary, even for London.
        key = write_network(folder, a["id"], journeys, centres) if journeys else None
        if nearby and cache:
            cache.save(a, nearby, row, key, folder)
        return row, key, False
    except Exception as error:
        raise RuntimeError(f"Unable to build origin {a['id']}") from error


def parallel_matrix(settings, points, origins, folder, workers, cache=None):
    from multiprocessing import get_context
    centres = {p["id"]: [p["lon"], p["lat"]] for p in points}
    rows, routes = [], []
    # Unordered dispatch balances dense metro areas against rural towns.
    # Sorting by ID after collection keeps the output byte-for-byte stable.
    reused = 0
    with get_context("spawn").Pool(workers, init_builder, (settings, folder, centres, cache)) as pool:
        tasks = neighbourhoods(points, origins)
        for row, key, hit in pool.imap_unordered(build_origin, tasks):
            reused += hit
            rows.append(row)
            if key:
                routes.append([row[0], key])
            if len(rows) % 100 == 0:
                print(f"{len(rows)}/{len(points)} rows", flush=True)
    if cache:
        print(f"Reused {reused} origin rows", flush=True)
    return sorted(rows), sorted(routes)


def config(folder):
    from valhalla import get_config
    settings = get_config(tile_dir=folder, tile_extract="")
    settings["service_limits"]["allow_hard_exclusions"] = True
    # In a mixed batch (e.g. Honolulu and a second island) Loki's
    # preflight can reject *every* destination with #170. Let the road
    # matrix resolve each pair instead. Unreachable legs have no time.
    # The ferry exclusion and both 750 m endpoint checks still apply.
    settings["loki"]["use_connectivity"] = False
    settings["mjolnir"].update(concurrency=3, include_pedestrian=False, include_bicycle=False,
                               include_driveways=False, include_platforms=False, include_construction=False)
    return settings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--tiles", type=Path, help="Reuse a prebuilt Valhalla graph")
    source.add_argument("--pbf", type=Path, nargs="+", help="OSM extracts with disjoint coverage")
    parser.add_argument("--towns", type=Path, required=True)
    parser.add_argument("--as-of", type=date.fromisoformat, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--routes", action="store_true", help="Also write one compressed road network per origin")
    parser.add_argument("--workers", type=int, default=1, help="Local worker processes, default 1")
    parser.add_argument("--cache", type=Path, help="Reuse unchanged origins in a local checkpoint directory")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--origins", type=Path, help="JSON array of origin IDs owned by this extract")
    selection.add_argument("--origin", action="append", type=int, help="GeoNames hub ID, repeatable")
    parser.add_argument("--km", type=float, default=0, help="Include origins this far from any hub")
    args = parser.parse_args()
    if not 1 <= args.workers <= 32:
        parser.error("--workers must be between 1 and 32")
    if args.cache and not (args.tiles and args.routes):
        parser.error("--cache requires --tiles and --routes")
    if args.km and not args.origin:
        parser.error("--km needs at least one --origin")
    if args.out.exists():
        parser.error("Choose a fresh output file")
    from valhalla import Actor
    edition = json.loads(args.towns.read_text())
    points = edition["towns"]
    if not points or any(not (-90 <= p["lat"] <= 90 and -180 <= p["lon"] <= 180) for p in points):
        raise ValueError("Missing or invalid town centres")
    if len({p["id"] for p in points}) != len(points):
        raise ValueError("Duplicate town ID")
    if args.origins:
        points, origins = regional_points(points, json.loads(args.origins.read_text()))
    else:
        points, origins = subset(points, args.origin, args.km)
    routes = []
    centres = {p["id"]: [p["lon"], p["lat"]] for p in points}
    folder = args.out.with_suffix(".routes")
    if args.routes:
        folder.mkdir()

    def save_routes(origin, journeys):
        name = write_network(folder, origin, journeys, centres)
        if name:
            routes.append([origin, name])

    with TemporaryDirectory(dir=args.out.parent) as temp:
        settings = config(args.tiles or temp)
        if args.pbf:
            # The graph and build scratch files stay outside the web root.
            # Build from an extract covering the routes, including borders.
            path = Path(temp) / "build.json"
            path.write_text(json.dumps(settings))
            subprocess.run(["valhalla_build_tiles", "-c", path, *args.pbf], check=True)
        actor = Actor(settings)
        matched = list(locate(actor, points, edition["towns"]))
        adjusted = [p["id"] for p in matched if p.get("street")]
        if adjusted:
            print("Isolated service roads replaced by nearby streets:", *adjusted, flush=True)
        if args.origin and set(args.origin) - {p["id"] for p in matched}:
            raise ValueError("A requested hub is missing from this extract")
        cache = None
        if args.cache:
            from valhalla import __version__
            cache = Checkpoints(args.cache, graph_key(args.tiles, edition["country"], __version__))
        if args.workers == 1 and not cache:
            rows = matrix(actor, matched, origins, save_routes if args.routes else None)
        else:
            del actor
            rows, routes = parallel_matrix(settings, matched, origins,
                                           folder if args.routes else None, args.workers, cache)
    links = sum(len(r[-1]) for r in rows)
    if not links and not routes:
        raise ValueError("No roads connecting these towns")
    payload = {"schema": 1, "country": edition["country"], "asOf": args.as_of.isoformat(), "rows": rows}
    if routes:
        payload["routes"] = sorted(routes)
        # A destination can also have an empty row. Declare ownership
        # explicitly so a leftover key cannot turn one into an origin.
        timed = {i for i, _, _, times in rows if times}
        distance_only = sorted(i for i, _ in routes if i not in timed)
        if distance_only:
            payload["distanceOnly"] = distance_only
    with args.out.open("x", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"), allow_nan=False)
    print(f"{len(rows)}/{len(points)} centres on graph, {links} directed pairs, {args.out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
