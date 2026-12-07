"""convert.py — products.xlsx -> static/data/products.json

Колонки в Excel: id, name, price, image, category (порядок не важливий).
Обов'язкові: id, name, price (image бажаний, category необов'язкова).

Встановлення:  pip install pandas openpyxl
Запуск:        python convert.py
               python convert.py шлях/до/products.xlsx [шлях/до/products.json] [--strict]
"""
import argparse
import json
import math
import re
import sys
from pathlib import Path

import pandas as pd

if hasattr(sys.stdout, "reconfigure"):  # щоб кирилиця не ламалась у консолі Windows
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

BASE_DIR = Path(__file__).resolve().parent
REQUIRED_COLUMNS = ["id", "name", "price"]
KNOWN_COLUMNS = ["id", "name", "price", "image", "category"]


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


def parse_price(raw: str):
    text = re.sub(r"(грн|uah|₴|\s)", "", raw.lower()).replace(",", ".")
    value = float(text)
    if not math.isfinite(value) or value <= 0:
        raise ValueError
    return int(value) if value.is_integer() else round(value, 2)


def load_table(path: Path) -> pd.DataFrame:
    if not path.exists():
        die(f"Файл {path.name} не знайдено ({path}).\n"
            f"Створіть його з колонками {', '.join(KNOWN_COLUMNS)} і покладіть поруч зі скриптом, "
            "або вкажіть шлях: python convert.py шлях/до/products.xlsx")
    try:
        df = pd.read_excel(path, dtype=str, engine="openpyxl")
    except ImportError:
        die("Не встановлено openpyxl. Виконайте: pip install pandas openpyxl")
    except PermissionError:
        die(f"Немає доступу до {path.name}. Закрийте файл в Excel і спробуйте ще раз.")
    except Exception as e:
        die(f"Не вдалося прочитати {path.name}: {e}. Перевірте, що це коректний файл .xlsx.")
    df.columns = [str(c).strip().lower() for c in df.columns]
    df = df.dropna(how="all")
    if df.empty:
        die(f"У файлі {path.name} немає жодного рядка з товарами.")
    missing = [c for c in REQUIRED_COLUMNS if c not in df.columns]
    if missing:
        die(f"У файлі {path.name} відсутні обов'язкові колонки: {', '.join(missing)}. "
            f"Знайдено: {', '.join(df.columns)}.")
    return df


def build_products(df: pd.DataFrame):
    products, errors, warnings, seen = [], [], [], set()
    for index, row in df.iterrows():
        line = index + 2  # рядок 1 в Excel — заголовки
        pid = re.sub(r"\.0$", "", cell(row, "id"))  # 1.0 -> 1
        name, price_raw = cell(row, "name"), cell(row, "price")
        empty = [f for f, v in (("id", pid), ("name", name), ("price", price_raw)) if not v]
        if empty:
            errors.append(f"рядок {line}: порожні обов'язкові поля — {', '.join(empty)}")
            continue
        try:
            price = parse_price(price_raw)
        except ValueError:
            errors.append(f"рядок {line}: некоректна ціна «{price_raw}» (потрібно число більше 0)")
            continue
        if pid in seen:
            errors.append(f"рядок {line}: id «{pid}» вже використано вище — id мають бути унікальні")
            continue
        seen.add(pid)
        image = cell(row, "image").replace("\\", "/")
        if not image:
            warnings.append(f"рядок {line}: для «{name}» не вказано image")
        products.append({"id": pid, "name": name, "price": price,
                         "image": image, "category": cell(row, "category")})
    return products, errors, warnings


def main():
    parser = argparse.ArgumentParser(description="Excel (products.xlsx) -> static/data/products.json")
    parser.add_argument("input", nargs="?", type=Path, default=BASE_DIR / "products.xlsx")
    parser.add_argument("output", nargs="?", type=Path, default=BASE_DIR / "static" / "data" / "products.json")
    parser.add_argument("--strict", action="store_true",
                        help="не записувати JSON, якщо є хоча б один некоректний рядок")
    args = parser.parse_args()

    print(f"Читаємо {args.input} ...")
    products, errors, warnings = build_products(load_table(args.input))

    for w in warnings:
        print(f"УВАГА: {w}")
    for e in errors:
        print(f"ПРОПУЩЕНО: {e}")
    if not products:
        die("Немає жодного коректного товару — products.json не змінено.")
    if errors and args.strict:
        die(f"Знайдено некоректних рядків: {len(errors)}. Режим --strict: products.json не змінено.")

    existed = args.output.exists()
    tmp = args.output.with_name(args.output.name + ".tmp")
    try:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(json.dumps(products, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(args.output)  # атомарна заміна: сайт ніколи не побачить напівзаписаний файл
    except OSError as e:
        die(f"Не вдалося записати {args.output}: {e}")

    print(f"Успішно {'оновлено' if existed else 'створено'}: {len(products)} {goods(len(products))} у {args.output.name}"
          + (f" (пропущено рядків: {len(errors)})" if errors else ""))


if __name__ == "__main__":
    main()
