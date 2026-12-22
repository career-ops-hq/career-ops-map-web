"""Resolve only newly listed locations with Map's existing GeoNames rules."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cities import cities, locate

# No file names or Python expressions come from the employer.
if __name__ == "__main__":
    result = []
    for card, location, countries in json.load(sys.stdin):
        for key in locate(location, countries):
            result.append([card, int(key), *cities[key]])
    json.dump(result, sys.stdout, ensure_ascii=False)
