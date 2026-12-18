"""Private, optional road reserve for towns likely to appear in later catalogs.

Each directed pair is routed in isolation. Some matrix solvers change a
path when other destinations join a batch. Store the integer vertices
before merging or simplifying. Export only the requested town subset,
even if the local reserve contains many more towns.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
from contextlib import closing
from datetime import date
import gzip
from hashlib import sha256
from itertools import islice
import json
from multiprocessing import get_context
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory

from drive import band, close_enough, config, consistent_shape, locate, location, neighbourhoods, valid_drive
from refresh import centres
from road_shapes import encode, quantize, write_network
from row_cache import Checkpoints, graph_key


def connect(path, writable=False):
    mode = "rwc" if writable else "ro"
    return sqlite3.connect(path.resolve().as_uri() + "?mode=" + mode, uri=True)


def inventory(db):
    return {i: (lat, lon, street) for i, lat, lon, street in db.execute(
        "SELECT id,lat,lon,street FROM centres")}


def open_edition(db, country, day, fingerprint):
    # Keep one graph and one writer per reserve. Disallow activation
    # during a build, including one interrupted after moving a centre.
    db.execute("PRAGMA locking_mode=EXCLUSIVE")
    db.execute("BEGIN EXCLUSIVE")
    db.execute("CREATE TABLE IF NOT EXISTS edition (version, country, day, fingerprint, ready)")
    expected = (1, country, day, fingerprint)
    row = db.execute("SELECT * FROM edition").fetchone()
    if row:
        if row[:4] != expected:
            raise ValueError("Use a fresh reserve for a different country, road graph, date or router")
    else:
        db.execute("INSERT INTO edition VALUES(?,?,?,?,0)", expected)
        db.execute("CREATE TABLE centres (id INTEGER PRIMARY KEY,lat REAL,lon REAL,street INTEGER)")
        db.execute("""CREATE TABLE pairs (origin INTEGER, destination INTEGER, data BLOB NOT NULL,
                    PRIMARY KEY(origin,destination)) WITHOUT ROWID""")
        db.execute("CREATE INDEX incoming ON pairs(destination)")
    return inventory(db)


def record_centres(db, previous, points, matched):
    # NULL records a centre we could not connect. A street fallback can
    # change after a neighbour is added, even if its coordinates did not.
    street = {p["id"]: int(bool(p.get("street"))) for p in matched}
    with db:
        db.execute("UPDATE edition SET ready=0")
        for p in points:
            i = p["id"]
            value = (p["lat"], p["lon"], street.get(i))
            if previous.get(i) == value:
                continue
            # A missing centre can leave orphan pairs with unknown coordinates.
            db.execute("DELETE FROM pairs WHERE origin=? OR destination=?", (i, i))
            db.execute("INSERT OR REPLACE INTO centres VALUES(?,?,?,?)", (i, *value))


def missing(db, matched):
    for source, nearby in neighbourhoods(matched, None):
        done = {r[0] for r in db.execute("SELECT destination FROM pairs WHERE origin=?", (source["id"],))}
        pending = [p for p in nearby if p["id"] not in done]
        for j in range(0, len(pending), 48):
            yield source, pending[j:j + 48]


def route(actor, a, b):
    # The route response provides both the complete path and its cost.
    # No departure time. The OSRM response format reports metres and
    # seconds. Use the same ferry exclusion and snap limits as the matrix.
    result = actor.route({
        "locations": [location(a), location(b)], "costing": "auto",
        "costing_options": {"auto": {"exclude_ferries": True}},
        "units": "kilometers", "format": "osrm", "shape_format": "geojson",
        "directions_type": "none",
    })
    if result.get("warnings") or result.get("code") != "Ok":
        raise ValueError("Unexpected local route response")
    trip, = result["routes"]
    shape = trip["geometry"]
    coords = shape["coordinates"]
    if len(coords) < 2:
        return None, []
    leg = dict(time=trip["duration"], distance=trip["distance"]/1000, shape=shape,
               begin_lon=coords[0][0], begin_lat=coords[0][1],
               end_lon=coords[-1][0], end_lat=coords[-1][1])
    if not valid_drive(a, b, leg):
        return None, []
    if not consistent_shape(leg):
        raise ValueError(f"Check route length {a['id']} -> {b['id']}")
    path = quantize(shape)
    return band(a, b, leg), path if len(path) >= 2 else []


def solve(actor, a, b, router_error=()):
    # An unreachable pair is a known result. Only the router's explicit
    # no-path condition is cacheable. Other failures stop this build.
    try:
        minutes, path = route(actor, a, b)
    except router_error as error:
        if error.code != 442:
            raise
        minutes, path = None, []
    values = [a["id"], b["id"], minutes, encode(path)]
    data = json.dumps(values, separators=(",", ":"), allow_nan=False).encode()
    return a["id"], b["id"], gzip.compress(data, compresslevel=2, mtime=0)


def initialize(settings):
    global router
    from valhalla import Actor
    router = Actor(settings)


def solve_group(task):
    from valhalla import ValhallaError
    a, destinations = task
    return [solve(router, a, b, ValhallaError) for b in destinations]


def populate(db, tasks, workers, settings):
    task = next(tasks, None)
    if task is None:
        return 0
    count = 0
    with ProcessPoolExecutor(workers, mp_context=get_context("spawn"),
                             initializer=initialize, initargs=(settings,)) as pool:
        while task is not None:
            # Keep memory bounded. Each completed transaction is a
            # checkpoint, even if the graph process is stopped later.
            batch = [task, *islice(tasks, workers * 4 - 1)]
            with db:
                for results in pool.map(solve_group, batch):
                    db.executemany("INSERT INTO pairs VALUES(?,?,?)", results)
                    count += len(results)
            task = next(tasks, None)
    return count


def prepare(path, market, tiles, day, workers):
    from valhalla import Actor, __version__
    if not 1 <= workers <= 32:
        raise ValueError("Use 1–32 workers")
    centres([market])
    code = market["country"]
    key = graph_key(tiles, code, "direct-v1/" + __version__)
    with closing(connect(path, True)) as db:
        previous = open_edition(db, code, day, key)
        # Accumulate centres across refreshes. The export request is
        # always explicit and determines what leaves this database.
        places = {i: dict(id=i, lat=lat, lon=lon) for i, (lat, lon, _) in previous.items()}
        places.update((p["id"], p) for p in market["towns"])
        points = [dict(id=i, lat=p["lat"], lon=p["lon"]) for i, p in sorted(places.items())]
        if not points:
            raise ValueError("Empty centre list")
        settings = config(tiles)
        matched = list(locate(Actor(settings), points, points))
        record_centres(db, previous, points, matched)
        calculated = populate(db, missing(db, matched), workers, settings)
        total, = db.execute("SELECT count(*) FROM pairs").fetchone()
        with db:
            db.execute("UPDATE edition SET ready=1")
    return dict(centres=len(points), matched=len(matched), pairs=total,
                calculated=calculated, reused=total-calculated)


def unpack(blob, a, b):
    origin, target, minutes, deltas = json.loads(gzip.decompress(blob))
    if (origin != a["id"] or target != b["id"] or len(deltas) % 2
            or minutes is not None and (type(minutes) is not int or minutes not in range(5, 61, 5))):
        raise ValueError("Unexpected reserve entry")
    x = y = 0
    path = []
    it = iter(deltas)
    for dx, dy in zip(it, it):
        x, y = x + dx, y + dy
        path.append((x, y))
    if path and (len(path) < 2 or not close_enough(a, path[0][1]/1e5, path[0][0]/1e5)
                 or not close_enough(b, path[-1][1]/1e5, path[-1][0]/1e5)):
        raise ValueError("Unexpected reserve endpoints")
    return minutes, path


def project(db, market, folder, cache, destinations=None):
    expanded = centres([market])
    origins = None
    if destinations is not None:
        catalog = centres([destinations])
        if not catalog or destinations["country"] != market["country"]:
            raise ValueError("Expected a nonempty destination catalog for this market")
        for i, centre in catalog.items():
            if expanded.get(i) != centre:
                raise ValueError(f"Missing or moved catalog town {i} in expanded selection")
        origins = expanded.keys() - catalog.keys()
        if not origins:
            raise ValueError("No additional origins")
    version, country, day, fingerprint, ready = db.execute("SELECT * FROM edition").fetchone()
    if version != 1 or country != market["country"] or not ready:
        raise ValueError("Wrong or incomplete reserve")
    known = inventory(db)
    selected, rows = [], []
    for p in market["towns"]:
        old = known.get(p["id"])
        if not old or old[:2] != (p["lat"], p["lon"]):
            raise ValueError(f"Prepare new or moved town {p['id']} before exporting")
        if old[2] is not None:
            selected.append(p)
        elif origins is not None:
            # Keep coordinates for distance searches without inventing road access.
            rows.append([p["id"], p["lat"], p["lon"], []])
    coords = {p["id"]: [p["lon"], p["lat"]] for p in selected}
    routes, longer = [], []
    reused = 0
    for a, nearby in neighbourhoods(selected, origins):
        if origins is not None:
            if a["id"] not in origins:
                # Coordinate-only rows must not replace the catalog's checkpoints.
                rows.append([a["id"], a["lat"], a["lon"], []])
                continue
            # Restrict both the checkpoint identity and the network to catalog trips.
            nearby = [b for b in nearby if b["id"] in catalog]
        # A previous export may have simplified exactly these selected
        # journeys. Verify the input records before using its network.
        records = []
        digest = sha256(b"export-v1/" + fingerprint)
        for b in nearby:
            ids = a["id"], b["id"]
            entry = db.execute("SELECT data FROM pairs WHERE origin=? AND destination=?", ids).fetchone()
            if not entry:
                raise ValueError(f"Incomplete reserve for {ids}")
            digest.update(sha256(entry[0]).digest())
            records.append((b, entry[0]))
        checkpoint = Checkpoints(cache, digest.digest()) if cache else None
        hit = checkpoint and checkpoint.lookup(a, nearby, folder)
        if hit:
            row, key = hit
            reused += 1
        else:
            times, trips = [], []
            for b, blob in records:
                minutes, path = unpack(blob, a, b)
                if minutes:
                    times.append([b["id"], minutes])
                if path:
                    trips.append((b["id"], minutes, path))
            row = [a["id"], a["lat"], a["lon"], sorted(times)]
            key = write_network(folder, a["id"], trips, coords)
            if checkpoint:
                checkpoint.save(a, nearby, row, key, folder)
        rows.append(row)
        if key:
            routes.append([a["id"], key])
            if not row[-1]:
                longer.append(a["id"])
    if not routes:
        raise ValueError("No roads for this set of towns")
    data = dict(schema=1, country=country, asOf=day, rows=sorted(rows), routes=sorted(routes))
    if longer:
        data["distanceOnly"] = sorted(longer)
    return data, reused


def export(path, market, out, cache=None, destinations=None):
    folder = out.with_suffix(".routes")
    if out.suffix != ".json" or out.exists() or folder.exists():
        raise ValueError("Provide a fresh .json output and routes directory")
    with closing(connect(path)) as db, TemporaryDirectory(dir=out.parent) as temp:
        dest = Path(temp)/"routes"
        dest.mkdir()
        data, reused = project(db, market, dest, cache, destinations)
        manifest = Path(temp)/"manifest"
        manifest.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
        dest.rename(folder)
        manifest.rename(out)
    return dict(towns=len(data["rows"]), networks=len(data["routes"]),
                timed=sum(len(row[-1]) for row in data["rows"]), reused=reused)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reserve", type=Path)
    parser.add_argument("--towns", required=True, type=Path)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--tiles", type=Path, help="Extend private reserve with local graph")
    action.add_argument("--export", type=Path, help="Select current towns without opening a graph")
    parser.add_argument("--as-of", type=date.fromisoformat)
    parser.add_argument("--cache", type=Path, help="Local checkpoints for selected networks during export")
    parser.add_argument("--destinations", type=Path, help="Export only additional origins to this catalog")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    towns = json.loads(args.towns.read_text())
    if args.export:
        catalog = json.loads(args.destinations.read_text()) if args.destinations else None
        if args.destinations and not isinstance(catalog, dict):
            parser.error("Expected a destination market")
        result = export(args.reserve, towns, args.export, args.cache, catalog)
    else:
        if args.destinations:
            parser.error("--destinations applies to --export only")
        if args.cache:
            parser.error("--cache applies to --export only")
        if not args.as_of:
            parser.error("--tiles needs --as-of")
        result = prepare(args.reserve, towns, args.tiles, args.as_of.isoformat(), args.workers)
    print(json.dumps(result))
