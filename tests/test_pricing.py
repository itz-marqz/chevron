import json
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest

from app import FREE_DESIGN_FROM, NEGOTIABLE_FROM, TIERS, price_of

PRODUCTS = Path(__file__).resolve().parent.parent / "static" / "data" / "products.json"


def unit_for(price: int, qty: int):
    result = price_of({"price": price, "qty": qty})
    return None if result is None else result[1]


@pytest.mark.parametrize("qty,expected_unit", [
    (1, 129), (4, 129),          # −0%
    (5, 121), (9, 121),          # −6%: 129*94/100 = 121.26
    (10, 114), (29, 114),        # −12%: 129*88/100 = 113.52 -> 114
    (30, 106), (49, 106),        # −18%: 129*82/100 = 105.78 -> 106
    (50, 98), (99, 98),         # −24%: 129*76/100 = 98.04 -> 98
])
def test_unit_price_per_tier_boundaries(qty, expected_unit):
    assert unit_for(129, qty) == expected_unit


@pytest.mark.parametrize("qty", [100, 150])
def test_100_and_more_is_negotiable_without_any_discount(qty):
    assert qty >= NEGOTIABLE_FROM
    assert price_of({"price": 129, "qty": qty}) is None


def test_discount_percent_per_qty():
    expected = {1: 0, 4: 0, 5: 6, 9: 6, 10: 12, 29: 12, 30: 18, 49: 18, 50: 24, 99: 24}
    for qty, pct in expected.items():
        assert price_of({"price": 100, "qty": qty})[0] == pct


def test_half_up_rounding_where_bankers_rounding_would_differ():
    assert unit_for(125, 30) == 103  # 125*0.82 = 102.5 -> 103 (round-half-up)
    assert unit_for(175, 5) == 165   # 175*0.94 = 164.5 -> 165
    assert unit_for(125, 30) != round(125 * 0.82)  # банківське округлення дало б 102


def test_tiers_are_sorted_and_free_design_matches_tier_50():
    mins = [m for m, _ in TIERS]
    assert mins == sorted(mins) and mins[0] == 1
    assert dict(TIERS)[FREE_DESIGN_FROM] == 24
    assert FREE_DESIGN_FROM < NEGOTIABLE_FROM


@pytest.mark.skipif(shutil.which("node") is None, reason="node не встановлено")
def test_js_formula_matches_python_for_all_catalog_prices_and_tiers():
    prices = sorted({int(p["price"]) for p in json.loads(PRODUCTS.read_text(encoding="utf-8"))})
    prices += list(range(1, 1001))  # плюс запас по межах
    pcts = sorted({pct for _, pct in TIERS})
    script = (
        "const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
        "const out = {};"
        "for (const p of d.prices) { out[p] = {};"
        " for (const pct of d.pcts) out[p][pct] = Math.floor((p * (100 - pct) + 50) / 100); }"
        "console.log(JSON.stringify(out));"
    )
    run = subprocess.run(["node", "-e", script], input=json.dumps({"prices": prices, "pcts": pcts}),
                         capture_output=True, text=True, check=True)
    js = json.loads(run.stdout)
    for price in prices:
        for pct in pcts:
            assert js[str(price)][str(pct)] == (price * (100 - pct) + 50) // 100, (price, pct)
