"""Validate MenuGoblin dish-catalog JSONL files. Usage: validate.py FILE [FILE ...]"""
import json, re, sys

SLOTS = {"breakfast", "lunch", "snack", "dinner"}
CUISINES = {"indian", "asian", "mediterranean", "continental"}
DIETS = {"vegan", "vegetarian", "eggetarian", "non_veg"}
KINDS = {"meal", "curry", "dry", "rice", "bread", "snack", "soup", "salad", "drink"}
PROTEINS = {"paneer", "tofu", "soy chunks", "chickpeas", "black chickpeas", "kidney beans", "black-eyed peas", "toor dal",
            "moong dal", "masoor dal", "chana dal", "urad dal", "mixed dal", "whole moong", "moong sprouts", "moth beans",
            "green peas", "besan", "peanuts", "cashews", "curd", "milk", "cheese", "eggs", "chicken", "mutton", "fish",
            "prawns", "pork", "none"}
KEYS = ["name", "aliases", "slots", "cuisine", "region", "diet", "main_protein", "kind", "serve_with", "minutes", "advance_prep", "key_ingredients"]
MEAT = re.compile(r"\b(chicken|mutton|lamb|goat|pork|bacon|ham|sausage|salami|pepperoni|beef|fish|salmon|tuna|prawn|prawns|shrimp|crab|keema|surmai|pomfret|rohu|hilsa|bangda|mackerel|sardine|squid|anchov)", re.I)
EGG = re.compile(r"\beggs?\b", re.I)
DAIRY = re.compile(r"\b(paneer|yogurt|curd|dahi|milk|ghee|butter(?!milk powder)|buttermilk|cream|cheese|cheddar|mozzarella|parmesan|feta|khoya|khoa|malai|condensed milk|mayonnaise|chhena|ricotta)", re.I)
HONEY = re.compile(r"\bhoney\b", re.I)
VEGAN_OK = re.compile(r"\b(peanut butter|coconut milk|coconut cream|cocoa butter|vegan|soy milk|almond milk|oat milk)\b", re.I)

def norm(s): return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()

def check(path):
    errs, seen = [], {}
    for n, line in enumerate(open(path, encoding="utf-8"), 1):
        if not line.strip():
            continue
        try:
            d = json.loads(line)
        except Exception as e:
            errs.append(f"{path}:{n}: invalid JSON ({e})"); continue
        where = f"{path}:{n} {d.get('name','?')!r}"
        if sorted(d) != sorted(KEYS):
            errs.append(f"{where}: keys must be exactly {KEYS}, got {sorted(d)}"); continue
        name = d["name"]
        if not isinstance(name, str) or not name.strip() or len(name.split()) > 6 or re.search(r"[:!]", name):
            errs.append(f"{where}: bad name")
        if not isinstance(d["aliases"], list) or len(d["aliases"]) > 4 or not all(isinstance(a, str) and a.strip() for a in d["aliases"]):
            errs.append(f"{where}: aliases must be 0-4 non-empty strings")
        if not isinstance(d["slots"], list) or not d["slots"] or not set(d["slots"]) <= SLOTS or len(set(d["slots"])) != len(d["slots"]):
            errs.append(f"{where}: slots must be a non-empty subset of {sorted(SLOTS)}")
        if d["cuisine"] not in CUISINES: errs.append(f"{where}: cuisine must be one of {sorted(CUISINES)}")
        if not isinstance(d["region"], str) or not re.fullmatch(r"[a-z]+(-[a-z]+)*", d["region"]): errs.append(f"{where}: region must be lowercase words joined by '-'")
        if d["diet"] not in DIETS: errs.append(f"{where}: diet must be one of {sorted(DIETS)}")
        if d["main_protein"] not in PROTEINS: errs.append(f"{where}: main_protein {d['main_protein']!r} not in the allowed list")
        if d["kind"] not in KINDS: errs.append(f"{where}: kind must be one of {sorted(KINDS)}")
        if not isinstance(d["serve_with"], str): errs.append(f"{where}: serve_with must be a string")
        elif d["kind"] in {"curry", "dry", "rice", "bread"} and not d["serve_with"].strip(): errs.append(f"{where}: serve_with needed for kind {d['kind']}")
        if not isinstance(d["minutes"], int) or not 5 <= d["minutes"] <= 180: errs.append(f"{where}: minutes must be an integer 5-180")
        if d["advance_prep"] is not None and (not isinstance(d["advance_prep"], str) or not d["advance_prep"].strip()): errs.append(f"{where}: advance_prep must be null or a note")
        ki = d["key_ingredients"]
        if not isinstance(ki, list) or not 3 <= len(ki) <= 10 or not all(isinstance(i, str) and i.strip() == i and i == i.lower() for i in ki):
            errs.append(f"{where}: key_ingredients must be 3-10 lowercase trimmed strings"); continue
        text = " ; ".join(ki)
        meat, egg = bool(MEAT.search(text)), bool(EGG.search(text))
        dairy = any(DAIRY.search(i) and not VEGAN_OK.search(i) for i in ki)
        honey = bool(HONEY.search(text))
        diet = d["diet"]
        if meat and diet != "non_veg": errs.append(f"{where}: key_ingredients contain meat/fish but diet is {diet}")
        if not meat and diet == "non_veg": errs.append(f"{where}: diet non_veg but no meat/fish in key_ingredients")
        if egg and not meat and diet != "eggetarian": errs.append(f"{where}: contains egg (no meat) so diet must be eggetarian")
        if not egg and diet == "eggetarian": errs.append(f"{where}: diet eggetarian but no egg in key_ingredients")
        if diet == "vegan" and (dairy or honey or egg or meat): errs.append(f"{where}: diet vegan but contains dairy/honey/egg/meat")
        if d["main_protein"] in {"eggs"} and not egg: errs.append(f"{where}: main_protein eggs but no egg listed")
        if d["main_protein"] in {"chicken", "mutton", "fish", "prawns", "pork"} and diet != "non_veg": errs.append(f"{where}: meat main_protein needs non_veg")
        key = norm(name)
        for k in [key] + [norm(a) for a in d["aliases"]]:
            if k in seen and seen[k] != n:
                errs.append(f"{where}: duplicate of line {seen[k]} ({k!r})")
            seen.setdefault(k, n)
    return errs

if __name__ == "__main__":
    all_errs, total = [], 0
    for p in sys.argv[1:]:
        total += sum(1 for l in open(p, encoding="utf-8") if l.strip())
        all_errs += check(p)
    for e in all_errs: print(e)
    print(f"{total} dishes, {len(all_errs)} errors")
    sys.exit(1 if all_errs else 0)
