"""Build the per-country province layer from Natural Earth 10m, without GDAL.

Run python3 subdivisions.py path/to/ne_10m_admin_1_states_provinces.zip
Optionally pass an updated GeoNames admin2Codes.txt as the second argument.
This refreshes the small checked-in crosswalk of shared administrative IDs.
The checked-in output makes downloads unnecessary for builds and visits.
"""

from collections import defaultdict
from hashlib import sha256
import gzip
import json
from math import cos, radians
from pathlib import Path
from struct import iter_unpack, unpack_from
import sys
from zipfile import ZipFile

SOURCE = "ne_10m_admin_1_states_provinces"
CHECKSUM = "efc59726337323058f9446210adc96673179cd344e053666ee3d28cb58ba2b05"
DESTINATION = Path(__file__).parent / "data/geo/subdivisions.json"


def rows(table):
    """The DBF is a fixed-width table in the same order as the shape records."""
    count, start, size = unpack_from("<IHH", table, 4)
    columns = []
    pos = 1  # record byte 0 is the delete flag
    for i in range(32, start - 1, 32):
        key = table[i:i+11].split(b"\0")[0].decode().lower()
        width = table[i+16]
        if key in ("iso_a2", "name", "name_en", "longitude", "latitude", "gn_id"):
            columns.append((key, pos, pos + width))
        pos += width
    if pos != size:
        raise ValueError("Unexpected record length")
    for offset in range(start, start + size * count, size):
        yield {key: table[offset+a:offset+b].split(b"\0")[0].decode().strip()
               for key, a, b in columns}


def shapes(data):
    """Read polygons and their rings, retaining shared vertices to 0.0001°."""
    offset = 100
    while offset < len(data):
        words, = unpack_from(">I", data, offset + 4)
        start = offset + 8
        offset = start + 2 * words
        kind, = unpack_from("<I", data, start)
        if kind != 5:
            raise ValueError("Expected Polygon")
        parts, points = unpack_from("<II", data, start + 36)
        cuts = (*unpack_from(f"<{parts}I", data, start + 44), points)
        xy = [(round(x * 10000), round(y * 10000))
              for x, y in iter_unpack("<dd", data[start+44+4*parts:offset])]
        yield [xy[a:b] for a, b in zip(cuts, cuts[1:])]


