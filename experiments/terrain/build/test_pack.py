"""Synthetic coastal cell. Needs Shapely only when testing the map builder."""
import unittest
from importlib.util import find_spec


@unittest.skipUnless(find_spec("shapely"), "Install the optional terrain build tools")
class Coast(unittest.TestCase):
    def test_reserve_stops_at_sea_and_a_bridge_can_cross_it(self):
        from pack import simplified, box, Polygon, LineString
        shapes = dict()
        sea = box(0, 0, 2048, 4096)
        for k, kind, paths in simplified({
            2: [box(40, 100, 3600, 3800)],
            6: [sea],
            4: [LineString([(200, 2000), (3900, 2000)])],
        }):
            shapes[k] = Polygon(paths[0], paths[1:]) if kind == 3 else LineString(paths[0])
        self.assertEqual(shapes[2].intersection(sea).area, 0)
        self.assertEqual(shapes[2].area, (3600 - 2048) * 3700)
        self.assertEqual(shapes[6].area, sea.area)
        self.assertEqual(shapes[4].length, 3700)

    def test_fully_marine_cells_and_inland_parks(self):
        from pack import simplified, box
        park = box(100, 100, 1000, 1000)
        self.assertEqual([k for k, *_ in simplified({2: [park], 6: [park]})], [6])
        self.assertEqual([k for k, *_ in simplified({2: [park]})], [2])


@unittest.skipUnless(find_spec("shapely"), "Needs the optional terrain build tools")
class CoverageTests(unittest.TestCase):
    def test_exact_disjoint_coverage_even_across_holes(self):
        from pack import rectangles
        # Exhaustive small grids catch accidental joins across gaps and
        # overlaps at a T junction, including the completely empty grid.
        for mask in range(1 << 12):
            points = {(n % 4, n // 4) for n in range(12) if mask & 1 << n}
            result = [(x, y) for l, t, r, b in rectangles(points)
                      for x in range(l, r + 1) for y in range(t, b + 1)]
            self.assertEqual(len(result), len(points))
            self.assertEqual(set(result), points)

    def test_grid_merges_within_country_but_keeps_both_markets(self):
        from pack import coverage_grid
        from tempfile import TemporaryDirectory
        from pathlib import Path
        import json
        with TemporaryDirectory() as tmp:
            bounds = [1, 39, 2, 40]
            file = Path(tmp) / 'coverage.json'
            file.write_text(json.dumps({'AA': [bounds, bounds], 'BB': [bounds]}))
            _, layout, keys = coverage_grid(file)
            for boxes in layout.values():
                self.assertEqual([box[-1] for box in boxes], ['AA', 'BB'])
                self.assertEqual(boxes[0][:-1], boxes[1][:-1])
            file.write_text(json.dumps({'AA': [bounds]}))
            self.assertEqual(keys, coverage_grid(file)[2])



@unittest.skipUnless(find_spec("shapely"), "Install the optional terrain build tools")
class Checkpoints(unittest.TestCase):
    def test_only_unchanged_sources_landmarks_and_intact_results_are_reused(self):
        import gzip
        from pack import cell, recipe, prior_cells
        from pathlib import Path
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            prev, new = root / 'a', root / 'b'
            prev.mkdir()
            new.mkdir()
            p = root / '10-345-651'
            raw = b'{"labels":[],"paths":[]}'
            p.write_bytes(gzip.compress(raw, mtime=5))
            k, _, _, h, source, hit = cell((p, prev, [], None))
            self.assertFalse(hit)
            state = prev / '.cell-checkpoints'
            state.write_text(f"{recipe()}\n{k} {source} {h.hex()}\n10-33", encoding="ascii")
            self.assertEqual(prior_cells(prev, "different builder"), {})
            old = prior_cells(prev, recipe())
            self.assertEqual([k], list(old))
            args = (p, new, [], old[k])
            p.write_bytes(gzip.compress(raw, mtime=18))
            self.assertTrue(cell(args)[-1])
            self.assertEqual((prev / k).read_bytes(), (new / k).read_bytes())
            with_landmark = cell((p, new, [["bridge", 300, 410, "Bridge", 3]], old[k]))
            self.assertFalse(with_landmark[-1])
            self.assertNotEqual(with_landmark[3], h)
            p.write_bytes(gzip.compress(raw + b'\n'))
            self.assertFalse(cell(args)[-1])
            p.write_bytes(gzip.compress(raw))
            (prev / k).write_bytes(b"partial")
            self.assertFalse(cell(args)[-1])
            (prev / k).unlink()
            self.assertFalse(cell(args)[-1])


if __name__ == "__main__":
    unittest.main()
