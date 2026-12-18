import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from refresh import plan, prepare


def market(code, *points):
    return {"country": code, "towns": [dict(id=i, lat=0, lon=x) for i, x in points]}


class RefreshTests(unittest.TestCase):
    def test_returning_town_reuses_existing_roads(self):
        full = [market("ES", (1, 0), (2, .5))]
        partial = [market("ES", (1, 0))]
        summary, retained = plan(full, partial)
        self.assertEqual(summary["markets"], [])
        self.assertEqual(summary["retained"], 1)
        self.assertEqual(retained, full)
        summary, _ = plan(retained, full)
        self.assertEqual(summary["markets"], [])
        self.assertEqual(summary["retained"], 0)

    def test_first_build_and_input_validation(self):
        full = [market("AA", (1, 10), (2, 20))]
        summary, registry = plan([], full)
        self.assertEqual(summary["added"], 2)
        self.assertEqual(registry, full)
        for bad in ([], [market("..", (2, 0))], [market("US", (1, 0), (1, 0))],
                    [market("GB", (1, 0)), market("US", (1, 0))],
                    [market("FR", (True, 1))], [market("FR", (2, float("nan")))]):
            with self.assertRaises(ValueError):
                plan(full, bad)

    def test_new_location_at_date_line_only_changes_its_country(self):
        current = [market("FJ", (1, 179.9), (2, -162)), market("NZ", (3, -179.95))]
        updated = [*current[:1], current[1]]
        updated[0] = market("FJ", (1, 179.9), (2, -162), (4, -179.9))
        updated[0]["towns"][-1]["jobs"] = "Excluded from output"
        with TemporaryDirectory() as temp:
            path = Path(temp) / "new"
            summary = prepare(current, updated, path)
            self.assertEqual(summary["markets"], [
                dict(country="FJ", changed=[4], nearby=[1, 4], action="recheck")])
            self.assertEqual(sorted(p.name for p in path.iterdir()),
                             ["FJ.json", "candidate.json", "plan.json"])
            self.assertEqual(len(json.loads((path / "FJ.json").read_text())["towns"]), 3)
            self.assertNotIn("jobs", (path / "candidate.json").read_text())
            with self.assertRaises(FileExistsError):
                prepare(current, updated, path)

    def test_move_checks_old_and_new_neighbourhoods(self):
        before = [market("GB", (1, 0), (2, .25), (3, 5), (4, 10))]
        after = [market("GB", (1, 0), (2, 4.7), (3, 5), (4, 10))]
        summary, _ = plan(before, after)
        self.assertEqual(summary["moved"], 1)
        self.assertEqual(summary["markets"][0]["nearby"], [1, 2, 3])

    def test_corrected_country_retires_an_empty_partition(self):
        before = [market("AA", (1, 0)), market("BB", (2, .25))]
        after = [market("BB", (1, 0), (2, .25))]
        summary, retained = plan(before, after)
        self.assertEqual([row["action"] for row in summary["markets"]], ["retire", "recheck"])
        self.assertEqual(retained, after)
