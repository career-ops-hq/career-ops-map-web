"""Compress the roads of one driving matrix row into a directed network.

Every destination keeps the ordered arc IDs for its own route. Roads
shared by several towns appear once on disk and once on the map. Only
the offline builder sees the full resolution GeoJSON.
"""
from gzip import compress
from hashlib import sha256
import json
from math import cos, radians


def quantize(shape):
    """Integer degrees x 100,000. Drop repeated vertices after rounding."""
    if not shape or shape.get("type") != "LineString":
        raise ValueError("Missing driving geometry")
    path = []
    for x, y in shape["coordinates"]:
        if not (-180 <= x <= 180 and -90 <= y <= 90):
            raise ValueError("Invalid driving coordinate")
        point = round(x * 100000), round(y * 100000)
        if not path or path[-1] != point:
            path.append(point)
    return path


def simplify(points, tolerance=8):
    """Douglas-Peucker in local metres. Both ends are always junctions.

    Each point is compared with the *segment*, so hairpins beyond either
    endpoint survive. Preserve points at the date line rather than drawing
    a shortcut across an angular discontinuity.
    """
    if len(points) < 3 or abs(points[0][0] - points[-1][0]) > 18000000:
        return points
    sy = 1.11195
    sx = sy * cos(radians(points[0][1] / 100000))
    last = len(points) - 1
    keep = {0, last}
    todo = [(0, last)]
    while todo:
        lo, hi = todo.pop()
        x0, y0 = points[lo]
        dx, dy = (points[hi][0] - x0) * sx, (points[hi][1] - y0) * sy
        norm = dx * dx + dy * dy
        best, split = tolerance * tolerance, None
        for i in range(lo + 1, hi):
            x, y = (points[i][0] - x0) * sx, (points[i][1] - y0) * sy
            t = (x * dx + y * dy) / norm if norm else 0
            t = 0 if t < 0 else 1 if t > 1 else t
            d2 = (x - t * dx) ** 2 + (y - t * dy) ** 2
            if d2 > best:
                best, split = d2, i
        if split is not None:
            keep.add(split)
            todo.extend(((lo, split), (split, hi)))
    return [points[i] for i in sorted(keep)]


def encode(points):
    """Store the first position and then alternating longitude/latitude deltas."""
    out = []
    x, y = 0, 0
    for lon, lat in points:
        out.extend((lon - x, lat - y))
        x, y = lon, lat
    return out


def network(origin, journeys, centres=None):
    # Split *before* simplification. Simplifying two complete journeys
    # independently would give their common highway two drifting strokes.
    previous, following, joints = {}, {}, set()
    for _, _, path in journeys:
        if len(path) < 2:
            continue
        joints.update((path[0], path[-1]))
        for a, b in zip(path, path[1:]):
            if following.setdefault(a, b) != b:
                joints.add(a)
            if previous.setdefault(b, a) != a:
                joints.add(b)

    numbers, drawings, arcs, trips = {}, {}, [], []
    for town, minutes, path in sorted(journeys):
        first, ids = 0, []
        for i in range(1, len(path)):
            if path[i] not in joints:
                continue
            section = tuple(path[first:i + 1])
            first = i
            index = numbers.get(section)
            if index is None:
                # Parallel ramps can collapse to exactly the same stroke
                # at the display tolerance. Reuse its ID as well, so they
                # cannot produce a second pulse (observed near Valencia).
                points = simplify(section)
                # A tiny turnaround can reduce to a pair of identical
                # endpoints. It consumes no pixels and has no direction.
                if len(points) == 2 and points[0] == points[-1]:
                    continue
                stroke = tuple(encode(points))
                index = numbers[section] = drawings.setdefault(stroke, len(arcs))
                if index == len(arcs):
                    arcs.append(list(stroke))
            ids.append(index)
        # A co-located destination has no useful line to draw.
        if ids:
            # The search service verifies coordinates for timed towns.
            # Longer roads have no time entry. Ship their catalogue centre
            # so the browser can apply that same check after a data refresh.
            trip = [town, minutes, ids]
            if minutes is None:
                trip.append(centres[town])
            trips.append(trip)
    return {"schema": 1, "origin": origin, "arcs": arcs, "trips": trips}


def write_network(folder, origin, journeys, centres):
    row = network(origin, journeys, centres)
    if not row["trips"]:
        return None
    raw = json.dumps(row, separators=(",", ":"), allow_nan=False).encode()
    name = sha256(raw).hexdigest()[:24]
    blob = compress(raw, compresslevel=6, mtime=0)
    (folder / name).write_bytes(blob)
    return name
