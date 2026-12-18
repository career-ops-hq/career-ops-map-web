"""Synthetic GeoNames extracts for the offline departure builder."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from departures import departures, write_outputs


def row(i, name="Río", country="ES", feature="PPL", kind="P", population=10000,
        lat="41.123456", lon="-3.123454"):
    return "\t".join([str(i), name, "Rio", "Noise,More", lat, lon, kind, feature,
                      country, "", "01", "", "", "", str(population), "", "", "", ""])


class DepartureTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.zip = self.root / "cities1000.zip"
        self.towns = self.root / "expanded.json"
        self.names = self.root / "names.json"
        self.market = dict(country="ES", towns=[dict(id=5, lat=42.12345678, lon=0)])

    def archive(self, rows, member="cities1000.txt"):
        with ZipFile(self.zip, "w") as archive:
            archive.writestr(member, "\r\n".join(rows) + "\r\n")

    def test_cli_preserves_catalog_and_orders_local_names(self):
        catalog = self.root / "catalog.json"
        original = json.dumps(self.market)
        catalog.write_text(original, encoding="utf-8")
        rows = [row(3104499, "Gasteiz / Vitoria"), row(5), row(2, "Río / Riu"), row(1)]
        cmd = [sys.executable, "-B", Path(__file__).with_name("departures.py"),
               "--cities", self.zip, "--catalog", catalog, "--min-population", "10000",
               "--towns", self.towns, "--names", self.names]
        results = []
        for items in (rows, reversed(rows)):
            self.archive(items)
            subprocess.run(cmd, check=True)
            results.append((self.towns.read_bytes(), self.names.read_bytes()))
            self.towns.unlink()
            self.names.unlink()
        self.assertEqual(*results)
        expanded, names = map(json.loads, results[0])
        self.assertEqual(catalog.read_text(encoding="utf-8"), original)
        self.assertEqual(expanded["country"], "ES")
        self.assertEqual([p["id"] for p in expanded["towns"]], [1, 2, 5, 3104499])
        self.assertEqual(expanded["towns"][2], self.market["towns"][0])
        self.assertEqual([p["id"] for p in names], [1, 2, 3104499])
        self.assertEqual(names[0], dict(id=1, country="ES", name="Río", region="01",
                                        lat=41.12346, lon=-3.12345, aliases=[], population=10000))
        self.assertEqual(names[1]["aliases"], ["Río", "Riu"])
        self.assertEqual(names[2]["name"], "Vitoria-Gasteiz")
        self.assertEqual(names[2]["aliases"], ["Gasteiz / Vitoria", "Gasteiz", "Vitoria"])
        self.assertEqual([p for p in expanded["towns"] if p["id"] != 5],
                         [dict(id=p["id"], lat=p["lat"], lon=p["lon"]) for p in names])

    def test_selection_and_empty_supplement(self):
        types = ["PPL", "PPLA", "PPLA2", "PPLA3", "PPLA4", "PPLA5", "PPLC"]
        self.archive([row(i, feature=t) for i, t in enumerate(types, 10)] +
                     [row(1, population=9999), row(2, country="PT"), row(3, kind="A"),
                      row(4, feature="PPLX"), row(6, feature="PPLA6")])
        self.assertEqual([p["id"] for p in departures(self.zip, self.market, 10000)[1]],
                         list(range(10, 17)))
        self.assertEqual(departures(self.zip, self.market, 10001), (self.market, []))

    def test_invalid_inputs(self):
        for rows in [["short"], [row(0)], [row(1), row(1)], [row(1, lat="nan")],
                     [row(1, lon="180.000001")], [row(1, population=-1)], [row(1, " ")]]:
            self.archive(rows)
            with self.assertRaises(ValueError):
                departures(self.zip, self.market, 10000)
        self.archive([row(1)], "other.txt")
        with self.assertRaises(ValueError):
            departures(self.zip, self.market, 10000)
        self.archive([row(1)])
        for market in [dict(country="es", towns=[]), dict(country="ES", towns={}),
                       dict(country="ES", towns=self.market["towns"] * 2),
                       dict(country="ES", towns=[dict(id=1, lat=91, lon=0)])]:
            with self.assertRaises(ValueError):
                departures(self.zip, market, 10000)
        with self.assertRaises(ValueError):
            departures(self.zip, self.market, -1)

    def test_exclusive_outputs_and_rollback(self):
        self.names.write_bytes(b"keep")
        for first, second in [(self.towns, self.names), (self.names, self.towns),
                              (self.towns, self.towns)]:
            with self.assertRaises(FileExistsError):
                write_outputs([(first, {}), (second, [])])
            self.assertEqual(self.names.read_bytes(), b"keep")
            self.assertFalse(self.towns.exists())


if __name__ == "__main__":
    unittest.main()
