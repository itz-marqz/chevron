import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest
import requests

import app as chevron

VALID_ORDER = {
    "fullname": "Іван Петренко",
    "phone": "+380 67 123 45 67",
    "carrier": "Нова Пошта",
    "city": "Київ",
    "branch": "Відділення 1",
    "items": [{"id": "1", "quantity": 5}],
    "total": 550,
}
VALID_CUSTOM = {"name": "Олена", "phone": "+380671234567", "idea": "Котик з трезубцем"}


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def json(self):
        return self._payload


@pytest.fixture
def tg(monkeypatch, tmp_path):
    """Фейковий Telegram. state['reply'] — dict, виняток або callable(method) -> dict."""
    state = {"calls": [], "reply": {"ok": True, "result": {}}}

    def post(url, data=None, files=None, timeout=None):
        method = url.rsplit("/", 1)[-1]
        state["calls"].append({"method": method, "data": data, "files": files})
        reply = state["reply"](method) if callable(state["reply"]) else state["reply"]
        if isinstance(reply, Exception):
            raise reply
        return FakeResponse(reply)

    monkeypatch.setattr(chevron, "BOT_TOKEN", "123:SECRET")
    monkeypatch.setattr(chevron, "CHAT_ID", "-100500")
    monkeypatch.setattr(chevron, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(chevron.requests, "post", post)
    monkeypatch.setattr(chevron.time, "sleep", lambda s: state.setdefault("sleeps", []).append(s))
    chevron._recent_orders.clear()
    chevron.app.config["TESTING"] = True
    return state


@pytest.fixture
def client(tg):
    return chevron.app.test_client()


def methods(tg):
    return [c["method"] for c in tg["calls"]]


# ---- helpers ----

def test_clean_collapses_whitespace_and_truncates():
    assert chevron.clean("  a   b  ", 10) == "a b"
    assert chevron.clean("abcdef", 3) == "abc"
    assert chevron.clean(None, 5) == ""


def test_clean_keeps_newlines_when_multiline():
    assert chevron.clean("a\n\nb", 10, multiline=True) == "a\n\nb"


def test_esc_escapes_html_special_chars():
    assert chevron.esc("<b>&") == "&lt;b&gt;&amp;"


def test_parse_items_merges_and_names_unknown_ids(monkeypatch):
    monkeypatch.setattr(chevron, "product_names", lambda: {"1": "Тест"})
    assert chevron.parse_items([{"id": "1", "quantity": 2}, {"id": "1", "quantity": 1}, {"id": "7", "quantity": 4}]) == [
        ("Тест", 3),
        ("Шеврон №7", 4),
    ]


def test_product_names_falls_back_on_missing_or_bad_file(monkeypatch, tmp_path):
    monkeypatch.setattr(chevron, "BASE_DIR", tmp_path)
    assert chevron.product_names() == {}
    (tmp_path / "static" / "data").mkdir(parents=True)
    (tmp_path / "static" / "data" / "products.json").write_text("{broken", encoding="utf-8")
    assert chevron.product_names() == {}


# ---- /api/order ----

def test_order_success_recalculates_total_and_merges_items(client, tg, monkeypatch):
    monkeypatch.setattr(chevron, "product_names", lambda: {"1": "Тест"})
    body = {**VALID_ORDER, "items": [{"id": "1", "quantity": 3}, {"id": "1", "quantity": 2}, {"id": "9", "quantity": 1}], "total": 1}
    r = client.post("/api/order", json=body)
    assert r.status_code == 200
    assert r.get_json()["status"] == "success"
    assert methods(tg) == ["sendMessage"]
    text = tg["calls"][0]["data"]["text"]
    assert "🔢 <b>Разом:</b> 6 шт" in text
    assert "💰 <b>До сплати:</b> 660 грн" in text  # 6 шт -> тариф 110
    assert "Шеврон №9" in text
    assert "⚠️" in text  # 1 з браузера != 660


def test_order_escapes_user_input(client, tg):
    r = client.post("/api/order", json={**VALID_ORDER, "city": "<script>x</script>"})
    assert r.status_code == 200
    assert "&lt;script&gt;" in tg["calls"][0]["data"]["text"]


@pytest.mark.parametrize("field,value", [
    ("fullname", ""), ("city", "   "), ("branch", ""), ("phone", "12ab"), ("phone", "123"), ("carrier", "DHL"),
])
def test_order_rejects_invalid_fields(client, tg, field, value):
    r = client.post("/api/order", json={**VALID_ORDER, field: value})
    assert r.status_code == 400
    assert tg["calls"] == []


@pytest.mark.parametrize("items", [
    [], None, "abc", ["x"],
    [{"id": "1", "quantity": 0}],
    [{"id": "1", "quantity": 2.5}],
    [{"id": "1", "quantity": True}],
    [{"id": "1", "quantity": "x"}],
    [{"id": "1"}],
    [{"id": "", "quantity": 1}],
    [{"id": "1", "quantity": 10001}],
    [{"id": str(i), "quantity": 1} for i in range(101)],
])
def test_order_rejects_bad_items(client, tg, items):
    r = client.post("/api/order", json={**VALID_ORDER, "items": items})
    assert r.status_code == 400
    assert tg["calls"] == []


def test_order_rejects_infinite_quantity_without_500(client, tg):
    raw = json.dumps({**VALID_ORDER, "items": []}).replace('"items": []', '"items": [{"id": "1", "quantity": Infinity}]')
    r = client.post("/api/order", data=raw, content_type="application/json")
    assert r.status_code == 400
    assert tg["calls"] == []


def test_order_rejects_non_json_body(client, tg):
    r = client.post("/api/order", data="not json", content_type="application/json")
    assert r.status_code == 400


def test_order_without_telegram_config_returns_500(client, tg, monkeypatch):
    monkeypatch.setattr(chevron, "CHAT_ID", "")
    r = client.post("/api/order", json=VALID_ORDER)
    assert r.status_code == 500
    assert tg["calls"] == []


def test_order_telegram_rejection_hides_description_and_token(client, tg):
    tg["reply"] = {"ok": False, "description": "Bad Request: chat not found"}
    r = client.post("/api/order", json=VALID_ORDER)
    body = r.get_data(as_text=True)
    assert r.status_code == 502
    assert "chat not found" not in body and "123:SECRET" not in body


def test_order_network_error_returns_502_without_token(client, tg):
    tg["reply"] = requests.ConnectionError("https://api.telegram.org/bot123:SECRET/sendMessage")
    r = client.post("/api/order", json=VALID_ORDER)
    assert r.status_code == 502
    assert "SECRET" not in r.get_data(as_text=True)


def test_order_unexpected_telegram_payload_returns_502(client, tg):
    tg["reply"] = ["unexpected"]
    r = client.post("/api/order", json=VALID_ORDER)
    assert r.status_code == 502


def test_order_unexpected_error_returns_generic_500(client, tg, monkeypatch):
    def boom(text):
        raise RuntimeError("internal-detail-42")

    monkeypatch.setattr(chevron, "send_message", boom)
    r = client.post("/api/order", json=VALID_ORDER)
    assert r.status_code == 500
    assert "internal-detail-42" not in r.get_data(as_text=True)


def test_order_too_long_message_is_rejected_before_sending(client, tg, monkeypatch):
    monkeypatch.setattr(chevron, "product_names", lambda: {})
    items = [{"id": f"{i:03d}" + "x" * 37, "quantity": 1} for i in range(100)]
    r = client.post("/api/order", json={**VALID_ORDER, "items": items})
    assert r.status_code == 400
    assert tg["calls"] == []


# ---- /api/custom-order ----

def custom(client, files=None, **fields):
    data = {**VALID_CUSTOM, **fields}
    if files is not None:
        data["file"] = files
    return client.post("/api/custom-order", data=data, content_type="multipart/form-data")


def test_custom_order_without_file_sends_message(client, tg):
    r = custom(client)
    assert r.status_code == 200
    assert methods(tg) == ["sendMessage"]
    assert "Без прикріпленого файлу" in tg["calls"][0]["data"]["text"]


def test_custom_order_missing_fields_rejected(client, tg):
    assert custom(client, name="").status_code == 400
    assert custom(client, idea="   ").status_code == 400
    assert custom(client, phone="abc").status_code == 400
    assert tg["calls"] == []


def test_custom_order_rejects_disallowed_extension(client, tg, tmp_path):
    r = custom(client, files=(io.BytesIO(b"MZ"), "virus.exe"))
    assert r.status_code == 400
    assert tg["calls"] == []
    assert list(tmp_path.iterdir()) == []


def test_custom_order_rejects_empty_file(client, tg, tmp_path):
    r = custom(client, files=(io.BytesIO(b""), "sketch.png"))
    assert r.status_code == 400
    assert tg["calls"] == []
    assert list(tmp_path.iterdir()) == []


def test_custom_order_photo_is_sent_and_temp_file_removed(client, tg, tmp_path):
    r = custom(client, files=(io.BytesIO(b"png-bytes"), "Мій ескіз.PNG"))
    assert r.status_code == 200
    assert methods(tg) == ["sendPhoto"]
    assert list(tmp_path.iterdir()) == []


def test_custom_order_falls_back_to_document_when_photo_rejected(client, tg, tmp_path):
    tg["reply"] = lambda m: {"ok": False, "description": "PHOTO_INVALID_DIMENSIONS"} if m == "sendPhoto" else {"ok": True, "result": {}}
    r = custom(client, files=(io.BytesIO(b"x"), "sketch.jpg"))
    assert r.status_code == 200
    assert methods(tg) == ["sendPhoto", "sendDocument"]
    assert list(tmp_path.iterdir()) == []


def test_custom_order_long_idea_goes_as_separate_message(client, tg):
    r = custom(client, files=(io.BytesIO(b"x"), "sketch.png"), idea="а" * 1500)
    assert r.status_code == 200
    assert methods(tg) == ["sendMessage", "sendPhoto"]
    assert tg["calls"][1]["data"]["caption"] == "📎 Файл до заявки вище"


def test_custom_order_file_too_large_returns_413(client, tg):
    r = custom(client, files=(io.BytesIO(b"x" * (10 * 1024 * 1024 + 1)), "big.png"))
    assert r.status_code == 413
    assert tg["calls"] == []


def test_custom_order_telegram_failure_returns_502_and_removes_file(client, tg, tmp_path):
    tg["reply"] = {"ok": False, "description": "Forbidden"}
    r = custom(client, files=(io.BytesIO(b"x"), "sketch.png"))
    assert r.status_code == 502
    assert "Forbidden" not in r.get_data(as_text=True)
    assert list(tmp_path.iterdir()) == []


def test_custom_order_unexpected_error_still_removes_file(client, tg, tmp_path, monkeypatch):
    def boom(text, path, filename, ext):
        raise RuntimeError("disk-detail")

    monkeypatch.setattr(chevron, "send_with_file", boom)
    r = custom(client, files=(io.BytesIO(b"x"), "sketch.png"))
    assert r.status_code == 500
    assert "disk-detail" not in r.get_data(as_text=True)
    assert list(tmp_path.iterdir()) == []


# ---- ідемпотентність замовлення ----

def test_duplicate_order_is_not_sent_twice(client, tg):
    r1 = client.post("/api/order", json=VALID_ORDER)
    r2 = client.post("/api/order", json={**VALID_ORDER, "phone": "+38 (067) 123-45-67", "fullname": " іван  петренко "})
    assert r1.status_code == r2.status_code == 200 and r2.get_json()["status"] == "success"
    assert methods(tg) == ["sendMessage"]


def test_different_cart_or_contact_is_not_a_duplicate(client, tg):
    client.post("/api/order", json=VALID_ORDER)
    client.post("/api/order", json={**VALID_ORDER, "items": [{"id": "1", "quantity": 6}]})
    client.post("/api/order", json={**VALID_ORDER, "phone": "+380 50 000 00 00"})
    assert methods(tg) == ["sendMessage"] * 3


def test_duplicate_allowed_after_window(client, tg, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(chevron.time, "monotonic", lambda: clock[0])
    client.post("/api/order", json=VALID_ORDER)
    clock[0] += chevron.DEDUPE_TTL + 1
    client.post("/api/order", json=VALID_ORDER)
    assert methods(tg) == ["sendMessage"] * 2


def test_failed_send_releases_key_so_retry_goes_through(client, tg):
    tg["reply"] = {"ok": False, "description": "boom"}
    assert client.post("/api/order", json=VALID_ORDER).status_code == 502
    tg["reply"] = {"ok": True, "result": {}}
    assert client.post("/api/order", json=VALID_ORDER).status_code == 200
    assert methods(tg) == ["sendMessage"] * 2


# ---- retry при 429 ----

def _rate_limited(retry_after=None):
    body = {"ok": False, "error_code": 429, "description": "Too Many Requests"}
    if retry_after is not None:
        body["parameters"] = {"retry_after": retry_after}
    return body


def test_429_retries_with_retry_after_then_succeeds(client, tg):
    replies = iter([_rate_limited(3), _rate_limited(2), {"ok": True, "result": {}}])
    tg["reply"] = lambda m: next(replies)
    assert client.post("/api/order", json=VALID_ORDER).status_code == 200
    assert len(tg["calls"]) == 3 and tg["sleeps"] == [3.0, 2.0]


def test_429_without_retry_after_uses_exponential_backoff(client, tg):
    replies = iter([_rate_limited(), _rate_limited(), {"ok": True, "result": {}}])
    tg["reply"] = lambda m: next(replies)
    assert client.post("/api/order", json=VALID_ORDER).status_code == 200
    assert tg["sleeps"] == [1.0, 2.0]


def test_429_gives_up_after_three_attempts_with_502(client, tg):
    tg["reply"] = _rate_limited(1)
    r = client.post("/api/order", json=VALID_ORDER)
    assert r.status_code == 502 and len(tg["calls"]) == 3 and len(tg["sleeps"]) == 2
    assert "SECRET" not in r.get_data(as_text=True)


def test_429_with_huge_retry_after_does_not_hang(client, tg):
    tg["reply"] = _rate_limited(3600)
    assert client.post("/api/order", json=VALID_ORDER).status_code == 502
    assert len(tg["calls"]) == 1 and not tg.get("sleeps")


def test_non_429_error_is_not_retried(client, tg):
    tg["reply"] = {"ok": False, "error_code": 400, "description": "bad"}
    assert client.post("/api/order", json=VALID_ORDER).status_code == 502
    assert len(tg["calls"]) == 1


def test_429_retry_rewinds_file(client, tg, tmp_path):
    reads = []

    def reply(method):
        reads.append(1)
        return _rate_limited(1) if len(reads) == 1 else {"ok": True, "result": {}}

    tg["reply"] = reply
    data = {**VALID_CUSTOM, "file": (io.BytesIO(b"x" * 10), "a.png")}
    assert client.post("/api/custom-order", data=data, content_type="multipart/form-data").status_code == 200
    assert len(tg["calls"]) == 2
