'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => n.toLocaleString('uk-UA');

/* Сітка цін приходить із сервера (app.py → <script id="pricing">), щоб JS і сервер не розходилися.
   tiers = [[мін. кількість одного артикула, % знижки], ...] */
const PRICING = (() => {
  try { return JSON.parse($('#pricing').textContent); } catch (e) { return null; }
})();
// Без сітки з сервера не показуємо ціни: каталог і кошик переходять у стан помилки (див. loadProducts)
const PRICING_OK = !!(PRICING && Array.isArray(PRICING.tiers) && PRICING.tiers.length);
if (!PRICING_OK) console.error('Сітка цін #pricing відсутня або порожня: перевірте render_template у app.py');
const P = PRICING_OK ? PRICING : { tiers: [] };   // без сітки ціни не рендеряться взагалі
const MAX_QTY = 10000;

let products = [], byId = new Map();
let ready = 'loading';                 // 'loading' | 'ready' | 'error' — кошик чистимо лише після успішного каталогу
let cart = {};
try {
  const c = JSON.parse(localStorage.getItem('cart') || '{}');
  if (c && typeof c === 'object' && !Array.isArray(c)) cart = c;
} catch (e) {}
const saveCart = () => { try { localStorage.setItem('cart', JSON.stringify(cart)); } catch (e) {} };
const sanitizeQty = v => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_QTY) : 0; };
const totalQty = () => Object.values(cart).reduce((a, v) => a + sanitizeQty(v), 0);

/* Тема */
$('#theme').addEventListener('click', () => {
  const root = document.documentElement;
  const t = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = t;
  try { localStorage.setItem('theme', t); } catch (e) {}
});

/* Ціни: знижка і поріг рахуються ОКРЕМО для кожного артикула */
const discountPct = qty => { let pct = 0; for (const [min, p] of P.tiers) if (qty >= min) pct = p; return pct; };
// Розрахунок одного рядка кошика. Формула half-up, та сама, що в Python на сервері.
function priceLine(base, qty) {
  if (qty >= P.negotiableFrom) return { negotiable: true, pct: 0, unit: null, total: null };
  const pct = discountPct(qty);
  const unit = Math.floor((base * (100 - pct) + 50) / 100);
  return { negotiable: false, pct, unit, total: unit * qty };
}
// Найближчий поріг для цього артикула (або перехід на «договірна»)
function nextStep(qty) {
  const t = P.tiers.find(x => x[0] > qty && x[0] < P.negotiableFrom);
  if (t) return { at: t[0], pct: t[1], negotiable: false };
  return qty < P.negotiableFrom ? { at: P.negotiableFrom, negotiable: true } : null;
}

/* Каталог: на головній — кілька популярних, «весь каталог» — пошук, категорії, «Завантажити ще» */
const PREVIEW = 6, PAGE = 12;   // популярні = перші PREVIEW товарів у products.json
const view = { full: false, cat: 'Усі', q: '', shown: 0 };
const plural = (n, [one, few, many]) => (n % 100 >= 11 && n % 100 <= 14) ? many : n % 10 === 1 ? one : (n % 10 >= 2 && n % 10 <= 4) ? few : many;
const MODELS = ['модель', 'моделі', 'моделей'];
const catOf = p => String(p.category || '').trim() || 'Інше';
const card = p => `
  <article class="card">
    <div class="ph"><img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" decoding="async" onerror="this.remove()"></div>
    <span class="sku">${esc(p.id)}</span>
    <h3>${esc(p.name)}</h3>
    ${p.description ? `<p class="desc">${esc(p.description)}</p>` : ''}
    <ul class="spec"><li>Вишитий шеврон</li><li>Липучка</li><li>1–3 дні</li></ul>
    <div class="row"><b>${fmt(p.price)} грн</b><button class="btn" type="button" data-act="add" data-id="${esc(p.id)}">Додати в кошик</button></div>
  </article>`;
const filtered = () => {
  const q = view.q.trim().toLowerCase();
  return products.filter(p => (view.cat === 'Усі' || catOf(p) === view.cat)
    && (!q || [p.name, p.id, p.description].some(v => String(v || '').toLowerCase().includes(q))));
};

