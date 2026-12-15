#!/usr/bin/env python3
"""Construit vehicles.json : catalogue marque -> modèle -> motorisations (ADEME Car Labelling).

Source : https://data.ademe.fr/datasets/ademe-car-labelling (Licence Ouverte, mise à jour trimestrielle).
Contient la consommation officielle (WLTP, cycle mixte) mais PAS la contenance du réservoir
(aucune base ouverte ne la fournit) : elle est estimée côté application, puis corrigée par l'utilisateur.
Usage : python3 scripts/build_vehicles.py [sortie.json]
"""
import json, re, sys, time, urllib.parse, urllib.request

BASE = "https://data.ademe.fr/data-fair/api/v1/datasets/ademe-car-labelling/lines"
FIELDS = "Marque,Modèle,Description_Commerciale,Energie,Conso_vitesse_mixte_Min,Conso_vitesse_mixte_Max"
# Energie ADEME -> (carburant de l'appli, type)
ENERGY = {
    "ESSENCE": ("e10", ""), "GAZOLE": ("gazole", ""),
    "ESS+ELEC HNR": ("e10", "hnr"), "GAZ+ELEC HNR": ("gazole", "hnr"),
    "ELEC+ESSENC HR": ("e10", "hr"), "ELEC+GAZOLE HR": ("gazole", "hr"),
    "SUPERETHANOL": ("e85", ""), "ESS+G.P.L.": ("e10", "gpl"),
}  # ELECTRIC exclu : pas de carburant liquide
BRANDS = {"B.M.W.": "BMW", "MERCEDES": "Mercedes-Benz", "MERCEDES-BENZ": "Mercedes-Benz", "DS": "DS", "MG": "MG",
          "BYD": "BYD", "DFSK": "DFSK", "GAC": "GAC", "KGM": "KGM", "SSANGYONG": "SsangYong", "VOLKSWAGEN": "Volkswagen",
          "ALFA ROMEO": "Alfa Romeo", "LAND ROVER": "Land Rover", "ROLLS ROYCE": "Rolls-Royce", "ASTON MARTIN": "Aston Martin",
          "M.G.": "MG", "LAMBORGHIN": "Lamborghini", "ROLLS ROYC": "Rolls-Royce", "KIA": "Kia", "CITROEN": "Citroën", "SKODA": "Škoda"}

def word(w):
    if any(c.isdigit() for c in w) or len(w) <= 3 or not w.isupper():
        return w
    return w[:1] + w[1:].lower()

def nice(s):
    return re.sub(r"[A-Za-zÀ-ÿ0-9.!+\-/']+", lambda m: word(m.group(0)), s.strip())

def fetch_all():
    url = BASE + "?" + urllib.parse.urlencode({"size": 1000, "select": FIELDS})
    rows = []
    while url:
        for attempt in range(3):
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "gazolinao-build/1.0"}), timeout=120) as r:
                    j = json.load(r)
                break
            except Exception as e:
                print("retry", attempt, e); time.sleep(5 * (attempt + 1))
        else:
            raise SystemExit("ADEME indisponible")
        rows += j["results"]; url = j.get("next")
    print(len(rows), "lignes ADEME")
    return rows

def build(rows):
    cat = {}
    for r in rows:
        e = ENERGY.get(r.get("Energie"))
        lo, hi = r.get("Conso_vitesse_mixte_Min"), r.get("Conso_vitesse_mixte_Max")
        if not e or not r.get("Marque") or not r.get("Modèle") or lo is None or hi is None:
            continue
        conso = round((lo + hi) / 2, 1)
        if conso <= 0:
            continue
        brand = BRANDS.get(r["Marque"].strip().upper(), nice(r["Marque"]))
        model = nice(r["Modèle"])
        label = nice(r.get("Description_Commerciale") or r["Modèle"])
        cat.setdefault(brand, {}).setdefault(model, set()).add((label, e[0], conso, e[1]))
    out = []
    for b in sorted(cat):
        models = []
        for m in sorted(cat[b]):
            vs = sorted(cat[b][m], key=lambda v: (v[0], v[1], v[2]))
            models.append({"n": m, "v": [list(v) for v in vs]})
        out.append({"n": b, "m": models})
    n_v = sum(len(m["v"]) for b in out for m in b["m"])
    print(len(out), "marques,", sum(len(b["m"]) for b in out), "modèles,", n_v, "motorisations")
    return {"updated": time.strftime("%Y-%m-%d"), "b": out}, n_v

if __name__ == "__main__":
    dest = sys.argv[1] if len(sys.argv) > 1 else "vehicles.json"
    res, n = build(fetch_all())
    if n < 300:
        raise SystemExit("Catalogue trop petit, fichier non écrit")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, separators=(",", ":"))
    print("écrit", dest)
