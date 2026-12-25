import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

BASE = Path(__file__).resolve().parent.parent
PRODUCTS = BASE / "static" / "data" / "products.json"
IMG_DIR = BASE / "static" / "img"
MAIN_JS = BASE / "static" / "js" / "main.js"
CATEGORIES = {"Військові", "Патріотичні", "Гумористичні", "Професійні", "Тактичні", "Тварини", "Спортивні"}


def load_products():
    return json.loads(PRODUCTS.read_text(encoding="utf-8"))


def test_catalog_has_218_unique_skus():
    products = load_products()
    assert len(products) == 218
    ids = [p["id"] for p in products]
    assert len(set(ids)) == len(ids)
    assert all(re.fullmatch(r"SH-\d{4}", i) for i in ids)


def test_prices_are_positive_integers():
    for p in load_products():
        assert isinstance(p["price"], int) and not isinstance(p["price"], bool) and p["price"] > 0, p["id"]


def test_catalog_has_seven_categories_and_all_fields():
    products = load_products()
    assert {p["category"] for p in products} == CATEGORIES
    for p in products:
        assert p["name"].strip() and p["description"].strip(), p["id"]


def test_every_image_exists_with_exact_filename_case():
    # macOS файлова система нечутлива до регістру — порівнюємо з реальним списком файлів
    on_disk = set(os.listdir(IMG_DIR))
    for p in load_products():
        image = p["image"]
        assert image.startswith("static/img/") and image == image.lower(), p["id"]
        assert image.split("/")[-1] in on_disk, f"{p['id']}: немає файлу {image} (з точним регістром)"
        assert (BASE / image).is_file()


def test_no_pdf_or_source_files_in_catalog_images():
    assert all(not p["image"].lower().endswith(".pdf") for p in load_products())


def test_main_js_reads_pricing_from_page_and_has_no_tier_table():
    js = MAIN_JS.read_text(encoding="utf-8")
    assert "pricing" in js, "main.js має читати сітку з #pricing"
    assert not re.search(r"\[\s*\[\s*1\s*,", js), "у main.js не має бути захардкодженої таблиці TIERS"


def test_pinned_shared_source_always_uses_pdf(tmp_path, monkeypatch):
    import convert

    name = sorted(convert.PINNED_PDF_SOURCES)[0]
    (tmp_path / "a.pdf").write_bytes(b"")
    monkeypatch.setattr(convert, "PDF_DIR", tmp_path)
    monkeypatch.setattr(convert, "pdf_raster", lambda path: "pdf-image")
    monkeypatch.setattr(convert, "encode_web", lambda im: b"webp")
    product = {"id": "A", "source": name.upper(), "pdf": "a.pdf"}

    assert len(convert.PINNED_PDF_SOURCES) == 13
    assert convert.photo_for(product, {}, {name: tmp_path / name}, []) == (b"webp", "pdf")


def test_every_product_has_thumb_with_max_side_500():
    from PIL import Image

    for p in load_products():
        thumb = IMG_DIR / "thumbs" / p["image"].split("/")[-1]
        assert thumb.is_file(), f"{p['id']}: немає мініатюри {thumb.name}"
        with Image.open(thumb) as im:
            assert im.format == "WEBP" and max(im.size) <= 500, p["id"]


def test_no_stale_price_or_shipping_text_in_storefront():
    for path in (BASE / "templates" / "index.html", MAIN_JS):
        text = path.read_text(encoding="utf-8")
        for stale in ("120 шт", "2000 грн", "ДОСТАВКА ВІД"):
            assert stale not in text, f"{path.name}: знайдено «{stale}»"