function renderCatalog(more) {
  const grid = $('#grid'), list = filtered(), prev = more ? view.shown : 0;
  view.shown = view.full ? (more ? prev + PAGE : PAGE) : PREVIEW;
  if (!more) grid.innerHTML = '';
  grid.insertAdjacentHTML('beforeend', list.slice(prev, view.shown).map(card).join(''));
  if (!list.length) grid.innerHTML = `<p class="muted">${products.length ? 'Нічого не знайдено. Спробуйте іншу назву, артикул або категорію.' : 'Каталог поки порожній.'}</p>`;

  const left = list.length - view.shown, n = products.length;
  $('#toolbar').hidden = !view.full;
  $('#found').hidden = !view.full;
  $('#found').textContent = `Знайдено: ${list.length} ${plural(list.length, MODELS)}`;
  $('#more').hidden = !(view.full && left > 0);
  $('#more').textContent = `Завантажити ще (${Math.min(PAGE, left)})`;
  const t = $('#toggle-catalog');
  t.hidden = n <= PREVIEW;
  t.textContent = view.full ? 'Згорнути до популярних' : `Дивитися весь каталог (${n} ${plural(n, MODELS)})`;
}

function renderChips() {
  const cats = ['Усі', ...new Set(products.map(catOf))];
  $('#chips').hidden = cats.length < 3;
  $('#chips').innerHTML = cats.map(c => `<button type="button" data-cat="${esc(c)}" aria-pressed="${c === view.cat}">${esc(c)}</button>`).join('');
}

async function loadProducts() {
  try {
    if (!PRICING_OK) throw new Error('no pricing');
    const r = await fetch('/static/data/products.json');
    if (!r.ok) throw new Error(r.status);
    const data = await r.json();
    if (!Array.isArray(data)) throw new Error('bad catalog');
    products = data;
    byId = new Map(data.map(p => [String(p.id), p]));
    ready = 'ready';
    pruneCart();
    renderChips();
    renderCatalog(false);
  } catch (e) {
    ready = 'error';
    $('#grid').innerHTML = '<p class="muted">Не вдалося завантажити каталог. Оновіть сторінку або напишіть нам у Telegram.</p>';
  }
  renderCart();
}

$('#chips').addEventListener('click', e => {
  const b = e.target.closest('[data-cat]');
  if (!b) return;
  view.cat = b.dataset.cat;
  document.querySelectorAll('#chips button').forEach(x => x.setAttribute('aria-pressed', x === b));
  renderCatalog(false);
});
let searchTimer;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { view.q = e.target.value; renderCatalog(false); }, 150);
});
$('#more').addEventListener('click', () => renderCatalog(true));
$('#toggle-catalog').addEventListener('click', () => {
  view.full = !view.full;
  if (!view.full) { view.cat = 'Усі'; view.q = ''; $('#search').value = ''; renderChips(); }
  renderCatalog(false);
  if (!view.full) $('#catalog').scrollIntoView({ behavior: 'smooth' });
});

/* Біжучий рядок: клонуємо групу для безшовної анімації */
const track = $('.ticker .track');
if (track) {
  for (let i = 0; i < 3; i++) {
    const c = track.firstElementChild.cloneNode(true);
    c.setAttribute('aria-hidden', 'true');
    track.append(c);
  }
  track.parentElement.classList.add('on');
}

