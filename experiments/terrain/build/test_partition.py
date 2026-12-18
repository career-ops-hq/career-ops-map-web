import unittest

from partition import bounds, partition
from test_drive import town


class Parts(unittest.TestCase):
    def test_only_one_owner_at_the_edge_but_overlapping_roads(self):
        points = [town(i, 55, i - 2) for i in [1, 2, 3]]
        sides = {"west": [-2, 50, 0, 60], "east": [0, 50, 2, 60]}
        owners = partition(points, sides, {3})
        self.assertEqual(owners, {"west": points[:1], "east": points[1:2]})
        self.assertGreater(bounds(owners["west"], 175)[2], points[1]["lon"])
        self.assertLess(bounds(owners["east"], 175)[0], points[0]["lon"])
        for bad in [{"a": sides["west"]}, {**sides, "duplicate": sides["east"]},
                    {"..": [-2, 50, 2, 60]}]:
            with self.assertRaises(ValueError):
                partition(points, bad)

    def test_two_sides_of_the_date_line_and_high_latitudes(self):
        for point in (town(1, 55, -179.9), town(2, 89.95, 4), town(3, -89.5, 7)):
            self.assertEqual(bounds([point], 170)[::2], [-180, 180])
        for km in (100, 0, float("nan")):
            with self.assertRaises(ValueError):
                bounds([town(1, 35, -120)], km)


if __name__ == "__main__":
    unittest.main()
