#!/usr/bin/env python3
"""Dopisuje wysokość (m n.p.m.) jako trzecią współrzędną tras i wyciągów.

Używane przez build_resorts.py; samodzielnie uzupełnia istniejące paczki:
  python3 scripts/elevation.py

Dane: Terrain Tiles (Mapzen / AWS Open Data), format terrarium. Tylko biblioteka standardowa.
"""
from __future__ import annotations

import json
import math
import struct
import sys
import time
import urllib.request
import zlib
from pathlib import Path

URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ZOOM = 14  # ok. 6,5 m na piksel na szerokości Alp
SIZE = 256


def decode_png(data: bytes) -> tuple[int, list[bytearray]]:
    """Dekoduje 8-bitowy PNG RGB/RGBA bez przeplotu. Zwraca (liczba kanałów, wiersze)."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("to nie jest PNG")
    i, idat, w, h, bpp = 8, b"", 0, 0, 0
    while i < len(data):
        n, typ = struct.unpack(">I4s", data[i:i + 8])
        body = data[i + 8:i + 8 + n]
        if typ == b"IHDR":
            w, h, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", body)
            if depth != 8 or color not in (2, 6) or interlace:
                raise ValueError("nieobsługiwany format PNG")
            bpp = 3 if color == 2 else 4
        elif typ == b"IDAT":
            idat += body
        i += n + 12
    raw, stride = zlib.decompress(idat), w * bpp
    rows: list[bytearray] = []
    prev = bytearray(stride)
    for y in range(h):
        o = y * (stride + 1)
        f, cur = raw[o], bytearray(raw[o + 1:o + 1 + stride])
        for x in range(stride):
            a = cur[x - bpp] if x >= bpp else 0
            b = prev[x]
            if f == 1:
                cur[x] = (cur[x] + a) & 255
            elif f == 2:
                cur[x] = (cur[x] + b) & 255
            elif f == 3:
                cur[x] = (cur[x] + (a + b) // 2) & 255
            elif f == 4:
                c = prev[x - bpp] if x >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                cur[x] = (cur[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(cur)
        prev = cur
    return bpp, rows


class Elevation:
    def __init__(self) -> None:
        self.tiles: dict[tuple[int, int], tuple[int, list[bytearray]]] = {}

    def _tile(self, x: int, y: int) -> tuple[int, list[bytearray]]:
        if (x, y) not in self.tiles:
            url = URL.format(z=ZOOM, x=x, y=y)
            for attempt in range(4):
                try:
                    with urllib.request.urlopen(url, timeout=60) as r:
                        self.tiles[(x, y)] = decode_png(r.read())
                    break
                except OSError:
                    if attempt == 3:
                        raise
                    time.sleep(2 ** attempt)
        return self.tiles[(x, y)]

    def _px(self, px: int, py: int) -> float:
        bpp, rows = self._tile(px // SIZE, py // SIZE)
        row, o = rows[py % SIZE], (px % SIZE) * bpp
        return row[o] * 256 + row[o + 1] + row[o + 2] / 256 - 32768

    def at(self, lon: float, lat: float) -> float:
        n = 2 ** ZOOM * SIZE
        s = math.sin(math.radians(lat))
        fx = (lon + 180) / 360 * n - 0.5
        fy = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n - 0.5
        x, y = math.floor(fx), math.floor(fy)
        tx, ty = fx - x, fy - y
        top = self._px(x, y) * (1 - tx) + self._px(x + 1, y) * tx
        bottom = self._px(x, y + 1) * (1 - tx) + self._px(x + 1, y + 1) * tx
        return top * (1 - ty) + bottom * ty


def add_elevation(features: list[dict]) -> None:
    """Uzupełnia współrzędne w miejscu: [lon, lat] → [lon, lat, m n.p.m.]."""
    ele = Elevation()
    # najpierw policz wszystko, żeby błąd sieci nie zostawił połowy tras z wysokością
    out = []
    for f in features:
        g = f["geometry"]
        lines = g["coordinates"] if g["type"] == "Polygon" else [g["coordinates"]]
        new = [[[p[0], p[1], round(ele.at(p[0], p[1]))] for p in line] for line in lines]
        out.append(new if g["type"] == "Polygon" else new[0])
    for f, c in zip(features, out):
        f["geometry"]["coordinates"] = c


def main() -> None:
    folder = Path(__file__).resolve().parent.parent / "public" / "resorts"
    for path in sorted(folder.glob("*.geojson")):
        fc = json.loads(path.read_text(encoding="utf-8"))
        add_elevation(fc["features"])
        path.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"{path.name}: {len(fc['features'])} obiektów", file=sys.stderr)


if __name__ == "__main__":
    main()