/* Кошик */
const dlg = $('#cart');
// Лише після успішного каталогу: видаляємо невідомі id (старі «1»..«20») і чистимо кількості
function pruneCart() {
  for (const id of Object.keys(cart)) {
    const q = sanitizeQty(cart[id]);
    if (q && byId.has(id)) cart[id] = q; else delete cart[id];
  }
}
function lines() {
  return Object.keys(cart)
    .map(id => ({ id, qty: sanitizeQty(cart[id]), p: byId.get(id) }))
    .filter(l => l.qty > 0 && l.p)
    .map(l => ({ ...l, pl: priceLine(l.p.price, l.qty) }));
}
function totals(list) {
  const t = { pcs: 0, known: 0, hasKnown: false, hasNeg: false };
  for (const l of list) {
    t.pcs += l.qty;
    if (l.pl.negotiable) t.hasNeg = true;
    else { t.hasKnown = true; t.known += l.pl.total; }
  }
  return t;
}
function summaryHtml(t) {
  if (!t.pcs) return '';
  let money;
  if (t.hasKnown && t.hasNeg) money = `До сплати: ${fmt(t.known)} грн + позиції за договірною ціною`;
  else if (t.hasKnown) money = `До сплати: ${fmt(t.known)} грн`;
  else money = 'Договірна (уточнить менеджер)';
  return `<span>Разом: ${t.pcs} шт</span><br>${esc(money)}`;
}
// Внутрішня частина рядка (ціна, статуси, підказка) — оновлюється на місці без пересоздання кнопок
function lineMain(l) {
  const { qty, p, pl } = l, next = nextStep(qty);
  const price = pl.negotiable
    ? '<span class="status">Ціна договірна</span>'
    : (pl.pct ? `<s>${fmt(p.price)} грн</s> ` : '') + `<b>${fmt(pl.unit)} грн/шт</b>` + (pl.pct ? ` <span class="disc">−${pl.pct}%</span>` : '');
  const free = !pl.negotiable && qty >= P.freeDesignFrom ? '<span class="tag">Безкоштовна розробка макету</span>' : '';
  const hint = next ? `<small class="hint">Ще ${next.at - qty} шт цього шеврону — ${next.negotiable ? 'ціна стане договірною' : '−' + next.pct + '%'}</small>` : '';
  return `<b>${esc(p.name)}</b> <span class="sku">${esc(p.id)}</span>
      <div class="unit">${price}</div>${free}${hint}`;
}
const lineSum = l => l.pl.negotiable ? 'договірна' : `${fmt(l.pl.total)} грн`;
function lineHtml(l) {
  const { id, p } = l, name = esc(p.name);
  return `<div class="item" data-id="${esc(id)}">
    <div class="item-main">${lineMain(l)}</div>
    <div class="item-side"><span class="line-sum">${lineSum(l)}</span>
      <div class="qty">
        <button type="button" data-act="dec" data-id="${esc(id)}" aria-label="Менше: ${name}">−</button>
        <input type="number" inputmode="numeric" min="1" max="${MAX_QTY}" step="1" value="${l.qty}" data-act="set" data-id="${esc(id)}" aria-label="Кількість: ${name}">
        <button type="button" data-act="inc" data-id="${esc(id)}" aria-label="Більше: ${name}">+</button>
        <button type="button" data-act="del" data-id="${esc(id)}" aria-label="Видалити: ${name}">✕</button>
      </div></div></div>`;
}
// Фокус після перерисовки (кнопки/поле в кошику пересоздаються); focus: {act,id} | 'title' | undefined
function restoreFocus(focus) {
  if (!focus) return;
  const el = focus === 'title' ? null : [...$('#cart-items').querySelectorAll('[data-act]')]
    .find(x => x.dataset.act === focus.act && x.dataset.id === focus.id);
  (el || $('#cart-title')).focus();
}
function renderCart(focus) {
  const qtyAll = totalQty();
  $('#cart-count').textContent = qtyAll;
  if (ready !== 'ready') {
    // Каталог ще не завантажився: ціни невідомі, нічого не чистимо і не оформлюємо
    $('#cart-items').innerHTML = !qtyAll ? '<p class="muted">Кошик порожній. Оберіть шеврони в каталозі.</p>'
      : `<p class="muted">${ready === 'error' ? 'Не вдалося завантажити каталог. Оновіть сторінку або напишіть нам у Telegram.' : 'Завантажуємо кошик…'}</p>`;
    $('#cart-sum').innerHTML = '';
    $('#order-form').hidden = true;
  } else {
    const list = lines(), box = $('#cart-items');
    const rendered = [...box.querySelectorAll('.item')].map(el => el.dataset.id).join('|');
    if (list.length && rendered === list.map(l => l.id).join('|')) {
      // Той самий набір позицій: оновлюємо тексти й значення полів, кнопки і фокус не чіпаємо
      list.forEach(l => {
        const el = box.querySelector(`.item[data-id="${CSS.escape(l.id)}"]`);
        el.querySelector('.item-main').innerHTML = lineMain(l);
        el.querySelector('.line-sum').textContent = lineSum(l);
        el.querySelector('input').value = l.qty;
      });
    } else {
      box.innerHTML = list.length ? list.map(lineHtml).join('') : '<p class="muted">Кошик порожній. Оберіть шеврони в каталозі.</p>';
    }
    $('#cart-sum').innerHTML = summaryHtml(totals(list));
    $('#order-form').hidden = !list.length;
  }
  renderTiers();
  saveCart();
  restoreFocus(focus);
}
function setQty(id, n, focus) {
  if (n > 0) cart[id] = Math.min(n, MAX_QTY); else delete cart[id];
  renderCart(focus);
}

