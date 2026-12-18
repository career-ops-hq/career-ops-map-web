"""The offline cache must never reuse a stale city or a changed road graph."""
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from row_cache import graph_key, row_key, Checkpoints


class History(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.road = self.root / "1/21.gph"
        self.road.parent.mkdir()
        self.road.write_bytes(b"graph one")
        self.graph = graph_key(self.root, "ES", "1")
        self.cache = Checkpoints(self.root / "cache", self.graph)
        self.town = dict(id=90, lat=40, lon=-3)
        self.near = [dict(id=91, lat=40.05, lon=-2), dict(id=99, lat=40.1, lon=-3)]
        self.times = [90, 40, -3, [[91, 20]]]
        self.key = "d" * 24
        self.shape = self.root / self.key
        self.shape.write_bytes(b"compressed roads")

    def test_graph_changes_invalidate_rows(self):
        self.assertNotEqual(graph_key(self.root, "ES", "2"), self.graph)
        self.assertNotEqual(graph_key(self.root, "GB", "1"), self.graph)
        self.road.write_bytes(b"graph two")
        self.assertNotEqual(graph_key(self.root, "ES", "1"), self.graph)
        self.road.unlink()
        with self.assertRaises(ValueError):
            graph_key(self.root, "ES", "1")

    def test_only_local_coordinates_and_order_affect_the_key(self):
        def key(a, b):
            return row_key(self.graph, a, b)
        base = key(self.town, self.near)
        self.assertEqual(key(dict(self.town, jobs=11), self.near), base)
        self.assertNotEqual(key(dict(self.town, lon=1), self.near), base)
        self.assertNotEqual(key(dict(self.town, street=True), self.near), base)
        self.assertNotEqual(key(self.town, [dict(p, street=True) for p in self.near]), base)
        for group in (self.near[:1], self.near[::-1], [self.near[0], dict(self.near[1], lat=39.9)]):
            self.assertNotEqual(key(self.town, group), base)

    def test_restart_recovers_both_outputs_and_skips_corruption(self):
        self.cache.save(self.town, self.near, self.times, self.key, self.root)
        self.shape.unlink()
        self.assertIsNone(self.cache.lookup(self.town, self.near[1:], self.root))
        self.assertFalse(self.shape.exists())
        cached = self.cache.lookup(self.town, self.near, self.root)
        self.assertEqual(cached, (self.times, self.key))
        self.assertEqual(self.shape.read_bytes(), b"compressed roads")
        previous, = self.cache.path.glob("*.row")
        previous.write_bytes(previous.read_bytes()[:-1])
        self.assertIsNone(self.cache.lookup(self.town, self.near, self.root))

    def test_empty_rows_do_not_need_a_geometry_file(self):
        row = [90, 40, -3, []]
        self.cache.save(self.town, self.near, row, None, self.root)
        self.assertEqual(self.cache.lookup(self.town, self.near, self.root), (row, None))
