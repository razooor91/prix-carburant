#!/usr/bin/env python3
"""Construit brands.json : identifiant de station (prix-carburants.gouv.fr) -> enseigne.

L'API officielle des prix ne fournit pas l'enseigne. On la déduit d'OpenStreetMap
(tags brand / operator / name des amenity=fuel) en associant chaque station officielle
à la station OSM la plus proche (< 200 m). Usage : python3 scripts/build_brands.py [sortie.json]
Options de test hors-ligne : --official fichier.json --osm fichier.json
"""
import json, math, re, sys, time, urllib.parse, urllib.request

EXPORT = ("https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/"
          "prix-des-carburants-en-france-flux-instantane-v2/exports/json?select=id,geom")
OVERPASS = ["https://overpass-api.de/api/interpreter",
            "https://overpass.private.coffee/api/interpreter",
            "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter"]
QUERY = '[out:json][timeout:240];area["ISO3166-1"="FR"][admin_level=2]->.a;nwr["amenity"="fuel"](area.a);out center tags qt;'
MAX_M = 200

# (motif en minuscules sans accents/ponctuation, nom affiché)
CANON = [
    ("totalenergies access", "TotalEnergies Access"), ("total access", "TotalEnergies Access"),
    ("totalenergies", "TotalEnergies"), ("total", "TotalEnergies"),
    ("leclerc", "E.Leclerc"), ("intermarche", "Intermarché"), ("carrefour", "Carrefour"),
    ("auchan", "Auchan"), ("super u", "Système U"), ("hyper u", "Système U"), ("systeme u", "Système U"),
    ("u express", "Système U"), ("casino", "Casino"), ("geant", "Casino"), ("esso", "Esso"),
    ("shell", "Shell"), ("avia", "Avia"), ("agip", "Eni"), ("eni", "Eni"), ("netto", "Netto"),
    ("cora", "Cora"), ("elan", "Elan"), ("dyneff", "Dyneff"), ("vito", "Vito"), ("bp", "BP"),
    ("sherpa", "Sherpa"), ("lidl", "Lidl"), ("colruyt", "Colruyt"), ("match", "Match"),
    ("monoprix", "Monoprix"), ("g20", "G20"), ("proxi", "Proxi"), ("petit casino", "Casino"),
    ("api", "API"), ("ewl", "EWL"), ("rbc", "RBC"), ("atac", "Atac"), ("simply", "Simply Market"),
]

_ACC = str.maketrans("àâäéèêëîïôöùûüç", "aaaeeeeiioouuuc")

def norm(s):
    return re.sub(r"[^a-z0-9 ]+", " ", s.lower().translate(_ACC)).strip()

def canon(raw):
    n = " " + re.sub(r"\s+", " ", norm(raw)) + " "
    for pat, name in CANON:
        if f" {pat} " in n or (len(pat) > 4 and pat in n):
            return name
    return re.sub(r"\s+", " ", raw).strip()

def brand_of(tags):
    for k in ("brand", "operator", "name"):
        v = (tags.get(k) or "").strip()
        if v and norm(v) not in ("station service", "station", "gas station", "fuel", "carburant", "libre service"):
            return canon(v)
    return None

def fetch(url, data=None, timeout=300):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": "prix-carburant-brands/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)

def get_osm():
    body = urllib.parse.urlencode({"data": QUERY}).encode()
    for attempt in range(3):
        for url in OVERPASS:
            try:
                j = fetch(url, body)
                if j.get("elements"):
                    print("Overpass OK :", url, len(j["elements"]), "éléments")
                    return j["elements"]
            except Exception as e:
                print("Overpass KO :", url, e)
        time.sleep(15 * (attempt + 1))
    raise SystemExit("Overpass indisponible")

def hav(a, b, c, d):
    r = math.pi / 180
    x, y = (c - a) * r, (d - b) * r
    h = math.sin(x / 2) ** 2 + math.cos(a * r) * math.cos(c * r) * math.sin(y / 2) ** 2
    return 12742000 * math.asin(math.sqrt(h))

def build(official, osm):
    grid = {}
    n_osm = 0
    for e in osm:
        t = e.get("tags") or {}
        lat = e.get("lat", (e.get("center") or {}).get("lat"))
        lon = e.get("lon", (e.get("center") or {}).get("lon"))
        b = brand_of(t)
        if lat is None or not b:
            continue
        n_osm += 1
        grid.setdefault((int(lat * 100), int(lon * 100)), []).append((lat, lon, b))
    names, idx, out = [], {}, {}
    for s in official:
        g = s.get("geom")
        if not g:
            continue
        la, lo = g["lat"], g["lon"]
        best, bd = None, MAX_M
        ci, cj = int(la * 100), int(lo * 100)
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for (a, b, br) in grid.get((ci + di, cj + dj), ()):
                    d = hav(la, lo, a, b)
                    if d < bd:
                        best, bd = br, d
        if best:
            if best not in idx:
                idx[best] = len(names); names.append(best)
            out[str(s["id"])] = idx[best]
    print(f"{len(out)}/{len(official)} stations avec enseigne ({n_osm} stations OSM avec marque)")
    return {"updated": time.strftime("%Y-%m-%d"), "n": names, "b": out}

def main():
    a = sys.argv[1:]
    dest = next((x for x in a if x.endswith(".json") and not x.startswith("--")), "brands.json")
    if "--official" in a:
        official = json.load(open(a[a.index("--official") + 1]))
        osm = json.load(open(a[a.index("--osm") + 1]))
    else:
        official = fetch(EXPORT)
        osm = get_osm()
    res = build(official, osm)
    if len(res["b"]) < 0.3 * len(official):           # garde-fou : ne pas écraser avec un résultat aberrant
        raise SystemExit("Taux d'association trop faible, fichier non écrit")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, separators=(",", ":"))
    print("écrit", dest)

if __name__ == "__main__":
    main()
