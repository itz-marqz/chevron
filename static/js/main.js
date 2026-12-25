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
const MAX_ITEMS = 300;                 // макс. різних артикулів у посиланні збору (як у app.py)
const FEATURED_IDS = ['SH-0001', 'SH-0003', 'SH-0005', 'SH-0014', 'SH-0145', 'SH-0051'];  // зразки на головній
const EMPTY_CART_MSG = 'Кошик поки порожній — час це виправити.';
const NET_ERR = 'Не вдалося надіслати. Перевірте з’єднання, спробуйте ще раз або напишіть нам у Telegram.';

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

/* Тема: перемикання з плавною зміною через View Transitions, без анімації за reduced motion */
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
$('#theme').addEventListener('click', () => {
  const toggle = () => {   // обчислюємо всередині callback, щоб подвійний клік не застосував ту саму тему двічі
    const root = document.documentElement;
    const t = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = t;
    try { localStorage.setItem('theme', t); } catch (e) {}
  };
  if (document.startViewTransition && !reduceMotion.matches) document.startViewTransition(toggle);
  else toggle();
});

/* Тости: один компонент. Стек живе в топ-шарі відкритого діалогу (інакше inert його ховає) */
const stack = $('#toasts');
function placeToasts() {
  const host = (lb.open && lb) || (pdlg.open && pdlg) || (dlg.open && dlg) || document.body;
  if (stack.parentNode !== host) host.append(stack);
  for (const el of stack.children) if (el._paused && !el.matches(':hover')) resume(el);
}
function arm(el) {
  clearTimeout(el._t);
  el._due = Date.now() + el._left;
  el._t = setTimeout(() => dismiss(el), el._left);
}
function pause(el) {
  if (el._paused || el._gone) return;
  el._paused = true;
  clearTimeout(el._t);
  el._left = Math.max(1200, el._due - Date.now());
}
function resume(el) {
  if (!el._paused || el._gone || el.matches(':focus-within')) return;
  el._paused = false;
  arm(el);
}
function dismiss(el) {
  if (el._gone) return;
  el._gone = true;
  clearTimeout(el._t);
  if (reduceMotion.matches) { el.remove(); return; }
  el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(14px)' }],
    { duration: 200, easing: 'ease-in', fill: 'forwards' }).onfinish = () => el.remove();
}
// Прибрати тости, що вже суперечать кошику
function dropToasts(test) {
  for (const el of [...stack.children]) if (test(el._key)) { el._gone = true; clearTimeout(el._t); el.remove(); }
}
// text: строка або функція (n → строка), n — сума додань при злитті повторів
function toast(text, { kind = 'ok', key = '', add = 0, sub = '' } = {}) {
  placeToasts();
  const msg = n => (typeof text === 'function' ? text(n) : text);
  const ms = kind === 'err' ? 8000 : 4500;
  const old = key ? [...stack.children].find(x => x._key === key) : null;
  if (old) {
    old._n += add;
    old.querySelector('.t-text').textContent = msg(old._n);
    old._left = ms;
    if (!old._paused) arm(old);
    return;
  }
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el._key = key; el._n = add; el._left = ms;
  const body = document.createElement('div');
  body.className = 't-body';
  const t = document.createElement('span');
  t.className = 't-text';
  t.textContent = msg(add);
  body.append(t);
  if (sub) { const s = document.createElement('small'); s.textContent = sub; body.append(s); }
  const x = document.createElement('button');
  x.type = 'button'; x.className = 't-x'; x.textContent = '✕';
  x.setAttribute('aria-label', 'Закрити повідомлення');
  x.addEventListener('click', () => dismiss(el));
  el.append(body, x);
  el.addEventListener('pointerenter', () => pause(el));
  el.addEventListener('pointerleave', () => resume(el));
  el.addEventListener('focusin', () => pause(el));
  el.addEventListener('focusout', () => setTimeout(() => resume(el)));
  stack.append(el);
  if (!reduceMotion.matches) el.animate([{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }],
    { duration: 240, easing: 'cubic-bezier(.2,.7,.3,1)' });
  arm(el);
}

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

