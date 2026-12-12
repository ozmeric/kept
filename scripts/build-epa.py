#!/usr/bin/env python3
"""Turn the EPA fuel economy file (fueleconomy.gov vehicles.csv) into small per-year JSON files the app reads.

    python3 scripts/build-epa.py vehicles.csv data/epa

Refresh (a few times a year, when new model years appear): download vehicles.csv.zip in a browser from
https://www.fueleconomy.gov/feg/download.shtml (the site refuses cloud servers), unzip, run this, commit data/epa.

Each data/epa/<year>.json is {"makes": {make: {model: [[label, mpg, kwh_per_100mi, kind, fuel, vclass], ...]}}}.
kind: "" gasoline/diesel, "H" hybrid, "P" plug-in hybrid, "E" electric. mpg is EPA combined (MPGe for electric).
"""
import csv, json, os, sys, datetime

MIN_YEAR = 2000
DRIVE = {"front-wheel drive": "FWD", "rear-wheel drive": "RWD", "all-wheel drive": "AWD", "4-wheel drive": "4WD",
         "4-wheel or all-wheel drive": "4WD/AWD", "part-time 4-wheel drive": "4WD", "2-wheel drive": "2WD"}

DROP = {"SIDI", "PFI", "SIDI & PFI", "PEM", "PEFC", "HEV", "PHEV", "EV", "HYBRID", "NO-CAT", "CA MODEL", "GUZZLER", "(GUZZLER)", "MUNICIPAL"}

def friendly_engine(r):
    """EPA engine notes in plain words: drop fuel-injection codes, keep what a driver recognises."""
    tags = []
    if (r.get("tCharger") or "").strip(): tags.append("Turbo")
    if (r.get("sCharger") or "").strip() == "S": tags.append("Supercharged")
    for t in (r.get("eng_dscr") or "").split(";"):
        t = t.strip(); u = t.upper()
        if not t or u in DROP: continue
        if "STOP-START" in u: t = "Stop-start"
        elif u == "FFV": t = "Flex fuel"
        elif u == "MILD HYBRID": t = "Mild hybrid"
        elif u.startswith("TURBO") or u.startswith("SUPERCHARGED") or u in ("TC", "SC"): continue
        if t not in tags: tags.append(t)
    return tags

def f(x):
    try: return float(x)
    except (TypeError, ValueError): return 0.0

def main(src, out):
    years = {}
    with open(src, newline="", encoding="utf-8", errors="replace") as fh:
        for r in csv.DictReader(fh):
            y = int(f(r.get("year")))
            if y < MIN_YEAR: continue
            make, model = (r.get("make") or "").strip(), (r.get("model") or "").strip()
            if not make or not model: continue
            atv = (r.get("atvType") or "").strip().lower()
            kind = "E" if atv == "ev" else "P" if "plug-in" in atv else "H" if atv == "hybrid" else ""
            mpg, kwh = int(round(f(r.get("comb08")))), round(f(r.get("combE")), 1)
            if mpg <= 0 and not (kind == "E" and kwh > 0): continue
            parts = []
            if f(r.get("displ")) > 0: parts.append("%.1f L" % f(r.get("displ")))
            if f(r.get("cylinders")) > 0: parts.append("%d cyl" % int(f(r.get("cylinders"))))
            if kind == "E" and (r.get("evMotor") or "").strip(): parts.append(r["evMotor"].strip())
            if (r.get("trany") or "").strip(): parts.append(r["trany"].strip())
            for tag in friendly_engine(r): parts.append(tag)
            if kind: parts.append({"E": "Electric", "P": "Plug-in hybrid", "H": "Hybrid"}[kind])
            label = ", ".join(parts) or "Standard"
            drv = DRIVE.get((r.get("drive") or "").strip().lower())
            if drv: label += " · " + drv
            fuel = (r.get("fuelType1") or r.get("fuelType") or "").strip()
            row = [label, mpg, kwh if kind in ("E", "P") else 0, kind, fuel, (r.get("VClass") or "").strip()]
            lst = years.setdefault(y, {}).setdefault(make, {}).setdefault(model, [])
            if not any(o[0] == row[0] and o[1] == row[1] for o in lst): lst.append(row)
    os.makedirs(out, exist_ok=True)
    for y, makes in years.items():
        for mk in makes.values():
            for k in mk: mk[k].sort(key=lambda o: (o[0], o[1]))
        with open(os.path.join(out, "%d.json" % y), "w", encoding="utf-8") as fh:
            json.dump({"year": y, "makes": makes}, fh, separators=(",", ":"), sort_keys=True, ensure_ascii=False)
    with open(os.path.join(out, "index.json"), "w") as fh:
        json.dump({"source": "U.S. EPA / DOE fueleconomy.gov vehicles.csv", "built": datetime.date.today().isoformat(), "years": sorted(years)}, fh)
    print("built %d years, %d vehicles" % (len(years), sum(len(o) for m in years.values() for mk in m.values() for o in mk.values())))

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
