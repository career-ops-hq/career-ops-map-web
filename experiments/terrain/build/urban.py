"""Build the optional city layer from small local Protomaps extracts.

Use the pmtiles CLI to extract each bounding box through zoom 10 first.
Never iterate a planet archive. No network connection is needed here.
"""
import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import Compression, TileType
from pack import coverage_grid, main as pack


def extract(archives, folder, keys):
    needed = set(keys)
    for path in archives:
        with path.open("rb") as f:
            source = MmapSource(f)
            header = Reader(source).header()
            if header["tile_type"] != TileType.MVT or header["tile_compression"] != Compression.GZIP:
                raise ValueError("Expected gzip-compressed Protomaps vector tiles")
            if header["max_zoom"] > 10:
                raise ValueError("Use a regional PMTiles extract with --maxzoom=10")
            for (z, x, y), payload in all_tiles(source):
                key = f"{z}-{x}-{y}"
                if key in needed:
                    (folder / key).write_bytes(payload)
                    needed.remove(key)
            if not needed:
                return
    if needed:
        raise ValueError(f"{len(needed)} cells missing. Check coverage around {min(needed)}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--coverage", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--pmtiles", type=Path, nargs="+", required=True)
    parser.add_argument("--landmarks", type=Path, nargs="*", default=[])
    args = parser.parse_args()
    if args.out.exists():
        parser.error("Choose a fresh output directory")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    _, _, keys = coverage_grid(args.coverage)
    with TemporaryDirectory(dir=args.out.parent) as temp:
        raw = Path(temp) / "raw"
        raw.mkdir()
        extract(args.pmtiles, raw, keys)
        cache = Path(temp) / "filtered"
        script = Path(__file__).with_name("read-cells.mjs")
        subprocess.run(["node", script, raw, cache], check=True)
        built = Path(temp) / "cells"
        pack(cache, built, args.coverage, *args.landmarks)
        built.rename(args.out)


if __name__ == "__main__":
    main()
