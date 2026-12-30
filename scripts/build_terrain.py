#!/usr/bin/env python3
"""Buduje małe paczki terenu do przejazdu trasą: public/terrain/<z>/<x>/<y>.bin

  pip install -r scripts/requirements-terrain.txt
  python3 scripts/build_terrain.py          # pobiera tylko brakujące kafle
  python3 scripts/build_terrain.py --force  # buduje wszystko od nowa

Kafel to 256×256 punktów, gzip z dwóch części:
  1. wysokość: uint16 (0,2 m), różnica względem punktu z lewej; najpierw młodsze bajty, potem starsze
  2. las: 1 bit na punkt (tylko z=13)
z=13 (ok. 13 m na punkt) — okolice tras; z=10 (ok. 104 m) — panorama gór wokół.

Dane: wysokości Terrain Tiles (Mapzen, AWS Open Data), lasy © OpenStreetMap contributors (OpenFreeMap).
"""
from __future__ import annotations

import gzip
import io
import json
import math
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import mapbox_vector_tile
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RESORTS = ROOT / "public" / "resorts"
OUT = ROOT / "public" / "terrain"
DEM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
NEAR, FAR = 13, 10
NEAR_M, FAR_M = 700, 15000  # zapas wokół tras
STEP = 0.2


def get(url: str) -> bytes:
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ski-tracker-pwa/0.1"})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
                return gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data
        except OSError:
            if attempt == 4:
                raise
            time.sleep(2 ** attempt)
    raise AssertionError


def tile_f(lon: float, lat: float, z: int) -> tuple[float, float]:
    s = math.sin(math.radians(lat))
    return (lon + 180) / 360 * 2 ** z, (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * 2 ** z


def tiles_around(points: list[list[float]], z: int, margin: float) -> set[tuple[int, int]]:
    out = set()
    for lon, lat, *_ in points:
        fx, fy = tile_f(lon, lat, z)
        m = margin / (40075017 * math.cos(math.radians(lat)) / 2 ** z)
        out |= {(x, y) for x in range(int(fx - m), int(fx + m) + 1) for y in range(int(fy - m), int(fy + m) + 1)}
    return out


def forest(x: int, y: int, url: str) -> np.ndarray:
    """Maska lasu z=13 złożona z czterech kafli wektorowych z=14."""
    img = Image.new("L", (256, 256))
    for dx in (0, 1):
        for dy in (0, 1):
            tile = mapbox_vector_tile.decode(
                get(url.format(z=14, x=2 * x + dx, y=2 * y + dy)), default_options={"y_coord_down": True})
            layer = tile.get("landcover")
            if not layer:
                continue
            k = 128 / layer["extent"]
            part = Image.new("L", (128, 128))
            for f in layer["features"]:
                if f["properties"].get("class") != "wood":
                    continue
                g = f["geometry"]
                for poly in [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]:
                    # dziury (polany) na osobnej masce, żeby nie wycięły sąsiedniego lasu
                    m = Image.new("L", (128, 128))
                    md = ImageDraw.Draw(m)
                    for i, ring in enumerate(poly):
                        if len(ring) > 2:
                            md.polygon([(px * k, py * k) for px, py in ring], fill=0 if i else 255)
                    part.paste(255, (0, 0), m)
            img.paste(part, (dx * 128, dy * 128))
    return np.asarray(img) > 127


def build(z: int, x: int, y: int, forest_url: str) -> int:
    path = OUT / str(z) / str(x) / f"{y}.bin"
    rgb = np.asarray(Image.open(io.BytesIO(get(DEM.format(z=z, x=x, y=y)))).convert("RGB")).astype(np.float64)
    ele = rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
    q = np.clip(np.round(ele / STEP), 0, 65535).astype(np.uint16)
    delta = np.diff(q, axis=1, prepend=np.uint16(0)).astype(np.uint16)
    # znak do najmłodszego bitu (zigzag): małe różnice = małe liczby = lepsza kompresja
    signed = delta.astype(np.int16)
    zig = ((signed << 1) ^ (signed >> 15)).astype(np.uint16)
    raw = (zig & 255).astype(np.uint8).tobytes() + (zig >> 8).astype(np.uint8).tobytes()
    if z == NEAR:
        raw += np.packbits(forest(x, y, forest_url), bitorder="little").tobytes()
    data = gzip.compress(raw, 9, mtime=0)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return len(data)


def main() -> None:
    force = "--force" in sys.argv
    points = [p for f in RESORTS.glob("*.geojson") for x in json.loads(f.read_text(encoding="utf-8"))["features"]
              if x["geometry"]["type"] == "LineString" and x["properties"]["kind"] == "run"
              for p in x["geometry"]["coordinates"]]
    jobs = [(z, x, y) for z, m in ((NEAR, NEAR_M), (FAR, FAR_M)) for x, y in sorted(tiles_around(points, z, m))]
    todo = [j for j in jobs if force or not (OUT / str(j[0]) / str(j[1]) / f"{j[2]}.bin").exists()]
    forest_url = json.loads(get("https://tiles.openfreemap.org/planet"))["tiles"][0]
    print(f"kafli: {len(jobs)}, do zbudowania: {len(todo)}")
    with ThreadPoolExecutor(12) as ex:
        list(ex.map(lambda j: build(*j, forest_url), todo))
    total = sum(p.stat().st_size for p in OUT.rglob("*.bin"))
    print(f"razem {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
