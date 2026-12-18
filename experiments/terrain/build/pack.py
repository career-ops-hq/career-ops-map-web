"""Clip, merge and simplify the selected vector layers. No city artwork.

Usage: python pack.py WORK_DIR OUTPUT_DIR COVERAGE.json [ES.zip GB.zip ...]
                      [--reuse-from PREVIOUS_DIR] [--workers N]
Coverage is an object of ISO codes, each with a list of [west,south,east,north]
boxes. Use a fresh destination. The source and derived data stay outside Git.
"""
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
from pathlib import Path
import argparse
import gzip
import json
import math
import sys
import zlib
import shapely
from shapely import unary_union, make_valid, box, line_merge
from shapely.geometry import Polygon, LineString
from shapely.geometry.polygon import orient
from landmarks import anchors

BOUNDS = box(0, 0, 4096, 4096)
LINE = {3: (4.5, 720), 4: (4, 28), 5: (7, 86), 11: (4, 45)}
POLYGON = {1: (2.7, 1100), 2: (7, 10500), 6: (2.4, 140), 7: (2.4, 140),
           8: (6.2, 4400), 9: (6, 4200), 10: (6, 6100)}
ICONS = ["rail", "air", "road", "river", "district", "sight",
         "bridge", "castle", "stadium", "museum", "college"]


def parts(g, kind):
    if g.geom_type == kind:
        if not g.is_empty:
            yield g
    else:
        for i in getattr(g, "geoms", ()):
            yield from parts(i, kind)


def groups(raw):
    result = defaultdict(list)
    for k, kind, paths in raw:
        if kind == 2:
            result[k].extend(LineString(s) for s in paths if len(s) >= 2)
            continue
        # The outer rings in a vector tile are clockwise in screen space.
        outer = None
        holes = []
        for p in paths:
            if len(p) < 3:
                continue
            area = sum(a*d-b*c for (a,b), (c,d) in zip(p,p[1:]+p[:1]))
            if area > 0:
                if outer:
                    result[k].append(Polygon(outer,holes))
                outer, holes = p, []
            elif area < 0 and outer:
                holes.append(p)
        if outer:
            result[k].append(Polygon(outer,holes))
    return result


def merged_polygons(items):
    fixed = (g if g.is_valid else make_valid(g) for g in items)
    return unary_union([p for g in fixed for p in parts(g, "Polygon")])


def simplified(groups):
    # Protected areas include marine reserves. Painting their full outline
    # as a park would turn the ocean green off California and other coasts.
    # Do this once offline, leaving bridges and roads free to cross water.
    sea = merged_polygons(groups[6]) if groups.get(2) and groups.get(6) else None
    for k, items in groups.items():
        if not items:
            continue
        if k in LINE:
            tolerance, minimum = LINE[k]
            lines = line_merge(unary_union(items)).simplify(tolerance, preserve_topology=False).intersection(BOUNDS)
            ls = [line.coords for line in parts(lines, "LineString") if line.length >= minimum]
            if ls:
                yield k, 2, ls
        else:
            tolerance, minimum = POLYGON[k]
            polygons = sea if k == 6 and sea is not None else merged_polygons(items)
            if k == 2 and sea is not None:
                polygons = polygons.difference(sea)
            outline = polygons.simplify(tolerance, preserve_topology=True)
            clipped = (outline if outline.is_valid else make_valid(outline)).intersection(BOUNDS)
            for poly in parts(clipped, "Polygon"):
                if poly.area < minimum:
                    continue
                g = orient(poly, 1)
                yield k, 3, [g.exterior.coords]+[h.coords for h in g.interiors if Polygon(h).area > minimum]


def pack(shapes, labels):
    b = bytearray()

    def put(n):
        while n >= 128:
            b.append((n & 127) | 128)
            n >>= 7
        b.append(n)

    def signed(n):
        put(n*2 if n >= 0 else -2*n-1)

    for k, t, paths in shapes:
        put(k)
        put(t)
        put(4096)
        put(len(paths))
        for line in paths:
            put(len(line))
            u = v = 0
            for x, y in line:
                x, y = round(x), round(y)
                signed(x-u)
                signed(y-v)
                u, v = x, y
    # Keep one high-priority candidate per name. The client also avoids
    # duplicate labels across adjacent tiles and occupied job markers.
    seen = set()
    for icon, x, y, label, priority in sorted(labels, key=lambda a: -a[-1]):
        if (icon,label) in seen:
            continue
        seen.add((icon,label))
        text = label.encode("utf-8")
        put(0)
        put(ICONS.index(icon))
        put(x)
        put(y)
        put(max(0,priority))
        put(len(text))
        b.extend(text)
    return bytes(b)


# Reuse is optional. This sidecar never goes to the static host. Entries
# for a finished cell are also valid when the previous build was interrupted.
# A compressed source timestamp is irrelevant; landmark data and the exact
# simplifier, geometry library and encoder all contribute to the key.
def recipe():
    versions = (sys.version, shapely.__version__, shapely.geos_version_string, zlib.ZLIB_RUNTIME_VERSION)
    return sha256(Path(__file__).read_bytes() + repr(versions).encode()).hexdigest()


