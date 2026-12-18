"""A restrictive snap may salvage an isolated centre, never invent a route."""
import unittest
from drive import locate, location, try_street


class Stub:
    road = "service_other"
    inbound, outbound, alternate = None, None, 770
    shift = 0.003

    def locate(self, request):
        p, = request["locations"]
        assert request["verbose"]
        return [{"edges": [{"correlated_lat": p["lat"], "correlated_lon": p["lon"],
                            "edge": {"classification": {"classification": self.road}}}]}]

    def matrix(self, request):
        assert request["costing_options"]["auto"]["exclude_ferries"]
        rows = []
        for i, a in enumerate(request["sources"]):
            row = []
            for j, b in enumerate(request["targets"]):
                t = self.outbound if a["lat"] == 53 else self.inbound
                shift = 0
                if "search_filter" in a:
                    assert a["search_filter"] == {"max_road_class": "primary", "min_road_class": "residential"}
                    t, shift = self.alternate, self.shift
                row.append({"time": t, "begin_lat": a["lat"] + shift, "begin_lon": a["lon"],
                            "end_lat": b["lat"], "end_lon": b["lon"], "from_index": i, "to_index": j})
            rows.append(row)
        return {"sources_to_targets": rows}


class StreetAccess(unittest.TestCase):
    def setUp(self):
        self.origin = {"id": 10, "lat": 53, "lon": -1.3}
        self.near = [{"id": i + 20, "lat": 53.01 + i / 1000, "lon": -1.3} for i in range(147)]
        self.graph = Stub()

    def test_isolated_service_link_uses_local_street_without_moving_centre(self):
        town, = locate(self.graph, [self.origin], [self.origin] + self.near)
        self.assertEqual(town, dict(self.origin, street=True))
        self.assertNotIn("search_filter", location(self.origin))
        self.assertIn("search_filter", location(town))

    def test_do_not_change_a_valid_link_in_either_direction(self):
        self.graph.inbound = 3600
        self.assertFalse(try_street(self.graph, self.origin, self.near))
        self.graph.inbound, self.graph.outbound = None, 720
        self.assertFalse(try_street(self.graph, self.origin, self.near))
        self.graph.road = "residential"
        self.graph.outbound = None
        self.assertEqual(list(locate(self.graph, [self.origin], self.near)), [self.origin])

    def test_no_guesses_on_islands_far_snaps_or_roads_over_one_hour(self):
        self.assertFalse(try_street(self.graph, self.origin, [dict(self.near[0], lat=53.42)]))
        for value in (None, 3601):
            self.graph.alternate = value
            self.assertFalse(try_street(self.graph, self.origin, self.near))
        self.graph.alternate = 40
        self.graph.shift = 0.01
        self.assertFalse(try_street(self.graph, self.origin, self.near))


if __name__ == "__main__":
    unittest.main()