/* Каталог: на головній — кілька популярних, «весь каталог» — категорії, пошук, «Ще шевронів» */
const PREVIEW = 6, PAGE = 12;   // популярні = перші PREVIEW товарів у products.json
const view = { full: false, cat: 'Усі', q: '', limit: PAGE };
const plural = (n, [one, few, many]) => (n % 100 >= 11 && n % 100 <= 14) ? many : n % 10 === 1 ? one : (n % 10 >= 2 && n % 10 <= 4) ? few : many;
const MODELS = ['модель', 'моделі', 'моделей'];
const catOf = p => String(p.category || '').trim() || 'Інше';
// Мініатюра для сітки; якщо файлу немає — повертаємо повне фото (див. обробник error нижче)
const thumbOf = p => String(p.image).replace('img/', 'img/thumbs/');
const priceHtml = (p, qty) => {
  const pl = priceLine(p.price, qty);
  return pl.negotiable ? '<span class="status">Ціна договірна</span>'
    : `<b>${fmt(pl.unit)} грн/шт</b>` + (pl.pct ? ` <span class="disc">−${pl.pct}%</span>` : '');
};
// Блок покупки для картки і модалки: кнопки мін. кількостей з сітки (100+ сюди не входять), ціна за шт, додати
const buyBox = p => {
  const id = esc(p.id);
  const qs = P.tiers.map(t => t[0]).filter(n => n < P.negotiableFrom)
    .map(n => `<button type="button" data-act="tier" data-id="${id}" data-qty="${n}" aria-pressed="${n === 1}">${n} шт</button>`).join('');
  return `<div class="buy">
      <div class="qs" role="group" aria-label="Кількість у замовленні">${qs}</div>
      <p class="pl" aria-live="polite">${priceHtml(p, 1)}</p>
      <button class="btn" type="button" data-act="add" data-id="${id}" data-qty="1">У кошик</button>
    </div>`;
};
const card = p => {
  const id = esc(p.id), name = esc(p.name);
  return `<article class="card" data-id="${id}">
    <button class="ph" type="button" data-act="zoom" data-id="${id}" aria-label="Збільшити фото: ${name}"><img src="${esc(thumbOf(p))}" data-full="${esc(p.image)}" alt="${name}" loading="lazy" decoding="async"></button>
    <span class="sku">${id}</span>
    <h3><button class="title" type="button" data-act="open" data-id="${id}">${name}</button></h3>
    ${p.description ? `<p class="desc">${esc(p.description)}</p>` : ''}
    ${buyBox(p)}
  </article>`;
};
const filtered = () => {
  const q = view.q.trim().toLowerCase();
  return products.filter(p => (view.cat === 'Усі' || catOf(p) === view.cat)
    && (!q || [p.name, p.id, p.description].some(v => String(v || '').toLowerCase().includes(q))));
};

// Вирівнюємо картки за id: зайві видаляємо, відсутні вставляємо (з появою), наявні не чіпаємо
function syncGrid(items) {
  const grid = $('#grid');
  for (const el of [...grid.children]) if (!el.classList.contains('card')) el.remove();
  const have = new Map([...grid.querySelectorAll(':scope > .card')].map(el => [el.dataset.id, el]));
  const want = new Set(items.map(p => String(p.id)));
  have.forEach((el, id) => { if (!want.has(id)) el.remove(); });
  let prev = null;
  for (const p of items) {
    let el = have.get(String(p.id));
    const isNew = !el;
    if (isNew) {
      const t = document.createElement('template');
      t.innerHTML = card(p).trim();
      el = t.content.firstElementChild;
    }
    if (isNew || el.previousElementSibling !== prev) grid.insertBefore(el, prev ? prev.nextSibling : grid.firstElementChild);
    if (isNew && !reduceMotion.matches) el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: 260, easing: 'ease-out' });
    prev = el;
  }
}