def prior_cells(folder, version):
    if folder is None:
        return {}
    with (folder / '.cell-checkpoints').open(encoding='ascii') as records:
        if records.readline().strip() != version:
            return {}
        found = {}
        for record in records:
            fields = record.split()
            if len(fields) == 3:
                name, source, digest = fields
                found[name] = (folder / name, source, digest)
        return found


def cell(task):
    p, dest, extra, prior = task
    raw = gzip.decompress(p.read_bytes())
    inputs = sha256(raw)
    inputs.update(b'\0')
    inputs.update(json.dumps(extra, separators=(',', ':')).encode())
    source = inputs.hexdigest()
    filename = dest / p.name
    if prior and source == prior[1]:
        try:
            compressed = prior[0].read_bytes()
        except OSError:
            compressed = None
        if compressed is not None and sha256(compressed).hexdigest() == prior[2]:
            decoded = gzip.decompress(compressed)
            if len(decoded) > 131072:
                raise ValueError(f"{p.name} exceeds tile budget: {len(decoded)}")
            filename.write_bytes(compressed)
            return p.name, len(compressed), len(decoded), bytes.fromhex(prior[2]), source, True

    data = json.loads(raw)
    b = pack(simplified(groups(data["paths"])), data["labels"] + extra)
    if len(b) > 131072:
        raise ValueError(f"{p.name} exceeds tile budget: {len(b)}")
    compressed = gzip.compress(b, compresslevel=6, mtime=0)
    filename.write_bytes(compressed)
    return p.name, len(compressed), len(b), sha256(compressed).digest(), source, False


def grid(bounds, z):
    west,south,east,north = bounds
    n = 2**z
    def ix(lon):
        return math.floor(n*(lon/360 + .5))
    def iy(lat):
        return math.floor(n*(1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2)
    return ix(west), iy(north), ix(east), iy(south)


def rectangles(points):
    """Cover a market with disjoint rectangles without inventing tiles.

    Union the overlapping windows of neighbouring towns first. Collapse
    complete runs in each scanline, then extend equal runs vertically.
    Keep holes and islands, including the empty rows between them.
    """
    rows = defaultdict(list)
    for x, y in sorted(points):
        row = rows[y]
        if not row or x > row[-1][1] + 1:
            row.append([x, x])
        else:
            row[-1][1] = x
    result, last = [], {}
    for y, row in sorted(rows.items()):
        for left, right in row:
            above = last.get((left, right))
            if above and above[3] == y - 1:
                above[3] = y
            else:
                block = [left, y, right, y]
                last[left, right] = block
                result.append(block)
    return result


def coverage_grid(coverage):
    regions = json.loads(coverage.read_text())
    layout = defaultdict(list)
    keys = set()
    for z in range(7, 11):
        for code, boxes in sorted(regions.items()):
            points = set()
            for bounds in boxes:
                x0, y0, x1, y1 = grid(bounds, z)
                if not 0 <= x0 <= x1 < 2**z or not 0 <= y0 <= y1 < 2**z:
                    raise ValueError(f"Bad tile bounds for {code} at level {z}")
                points.update((x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1))
            layout[z].extend([*box, code] for box in rectangles(points))
            # Neighbours can reference the same coastal tile. Build it once.
            keys.update(f"{z}-{x}-{y}" for x, y in points)
    return regions, layout, keys


def main(src, dest, coverage, *gazetteers, reuse_from=None, workers=5):
    regions, layout, keys = coverage_grid(coverage)
    landmarks = anchors(gazetteers, keys)
    version = recipe()
    prior = prior_cells(reuse_from, version)
    dest.mkdir(parents=True)
    total = largest = reused = 0
    digest = sha256(json.dumps(layout, sort_keys=True).encode())
    with (dest / '.cell-checkpoints').open('x', encoding='ascii') as records:
        print(version, file=records)
        with ProcessPoolExecutor(workers) as pool:
            tasks = ((src / k, dest, landmarks.get(k, []), prior.get(k)) for k in sorted(keys))
            for name, size, raw, h, source, hit in pool.map(cell, tasks, chunksize=10):
                digest.update(name.encode())
                digest.update(h)
                total += size
                largest = max(largest, raw)
                reused += int(hit)
                print(name, source, h.hex(), file=records)
    release = digest.hexdigest()[:16]
    info = dict(path=f"/map-urban/{release}/", grids=layout, countries=list(regions))
    (dest/"index.json").write_text(json.dumps(info, separators=(',', ':')))
    print(release, len(keys), "cells,", total, "bytes, largest decoded", largest, "reused", reused)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('src', type=Path)
    cli.add_argument('dest', type=Path)
    cli.add_argument('coverage', type=Path)
    cli.add_argument('gazetteers', type=Path, nargs='*')
    cli.add_argument('--reuse-from', type=Path)
    cli.add_argument('--workers', type=int, default=5)
    opts = cli.parse_args()
    main(opts.src, opts.dest, opts.coverage, *opts.gazetteers,
         reuse_from=opts.reuse_from, workers=opts.workers)
