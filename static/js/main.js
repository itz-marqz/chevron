'use strict';
// [мін. кількість, ціна за шт] — ціна діє на ВСІ шеврони залежно від ЗАГАЛЬНОЇ кількості
const TIERS = [[1,120],[5,110],[10,95],[30,85],[50,75],[100,65],[200,55],[500,50]];
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const unitPrice = n => n > 0 ? [...TIERS].reverse().find(t => n >= t[0])[1] : 0;
const fmt = n => n.toLocaleString('uk-UA');

let products = [];
let cart = {};
try { cart = JSON.parse(localStorage.getItem('cart') || '{}'); } catch (e) {}
const totalQty = () => Object.values(cart).reduce((a, b) => a + b, 0);
const saveCart = () => { try { localStorage.setItem('cart', JSON.stringify(cart)); } catch (e) {} };

/* Тема */
$('#theme').addEventListener('click', () => {
  const root = document.documentElement;
  const t = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = t;
  try { localStorage.setItem('theme', t); } catch (e) {}
});

/* Оптові ціни */
function renderTiers() {
  const qty = totalQty(), current = unitPrice(qty);
  $('#tiers').innerHTML = TIERS.map((t, i) => {
    const next = TIERS[i + 1];
    const range = next ? `${t[0]}–${next[0] - 1} шт` : `${t[0]}+ шт`;
    const price = next ? `${t[1]} грн` : `від ${t[1]} грн`;
    return `<div class="tier${qty && t[1] === current ? ' on' : ''}"><span>${range}</span><b>${price}</b></div>`;
  }).join('');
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
    <h3>${esc(p.name)}</h3>
    <ul class="spec"><li>Вишитий шеврон</li><li>Липучка</li><li>1–3 дні</li></ul>
    <div class="row"><b>${fmt(p.price)} грн</b><button class="btn" type="button" data-add="${esc(p.id)}">Додати в кошик</button></div>
  </article>`;
const filtered = () => {
  const q = view.q.trim().toLowerCase();
  return products.filter(p => (view.cat === 'Усі' || catOf(p) === view.cat) && (!q || String(p.name).toLowerCase().includes(q)));
};

function renderCatalog(more) {
  const grid = $('#grid'), list = filtered(), prev = more ? view.shown : 0;
  view.shown = view.full ? (more ? prev + PAGE : PAGE) : PREVIEW;
  if (!more) grid.innerHTML = '';
  grid.insertAdjacentHTML('beforeend', list.slice(prev, view.shown).map(card).join(''));
  if (!list.length) grid.innerHTML = `<p class="muted">${products.length ? 'Нічого не знайдено. Спробуйте іншу назву або категорію.' : 'Каталог поки порожній.'}</p>`;

  const left = list.length - view.shown, n = products.length;
  $('#toolbar').hidden = !view.full;
  $('#found').hidden = !view.full;
  $('#found').textContent = `Знайдено: ${list.length} ${plural(list.length, MODELS)}`;
  $('#more').hidden = !(view.full && left > 0);
  $('#more').textContent = `Завантажити ще (${Math.min(PAGE, left)})`;
  const t = $('#toggle-catalog');
  t.hidden = n <= PREVIEW;
  t.textContent = view.full ? 'Згорнути до популярних' : `Дивитися весь каталог (${n >= 120 ? '120+ моделей' : n + ' ' + plural(n, MODELS)})`;
}

function renderChips() {
  const cats = ['Усі', ...new Set(products.map(catOf))];
  $('#chips').hidden = cats.length < 3;
  $('#chips').innerHTML = cats.map(c => `<button type="button" data-cat="${esc(c)}" aria-pressed="${c === view.cat}">${esc(c)}</button>`).join('');
}

async function loadProducts() {
  try {
    const r = await fetch('/static/data/products.json');
    if (!r.ok) throw new Error(r.status);
    products = await r.json();
    renderChips();
    renderCatalog(false);
  } catch (e) {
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
function renderCart() {
  const qty = totalQty(), unit = unitPrice(qty);
  $('#cart-count').textContent = qty;
  const ids = Object.keys(cart).filter(id => cart[id] > 0);
  $('#cart-items').innerHTML = ids.length ? ids.map(id => {
    const p = products.find(x => String(x.id) === id);
    return `<div class="item"><b>${esc(p ? p.name : 'Шеврон ' + id)}</b><span>${fmt(unit * cart[id])} грн</span>
      <span class="muted">${unit} грн/шт</span>
      <div class="qty"><button type="button" data-dec="${esc(id)}" aria-label="Менше">−</button><span>${cart[id]}</span><button type="button" data-inc="${esc(id)}" aria-label="Більше">+</button><button type="button" data-del="${esc(id)}" aria-label="Видалити">✕</button></div></div>`;
  }).join('') : '<p class="muted">Кошик порожній. Оберіть шеврони в каталозі.</p>';
  const nx = TIERS.find(t => t[0] > qty);
  $('#cart-sum').innerHTML = qty
    ? `Разом: ${qty} шт × ${unit} грн = ${fmt(qty * unit)} грн` + (nx ? `<small>Ще ${nx[0] - qty} шт — і ціна впаде до ${nx[1]} грн за штуку.</small>` : '')
    : '';
  $('#order-form').hidden = !qty;
  renderTiers();
  saveCart();
}
const change = (id, d) => { cart[id] = Math.max(0, (cart[id] || 0) + d); if (!cart[id]) delete cart[id]; renderCart(); };

document.addEventListener('click', e => {
  const b = e.target.closest('[data-add],[data-inc],[data-dec],[data-del]');
  if (!b) return;
  if (b.dataset.add) change(b.dataset.add, 1);
  else if (b.dataset.inc) change(b.dataset.inc, 1);
  else if (b.dataset.dec) change(b.dataset.dec, -1);
  else { delete cart[b.dataset.del]; renderCart(); }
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
  const f = e.currentTarget, qty = totalQty(), unit = unitPrice(qty);
  const data = Object.fromEntries(new FormData(f));
  data.items = Object.entries(cart).map(([id, q]) => ({ id, quantity: q }));
  data.total_quantity = qty; data.unit_price = unit; data.total = qty * unit;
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