// Зміна висоти сітки: старт → кінець через WAAPI, overflow лише на час анімації
function morphGrid(render, collapsing = false) {
  const grid = $('#grid');
  if (reduceMotion.matches) { render(); return; }
  const from = grid.getBoundingClientRect().height;
  if (grid._morph) grid._morph.cancel();
  render();
  const to = grid.getBoundingClientRect().height;
  if (Math.abs(to - from) < 2) return;
  const start = collapsing ? Math.min(from, to + innerHeight) : from;
  grid.style.overflow = 'hidden';
  const a = grid.animate([{ height: start + 'px' }, { height: to + 'px' }], { duration: 380, easing: 'cubic-bezier(.2,.7,.2,1)' });
  grid._morph = a;
  const done = () => { if (grid._morph === a) { grid._morph = null; grid.style.overflow = ''; } };
  a.onfinish = done;
  a.oncancel = done;
}

function renderCatalog(reset = false) {
  if (ready !== 'ready') return;
  if (reset) view.limit = PAGE;
  const list = filtered(), n = products.length;
  const shown = list.slice(0, view.full ? view.limit : PREVIEW);
  const grid = $('#grid');
  if (list.length) syncGrid(shown);
  else grid.innerHTML = `<p class="muted">${n ? 'Нічого не знайдено. Спробуйте іншу назву, артикул або категорію.' : 'Каталог поки порожній.'}</p>`;

  const left = list.length - shown.length;
  $('#toolbar').hidden = !view.full;
  $('#found').hidden = !view.full;
  $('#found').textContent = `Знайдено: ${list.length} ${plural(list.length, MODELS)}`;
  $('#more').hidden = !(view.full && left > 0);
  $('#more').textContent = `Ще шевронів (${Math.min(PAGE, left)})`;
  const t = $('#toggle-catalog');
  t.hidden = n <= PREVIEW;
  t.textContent = view.full ? 'Згорнути' : `Показати все (${n} ${plural(n, MODELS)})`;
}

function renderChips() {
  const cats = ['Усі', ...new Set(products.map(catOf))];
  $('#chips').hidden = cats.length < 3;
  $('#chips').innerHTML = cats.map(c => `<button type="button" data-cat="${esc(c)}" aria-pressed="${c === view.cat}">${esc(c)}</button>`).join('');
}

// Зразки на головній: повнорозмірні фото (без обрізання), без відсутніх id
function renderBoard() {
  $('#board').innerHTML = FEATURED_IDS.map(id => byId.get(id)).filter(Boolean).map(p =>
    `<button class="bitem" type="button" data-act="open" data-id="${esc(p.id)}" aria-label="${esc(p.name)}"><img src="${esc(p.image)}" alt="" loading="lazy" decoding="async"></button>`).join('');
}

/* Збір за посиланням: ?cart=SH-0001:10,SH-0002:5 — ставимо кількості (не додаємо), невідомі id пропускаємо */
function importSquad() {
  const url = new URL(location.href), raw = url.searchParams.get('cart');
  if (raw === null) return;
  url.searchParams.delete('cart');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  let added = 0;
  for (const part of raw.split(',').slice(0, MAX_ITEMS)) {
    const [id, q] = part.split(':');
    if (!byId.has(id) || !/^\d+$/.test(q || '')) continue;
    const n = Math.min(Number(q), MAX_QTY);
    if (n < 1) continue;
    cart[id] = n;
    added++;
  }
  if (added) toast(`Збір додано в кошик: ${added} ${plural(added, ['позиція', 'позиції', 'позицій'])}.`);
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
    importSquad();
    renderChips();
    renderCatalog();
    renderBoard();
  } catch (e) {
    ready = 'error';
    $('#grid').innerHTML = '<p class="muted">Не вдалося завантажити каталог. Оновіть сторінку або напишіть нам у Telegram.</p>';
  }
  renderCart();
}

// Фото: помилка мініатюри → повне фото; помилка повного → прибираємо картинку (без циклу)
document.addEventListener('error', e => {
  const im = e.target;
  if (!(im instanceof HTMLImageElement) || !im.closest('.ph, .bitem')) return;
  if (im.dataset.full) { const full = im.dataset.full; delete im.dataset.full; im.src = full; }
  else im.remove();
}, true);

