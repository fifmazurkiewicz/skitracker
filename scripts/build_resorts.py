#!/usr/bin/env python3
"""Pobiera trasy zjazdowe i wyciągi z OpenStreetMap (Overpass API) dla ośrodków
z scripts/resorts.json i zapisuje je do public/resorts/<id>.geojson + index.json.

Użycie:
  python3 scripts/build_resorts.py            # wszystkie ośrodki
  python3 scripts/build_resorts.py szczyrk    # wybrane

Dane: © OpenStreetMap contributors, licencja ODbL.
Tylko biblioteka standardowa — działa lokalnie i w GitHub Actions.
"""
from __future__ import annotations

import json
import sys
import time
import urllib.parse
import urllib.request
from datetime import date
from pathlib import Path

from elevation import add_elevation

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "scripts" / "resorts.json"
OUT = ROOT / "public" / "resorts"
ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]
SKIP_AERIALWAY = "^(station|pylon|goods|zip_line|canopy)$"


def query(bbox: list[float]) -> dict:
    w, s, e, n = bbox
    b = f"{s},{w},{n},{e}"
    q = f"""
[out:json][timeout:180];
(
  way["piste:type"="downhill"]({b});
  way["aerialway"]["aerialway"!~"{SKIP_AERIALWAY}"]({b});
  relation["route"="piste"]["piste:type"="downhill"]({b});
);
out tags geom;
"""
    data = urllib.parse.urlencode({"data": q}).encode()
    last_err: Exception | None = None
    for attempt in range(3):  # najpierw każdy serwer po razie, dopiero potem czekanie
        for url in ENDPOINTS:
            try:
                req = urllib.request.Request(url, data=data, headers={"User-Agent": "ski-tracker-pwa/0.1"})
                with urllib.request.urlopen(req, timeout=240) as r:
                    return json.load(r)
            except Exception as err:  # noqa: BLE001
                last_err = err
                print(f"  {url} próba {attempt + 1}: {err}", file=sys.stderr)
        time.sleep(10 * (attempt + 1))
    raise RuntimeError(f"Overpass niedostępny: {last_err}")


def coords(geom: list[dict]) -> list[list[float]]:
    return [[round(p["lon"], 6), round(p["lat"], 6)] for p in geom if p]


def to_features(osm: dict) -> list[dict]:
    ways: dict[int, dict] = {}
    rels: list[dict] = []
    for el in osm.get("elements", []):
        if el["type"] == "way" and el.get("geometry"):
            ways[el["id"]] = el
        elif el["type"] == "relation":
            rels.append(el)

    # Relacje tras: uzupełnij nazwę/numer/trudność na odcinkach, które ich nie mają.
    extra: list[dict] = []
    for rel in rels:
        rt = rel.get("tags", {})
        for m in rel.get("members", []):
            if m.get("type") != "way" or not m.get("geometry"):
                continue
            w = ways.get(m["ref"])
            if w is None:
                extra.append({"id": m["ref"], "geometry": m["geometry"], "tags": dict(rt)})
                continue
            t = w.setdefault("tags", {})
            for k in ("name", "ref", "piste:difficulty", "piste:name", "piste:ref"):
                if k in rt and k not in t:
                    t[k] = rt[k]
            t.setdefault("piste:type", "downhill")

    feats = []
    for w in list(ways.values()) + extra:
        t = w.get("tags", {})
        line = coords(w["geometry"])
        if len(line) < 2:
            continue
        if "aerialway" in t:
            kind = "lift"
            props = {"kind": kind, "lift_type": t["aerialway"]}
        elif t.get("piste:type") == "downhill":
            kind = "run"
            props = {"kind": kind, "difficulty": t.get("piste:difficulty", "unknown")}
            if t.get("piste:grooming") == "backcountry" or props["difficulty"] == "freeride":
                props["difficulty"] = "freeride"
        else:
            continue
        name = t.get("piste:name") or t.get("name")
        ref = t.get("piste:ref") or t.get("ref")
        if name:
            props["name"] = name
        if ref:
            props["ref"] = ref
        props["label"] = name or ref or ""
        props["osm_id"] = w["id"]
        closed = len(line) >= 4 and line[0] == line[-1]
        if kind == "run" and closed and t.get("area") == "yes":
            geom = {"type": "Polygon", "coordinates": [line]}  # szeroki stok
        else:
            geom = {"type": "LineString", "coordinates": line}
        feats.append({"type": "Feature", "properties": props, "geometry": geom})
    return feats


def main() -> None:
    resorts = json.loads(CONFIG.read_text(encoding="utf-8"))
    only = set(sys.argv[1:])
    OUT.mkdir(parents=True, exist_ok=True)
    index_path = OUT / "index.json"
    index = {r["id"]: r for r in json.loads(index_path.read_text(encoding="utf-8"))} if index_path.exists() else {}

    failed: list[str] = []
    for r in resorts:
        if only and r["id"] not in only:
            continue
        print(f"→ {r['name']}")
        try:
            feats = to_features(query(r["bbox"]))
        except RuntimeError as err:
            print(f"  pominięto, zostają poprzednie dane: {err}", file=sys.stderr)
            failed.append(r["id"])
            continue
        try:
            add_elevation(feats)
        except Exception as err:  # noqa: BLE001
            print(f"  bez wysokości: {err}", file=sys.stderr)  # aplikacja działa też bez nich
        runs = sum(f["properties"]["kind"] == "run" for f in feats)
        lifts = len(feats) - runs
        fc = {"type": "FeatureCollection",
              "attribution": "© OpenStreetMap contributors (ODbL)",
              "features": feats}
        (OUT / f"{r['id']}.geojson").write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        w, s, e, n = r["bbox"]
        index[r["id"]] = {
            "id": r["id"], "name": r["name"], "country": r["country"],
            "region": r["region"], "area": r["area"],
            "bbox": r["bbox"], "center": [round((w + e) / 2, 5), round((s + n) / 2, 5)],
            "file": f"{r['id']}.geojson", "version": date.today().isoformat(),
            "runs": runs, "lifts": lifts,
        }
        print(f"  {runs} odcinków tras, {lifts} wyciągów")
        time.sleep(5)  # grzecznie wobec Overpass

    # Ośrodki z konfiguracji bez danych też trafiają do indeksu (version=null).
    for r in resorts:
        if r["id"] not in index:
            w, s, e, n = r["bbox"]
            index[r["id"]] = {"id": r["id"], "name": r["name"], "country": r["country"],
                              "region": r["region"], "area": r["area"], "bbox": r["bbox"],
                              "center": [round((w + e) / 2, 5), round((s + n) / 2, 5)],
                              "file": f"{r['id']}.geojson", "version": None}
    order = [r["id"] for r in resorts]
    out = [index[i] for i in order if i in index]
    index_path.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if failed:
        print(f"Do ponowienia: {' '.join(failed)}", file=sys.stderr)
        if len(failed) == len(only or resorts):
            sys.exit(1)


if __name__ == "__main__":
    main()
