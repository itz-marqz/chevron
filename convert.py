"""convert.py — products.xlsx + макетні PDF -> static/data/products.json + static/img/*.webp

Колонки в Excel: Артикул, Назва, Категорія, Опис, Ціна, грн, Фото, Фото PDF, Вихідне фото
(порядок не важливий). Обов'язкові: Артикул, Назва, Ціна, Фото PDF.

Фото: беремо найбільше вбудоване растрове зображення з PDF у _originals_backup/pdf/ (сам PDF не змінюємо).
Якщо у _originals_backup/ є файл з іменем із колонки «Вихідне фото» і це ім'я не спільне
для кількох артикулів — пріоритет у вихідного файлу.
Імена з PINNED_PDF_SOURCES завжди беруться з PDF. Результат: static/img/<артикул>.webp і static/img/thumbs/<артикул>.webp (до 500 px).

Встановлення:  pip install pandas openpyxl pypdf Pillow
Запуск:        python convert.py
               python convert.py шлях/до/products.xlsx [шлях/до/products.json] [--strict]
"""
import argparse
import collections
import io
import json
import math
import re
import sys
from pathlib import Path

import pandas as pd

if hasattr(sys.stdout, "reconfigure"):  # щоб кирилиця не ламалась у консолі Windows
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

try:
    from PIL import Image, ImageCms, ImageOps
    from pypdf import PdfReader
except ImportError:
    print("ПОМИЛКА: не встановлено Pillow або pypdf. Виконайте: pip install Pillow pypdf", file=sys.stderr)
    sys.exit(1)

BASE_DIR = Path(__file__).resolve().parent
IMG_DIR = BASE_DIR / "static" / "img"
BACKUP_DIR = BASE_DIR / "_originals_backup"
PDF_DIR = BACKUP_DIR / "pdf"  # макети: поза static/ і поза git
COLUMNS = {"артикул": "id", "назва": "name", "категорія": "category", "опис": "description",
           "ціна, грн": "price", "фото pdf": "pdf", "вихідне фото": "source"}
REQUIRED_COLUMNS = ["id", "name", "price", "pdf"]
SOURCE_EXT = {".jpg", ".jpeg", ".png", ".webp"}
WEB_MAX_SIDE = 1000  # більші фото зменшуємо до цієї сторони; 627 px не збільшуємо
WEB_QUALITY = 85
THUMB_DIR = IMG_DIR / "thumbs"  # static/img/thumbs/<артикул>.webp: мініатюри для сітки каталогу
THUMB_MAX_SIDE = 500  # менші фото не збільшуємо (thumbnail() лише зменшує)
# Спільні «Вихідне фото» (13 імен, 44 артикули): картинка ЗАВЖДИ з PDF, вихідний файл її не перезаписує.
# Список зафіксовано, щоб правка чи пропуск рядків у Excel не зробили ім'я «унікальним».
PINNED_PDF_SOURCES = frozenset({
    'img_5168.jpeg',
    'img_5190.jpeg',
    'img_5193.jpeg',
    'img_5195.jpeg',
    'img_5206.jpeg',
    'img_5249.jpeg',
    'img_5252.jpeg',
    'img_5280.jpeg',
    'img_5281.jpeg',
    'img_5308.jpeg',
    'img_5311.jpeg',
    'img_5629.jpeg',
    'img_5659.jpeg',
})


def die(message: str):
    print(f"ПОМИЛКА: {message}", file=sys.stderr)
    sys.exit(1)


def goods(n: int) -> str:
    if 11 <= n % 100 <= 14:
        return "товарів"
    return {1: "товар", 2: "товари", 3: "товари", 4: "товари"}.get(n % 10, "товарів")


def cell(row, column: str) -> str:
    value = row.get(column)
    return "" if value is None or pd.isna(value) else str(value).strip()


def parse_price(raw: str) -> int:
    text = re.sub(r"(грн|uah|₴|\s)", "", raw.lower()).replace(",", ".")
    value = float(text)
    if not math.isfinite(value) or value <= 0 or not value.is_integer():
        raise ValueError  # ціна — лише додатне ціле число гривень
    return int(value)