// Каталог у режимі «весь каталог» з обраною категорією (кнопка «Шукати прикол»)
function openCatalog(cat) {
  view.full = true; view.cat = cat; view.q = ''; $('#search').value = '';
  if (ready === 'ready') {
    morphGrid(() => { renderChips(); renderCatalog(true); });
  }
  $('#catalog').scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth' });
}
$('#fun-btn').addEventListener('click', () => openCatalog('Гумористичні'));

$('#chips').addEventListener('click', e => {
  const b = e.target.closest('[data-cat]');
  if (!b) return;
  view.cat = b.dataset.cat;
  document.querySelectorAll('#chips button').forEach(x => x.setAttribute('aria-pressed', x === b));
  renderCatalog(true);
});
let searchTimer;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { view.q = e.target.value; renderCatalog(true); }, 150);
});
$('#more').addEventListener('click', () => { view.limit += PAGE; renderCatalog(); });

// Скролл до заголовка каталогу і чекаємо, поки він доїде (щоб згортання не давало стрибка)
function settleScroll() {
  return new Promise(res => {
    const pad = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const t0 = performance.now();
    const step = () => {
      if (Math.abs($('#catalog').getBoundingClientRect().top - pad) < 2 || performance.now() - t0 > 1200) return res();
      requestAnimationFrame(step);
    };
    step();
  });
}
let collapsing = false;
async function collapse() {
  if (collapsing) return;
  collapsing = true;
  $('#catalog').scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  await settleScroll();
  morphGrid(() => {
    view.full = false; view.cat = 'Усі'; view.q = ''; $('#search').value = '';
    renderChips(); renderCatalog(true);
  }, true);
  collapsing = false;
}
$('#toggle-catalog').addEventListener('click', () => {
  if (view.full) collapse();
  else morphGrid(() => { view.full = true; renderCatalog(true); });
});

/* Біжучий рядок рухаємо через rAF, а не CSS/WAAPI: у Safari 27.3 (macOS) прискорені transform-анімації
   замирають під час скролу — https://bugs.webkit.org/show_bug.cgi?id=334875. Безшовний цикл: зсув на ширину групи. */
const track = $('.ticker .track');
if (track) {
  const group = track.firstElementChild;
  const clone = group.cloneNode(true);
  clone.setAttribute('aria-hidden', 'true');
  track.append(clone);
  let shift = 0, x = 0, last = 0, frame = 0;
  const measure = () => { shift = clone.getBoundingClientRect().left - group.getBoundingClientRect().left; };
  const step = now => {
    const dt = Math.min(now - last, 50) / 1000;   // після неактивної вкладки без стрибка
    last = now;
    if (shift) x = (x + 60 * dt) % shift;         // 60 px/с
    track.style.transform = `translate3d(${-x}px,0,0)`;
    frame = requestAnimationFrame(step);
  };
  const run = () => {
    cancelAnimationFrame(frame);
    if (reduceMotion.matches) { x = 0; track.style.transform = ''; return; }
    last = performance.now();
    frame = requestAnimationFrame(step);
  };
  measure();
  document.fonts.ready.then(measure);
  if ('ResizeObserver' in window) new ResizeObserver(measure).observe(group);
  reduceMotion.addEventListener('change', run);
  run();
}

/* Зразки на головній: легкий нахил за мишею (лише миша, без reduced motion) */
const tiltOk = matchMedia('(hover:hover) and (pointer:fine) and (prefers-reduced-motion: no-preference)');
const stage = $('.board-stage'), board = $('#board');
stage.addEventListener('pointermove', e => {
  if (!tiltOk.matches) return;
  const r = board.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
  board.style.setProperty('--ry', (x * 8).toFixed(2) + 'deg');
  board.style.setProperty('--rx', (-y * 6).toFixed(2) + 'deg');
});
stage.addEventListener('pointerleave', () => { board.style.removeProperty('--rx'); board.style.removeProperty('--ry'); });

