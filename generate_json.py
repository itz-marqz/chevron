"""generate_json.py — static/img/* -> static/data/products.json (без Excel).

Існуючі записи зберігаються як є (якщо файл картинки існує); для нових файлів
створюється запис із назвою з імені файлу та базовою ціною. Видалені картинки
прибираються. За замовчуванням лише показує результат; запис — з `--write`.

Запуск:  python generate_json.py [--write]
"""
import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
IMG_DIR = BASE_DIR / "static" / "img"
OUT = BASE_DIR / "static" / "data" / "products.json"
EXT = {".jpg", ".jpeg", ".png", ".webp"}
DEFAULT_PRICE = 120  # перший рівень оптової сітки (TIERS[0] в app.py)


def main() -> None:
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else []
    files = {f"static/img/{f.name}" for f in IMG_DIR.iterdir() if f.suffix.lower() in EXT}
    products = [p for p in old if p["image"] in files]  # зберігаємо всі наявні записи (картинки можуть повторюватись)
    used = {p["image"] for p in products}
    next_id = max((int(p["id"]) for p in old if str(p["id"]).isdigit()), default=0)
    for image in sorted(files - used):
        next_id += 1
        name = Path(image).stem.replace("-", " ").replace("_", " ").strip().capitalize()
        products.append({"id": str(next_id), "name": f"Шеврон «{name}»", "image": image, "price": DEFAULT_PRICE})
    text = "[\n" + ",\n".join("  " + json.dumps(p, ensure_ascii=False) for p in products) + "\n]\n"
    if "--write" in sys.argv:
        OUT.write_text(text, encoding="utf-8")
        print(f"Записано {len(products)} товарів -> {OUT.relative_to(BASE_DIR)}")
    else:
        print(text, end="")
        print(f"# {len(products)} товарів (без запису; додайте --write)", file=sys.stderr)


if __name__ == "__main__":
    main()
