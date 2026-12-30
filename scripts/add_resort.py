#!/usr/bin/env python3
"""Dopisuje ośrodek zgłoszony z aplikacji (workflow add-resort.yml).

  RESORT='{"id": …}' python3 scripts/add_resort.py register   # → scripts/resorts.json
  python3 scripts/add_resort.py check <id>                    # po build_resorts.py
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "scripts" / "resorts.json"
KEYS = ("id", "name", "country", "region", "area", "bbox")


def register() -> None:
    r = json.loads(os.environ["RESORT"])
    if not isinstance(r, dict) or set(r) != set(KEYS):
        sys.exit("Zgłoszenie ma niewłaściwe pola")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,39}", str(r["id"])):
        sys.exit("Niewłaściwe id")
    if not re.fullmatch(r"[A-Z]{2}", str(r["country"])):
        sys.exit("Niewłaściwy kraj")
    for k in ("name", "region", "area"):
        if not isinstance(r[k], str) or not 2 <= len(r[k]) <= 130 or not r[k].isprintable():
            sys.exit(f"Niewłaściwe pole {k}")
    box = r["bbox"]
    if not isinstance(box, list) or len(box) != 4 or not all(type(v) in (int, float) for v in box):
        sys.exit("Niewłaściwy obszar")
    w, s, e, n = box
    if not (-180 <= w < e <= 180 and -80 <= s < n <= 80 and e - w <= 0.6 and n - s <= 0.4):
        sys.exit("Obszar jest za duży albo pusty")
    resorts = json.loads(CONFIG.read_text(encoding="utf-8"))
    if any(x["id"] == r["id"] for x in resorts):
        sys.exit("Ten ośrodek już jest")
    resorts.append(r)
    items = ["  {\n" + ",\n".join(f'    "{k}": {json.dumps(x[k], ensure_ascii=False)}' for k in KEYS) + "\n  }" for x in resorts]
    CONFIG.write_text("[\n" + ",\n".join(items) + "\n]\n", encoding="utf-8")
    if out := os.environ.get("GITHUB_OUTPUT"):
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"id={r['id']}\n")
    print(f"Dopisano {r['id']}")


def check(rid: str) -> None:
    fc = json.loads((ROOT / "public" / "resorts" / f"{rid}.geojson").read_text(encoding="utf-8"))
    runs = [f["geometry"]["coordinates"] for f in fc["features"]
            if f["properties"]["kind"] == "run" and f["geometry"]["type"] == "LineString"]
    if not runs:
        sys.exit("Brak tras w tym obszarze")
    if any(len(p) < 3 for c in runs for p in c):
        sys.exit("Brak wysokości — nie udało się pobrać terenu")
    drops = [c[0][2] - c[-1][2] for c in runs]
    down, up = sum(d > 10 for d in drops), sum(d < -10 for d in drops)
    print(f"Trasy: {len(runs)}, w dół: {down}, pod górę: {up}")
    # OSM rysuje trasy w kierunku jazdy; dużo „pod górę” znaczy, że dane albo wysokości są złe
    if up > max(2, 0.3 * (up + down)):
        sys.exit("Za dużo tras biegnie pod górę")


if __name__ == "__main__":
    if sys.argv[1:] == ["register"]:
        register()
    elif len(sys.argv) == 3 and sys.argv[1] == "check":
        check(sys.argv[2])
    else:
        sys.exit(__doc__)