/* Картка товару (модалка) */
const pdlg = $('#pdlg'), pimg = $('#pimg'), pimgBtn = $('#pimg-btn');
function openProduct(id) {
  const p = byId.get(id);
  if (!p) return;
  $('#pdlg-title').textContent = p.name;
  $('#pdlg-sku').textContent = p.id;
  $('#pdlg-price').textContent = `${fmt(p.price)} грн`;
  $('#pdlg-desc').textContent = p.description || '';
  $('#pdlg-buy').innerHTML = buyBox(p) + '<p class="muted pdesc">Від 100 шт — ціну домовимо особисто.</p>';
  pimgBtn.dataset.id = p.id;
  pimg.alt = p.name;
  pimg.src = p.image;
  openDialog(pdlg);
}
$('#pdlg-close').addEventListener('click', () => pdlg.close());
pdlg.addEventListener('click', e => { if (e.target === pdlg) pdlg.close(); });

/* Фото на весь екран: 1x/2x по кліку, перетягування при збільшенні, Esc закриває лише його */
const lb = $('#lb'), lbv = $('#lb-view'), lbi = $('#lb-img');
const Z = { s: 1, x: 0, y: 0 };
function paint() {
  lbi.style.transform = `translate3d(${Z.x}px,${Z.y}px,0) scale(${Z.s})`;
  lb.classList.toggle('zoomed', Z.s > 1);
}
function clampPan() {
  const W = lbv.clientWidth, H = lbv.clientHeight;
  Z.x = Math.min(0, Math.max(W - W * Z.s, Z.x));
  Z.y = Math.min(0, Math.max(H - H * Z.s, Z.y));
}
function toggleZoom(cx, cy) {
  if (Z.s > 1) { Z.s = 1; Z.x = 0; Z.y = 0; }
  else {
    const u = (cx - Z.x) / Z.s, v = (cy - Z.y) / Z.s;   // точка під пальцем/курсором лишається на місці
    Z.s = 2; Z.x = cx - 2 * u; Z.y = cy - 2 * v;
    clampPan();
  }
  paint();
}
function openLb(id) {
  const p = byId.get(id);
  if (!p || lb.open) return;
  lbi.src = p.image;
  lbi.alt = p.name;
  $('#lb-name').textContent = p.name;
  $('#lb-sku').textContent = p.id;
  Z.s = 1; Z.x = 0; Z.y = 0; paint();
  openDialog(lb);
  if (!reduceMotion.matches) {
    lb.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    lbv.animate([{ transform: 'scale(.96)' }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.3,1)' });
  }
}
function closeLb() {
  if (!lb.open) return;
  if (reduceMotion.matches) { lb.close(); return; }
  lb.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in' }).onfinish = () => lb.close();
}
let drag = null;
lbv.addEventListener('pointerdown', e => {
  drag = { x: e.clientX, y: e.clientY, zx: Z.x, zy: Z.y, moved: false };
  lbv.setPointerCapture(e.pointerId);
});
lbv.addEventListener('pointermove', e => {
  const r = lbv.getBoundingClientRect(), cx = e.clientX - r.left, cy = e.clientY - r.top;
  if (drag && e.buttons) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    if (Z.s > 1) { lb.classList.add('drag'); Z.x = drag.zx + dx; Z.y = drag.zy + dy; clampPan(); paint(); }
  } else if (Z.s > 1 && e.pointerType === 'mouse') {
    // миша без кнопки: панорама за положенням курсора
    lb.classList.add('drag');
    Z.x = -(cx / lbv.clientWidth) * lbv.clientWidth * (Z.s - 1);
    Z.y = -(cy / lbv.clientHeight) * lbv.clientHeight * (Z.s - 1);
    paint();
  }
});
const endPointer = e => {
  if (drag && !drag.moved && e.type === 'pointerup') {
    const r = lbv.getBoundingClientRect();
    // фото вписане (contain): клік по темному полю поруч із ним закриває, по фото — зум
    const k = Math.min(r.width / lbi.naturalWidth, r.height / lbi.naturalHeight) || 0;
    const out = Math.abs(e.clientX - r.left - r.width / 2) > lbi.naturalWidth * k / 2
      || Math.abs(e.clientY - r.top - r.height / 2) > lbi.naturalHeight * k / 2;
    if (Z.s === 1 && k && out) closeLb(); else toggleZoom(e.clientX - r.left, e.clientY - r.top);
  }
  drag = null;
  lb.classList.remove('drag');
};
lbv.addEventListener('pointerup', endPointer);
lbv.addEventListener('pointercancel', endPointer);
lbv.addEventListener('pointerleave', () => lb.classList.remove('drag'));
$('#lb-close').addEventListener('click', closeLb);
lb.addEventListener('click', e => { if (e.target === lb) closeLb(); });
lb.addEventListener('cancel', e => { e.preventDefault(); closeLb(); });   // Esc закриває лише фото

