"""Offline coverage, zoom boundaries and payload reuse."""
from array import array
import unittest

from world_source import REGIONAL, SIZE, batches, offset, regional


class TestWorldSource(unittest.TestCase):
    def sparse(self, coords):
        grid = array("I", [REGIONAL]) * SIZE
        for c in coords:
            grid[offset(*c)] = 0
        return grid

    def test_offsets(self):
        self.assertEqual([offset(z, 0, 0) for z in range(7, 11)],
                         [0, 16384, 81920, 344064])
        self.assertEqual(offset(10, 1023, 1023) + 1, SIZE)
        for args in [(6, 0, 0), (11, 0, 0), (8, -1, 0), (8, 0, 256)]:
            with self.assertRaises(ValueError):
                offset(*args)

    def test_overlap_with_regional(self):
        grid = regional({"grids": {"7": [[1, 1, 3, 1], [2, 1, 3, 2, "GB"]]}})
        self.assertEqual(grid.count(REGIONAL), 5)
        self.assertEqual(grid[offset(7, 2, 2)], REGIONAL)
        for box in [[1, 1, 128, 1], [2, 3, 1, 3]]:
            with self.assertRaises(ValueError):
                regional({"grids": {"7": [box]}})

    def test_reuse_respects_zoom_and_landmarks(self):
        coords = [(7, 0, 0), (7, 1, 0), (7, 2, 0), (7, 3, 0), (8, 0, 0)]
        grid = self.sparse(coords)
        tiles = [((6, 0, 0), b"skip"), ((7, 4, 0), b"regional")]
        tiles.extend((c, b"ocean") for c in coords)
        work, = list(batches(tiles, grid, {"7-2-0": [], "7-3-0": []}))
        self.assertEqual(list(work), ["7-0-0", "7-2-0", "7-3-0", "8-0-0"])
        self.assertEqual([grid[offset(*c)] for c in coords], [1, 1, 3, 4, 16385])

    def test_incomplete_or_duplicate(self):
        cell = (7, 12, 27)
        for tiles in [[], [(cell, b"x"), (cell, b"x")]]:
            with self.assertRaises(ValueError):
                list(batches(tiles, self.sparse([cell]), {}))


if __name__ == "__main__":
    unittest.main()