/* Оптові ціни: сітка + підсвітка порогів, які досягнуті артикулами в кошику */
function renderTiers() {
  if (!PRICING_OK) return;
  const list = ready === 'ready' ? lines() : [];
  const bands = P.tiers.map((t, i) => ({
    from: t[0], pct: t[1],
    to: P.tiers[i + 1] ? P.tiers[i + 1][0] - 1 : P.negotiableFrom - 1,
  }));
  bands.push({ from: P.negotiableFrom, to: Infinity, neg: true });
  $('#tiers').innerHTML = bands.map(b => {
    const on = list.some(l => l.qty >= b.from && l.qty <= b.to);
    const range = b.neg ? `${b.from}+ шт` : b.from === b.to ? `${b.from} шт` : `${b.from}–${b.to} шт`;
    const price = b.neg ? '<b class="txt">договірна</b>' : b.pct ? `<b>−${b.pct}%</b>` : '<b class="txt">базова ціна</b>';
    const extra = !b.neg && b.from >= P.freeDesignFrom ? '<small>Безкоштовна розробка макету</small>' : '';
    return `<div class="tier${on ? ' on' : ''}${b.neg ? ' neg' : ''}"><span>${range}</span>${price}${extra}</div>`;
  }).join('');
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, id } = b.dataset;
  if (act === 'add') { if (ready === 'ready') setQty(id, sanitizeQty(cart[id]) + 1); }
  else if (act === 'inc') setQty(id, sanitizeQty(cart[id]) + 1, { act, id });
  else if (act === 'dec') setQty(id, sanitizeQty(cart[id]) - 1, { act, id });
  else if (act === 'del') { delete cart[id]; renderCart('title'); }
});
// Ручне введення кількості: change (blur/Enter); поля не пересоздаються, тож фокус і кліки не втрачаються
document.addEventListener('change', e => {
  const el = e.target;
  if (!el.dataset || el.dataset.act !== 'set') return;
  const n = Math.floor(Number(el.value));
  if (!Number.isFinite(n) || n < 1) { renderCart(); return; }   // некоректне значення — повертаємо попереднє
  setQty(el.dataset.id, n);
});
$('#cart-open').addEventListener('click', () => dlg.showModal());
$('#cart-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

/* Форми */
async function submit(form, url, opts, okText) {
  const msg = $('.msg', form), btn = $('button[type=submit]', form);
  if (!form.checkValidity()) { form.reportValidity(); return false; }
  btn.disabled = true; msg.className = 'msg'; msg.textContent = 'Надсилаємо…';
  // Типовий текст — лише коли сервер не відповів або відповів не JSON-ом
  let text = 'Не вдалося надіслати. Перевірте з’єднання, спробуйте ще раз або напишіть нам у Telegram.';
  try {
    const r = await fetch(url, opts);
    const result = await r.json().catch(() => ({}));
    if (r.ok && result.status !== 'error') {
      msg.textContent = okText; msg.classList.add('ok');
      return true;
    }
    if (result.message) text = result.message; // точне повідомлення сервера
  } catch (e) { /* мережева помилка — лишається типовий текст */ }
  finally { btn.disabled = false; }
  msg.textContent = text; msg.classList.add('err');
  return false;
}

$('#custom-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, file = f.file.files[0];
  if (file && file.size > 10 * 1024 * 1024) { const m = $('.msg', f); m.className = 'msg err'; m.textContent = 'Файл завеликий. Максимум — 10 МБ.'; return; }
  if (await submit(f, '/api/custom-order', { method: 'POST', body: new FormData(f) }, 'Дякуємо! Заявку отримано, ми зв’яжемося з вами найближчим часом.')) f.reset();
});

$('#order-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, list = lines(), t = totals(list);
  const data = Object.fromEntries(new FormData(f));
  data.items = list.map(l => ({ id: l.id, quantity: l.qty }));
  data.total_quantity = t.pcs; data.total = t.known;   // known_total: лише позиції < 100 шт
  const ok = await submit(f, '/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) },
    'Дякуємо! Замовлення прийнято, ми зателефонуємо для підтвердження.');
  if (ok) { cart = {}; f.reset(); setTimeout(() => { renderCart(); $('.msg', f).textContent = ''; dlg.close(); }, 2500); }
});

/* FAQ: відкрите лише одне питання */
document.querySelectorAll('.faq details').forEach(d => d.addEventListener('toggle', () => {
  if (d.open) document.querySelectorAll('.faq details[open]').forEach(o => { if (o !== d) o.open = false; });
}));

renderTiers();
loadProducts();