def labels(row, rings):
    """Interior alternatives for when a city card covers the main label.

    Intersect scanlines with all rings. Pairing intersections keeps the
    midpoint on land even if the polygon encloses a lake or another state.
    Keep the widest spans, spaced out so they cover different views.
    """
    south = min(y for r in rings for _, y in r)
    north = max(y for r in rings for _, y in r)
    lat = round(float(row['latitude'] or 0) * 10000)
    lon = round(float(row['longitude'] or 0) * 10000)
    ys = {south + (north - south) * (2*k + 1) // 18 for k in range(9)}
    if south < lat < north:
        ys.add(lat)
    candidates = []
    for y in sorted(ys):
        xs = sorted(a + (y-b)*(c-a)/(d-b) for ring in rings
                    for (a, b), (c, d) in zip(ring, ring[1:]) if (b > y) != (d > y))
        for lo, hi in zip(xs[::2], xs[1::2]):
            x = (lo + hi) / 2
            span = (hi - lo) * cos(radians(y / 10000))
            score = span
            if y == lat and lo < lon < hi:
                x = min(hi - .2*(hi-lo), max(lo + .2*(hi-lo), lon))
                score *= 1.8
            candidates.append((score, x, y, span))
    points = []
    for _, x, y, span in sorted(candidates, reverse=True):
        if points and (span < 1200 or any((x-i)**2 + (y-j)**2 < 2300**2 for i, j, _ in points)):
            continue
        points.append((x, y, span))
        if len(points) == 4:
            break
    if not points:
        return None
    return [row["name"] or row["name_en"], *[round(v / 10) for point in points for v in point]]


def simplify(path, tolerance):
    """Iterative Douglas-Peucker. Junctions never move relative to one another."""
    keep = {0, len(path)-1}
    work = [(0, len(path)-1)]
    while work:
        start, stop = work.pop()
        x, y = path[start]
        u, v = path[stop]
        scale = cos(radians((v+y) / 20000))
        dx, dy = (u-x)*scale, v-y
        length = dx*dx + dy*dy
        worst, index = tolerance**2, None
        for i in range(start+1, stop):
            px, py = (path[i][0]-x)*scale, path[i][1]-y
            t = max(0, min(1, (px*dx+py*dy)/length)) if length else 0
            error = (px-t*dx)**2 + (py-t*dy)**2
            if error > worst:
                worst, index = error, i
        if index is not None:
            keep.add(index)
            work.extend([(start, index), (index, stop)])
    result = []
    x, y = 0, 0
    for i in sorted(keep):
        a, b = [round(v / 10) for v in path[i]]
        if not result or (a, b) != (x, y):
            result.extend((a-x, b-y))
            x, y = a, b
    return result


def geo_codes(markets, update):
    """Keep only matching GeoNames feature IDs in the same country.

    The US uses administrative level 1 (states). Spain and several other
    places use level 2 (provinces). Never infer a region from a name.
    """
    available = {(code, row["gn_id"]) for code, regions in markets.items()
                 for row, _ in regions if row["gn_id"].isdigit()}
    folder = DESTINATION.parent
    second = folder / 'subdivision-admin2.tsv'
    if update:
        rows = [line.split('\t') for line in update.read_text(encoding="utf-8").splitlines()]
        codes = sorted((r[0], r[-1]) for r in rows if (r[0][:2], r[-1]) in available)
        if len(codes) < 800:
            raise ValueError("Incomplete GeoNames administrative codes")
        second.write_text(''.join(f'{key}\t{gid}\n' for key, gid in codes), encoding="utf-8")
    keys, cities = {}, defaultdict(list)
    for path in [folder / 'regions.txt', second]:
        for line in path.read_text(encoding="utf-8").splitlines():
            key, *_, gid = line.split('\t')
            keys[(key[:2], gid)] = key
    targets = {key for key in keys.values() if key.count('.') == 2}
    with ZipFile(folder / 'cities1000.zip') as archive:
        for line in archive.open('cities1000.txt'):
            r = line.decode().split('\t')
            key = '.'.join((r[8], r[10], r[11]))
            if key in targets:
                cities[key].append((int(r[0]), float(r[5])*1000, float(r[4])*1000))
    return keys, cities


def outside(points, polygons, lines):
    """Precompute only exceptions, e.g. a city centre on a simplified coast."""
    outlines = []
    for path in polygons:
        outline = []
        for ref in path:
            arc = lines[abs(ref)-1]
            pts = []
            x = y = 0
            for dx, dy in zip(arc[::2], arc[1::2]):
                x += dx
                y += dy
                pts.append((x, y))
            outline.extend(pts[:-1] if ref > 0 else pts[:0:-1])
        outlines.append(outline)
    for gid, x, y in points:
        inside = False
        for ring in outlines:
            a, b = ring[-1]
            for c, d in ring:
                if (b > y) != (d > y) and x < a + (y-b)*(c-a)/(d-b):
                    inside = not inside
                a, b = c, d
        if not inside:
            yield gid


def topology(regions, keys, cities):
    """Split rings at junctions. Store a shared arc once, in either direction.

    An edge between two departments must follow *exactly* the same vertices
    in the stroke and both fills. Simplifying entire polygons independently
    introduces fine gaps, especially at city zoom.
    """
    graph = defaultdict(set)
    for _, rings in regions:
        for ring in rings:
            for a, b in zip(ring, ring[1:]):
                if a != b:
                    graph[a].add(b)
                    graph[b].add(a)
    cuts = {p for p, neighbors in graph.items() if len(neighbors) != 2}
    index, arcs, shared, areas, names = {}, [], set(), [], []
    codes = defaultdict(list)
    for row, rings in regions:
        label = labels(row, rings)
        if not label or not label[0]:
            # A few unlabelled offshore polygons have no administrative name.
            continue
        key = keys.get((row["iso_a2"], row["gn_id"]))
        if key:
            codes[key].append(len(names))
        names.append(label)
        record = []
        for ring in rings:
            assert ring[0] == ring[-1]
            path = [a for a, b in zip(ring, ring[1:]) if a != b]
            if len(path) < 3:
                continue
            # A ring without a junction can be an island or an enclave.
            # Canonicalize its start so its neighbouring hole is recognized.
            pivots = [i for i, p in enumerate(path) if p in cuts]
            if not pivots:
                pivots = [path.index(min(path))]
            sides = []
            for start, end in zip(pivots, pivots[1:] + [pivots[0]]):
                arc = tuple(path[start:end+1] if start < end else path[start:] + path[:end+1])
                key = min(arc, arc[::-1])
                if key not in index:
                    arcs.append(key)
                    index[key] = len(arcs)
                else:
                    shared.add(index[key])
                sides.append(index[key] if key == arc else -index[key])
            record.append(sides)
        areas.append(record)

    inner = sorted(shared)
    outer = [i for i in range(1, len(arcs)+1) if i not in shared]
    # Large coastlines are already clipped by the world layer. Keep a
    # tighter tolerance on internal borders and raise it only where needed.
    for tolerance, coastline in [(13, 35), (16, 65), (22, 100), (35, 155), (55, 250)]:
        lines, ids, polygons = [], {}, []
        for i in inner + outer:
            path = simplify(arcs[i-1], tolerance if i in shared else coastline)
            if len(path) < 4:
                continue
            lines.append(path)
            ids[i] = len(lines)
        internal = sum(i in ids for i in inner)
        for area in areas:
            rings = []
            for sides in area:
                ring = [ids[abs(i)] * (1 if i > 0 else -1) for i in sides if abs(i) in ids]
                if sum(len(lines[abs(i)-1]) - 2 for i in ring) >= 6:
                    rings.append(ring)
            polygons.append(rings)
        admin, coastal = {}, {}
        for code, indices in codes.items():
            if len(indices) != 1:
                continue
            i = indices[0]
            if code.count('.') == 1:
                admin[code.split('.')[1]] = i
            elif code in cities:
                for city in outside(cities[code], polygons[i], lines):
                    coastal[city] = i
        result = {"lines": lines, "internal": internal, "labels": names, "regions": polygons,
                  "admin": admin, "coastal": coastal}
        payload = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode()
        if len(gzip.compress(payload, compresslevel=6)) < 74500:
            return result
    raise ValueError(f'Country payload too large in {regions[0][0]["iso_a2"]}')


def compile_regions(source, update=None):
    if sha256(source.read_bytes()).hexdigest() != CHECKSUM:
        raise ValueError("Expected the pinned Natural Earth 5.1.1 archive")
    with ZipFile(source) as archive:
        table = rows(archive.read(SOURCE + ".dbf"))
        polygons = shapes(archive.read(SOURCE + ".shp"))
    markets = defaultdict(list)
    for row, rings in zip(table, polygons, strict=True):
        code = row['iso_a2']
        if len(code) == 2 and code.isalpha():
            markets[code].append((row, rings))
    keys, cities = geo_codes(markets, update)
    result = {}
    for code, regions in sorted(markets.items()):
        if len(regions) < 2:
            continue
        area = topology(regions, keys, cities)
        if len(area["labels"]) >= 2:
            result[code] = area
    return result


if __name__ == "__main__":
    data = compile_regions(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else None)
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    DESTINATION.write_text(payload + "\n", encoding="utf-8")
    print(len(data), "countries and territories,", sum(len(v["labels"]) for v in data.values()), "labels")
