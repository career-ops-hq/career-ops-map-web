"""Local build checkpoints. Nothing here is loaded by the web server.

The input to a directed matrix row is a graph, a router, an origin and
its exact ordered list of reachable *candidate* city centres. Updating job
titles or counts must not force another expensive routing pass. Even a new
town only invalidates origins within 100 km on an unchanged graph.
"""
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile


def graph_key(folder, country, version):
    """Fingerprint actual tiles and code once per build, never per worker."""
    digest = sha256(f"rows-v1/{country}/{version}".encode())
    for name in ("drive.py", "road_shapes.py", "row_cache.py"):
        digest.update(sha256(Path(__file__).with_name(name).read_bytes()).digest())
    tiles = sorted(Path(folder).rglob("*.gph"))
    if not tiles:
        raise ValueError("No routing tiles to fingerprint")
    for path in tiles:
        digest.update(path.relative_to(folder).as_posix().encode())
        file_hash = sha256()
        with path.open("rb") as f:
            while data := f.read(1024 * 1024):
                file_hash.update(data)
        digest.update(file_hash.digest())
    return digest.digest()


def row_key(graph, a, nearby):
    """Include order because it determines the groups passed to the router."""
    digest = sha256(graph)
    # A nearby service-road fallback changes both outbound and inbound
    # routing even when the centre coordinates remain exactly the same.
    positions = [[p["id"], p["lat"], p["lon"], bool(p.get("street"))] for p in (a, *nearby)]
    digest.update(json.dumps(positions, separators=(",", ":"), allow_nan=False).encode())
    return digest.hexdigest()


class Checkpoints:
    def __init__(self, path, graph):
        self.path = Path(path)
        self.path.mkdir(exist_ok=True, parents=True)
        self.graph = graph

    def lookup(self, origin, nearby, output):
        # One file per origin. Replacing it atomically also bounds growth
        # across editions. A failed or truncated write is always a miss.
        key = row_key(self.graph, origin, nearby)
        path = self.path / (str(int(origin["id"])) + ".row")
        if not path.is_file():
            return None
        data = path.read_bytes()
        if sha256(data[32:]).digest() != data[:32]:
            return None
        header, _, shape = data[32:].partition(b"\n")
        stamp, row, name = json.loads(header)
        if stamp != key or row[0] != origin["id"]:
            return None
        if name is not None:
            if not shape or not re.fullmatch(r"[a-f0-9]{24}", name):
                return None
            (output / name).write_bytes(shape)
        return row, name

    def save(self, origin, nearby, row, name, output):
        key = row_key(self.graph, origin, nearby)
        path = self.path / (str(int(origin["id"])) + ".row")
        data = json.dumps([key, row, name], separators=(",", ":"), allow_nan=False).encode() + b"\n"
        if name:
            data += (output / name).read_bytes()
        with NamedTemporaryFile(dir=self.path, delete=False) as temp:
            temp.write(sha256(data).digest())
            temp.write(data)
        Path(temp.name).replace(path)