def load_table(path: Path) -> pd.DataFrame:
    if not path.exists():
        die(f"Файл {path.name} не знайдено ({path}).\n"
            "Покладіть products.xlsx поруч зі скриптом або вкажіть шлях: python convert.py шлях/до/products.xlsx")
    try:
        df = pd.read_excel(path, dtype=str, engine="openpyxl")
    except ImportError:
        die("Не встановлено openpyxl. Виконайте: pip install pandas openpyxl")
    except PermissionError:
        die(f"Немає доступу до {path.name}. Закрийте файл в Excel і спробуйте ще раз.")
    except Exception as e:
        die(f"Не вдалося прочитати {path.name}: {e}. Перевірте, що це коректний файл .xlsx.")
    df.columns = [str(c).strip().lower() for c in df.columns]
    df = df.rename(columns=COLUMNS)
    df = df.dropna(how="all")
    if df.empty:
        die(f"У файлі {path.name} немає жодного рядка з товарами.")
    missing = [c for c in REQUIRED_COLUMNS if c not in df.columns]
    if missing:
        die(f"У файлі {path.name} відсутні обов'язкові колонки: {', '.join(missing)}. "
            f"Знайдено: {', '.join(df.columns)}.")
    return df


def build_products(df: pd.DataFrame):
    products, errors, seen = [], [], set()
    for index, row in df.iterrows():
        line = index + 2  # рядок 1 в Excel — заголовки
        pid = re.sub(r"\.0$", "", cell(row, "id"))  # 1.0 -> 1
        name, price_raw = cell(row, "name"), cell(row, "price")
        empty = [f for f, v in (("артикул", pid), ("назва", name), ("ціна", price_raw)) if not v]
        if empty:
            errors.append(f"рядок {line}: порожні обов'язкові поля — {', '.join(empty)}")
            continue
        if not re.fullmatch(r"[A-Za-z0-9_-]+", pid):
            errors.append(f"рядок {line}: артикул «{pid}» містить недопустимі символи")
            continue
        try:
            price = parse_price(price_raw)
        except ValueError:
            errors.append(f"рядок {line}: некоректна ціна «{price_raw}» (потрібне ціле число грн більше 0)")
            continue
        if pid in seen:
            errors.append(f"рядок {line}: артикул «{pid}» вже використано вище — артикули мають бути унікальні")
            continue
        seen.add(pid)
        products.append({"id": pid, "name": name, "category": cell(row, "category"),
                         "description": cell(row, "description"), "price": price,
                         "pdf": cell(row, "pdf"), "source": cell(row, "source"), "line": line})
    return products, errors


def source_index() -> dict:
    """Імена файлів з _originals_backup/ у нижньому регістрі -> шлях (папки може не бути)."""
    if not BACKUP_DIR.is_dir():
        return {}
    return {p.name.lower(): p for p in BACKUP_DIR.iterdir() if p.is_file() and p.suffix.lower() in SOURCE_EXT}


def shared_sources(products) -> dict:
    """Ім'я «Вихідне фото» -> артикули, якщо його використовують кілька артикулів."""
    usage = collections.defaultdict(list)
    for p in products:
        if p["source"]:
            usage[p["source"].lower()].append(p["id"])
    return {name: ids for name, ids in usage.items() if len(ids) > 1}


def to_srgb_rgb(im: Image.Image) -> Image.Image:
    """Приводимо до RGB без альфа-каналу: ICC -> sRGB, прозорість -> на білому фоні."""
    icc = im.info.get("icc_profile")
    if icc and im.mode in ("RGB", "CMYK"):
        im = ImageCms.profileToProfile(im, ImageCms.ImageCmsProfile(io.BytesIO(icc)),
                                       ImageCms.createProfile("sRGB"), outputMode="RGB")
    if im.mode == "CMYK":
        raise ValueError("CMYK без ICC-профілю — колір не можна коректно перевести в sRGB")
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        rgba = im.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.getchannel("A"))
        return background
    return im if im.mode == "RGB" else im.convert("RGB")


def pdf_raster(path: Path) -> Image.Image:
    images = [img.image for img in PdfReader(str(path)).pages[0].images]
    if not images:
        raise ValueError("у PDF немає растрового зображення")
    return max(images, key=lambda im: im.width * im.height)


def source_raster(path: Path) -> Image.Image:
    with Image.open(path) as im:
        return ImageOps.exif_transpose(im).copy()


def encode_web(im: Image.Image) -> bytes:
    im = to_srgb_rgb(im)
    if max(im.size) > WEB_MAX_SIDE:
        im.thumbnail((WEB_MAX_SIDE, WEB_MAX_SIDE), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=WEB_QUALITY, method=6)
    return buf.getvalue()


def encode_thumb(webp: bytes) -> bytes:
    with Image.open(io.BytesIO(webp)) as im:
        im = im.copy()
    im.thumbnail((THUMB_MAX_SIDE, THUMB_MAX_SIDE), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=WEB_QUALITY, method=6)
    return buf.getvalue()