/* Кошик */
const dlg = $('#cart');
function openDialog(d) { d.showModal(); placeToasts(); }
[pdlg, dlg, lb].forEach(d => d.addEventListener('close', placeToasts));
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
// Рядок для тосту після замовлення: штуки і сума або «договірна» частина
function summaryLine(t) {
  if (t.hasKnown && t.hasNeg) return `${t.pcs} шт · ${fmt(t.known)} грн + позиції за договірною ціною`;
  if (t.hasKnown) return `${t.pcs} шт · ${fmt(t.known)} грн`;
  return `${t.pcs} шт · договірна`;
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
    $('#cart-items').innerHTML = !qtyAll ? ''
      : `<p class="muted">${ready === 'error' ? 'Не вдалося завантажити каталог. Оновіть сторінку або напишіть нам у Telegram.' : 'Завантажуємо кошик…'}</p>`;
    $('#cart-sum').innerHTML = '';
    $('#order-form').hidden = true;
    $('#squad').hidden = true;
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
      box.innerHTML = list.map(lineHtml).join('');
    }
    $('#cart-sum').innerHTML = summaryHtml(totals(list));
    $('#order-form').hidden = !list.length;
    $('#squad').hidden = !list.length;
  }
  renderBands();
  saveCart();
  restoreFocus(focus);
}
// Порожній кошик після видалення: закриваємо діалог і кажемо про це тостом
function closeIfEmpty() {
  if (dlg.open && !totalQty()) { dlg.close(); toast(EMPTY_CART_MSG, { key: 'empty' }); }
}
function setQty(id, n, focus) {
  if (n < sanitizeQty(cart[id])) dropToasts(k => k === `add-${id}`);
  else dropToasts(k => k === 'empty');
  if (n > 0) cart[id] = Math.min(n, MAX_QTY); else delete cart[id];
  renderCart(focus);
}

/* Збір на взвод: текст з позиціями і посилання в кошик; без буфера — текст у полі */
function squadText() {
  const list = lines();
  const rows = list.map(l => `• ${l.p.name} [${l.id}] — ${l.qty} шт`).join('\n');
  const link = `${location.origin}${location.pathname}?cart=${list.map(l => `${l.id}:${l.qty}`).join(',')}`;
  return `Збір на взвод — шеврони Chevronukrainianstore:\n${rows}\n\nЗамовити за посиланням:\n${link}`;
}
$('#share').addEventListener('click', () => {
  const text = squadText(), msg = $('#share-msg'), ta = $('#share-text');
  const fallback = () => {
    ta.value = text; ta.hidden = false; ta.focus(); ta.select();
    msg.textContent = 'Не вдалося скопіювати. Скопіюйте текст вручну:'; msg.className = 'msg err';
  };
  const done = () => {
    ta.hidden = true; msg.textContent = ''; msg.className = 'msg';
    toast('Скопійовано. Надішліть у Telegram, Signal або Viber.');
  };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback);
  else fallback();
});

