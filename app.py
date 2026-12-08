"""Chevronukrainianstore — Flask-бекенд: замовлення з сайту -> Telegram-бот менеджера."""
import hashlib
import html
import json
import logging
import os
import re
import threading
import time
import uuid
from pathlib import Path

import requests
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge
from werkzeug.utils import secure_filename

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "").strip()

UPLOAD_DIR = BASE_DIR / "uploads"
UPLOAD_DIR.mkdir(exist_ok=True)

app = Flask(__name__, static_folder="static", static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024  # 10 МБ

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("chevron")

# [мін. кількість, ціна за шт] — ціна діє на ВСІ шеврони за ЗАГАЛЬНОЮ кількістю
TIERS = [(1, 120), (5, 110), (10, 95), (30, 85), (50, 75), (100, 65), (200, 55), (500, 50)]
CARRIERS = {"Нова Пошта", "Укрпошта"}
PHONE_RE = re.compile(r"^[+0-9\s()\-]{10,20}$")
PHOTO_EXT = {"jpg", "jpeg", "png", "webp"}
ALLOWED_EXT = PHOTO_EXT | {"gif", "bmp", "heic", "pdf"}
CAPTION_LIMIT = 1024  # ліміт підпису до фото/документа в Telegram
MESSAGE_LIMIT = 4096  # ліміт тексту одного повідомлення в Telegram
TG_ATTEMPTS = 3  # спроб на один виклик при HTTP 429 від Telegram
TG_MAX_WAIT = 10  # макс. пауза (с) між спробами: довше запит користувача не тримаємо
DEDUPE_TTL = 90  # вікно (с), у якому ідентичне замовлення вважається дублем


class TelegramError(Exception):
    pass


def unit_price(qty: int) -> int:
    return next(price for minimum, price in reversed(TIERS) if qty >= minimum)


def esc(value) -> str:
    return html.escape(str(value), quote=False)


def clean(value, limit: int, multiline: bool = False) -> str:
    text = str(value or "").strip()
    if not multiline:
        text = " ".join(text.split())
    return text[:limit]


def ok():
    return jsonify(status="success", message="Замовлення успішно прийнято!")


def fail(message: str, code: int):
    return jsonify(status="error", message=message), code


def _retry_after(resp, payload) -> float | None:
    """Пауза після 429 з тіла відповіді Telegram (parameters.retry_after) або заголовка Retry-After."""
    params = payload.get("parameters") if isinstance(payload, dict) else None
    for raw in (params.get("retry_after") if isinstance(params, dict) else None,
                getattr(resp, "headers", {}).get("Retry-After")):
        try:
            return max(float(raw), 0.0)
        except (TypeError, ValueError):
            continue
    return None


def _is_429(resp, payload) -> bool:
    return getattr(resp, "status_code", None) == 429 or (
        isinstance(payload, dict) and payload.get("error_code") == 429)


def tg(method: str, data: dict, files: dict | None = None) -> dict:
    """Виклик Telegram Bot API з retry при 429. URL містить токен, тому текст помилок requests не логуємо."""
    url = f"https://api.telegram.org/bot{BOT_TOKEN}/{method}"
    for attempt in range(TG_ATTEMPTS):
        for _, fh in (files or {}).values():
            fh.seek(0)  # повторна відправка файлу читає його з початку
        try:
            resp = requests.post(url, data=data, files=files, timeout=30)
            payload = resp.json()
        except (requests.RequestException, ValueError):
            raise TelegramError("Не вдалося зв'язатися з Telegram") from None
        if _is_429(resp, payload) and attempt < TG_ATTEMPTS - 1:
            wait = _retry_after(resp, payload)
            wait = min(2.0 ** attempt, TG_MAX_WAIT) if wait is None else wait
            if wait > TG_MAX_WAIT:
                break  # занадто довге очікування: віддаємо помилку, а не підвішуємо запит
            log.warning("Telegram 429 (%s), повтор через %.1f с (спроба %d/%d)", method, wait, attempt + 1, TG_ATTEMPTS)
            time.sleep(wait)
            continue
        break
    if not isinstance(payload, dict) or not payload.get("ok"):
        desc = payload.get("description") if isinstance(payload, dict) else None
        raise TelegramError(desc or "невідома помилка Telegram")
    return payload


def send_message(text: str) -> None:
    tg("sendMessage", {"chat_id": CHAT_ID, "text": text, "parse_mode": "HTML",
                       "disable_web_page_preview": "true"})


def send_with_file(text: str, path: Path, filename: str, ext: str) -> None:
    caption = text
    if len(text) > CAPTION_LIMIT:  # довгий опис — окремим повідомленням, файл з коротким підписом
        send_message(text)
        caption = "📎 Файл до заявки вище"

    def send(method: str, field: str) -> None:
        with path.open("rb") as fh:
            tg(method, {"chat_id": CHAT_ID, "caption": caption, "parse_mode": "HTML"},
               {field: (filename, fh)})

    if ext in PHOTO_EXT:
        try:
            return send("sendPhoto", "photo")
        except TelegramError as e:  # напр. завеликі розміри зображення — шлемо як документ
            log.warning("sendPhoto не вдалося (%s), надсилаємо як документ", e)
    send("sendDocument", "document")


_recent_orders: dict[str, float] = {}
_recent_lock = threading.Lock()


def order_key(fullname, phone, carrier, city, branch, items) -> str:
    """Хеш складу кошика + контакту клієнта: повторне натискання «Надіслати» дає той самий ключ."""
    parts = [fullname.casefold(), re.sub(r"\D", "", phone), carrier, city.casefold(), branch.casefold(),
             json.dumps(sorted(items), ensure_ascii=False)]
    return hashlib.sha256("\x1f".join(parts).encode()).hexdigest()


def claim_order(key: str) -> bool:
    """True — замовлення нове (ключ зарезервовано); False — дубль у вікні DEDUPE_TTL."""
    now = time.monotonic()
    with _recent_lock:
        for k in [k for k, exp in _recent_orders.items() if exp <= now]:
            del _recent_orders[k]
        if key in _recent_orders:
            return False
        _recent_orders[key] = now + DEDUPE_TTL
        return True


def release_order(key: str) -> None:
    with _recent_lock:
        _recent_orders.pop(key, None)


def product_names() -> dict:
    try:
        data = json.loads((BASE_DIR / "static/data/products.json").read_text(encoding="utf-8"))
        return {str(p["id"]): str(p["name"]) for p in data}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def parse_items(raw):
    """Повертає [(назва, кількість)] або None, якщо дані некоректні."""
    if not isinstance(raw, list) or not raw or len(raw) > 100:
        return None
    merged = {}
    for item in raw:
        try:
            raw_qty = item["quantity"]
            qty = int(raw_qty)
            pid = clean(item["id"], 40)
        except (TypeError, KeyError, ValueError, OverflowError):
            return None
        # відкидаємо булеві значення та дробові кількості (2.5 не має тихо ставати 2)
        if isinstance(raw_qty, bool) or float(raw_qty) != qty or not pid or not 0 < qty <= 10000:
            return None
        merged[pid] = merged.get(pid, 0) + qty
    names = product_names()
    return [(names.get(pid, f"Шеврон №{pid}"), qty) for pid, qty in merged.items()]


@app.errorhandler(RequestEntityTooLarge)
def too_large(_):
    return fail("Файл завеликий. Максимальний розмір — 10 МБ.", 413)


@app.post("/api/order")
def api_order():
    if not (BOT_TOKEN and CHAT_ID):
        log.error("Не задано TELEGRAM_BOT_TOKEN або TELEGRAM_CHAT_ID у .env")
        return fail("Сервер тимчасово не налаштований. Напишіть нам у Telegram.", 500)
    try:
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return fail("Некоректні дані замовлення.", 400)

        fullname = clean(data.get("fullname"), 120)
        phone = clean(data.get("phone"), 20)
        carrier = clean(data.get("carrier"), 30)
        city = clean(data.get("city"), 80)
        branch = clean(data.get("branch"), 80)
        if not (fullname and city and branch):
            return fail("Заповніть усі поля форми.", 400)
        if not PHONE_RE.match(phone):
            return fail("Вкажіть коректний номер телефону.", 400)
        if carrier not in CARRIERS:
            return fail("Оберіть службу доставки.", 400)

        items = parse_items(data.get("items"))
        if not items:
            return fail("Кошик порожній або містить некоректні товари.", 400)

        # Кількість і суму рахуємо самі — значенням із браузера не довіряємо
        qty = sum(q for _, q in items)
        unit = unit_price(qty)
        total = qty * unit

        try:
            mismatch = abs(float(data.get("total")) - total) > 0.01
        except (TypeError, ValueError):
            mismatch = True
        if mismatch:
            log.warning("Сума з браузера (%r) не збігається з розрахунком (%s)", data.get("total"), total)

        lines = "\n".join(f"• {esc(name)} — {q} шт" for name, q in items)
        text = (
            "🛒 <b>Нове замовлення з сайту</b>\n\n"
            f"👤 <b>ПІБ:</b> {esc(fullname)}\n"
            f"📞 <b>Телефон:</b> {esc(phone)}\n"
            f"🚚 <b>Доставка:</b> {esc(carrier)}\n"
            f"🏙 <b>Місто:</b> {esc(city)}\n"
            f"📮 <b>Відділення:</b> {esc(branch)}\n\n"
            f"📦 <b>Товари:</b>\n{lines}\n\n"
            f"🔢 <b>Разом:</b> {qty} шт\n"
            f"🏷 <b>Ціна за шт:</b> {unit} грн\n"
            f"💰 <b>До сплати:</b> {total} грн"
        )
        if mismatch:
            text += "\n\n⚠️ Сума на сайті відрізнялася — перераховано за оптовою сіткою."
        if len(text) > MESSAGE_LIMIT:
            return fail("Забагато позицій у замовленні. Зменште кількість або напишіть нам у Telegram.", 400)

        key = order_key(fullname, phone, carrier, city, branch, items)
        if not claim_order(key):
            log.info("Дубль замовлення у вікні %s с: не надсилаємо в Telegram повторно", DEDUPE_TTL)
            return ok()
        try:
            send_message(text)
        except BaseException:
            release_order(key)  # не доставлено: повторна спроба клієнта має пройти
            raise
        return ok()
    except HTTPException:
        raise
    except TelegramError as e:
        log.error("Telegram відхилив замовлення: %s", e)
        return fail("Не вдалося передати замовлення менеджеру. Спробуйте ще раз або напишіть нам у Telegram.", 502)
    except Exception:
        log.exception("Помилка в /api/order")
        return fail("Внутрішня помилка сервера. Спробуйте пізніше.", 500)


@app.post("/api/custom-order")
def api_custom_order():
    if not (BOT_TOKEN and CHAT_ID):
        log.error("Не задано TELEGRAM_BOT_TOKEN або TELEGRAM_CHAT_ID у .env")
        return fail("Сервер тимчасово не налаштований. Напишіть нам у Telegram.", 500)
    saved = None
    try:
        name = clean(request.form.get("name"), 100)
        phone = clean(request.form.get("phone"), 20)
        idea = clean(request.form.get("idea") or request.form.get("description"), 2000, multiline=True)
        if not (name and idea):
            return fail("Заповніть ім'я та опис ідеї.", 400)
        if not PHONE_RE.match(phone):
            return fail("Вкажіть коректний номер телефону.", 400)

        upload = request.files.get("file")
        has_file = bool(upload and upload.filename)
        text = (
            "🎨 <b>Індивідуальне замовлення</b>\n\n"
            f"👤 <b>Ім'я:</b> {esc(name)}\n"
            f"📞 <b>Телефон:</b> {esc(phone)}\n\n"
            f"📝 <b>Опис ідеї:</b>\n{esc(idea)}\n\n"
            + ("📎 Ескіз прикріплено" if has_file else "📭 Без прикріпленого файлу")
        )

        if has_file:
            ext = Path(upload.filename).suffix.lower().lstrip(".")
            if ext not in ALLOWED_EXT:
                return fail("Непідтримуваний формат файлу. Дозволені: JPG, PNG, WEBP, GIF, PDF.", 400)
            saved = UPLOAD_DIR / f"{uuid.uuid4().hex}.{ext}"  # власне ім'я — без ризику path traversal
            upload.save(saved)
            if saved.stat().st_size == 0:
                return fail("Файл порожній.", 400)
            send_with_file(text, saved, secure_filename(upload.filename) or f"sketch.{ext}", ext)
        else:
            send_message(text)
        return ok()
    except HTTPException:
        raise
    except TelegramError as e:
        log.error("Telegram відхилив індивідуальне замовлення: %s", e)
        return fail("Не вдалося передати заявку менеджеру. Спробуйте ще раз або напишіть нам у Telegram.", 502)
    except Exception:
        log.exception("Помилка в /api/custom-order")
        return fail("Внутрішня помилка сервера. Спробуйте пізніше.", 500)
    finally:
        if saved:
            saved.unlink(missing_ok=True)  # файл видаляємо завжди, навіть при помилці


# Головна сторінка: templates/index.html, статика (css, js, products.json, фото) — з папки static/
@app.get("/")
def index():
    return render_template("index.html")


if __name__ == "__main__":
    app.run(host=os.getenv("HOST", "127.0.0.1"), port=int(os.getenv("PORT", "5000")))
