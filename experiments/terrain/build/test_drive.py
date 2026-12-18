"""Regression checks with a fake road graph. No downloads or C++ bindings."""
import unittest
from drive import band, distance, locate, matrix, regional_points, subset


def town(i, lat, lon):
    return {"id": i, "lat": lat, "lon": lon}


def leg(a, b, seconds, i=0):
    return {"begin_lat": a["lat"], "begin_lon": a["lon"], "end_lat": b["lat"],
            "end_lon": b["lon"], "time": seconds, "from_index": 0, "to_index": i}


class Graph:
    def __init__(self):
        self.targets = []
        self.failure = None

    def locate(self, request):
        p, = request["locations"]
        if p["lat"] < 0:
            return [{"edges": []}]
        return [{"edges": [{"correlated_lat": max(40, p["lat"]), "correlated_lon": p["lon"]}]}]

    def matrix(self, request):
        assert request["costing"] == "auto"
        assert request["costing_options"]["auto"]["exclude_ferries"]
        assert "date_time" not in request
        assert len(request["targets"]) <= 128
        a, = request["sources"]
        self.targets.append(len(request["targets"]))
        row = []
        for i, b in enumerate(request["targets"]):
            seconds = None if b["lon"] == 0 else (900 if a["lat"] < b["lat"] else 902)
            row.append(leg(a, b, seconds, i))
        return self.failure or {"sources_to_targets": [row]}


class Routes(unittest.TestCase):
    def setUp(self):
        self.a, self.b = town(1, 40, -3), town(2, 40.1, -3)
        self.actor = Graph()

    def test_two_hubs_share_one_complete_neighbourhood(self):
        points = [self.a, self.b, town(3, 40.2, -3), town(4, 41, -3), town(5, 42, -3)]
        self.assertEqual(subset(points, [], 0), (points, None))
        selected, origins = subset(points, [1, 2, 1], 12)
        self.assertEqual([p["id"] for p in selected], [1, 2, 3, 4])
        self.assertEqual(origins, {1, 2, 3})
        rows = matrix(self.actor, selected, origins)
        self.assertIn([4, 15], rows[2][-1])
        self.assertEqual(rows[3][-1], [])
        self.assertEqual(len(self.actor.targets), 3)
        for hubs, radius in [([91], 10), ([1], -10), ([3], float("nan"))]:
            with self.assertRaises(ValueError):
                subset(points, hubs, radius)

    def test_subset_handles_the_international_date_line(self):
        points = [town(1, 50, 179.9), town(2, 50, -179.9), town(3, 50, 0)]
        self.assertEqual(subset(points, [1], 16), (points[:2], {1, 2}))

    def test_disjoint_regions_preserve_cross_border_links(self):
        points = [self.a, self.b, town(3, 40.94, -3), town(4, 42, -3)]
        expected = matrix(self.actor, points)
        merged = []
        for ids in [[1], [2, 3, 4]]:
            pool, owners = regional_points(points, ids)
            rows = matrix(self.actor, pool, owners)
            merged.extend(r for r in rows if r[0] in owners)
        self.assertEqual(sorted(merged), expected)
        self.assertEqual(regional_points(points, [1]), (points[:2], {1}))
        for invalid in [[], [False], [True], [91], [1, 1], ["1"]]:
            with self.assertRaises(ValueError):
                regional_points(points, invalid)

    def test_round_up_after_rejecting_missing_and_long_routes(self):
        for seconds, minutes in [(0, None), (1, 5), (1800, 30), (1801, 35), (3600, 60),
                                 (3601, None), (None, None), (float("nan"), None)]:
            self.assertEqual(band(self.a, self.b, leg(self.a, self.b, seconds)), minutes)

    def test_far_snaps_are_rejected_at_either_end(self):
        for key in ["begin_lat", "end_lon"]:
            edge = leg(self.a, self.b, 123)
            edge[key] += 0.012
            self.assertIsNone(band(self.a, self.b, edge))
        points = [self.a, town(3, -21, 0), town(4, 39.9, -3), self.b]
        self.assertEqual(list(locate(self.actor, points)), [self.a, self.b])

    def test_directional_journeys_and_no_unreachable_links(self):
        isolated = town(3, 40, -5)
        rows = matrix(self.actor, [self.b, isolated, self.a])
        self.assertEqual([r[3] for r in rows], [[[2, 15]], [[1, 20]], []])
        self.assertEqual(self.actor.targets, [1, 1])
        rows = matrix(self.actor, [town(1, 40, 0), town(2, 40, -0.3)])
        self.assertEqual(rows[1][3], [])
        self.assertEqual(rows[0][3], [[2, 20]])

    def test_one_unreachable_island_does_not_hide_the_road_next_door(self):
        from drive import config
        from types import SimpleNamespace
        from unittest.mock import patch
        settings = {"service_limits": {}, "loki": {"use_connectivity": True}, "mjolnir": {}}
        fake = SimpleNamespace(get_config=lambda **_: settings)
        with patch.dict("sys.modules", {"valhalla": fake}):
            self.assertFalse(config("test")["loki"]["use_connectivity"])
        origin, nearby, island = town(1, 21, .1), town(2, 21, .2), town(3, 21, 0)
        rows = matrix(self.actor, [origin, nearby, island], {1})
        self.assertEqual(self.actor.targets, [2])
        self.assertEqual(rows[0][3], [[2, 20]])

    def test_limit_dense_batches_and_use_exact_search_distance(self):
        a = town(1, 0, 179.99)
        b = town(2, 0, -179.99)
        self.assertAlmostEqual(distance(a, b), 2223.9, places=1)
        self.assertEqual(matrix(self.actor, [a, b])[0][3], [[2, 20]])
        points = [town(i, 41, -2 - i / 1000) for i in range(130)]
        for row in matrix(self.actor, points):
            self.assertEqual(len(row[3]), 129)
        self.assertIn(128, self.actor.targets)
        self.assertIn(1, self.actor.targets)

    def test_pedestrian_centres_and_disconnected_extracts(self):
        class OldTown(Graph):
            def locate(self, request):
                p, = request["locations"]
                if p["lat"] < 0:
                    return [{"edges": None}]
                # The closest usable outgoing street is one block away.
                if p["radius"] < 110:
                    return [{"edges": []}]
                return [{"edges": [{"correlated_lat": p["lat"] + .001,
                                     "correlated_lon": p["lon"]}]}]

        actor = OldTown()
        self.assertEqual(list(locate(actor, [self.a, town(3, -21, 0)])), [self.a])

    def test_reject_ignored_costing_options_and_partial_results(self):
        for data in [{"warnings": ["unsupported"]}, {"sources_to_targets": [[]]},
                     {"sources_to_targets": [[leg(self.a, self.b, 800, 1)]]}]:
            self.actor.failure = data
            with self.assertRaises(ValueError):
                matrix(self.actor, [self.a, self.b])


if __name__ == "__main__":
    unittest.main()