/* Гуртом вигідніше: шість карток створюємо один раз; далі міняємо лише стан (підсвітка за калькулятором, мітка «у кошику») */
const BANDS = PRICING_OK ? P.tiers.map((t, i) => ({
  from: t[0], pct: t[1],
  to: P.tiers[i + 1] ? P.tiers[i + 1][0] - 1 : P.negotiableFrom - 1,
})).concat([{ from: P.negotiableFrom, to: Infinity, neg: true }]) : [];
function buildTiers() {
  if (!PRICING_OK) return;
  $('#tiers').innerHTML = BANDS.map(b => {
    const range = b.neg ? `${b.from}+ шт` : b.from === b.to ? `${b.from} шт` : `${b.from}–${b.to} шт`;
    const price = b.neg ? '<b class="txt">договірна</b>' : b.pct ? `<b>−${b.pct}%</b>` : '<b class="txt">базова ціна</b>';
    const extra = !b.neg && b.from >= P.freeDesignFrom ? '<small>Безкоштовна розробка макету</small>' : '';
    return `<button type="button" class="tier${b.neg ? ' neg' : ''}" data-from="${b.from}" aria-pressed="false"><span>${range}</span>${price}${extra}<em class="in-cart" hidden>у кошику</em></button>`;
  }).join('');
}
function renderBands() {
  if (!PRICING_OK) return;
  const list = ready === 'ready' ? lines() : [];
  document.querySelectorAll('#tiers .tier').forEach((el, i) => {
    const b = BANDS[i], on = CALC.qty >= b.from && CALC.qty <= b.to;
    el.classList.toggle('on', on);
    el.setAttribute('aria-pressed', String(on));
    el.querySelector('.in-cart').hidden = !list.some(l => l.qty >= b.from && l.qty <= b.to);
  });
}
$('#tiers').addEventListener('click', e => {
  const b = e.target.closest('.tier');
  if (!b) return;
  CALC.qty = Number(b.dataset.from);   // мінімум діапазону
  renderCalc();
});

/* Калькулятор «Скільки вас?»: економія — через priceLine, по кожному артикулу окремо */
const CALC = { qty: 10, base: 129 };
function renderCalc() {
  const mark = (sel, key, val) => document.querySelectorAll(sel).forEach(x => x.setAttribute('aria-pressed', String(Number(x.dataset[key]) === val)));
  mark('#calc-q [data-n]', 'n', CALC.qty);
  mark('#calc-p [data-base]', 'base', CALC.base);
  const pl = priceLine(CALC.base, CALC.qty), full = CALC.base * CALC.qty;
  $('#calc-custom').hidden = !pl.negotiable;
  $('#calc-out').innerHTML = pl.negotiable
    ? '<b>Бригада — це серйозно</b> — ціну порахуємо особисто'
    : `<b>${fmt(pl.total)} грн</b> за ${CALC.qty} шт (${fmt(pl.unit)} грн/шт)` +
      (pl.pct ? `, економія ${fmt(full - pl.total)} грн (−${pl.pct}%)` : '') +
      (CALC.qty >= P.freeDesignFrom ? ' <span class="tag">+ безкоштовна розробка макету</span>' : '');
  renderBands();
}
$('#calc-q').addEventListener('click', e => {
  const b = e.target.closest('[data-n]');
  if (b) { CALC.qty = Number(b.dataset.n); renderCalc(); }
});
$('#calc-p').addEventListener('click', e => {
  const b = e.target.closest('[data-base]');
  if (b) { CALC.base = Number(b.dataset.base); renderCalc(); }
});
$('#calc').hidden = !PRICING_OK;
$('#hero-calc').hidden = !PRICING_OK;

