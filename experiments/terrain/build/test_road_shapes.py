"""Exercise the offline shape builder with no external data dependencies."""
import gzip
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from drive import checked_journey, consistent_shape, distance, journey_row, long_loop, matrix, review_loop
from road_shapes import encode, network, quantize, simplify, write_network
from test_drive import Graph, leg, town


def shape(a, b):
    return {"type": "LineString", "coordinates": [[p["lon"], p["lat"]] for p in (a, b)]}


class RoadShapes(unittest.TestCase):
    def test_rounding_keeps_bends_and_endpoints(self):
        points = quantize({"type": "LineString",
                           "coordinates": [[-4, 38], [-3.999999, 38], [-3.9, 38.1], [-3.8, 38.1]]})
        self.assertEqual(points, [(-400000, 3800000), (-390000, 3810000), (-380000, 3810000)])
        self.assertEqual(encode(points), [-400000, 3800000, 10000, 10000, 10000, 0])
        self.assertEqual(simplify(points), points)
        self.assertEqual(simplify([(0, 0), (15, 2), (30, 0)]), [(0, 0), (30, 0)])
        hairpin = [(0, 0), (100, 1), (10, 0)]
        self.assertEqual(simplify(hairpin), hairpin)
        for bad in [None, {"type": "Polygon"}, {"type": "LineString", "coordinates": [[350, 10]]}]:
            with self.assertRaises(ValueError):
                quantize(bad)

    def test_a_large_loop_needs_independent_confirmation_before_changing_results(self):
        # Both drawings agree with the distance charged. Only a separate
        # matrix and direct route agree on avoiding the long turnaround.
        a, b = town(1, 45, -93), town(2, 45.06, -93)
        bad = {**leg(a, b, 1886), "distance": 11.12, "shape": shape(a, b)}
        bad["shape"]["coordinates"][1:1] = [[-93, 45.02], [-93, 45.04], [-93, 45.02]]
        good = {**leg(a, b, 1592), "distance": 6.67, "shape": shape(a, b)}
        self.assertTrue(consistent_shape(bad))
        path = quantize(bad["shape"])
        self.assertTrue(long_loop(path))
        req = {"sources": [a], "targets": [b, a], "shape_format": "geojson", "costing": "auto",
               "costing_options": {"auto": {"exclude_ferries": True}}, "units": "kilometers"}
        actor = Graph()
        actor.failure = {"sources_to_targets": [[good]]}
        actor.route = lambda request: {"trip": {"summary": {"length": 6.67, "time": 1593}}}
        self.assertEqual(review_loop(actor, a, b, bad, req, path), (good, quantize(good["shape"])))
        self.assertEqual(actor.targets, [1])
        # An alternative with a different driving band, a warning or a
        # closure is never a reason to discard a valid original journey.
        for reply in [{"trip": {"summary": {"length": 6.67, "time": 1810}}},
                      {"warnings": ["unsupported"]}, {}]:
            actor.route = lambda request: reply
            self.assertEqual(review_loop(actor, a, b, bad, req, path), (bad, path))
        actor.failure = {"sources_to_targets": [[bad]]}
        self.assertEqual(review_loop(actor, a, b, bad, req, path), (bad, path))

    def test_a_short_turn_or_a_date_line_crossing_is_not_a_long_loop(self):
        self.assertFalse(long_loop([]))
        self.assertFalse(long_loop([(0, 0), (0, 1200), (0, 0)]))
        self.assertFalse(long_loop([(17999980, 0), (-17999980, 0), (17999980, 0)]))
        self.assertFalse(long_loop([(0, 0), (0, 90000), (1, 0)]))

    def test_mismatched_matrix_geometry_gets_one_independent_retry(self):
        a, b = town(1, 45, -93), town(2, 45.06, -93)
        direct = {**leg(a, b, 243), "distance": 6.67, "shape": shape(a, b)}
        doubled = shape(a, b)
        doubled["coordinates"].insert(1, [-93, 45.087])
        wrong = {**direct, "shape": doubled}
        self.assertFalse(consistent_shape(wrong))
        for missing in (None, {}, {"type": "LineString", "coordinates": []}):
            self.assertFalse(consistent_shape({**direct, "shape": missing}))
        self.assertTrue(consistent_shape({**wrong, "distance": 12.69}))
        actor = Graph()
        actor.failure = {"sources_to_targets": [[direct]]}
        req = {"sources": [a], "targets": [b, a], "shape_format": "geojson", "costing": "auto",
               "costing_options": {"auto": {"exclude_ferries": True}}, "units": "kilometers"}
        self.assertEqual(checked_journey(actor, a, b, wrong, req), direct)
        self.assertEqual(req["targets"], [b, a])
        # A different raw duration can still confirm the exact stored time.
        # Altendorf to Wollerau is 10 min for both 377 and 600 seconds.
        actor.failure = {"sources_to_targets": [[{**direct, "time": 600}]]}
        self.assertEqual(checked_journey(actor, a, b, {**wrong, "time": 377}, req)["time"], 600)
        # A change in the rounded band needs separate confirmation. An
        # apparently fast 5 min drive from Live Oak to Selma was 10 min
        # on both the independent matrix and direct road.
        def confirm(query):
            self.assertEqual(query["locations"], [
                {"lat": a["lat"], "lon": a["lon"], "radius": 150},
                {"lat": b["lat"], "lon": b["lon"], "radius": 150},
            ])
            self.assertTrue(query["costing_options"]["auto"]["exclude_ferries"])
            return {"trip": {"summary": {"length": 6.68, "time": 540}}}
        actor.route = confirm
        self.assertEqual(checked_journey(actor, a, b, wrong, req)["time"], 600)
        for missing in ({}, {"length": 6.67, "time": 205}, {"length": 18, "time": 550}):
            actor.route = lambda request: {"trip": {"summary": missing}}
            self.assertIsNone(checked_journey(actor, a, b, wrong, req))
        for bad in (wrong, {**direct, "time": 610}, {**direct, "end_lat": 39}):
            actor.failure = {"sources_to_targets": [[bad]]}
            self.assertIsNone(checked_journey(actor, a, b, wrong, req))

    def test_corrected_time_and_road_are_published_together(self):
        a, b, c = town(1, 45, -93), town(2, 45.06, -93), town(3, 45.08, -93)
        wrong = {**leg(a, b, 153), "distance": 3.78, "shape": shape(a, b)}
        fixed = {**leg(a, b, 408), "distance": 6.67, "shape": shape(a, b)}
        other = {**leg(a, c, 700, 1), "distance": 8.90, "shape": shape(a, c)}

        class Retry:
            duration = 385

            def matrix(self, request):
                legs = [wrong, other] if len(request["targets"]) == 2 else [fixed]
                return {"sources_to_targets": [legs]}

            def route(self, request):
                return {"trip": {"summary": {"length": 6.68, "time": self.duration}}}

        router = Retry()
        for duration, expected in [(385, [[2, 10], [3, 15]]), (105, [[3, 15]])]:
            router.duration = duration
            row, roads = journey_row(router, a, [b, c], True)
            self.assertEqual(row[3], expected)
            self.assertEqual([[target, minutes] for target, minutes, path in roads], expected)

    def test_short_segments_either_side_of_the_date_line(self):
        a, b = town(1, 0, 179.99), town(2, 0, -179.99)
        self.assertTrue(consistent_shape({"distance": 2.23, "shape": shape(a, b)}))

    def test_share_exact_sections_before_simplification(self):
        a, b, c, d, e = (0, 0), (10, 0), (20, 1), (30, 0), (40, 0)
        # A near-straight bypass may simplify to identical endpoints.
        # Neither the shared trunk nor the onward leg is duplicated.
        journeys = [(3, 25, [a, b, c, d, e]), (2, 20, [a, b, d, e]), (4, 10, [a, b])]
        row = network(1, journeys)
        self.assertEqual(row["trips"], [[2, 20, [0, 1, 2]], [3, 25, [0, 1, 2]], [4, 10, [0]]])
        self.assertEqual(len(row["arcs"]), 3)
        # A visible bend still warrants its own branch.
        fork = network(1, [(3, 25, [a, b, (20, 12), d, e]), (2, 20, [a, b, d, e])])
        self.assertEqual(len(fork["arcs"]), 4)
        self.assertEqual(row, network(1, list(reversed(journeys))))
        with TemporaryDirectory() as folder:
            digest = write_network(Path(folder), 1, journeys, {})
            data = gzip.decompress((Path(folder) / digest).read_bytes())
            self.assertEqual(digest, sha256(data).hexdigest()[:24])
            self.assertEqual(row, json.loads(data))
            self.assertIsNone(write_network(Path(folder), 1, [(2, 5, [a])], {}))

    def test_subpixel_loop_leaves_no_zero_length_arc(self):
        a, b, c, d = (0, 0), (50, 0), (51, 1), (100, 0)
        data = network(1, [(2, 5, [a, b, c, b, d])])
        self.assertEqual(data["arcs"], [encode([a, b]), encode([b, d])])
        self.assertEqual(data["trips"], [[2, 5, [0, 1]]])

    def test_no_timed_neighbours_still_preserves_the_road(self):
        a, b = town(1, 40, -3), town(2, 40.1, -3)
        actor = Graph()
        edge = {**leg(a, b, 3601), "shape": shape(a, b), "distance": distance(a, b) / 1000}
        actor.failure = {"sources_to_targets": [[edge]]}
        roads = {}
        rows = matrix(actor, [a, b], {1}, lambda start, trips: roads.update({start: trips}))
        self.assertTrue(all(not times for _, _, _, times in rows))
        self.assertEqual([(i, m) for i, m, _ in roads[1]], [(2, None)])

    def test_longer_drives_remain_inspectable_without_changing_time_bands(self):
        a, b, c, d = [town(n, 40, -3 + .1 * n) for n in range(1, 5)]
        actor = Graph()
        row = []
        for i, (other, seconds) in enumerate([(b, 1681), (c, 3660), (d, None)]):
            edge = leg(a, other, seconds, i)
            if seconds:
                edge["shape"] = shape(a, other)
                edge["distance"] = distance(a, other) / 1000
            row.append(edge)
        actor.failure = {"sources_to_targets": [row]}
        files = {}
        def keep(start, journeys):
            files[start] = network(start, journeys, {p["id"]: [p["lon"], p["lat"]] for p in [a, b, c, d]})
        expected = matrix(actor, [a, b, c, d], {1})
        self.assertEqual(matrix(actor, [a, b, c, d], {1}, keep), expected)
        self.assertEqual(expected[0][-1], [[2, 30]])
        self.assertEqual(files[1]["trips"], [[2, 30, [0]], [3, None, [1], [c["lon"], c["lat"]]]])
        row[1]["end_lat"] += 1
        matrix(actor, [a, b, c, d], {1}, keep)
        self.assertEqual(files[1]["trips"], [[2, 30, [0]]])
        row[0]["shape"]["coordinates"][1][0] -= 1
        row[0]["distance"] = distance(a, town(9, b["lat"], b["lon"] - 1)) / 1000
        with self.assertRaises(ValueError):
            matrix(actor, [a, b, c, d], {1}, keep)


if __name__ == "__main__":
    unittest.main()