def photo_for(product, shared: dict, sources: dict, notes: list) -> tuple[bytes, str]:
    """Webp-байти фото та джерело ('source' або 'pdf'). Помилка — ValueError з причиною."""
    key = product["source"].lower()
    if key and key in sources and key not in shared and key not in PINNED_PDF_SOURCES:
        try:
            return encode_web(source_raster(sources[key])), "source"
        except Exception as e:  # не вийшло з вихідним файлом — беремо PDF, але позначаємо
            notes.append(f"{product['id']}: {sources[key].name} не прочитано ({e}), взято з PDF")
    if not product["pdf"]:
        raise ValueError("немає ні Фото PDF, ні вихідного файлу")
    path = PDF_DIR / product["pdf"]
    if not path.is_file():
        raise ValueError(f"немає файлу {product['pdf']} у _originals_backup/pdf/")
    return encode_web(pdf_raster(path)), "pdf"


def write_if_changed(path: Path, data: bytes) -> bool:
    """Атомарний запис; якщо байти збігаються з наявними — не чіпаємо файл. True — записано."""
    if path.exists() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)  # атомарна заміна: сайт ніколи не побачить напівзаписаний файл
    return True


def main():
    parser = argparse.ArgumentParser(description="Excel (products.xlsx) + PDF -> products.json + static/img/*.webp")
    parser.add_argument("input", nargs="?", type=Path, default=BASE_DIR / "products.xlsx")
    parser.add_argument("output", nargs="?", type=Path, default=BASE_DIR / "static" / "data" / "products.json")
    parser.add_argument("--strict", action="store_true",
                        help="нічого не записувати, якщо є хоча б один некоректний рядок або фото")
    args = parser.parse_args()

    print(f"Читаємо {args.input} ...")
    table = load_table(args.input)
    total = len(table)
    products, errors = build_products(table)
    shared = shared_sources(products)
    sources, notes, photos, photo_errors = source_index(), [], {}, []
    for p in products:
        try:
            photos[p["id"]] = photo_for(p, shared, sources, notes)
        except Exception as e:
            photo_errors.append(f"{p['id']} «{p['name']}»: фото не отримано — {e}")

    for e in errors + photo_errors:
        print(f"ПРОПУЩЕНО: {e}")
    for n in notes:
        print(f"УВАГА: {n}")
    if args.strict and (errors or photo_errors):
        die(f"Знайдено некоректних рядків або фото: {len(errors) + len(photo_errors)}. "
            "Режим --strict: нічого не записано.")
    kept = [p for p in products if p["id"] in photos]
    if not kept:
        die("Немає жодного товару з фото — products.json не змінено.")

    webp_changed = thumb_changed = 0
    catalog = []
    for p in kept:
        data, origin = photos[p["id"]]
        image_name = f"{p['id'].lower()}.webp"
        webp_changed += write_if_changed(IMG_DIR / image_name, data)
        thumb_changed += write_if_changed(THUMB_DIR / image_name, encode_thumb(data))
        p["origin"] = origin
        catalog.append({"id": p["id"], "name": p["name"], "category": p["category"],
                        "description": p["description"], "price": p["price"],
                        "image": f"static/img/{image_name}"})
    json_text = json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"
    json_changed = write_if_changed(args.output, json_text.encode("utf-8"))

    weight = sum((IMG_DIR / c["image"].split("/")[-1]).stat().st_size for c in catalog)
    from_source = [p["id"] for p in kept if p["origin"] == "source"]
    dup_names = [n for n, c in collections.Counter(p["name"] for p in kept).items() if c > 1]
    print(f"\nФото отримано: {len(kept)} з {total} товарів "
          f"(з PDF: {len(kept) - len(from_source)}, з _originals_backup: {len(from_source)})")
    print(f"Пропущено: рядків з помилками {len(errors)}, фото з помилками {len(photo_errors)}")
    duplicate_ids = [e for e in errors if "вже використано" in e]
    print(f"Дубль артикулів: {len(duplicate_ids)} рядків пропущено" + (f" ({'; '.join(duplicate_ids)})" if duplicate_ids else ""))
    print(f"Дубль назв: {', '.join(dup_names) if dup_names else 'немає'}")
    print(f"Спільні «Вихідне фото» (PDF залишено): {len(shared)} імен на "
          f"{sum(len(v) for v in shared.values())} артикулів")
    for name, ids in shared.items():
        print(f"  {name}: {', '.join(ids)}")
    print(f"Вага static/img/*.webp ({len(catalog)} файлів, без PDF): {weight / 1024 / 1024:.2f} МБ")
    print(f"Записано: {webp_changed} webp змінено, {len(catalog) - webp_changed} без змін; "
          f"thumbs/ змінено: {thumb_changed}; "
          f"{args.output.name} {'оновлено' if json_changed else 'без змін'}: {len(catalog)} {goods(len(catalog))}")


if __name__ == "__main__":
    main()