// Вибір тиру в картці або модалці: показуємо ціну за шт і підставляємо кількість у кнопку додавання
function selectTier(b) {
  const box = b.closest('.buy'), p = byId.get(b.dataset.id);
  if (!box || !p) return;
  box.querySelectorAll('[data-act="tier"]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  box.querySelector('[data-act="add"]').dataset.qty = b.dataset.qty;
  box.querySelector('.pl').innerHTML = priceHtml(p, sanitizeQty(b.dataset.qty));
}
function flashAdded(b) {
  b.textContent = 'Додано';
  setTimeout(() => { b.textContent = 'У кошик'; }, 1200);
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, id } = b.dataset;
  if (act === 'open') openProduct(id);
  else if (act === 'zoom') openLb(id);
  else if (act === 'tier') selectTier(b);
  else if (act === 'add') {
    if (ready !== 'ready') return;
    const n = sanitizeQty(b.dataset.qty) || 1;
    setQty(id, sanitizeQty(cart[id]) + n);
    flashAdded(b);
    const name = byId.get(id).name;
    toast(q => `${name} — +${q} у кошику`, { key: `add-${id}`, add: n });
  }
  else if (act === 'inc') setQty(id, sanitizeQty(cart[id]) + 1, { act, id });
  else if (act === 'dec') { setQty(id, sanitizeQty(cart[id]) - 1, { act, id }); closeIfEmpty(); }
  else if (act === 'del') { dropToasts(k => k === `add-${id}`); delete cart[id]; renderCart('title'); closeIfEmpty(); }
});
// Ручне введення кількості: change (blur/Enter); поля не пересоздаються, тож фокус і кліки не втрачаються
document.addEventListener('change', e => {
  const el = e.target;
  if (!el.dataset || el.dataset.act !== 'set') return;
  const n = Math.floor(Number(el.value));
  if (!Number.isFinite(n) || n < 1) { renderCart(); return; }   // некоректне значення — повертаємо попереднє
  setQty(el.dataset.id, n);
});
$('#cart-open').addEventListener('click', () => {
  if (totalQty()) openDialog(dlg);
  else toast(EMPTY_CART_MSG, { key: 'empty' });
});
$('#cart-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

/* Форми: повертає true лише при успіху; помилку показує тостом */
async function send(form, url, opts) {
  if (!form.checkValidity()) { form.reportValidity(); return false; }
  const btn = $('button[type=submit]', form), label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Надсилаємо…';
  let text = NET_ERR;
  try {
    const r = await fetch(url, opts);
    const result = await r.json().catch(() => ({}));
    if (r.ok && result.status !== 'error') return true;
    if (result.message) text = result.message;   // точне повідомлення сервера
  } catch (e) { /* мережева помилка — лишається типовий текст */ }
  finally { btn.disabled = false; btn.textContent = label; }
  toast(text, { kind: 'err' });
  return false;
}

$('#custom-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, file = f.file.files[0], m = $('.msg', f);
  m.textContent = ''; m.className = 'msg';
  if (file && file.size > 10 * 1024 * 1024) {
    const t = 'Файл завеликий. Максимум — 10 МБ.';
    m.textContent = t; m.className = 'msg err';
    toast(t, { kind: 'err' });
    return;
  }
  if (await send(f, '/api/custom-order', { method: 'POST', body: new FormData(f) })) {
    f.reset();
    toast('Ідею спіймали. Зв’яжемося щодо макета.');
  }
});

$('#order-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, list = lines(), t = totals(list);
  const data = Object.fromEntries(new FormData(f));
  data.items = list.map(l => ({ id: l.id, quantity: l.qty }));
  data.total_quantity = t.pcs; data.total = t.known;   // known_total: лише позиції < 100 шт
  if (await send(f, '/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })) {
    cart = {};
    f.reset();
    dlg.close();
    renderCart();
    dropToasts(k => k === 'empty' || k.startsWith('add-'));
    toast('Є! Замовлення в нас — зателефонуємо, щоб підтвердити.', { sub: summaryLine(t) });
  }
});

/* FAQ: відкрите лише одне питання */
document.querySelectorAll('.faq details').forEach(d => d.addEventListener('toggle', () => {
  if (d.open) document.querySelectorAll('.faq details[open]').forEach(o => { if (o !== d) o.open = false; });
}));

buildTiers();
renderCalc();
loadProducts();
