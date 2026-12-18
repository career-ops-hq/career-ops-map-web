"""Prepare the missing background once from a local low-zoom PMTiles extract.

Reuse the regional simplifier, even for empty tiles. A repeated piece
of ocean with no landmarks only needs one source file per zoom. Keys in
the private reference plane are 1-based positions in XYZ row order.
Zero means this cell is already covered by the frozen regional layer.
"""
import argparse
from array import array
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from landmarks import anchors
from pack import cell

LEVELS = range(7, 11)
FIRST = {z: (4**z - 4**7) // 3 for z in LEVELS}
SIZE = sum(4**z for z in LEVELS)
REGIONAL = 0xffffffff


def offset(z, x, y):
    if z not in LEVELS or not (0 <= x < 2**z and 0 <= y < 2**z):
        raise ValueError("Invalid source cell")
    return FIRST[z] + (y << z) + x


def regional(index):
    grid = array("I", [0]) * SIZE
    for level, boxes in index["grids"].items():
        z = int(level)
        for left, top, right, bottom, *_ in boxes:
            if left > right or top > bottom:
                raise ValueError("Reversed regional bounds")
            offset(z, left, top)
            offset(z, right, bottom)
            for y in range(top, bottom + 1):
                for x in range(left, right + 1):
                    grid[offset(z, x, y)] = REGIONAL
    return grid


class AllCells:
    def __contains__(self, _):
        return True


def batches(tiles, grid, places):
    seen, work = {}, {}
    size = 0
    for (z, x, y), payload in tiles:
        if z < 7:
            continue
        i = offset(z, x, y)
        if grid[i] == REGIONAL:
            continue
        if grid[i]:
            raise ValueError(f"Duplicate source cell {z}-{x}-{y}")
        key = f"{z}-{x}-{y}"
        # The filter depends on zoom. Identical MVT bytes can also
        # acquire different anchors at different absolute positions.
        digest = z, sha256(payload).digest(), key if key in places else None
        slot = seen.setdefault(digest, i + 1)
        grid[i] = slot
        if slot == i + 1:
            work[key] = payload
            size += len(payload)
        if len(work) >= 8192 or size >= 96 * 1024**2:
            yield work
            work, size = {}, 0
    if work:
        yield work
    if 0 in grid:
        raise ValueError(f"Incomplete source, missing {grid.count(0)} cells")


def simplify(pool, batch, dest, places):
    with TemporaryDirectory(dir=dest.parent) as tmp:
        raw = Path(tmp) / "raw"
        filtered = Path(tmp) / "filtered"
        raw.mkdir()
        for name, payload in batch.items():
            (raw / name).write_bytes(payload)
        script = Path(__file__).with_name("read-cells.mjs")
        subprocess.run(["node", script, raw, filtered], check=True)
        tasks = ((filtered / k, dest, places.get(k, []), None) for k in batch)
        for _ in pool.map(cell, tasks, chunksize=24):
            pass


def prepare(urban, archive, out, gazetteers, workers):
    from pmtiles.reader import MmapSource, Reader, all_tiles
    from pmtiles.tile import Compression, TileType
    if out.exists() or not 1 <= workers <= 32:
        raise ValueError("Provide a fresh output directory and 1–32 workers")
    base = (urban / "index.json").read_bytes()
    grid = regional(json.loads(base))
    with archive.open("rb") as f, TemporaryDirectory(dir=out.parent) as tmp:
        source = MmapSource(f)
        header = Reader(source).header()
        if (header["max_zoom"] > 10 or header["tile_type"] != TileType.MVT
                or header["tile_compression"] != Compression.GZIP):
            raise ValueError("Use a gzip MVT extract through zoom 10")
        dest = Path(tmp) / "cells"
        dest.mkdir()
        places = anchors(gazetteers, AllCells())
        with ProcessPoolExecutor(workers) as pool:
            for batch in batches(all_tiles(source), grid, places):
                simplify(pool, batch, dest, places)
        for i, value in enumerate(grid):
            if value == REGIONAL:
                grid[i] = 0
        if grid.itemsize != 4:
            raise ValueError('World index needs 32-bit words')
        if sys.byteorder == "big":
            grid.byteswap()
        (dest / "world.idx").write_bytes(sha256(base).digest() + grid.tobytes())
        dest.rename(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--urban", type=Path, required=True)
    parser.add_argument("--pmtiles", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--landmarks", type=Path, nargs="*", default=[])
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    prepare(args.urban, args.pmtiles, args.out, args.landmarks, args.workers)
