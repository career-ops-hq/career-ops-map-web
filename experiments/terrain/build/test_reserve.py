"""A small synthetic road reserve. No router, database service or network."""
from contextlib import closing
import gzip
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from drive import distance
from reserve import connect, export, missing, open_edition, record_centres, solve, unpack
from test_drive import town
from test_road_shapes import shape


class Single:
    def route(self, request):
        a, b = request["locations"]
        assert request["costing_options"]["auto"]["exclude_ferries"]
        assert request["format"] == "osrm"
        # The reverse trip is deliberately too long for the time filter.
        seconds = 738 if a["lon"] < b["lon"] else 3650
        trip = dict(duration=seconds, distance=distance(a, b), geometry=shape(a, b))
        return {"code": "Ok", "routes": [trip]}


class ReserveTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / "private.sqlite"
        self.points = [town(1, 41, -3.1), town(2, 41, -3), town(3, 41, -2.95)]
        self.market = dict(country="ES", towns=self.points[:2])

    def build(self, points, complete=True):
        with closing(connect(self.path, True)) as db:
            prior = open_edition(db, "ES", "2026-12-16", b"v1")
            record_centres(db, prior, points, points)
            pending = [(a, b) for a, near in missing(db, points) for b in near]
            if complete:
                with db:
                    db.executemany("INSERT INTO pairs VALUES(?,?,?)",
                                   [solve(Single(), a, b) for a, b in pending])
                    db.execute("UPDATE edition SET ready=1")
            return {(a["id"], b["id"]) for a, b in pending}

    def test_expanding_the_reserve_preserves_existing_files(self):
        self.assertEqual(self.build(self.points[:2]), {(1, 2), (2, 1)})
        before = self.root / "first.json"
        cache = self.root / "networks"
        self.assertEqual(export(self.path, self.market, before, cache)["reused"], 0)
        self.assertEqual(self.build(self.points), {(1, 3), (2, 3), (3, 1), (3, 2)})
        self.assertEqual(self.build(self.points), set())
        after = self.root / "second.json"
        self.assertEqual(export(self.path, self.market, after, cache)["reused"], 2)
        self.assertEqual(before.read_bytes(), after.read_bytes())
        payload = json.loads(after.read_text())
        self.assertEqual(payload["rows"][0][3], [[2, 15]])
        self.assertEqual(payload["distanceOnly"], [2])
        for _, name in payload["routes"]:
            one = before.with_suffix(".routes") / name
            two = after.with_suffix(".routes") / name
            self.assertEqual(one.read_bytes(), two.read_bytes())
            self.assertEqual(len(json.loads(gzip.decompress(two.read_bytes()))["trips"]), 1)
        full = export(self.path, dict(country="ES", towns=self.points), self.root / "all.json")
        self.assertEqual(full, dict(towns=3, networks=3, timed=3, reused=0))

    def test_supplement_limits_both_times_and_roads_before_caching(self):
        self.build(self.points)
        expanded = dict(country="ES", towns=self.points)
        catalog = dict(country="ES", towns=self.points[1:2])
        cache = self.root / "cache"
        export(self.path, expanded, self.root / "full.json", cache)
        original = (cache / "2.row").read_bytes()
        out = self.root / "extra.json"
        self.assertEqual(export(self.path, expanded, out, cache, catalog),
                         dict(towns=3, networks=2, timed=1, reused=0))
        self.assertEqual((cache / "2.row").read_bytes(), original)
        data = json.loads(out.read_text())
        self.assertEqual(data["rows"], [[1, 41, -3.1, [[2, 15]]], [2, 41, -3, []], [3, 41, -2.95, []]])
        self.assertEqual(data["distanceOnly"], [3])
        for origin, key in data["routes"]:
            raw = (out.with_suffix(".routes") / key).read_bytes()
            network = json.loads(gzip.decompress(raw))
            self.assertEqual(network["origin"], origin)
            self.assertEqual([trip[:2] for trip in network["trips"]], [[2, 15 if origin == 1 else None]])
        again = self.root / "again.json"
        self.assertEqual(export(self.path, expanded, again, cache, catalog)["reused"], 2)
        self.assertEqual(out.read_bytes(), again.read_bytes())
        changed = self.root / "changed.json"
        self.assertEqual(export(self.path, expanded, changed, cache, self.market)["reused"], 0)
        plain = self.root / "plain.json"
        export(self.path, expanded, plain, destinations=self.market)
        self.assertEqual(changed.read_bytes(), plain.read_bytes())
        self.assertEqual([i for i, _ in json.loads(plain.read_text())["routes"]], [3])

    def test_supplement_keeps_distance_rows_and_requires_only_forward_pairs(self):
        points = self.points + [town(4, 45, -3)]
        self.build(points)
        expanded = dict(country="ES", towns=points)
        catalog = dict(country="ES", towns=points[1:2])
        with closing(connect(self.path, True)) as db, db:
            db.execute("UPDATE centres SET street=NULL WHERE id=3")
            db.execute("DELETE FROM pairs WHERE origin!=1 OR destination!=2")
        out = self.root / "extra.json"
        export(self.path, expanded, out, destinations=catalog)
        self.assertEqual(json.loads(out.read_text())["rows"][1:],
                         [[2, 41, -3, []], [3, 41, -2.95, []], [4, 45, -3, []]])
        with closing(connect(self.path, True)) as db, db:
            db.execute("DELETE FROM pairs")
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            export(self.path, expanded, self.root / "bad.json", destinations=catalog)
        self.assertFalse((self.root / "bad.routes").exists())

    def test_supplement_rejects_inconsistent_catalog(self):
        self.build(self.points)
        a, b, c = self.points
        out = self.root / "bad.json"
        for towns in ([], [a, b], [c], [a, a], [dict(b, lat=41.001)]):
            with self.subTest(towns=towns), self.assertRaises(ValueError):
                export(self.path, self.market, out, destinations=dict(country="ES", towns=towns))
        with self.assertRaises(ValueError):
            export(self.path, self.market, out, destinations=dict(country="PT", towns=[b]))
        b["lat"] += 0.001
        with self.assertRaisesRegex(ValueError, "new or moved"):
            export(self.path, self.market, out, destinations=dict(country="ES", towns=[b]))
        self.assertFalse(out.exists())

    @unittest.skipUnless(shutil.which("node"), "Node required for road format checks")
    def test_supplement_cli_and_compact_pack(self):
        self.build(self.points)
        build = Path(__file__).resolve().parent
        expanded, catalog, out = (self.root / name for name in ("expanded.json", "catalog.json", "extra.json"))
        expanded.write_text(json.dumps(dict(country="ES", towns=self.points)))
        catalog.write_text(json.dumps(dict(country="ES", towns=self.points[1:2])))
        subprocess.run([sys.executable, "-B", build / "reserve.py", self.path, "--towns", expanded,
                        "--export", out, "--destinations", catalog, "--cache", self.root / "cache"],
                       check=True, stdout=subprocess.PIPE)
        subprocess.run(["node", build.parent / "check-roads.mjs", out], check=True, stdout=subprocess.PIPE)
        subprocess.run(["node", build / "pack-drive.mjs", "--defer", "--compact", out],
                       check=True, stdout=subprocess.PIPE)

    def test_incoming_and_outgoing_invalidation(self):
        self.build(self.points)
        changed = {(1, 2), (2, 1), (2, 3), (3, 2)}
        self.points[1]["lat"] += 0.1
        self.assertEqual(self.build(self.points), changed)
        self.points[1]["street"] = True
        self.assertEqual(self.build(self.points), changed)
        self.assertEqual(self.build(self.points), set())

    def test_retry_after_losing_a_centre_discards_orphan_pairs(self):
        self.build(self.points)
        with closing(connect(self.path, True)) as db, db:
            db.execute("DELETE FROM centres WHERE id=2")
        # A small move still passes the endpoint snap check.
        self.points[1]["lat"] += 0.001
        self.build(self.points, complete=False)
        self.assertEqual(self.build(self.points), {(1, 2), (2, 1), (2, 3), (3, 2)})
        self.assertEqual(self.build(self.points), set())

    def test_reject_stale_graph_and_changes_outside_the_reserve(self):
        self.build(self.points[:2])
        with closing(connect(self.path, True)) as db, self.assertRaisesRegex(ValueError, "fresh reserve"):
            open_edition(db, "ES", "2026-12-16", b"other")
        self.points[0]["lat"] += 0.03
        for places in [self.points, self.points[1:]]:
            with self.assertRaisesRegex(ValueError, "new or moved"):
                export(self.path, dict(country="ES", towns=places), self.root / "bad.json")
            self.assertFalse((self.root / "bad.routes").exists())

    def test_incomplete_or_damaged_database_cannot_be_published(self):
        self.build(self.points, complete=False)
        out = self.root / "bad.json"
        with self.assertRaisesRegex(ValueError, "incomplete"):
            export(self.path, self.market, out)
        self.build(self.points)
        with closing(connect(self.path, True)) as db, db:
            db.execute("DELETE FROM pairs WHERE origin=2 AND destination=1")
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            export(self.path, self.market, out)
        self.assertFalse(out.exists())
        self.assertFalse(out.with_suffix(".routes").exists())
        self.assertEqual(self.build(self.points), {(2, 1)})

    def test_no_route_is_distinct_from_unknown_or_wrong_direction(self):
        a, b = self.points[:2]
        class RoutingError(Exception):
            code = 442

        class Island:
            def route(self, request):
                raise RoutingError()

        _, _, data = solve(Island(), a, b, RoutingError)
        RoutingError.code = 170
        with self.assertRaises(RoutingError):
            solve(Island(), a, b, RoutingError)
        self.assertEqual(unpack(data, a, b), (None, []))
        with self.assertRaisesRegex(ValueError, "entry"):
            unpack(data, b, a)
        with self.assertRaises((OSError, EOFError)):
            unpack(data[:-6], a, b)


if __name__ == "__main__":
    unittest.main()
