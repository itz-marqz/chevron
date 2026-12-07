import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest

from app import TIERS, unit_price


@pytest.mark.parametrize(
    "qty,expected",
    [(1, 120), (4, 120), (5, 110), (9, 110), (10, 95), (30, 85), (49, 85), (50, 75), (100, 65), (200, 55), (499, 55), (500, 50), (5000, 50)],
)
def test_unit_price_applies_tier_to_whole_order(qty, expected):
    assert unit_price(qty) == expected
    assert qty * unit_price(qty) == qty * expected


def test_tiers_sorted_and_price_never_rises():
    mins = [m for m, _ in TIERS]
    prices = [p for _, p in TIERS]
    assert mins == sorted(mins)
    assert prices == sorted(prices, reverse=True)
