// หน้าแอดมินเมนู: ข้อความจากผู้ใช้ใส่ผ่าน textContent/value เท่านั้น (ไม่สร้าง HTML จากข้อความ)
'use strict';
const $ = id => document.getElementById(id);
const IMG_MAX_SIDE = 900, THUMB_SIDE = 216, SERVER_MAX = 400 * 1024;

let data = null;                                       // { categories, songButton, menuUrl }
const pending = { items: {}, categories: {}, sections: {} }; // แก้แล้วยังไม่บันทึก: id → ช่องที่เปลี่ยน
const view = { tab: 'items', cat: null, q: '', filter: 'all', open: null, adding: null };
const bad = new Set();                                 // รายการที่ใส่ราคาไม่ถูกต้อง

// ---------- เครื่องมือเล็ก ๆ ----------
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}
let toastTimer;
function toast(msg, err) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, err ? 4000 : 2200);
}
async function api(url, body) {
  let r;
  try {
    r = await fetch(url, body === undefined ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('เชื่อมต่อไม่ได้ ลองใหม่อีกครั้งนะครับ'); }
  let d = {};
  try { d = await r.json(); } catch {}
  if (r.status === 401) { showLogin(); throw new Error('กรุณาเข้าสู่ระบบก่อนครับ'); }
  if (!r.ok) throw new Error(d.error || 'ลองใหม่อีกครั้งนะครับ');
  return d;
}
function confirmBox(title, text, okText = 'ลบ') {
  return new Promise(done => {
    const m = $('modal'), last = document.activeElement;
    $('mTitle').textContent = title; $('mText').textContent = text; $('mOk').textContent = okText;
    m.hidden = false; $('mCancel').focus();
    const close = v => { m.hidden = true; $('mOk').onclick = $('mCancel').onclick = m.onkeydown = null; if (last) last.focus(); done(v); };
    $('mOk').onclick = () => close(true);
    $('mCancel').onclick = () => close(false);
    m.onkeydown = e => { if (e.key === 'Escape') close(false); };
  });
}
const nameOf = it => it.name_th || it.name_en || '(ไม่มีชื่อ)';
const secTitle = s => [s.title_en, s.title_th].filter(Boolean).join(' · ');

// ---------- ข้อมูลรวมกับที่แก้ค้างไว้ ----------
function allItems() {
  const out = [];
  for (const c of data.categories) for (const s of c.sections) for (const it of s.items) out.push({ it: eff(it), cat: c, sec: s });
  return out;
}
const eff = it => ({ ...it, ...pending.items[it.id] });
function pendingCount() { return Object.keys(pending.items).length + Object.keys(pending.categories).length + Object.keys(pending.sections).length; }
function setPending(kind, id, field, value, original) {
  const p = pending[kind][id] || {};
  if (value === original) delete p[field]; else p[field] = value;
  if (Object.keys(p).length) pending[kind][id] = p; else delete pending[kind][id];
  updateSaveBar();
}
function updateSaveBar() {
  const n = pendingCount();
  $('savebar').hidden = n === 0;
  $('pendingText').textContent = bad.size ? 'มีราคาที่ใส่ไม่ถูกต้อง แก้ก่อนบันทึกนะครับ' : `แก้แล้ว ${n} อย่าง ยังไม่บันทึก`;
  $('saveAll').disabled = bad.size > 0;
}
addEventListener('beforeunload', e => { if (pendingCount()) { e.preventDefault(); e.returnValue = ''; } });

// ---------- โหลด / เข้าสู่ระบบ ----------
function showLogin() {
  $('app').hidden = true; $('loading').hidden = true; $('loadFail').hidden = true; $('savebar').hidden = true;
  $('login').hidden = false; $('logout').hidden = true;
  setTimeout(() => $('pin').focus(), 50);
}
async function load() {
  try {
    data = await api('/api/menu/admin/state');
  } catch (e) {
    if ($('login').hidden) { $('loading').hidden = true; $('loadFail').hidden = false; toast(e.message, true); }
    return;
  }
  $('login').hidden = true; $('loading').hidden = true; $('loadFail').hidden = true;
  $('app').hidden = false; $('logout').hidden = false;
  // ตัดที่แก้ค้างของรายการที่ไม่มีแล้วทิ้ง
  const ids = { items: new Set(), categories: new Set(), sections: new Set() };
  for (const c of data.categories) { ids.categories.add(c.id); for (const s of c.sections) { ids.sections.add(s.id); for (const it of s.items) ids.items.add(it.id); } }
  for (const k of Object.keys(pending)) for (const id of Object.keys(pending[k])) if (!ids[k].has(Number(id))) delete pending[k][id];
  for (const id of [...bad]) if (!ids.items.has(id)) bad.delete(id);
  if (!data.categories.some(c => c.id === view.cat)) view.cat = data.categories[0] ? data.categories[0].id : null;
  render();
}
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('loginMsg').textContent = '';
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: $('pin').value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('loginMsg').textContent = d.error || 'เข้าสู่ระบบไม่ได้ ลองใหม่อีกครั้งนะครับ'; $('pin').select(); return; }
    $('pin').value = '';
    $('loading').hidden = false; $('login').hidden = true;
    await load();
  } catch { $('loginMsg').textContent = 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้งนะครับ'; }
});
$('logout').onclick = async () => {
  if (pendingCount() && !await confirmBox('ออกจากระบบ', 'ยังมีที่แก้ไว้แต่ยังไม่บันทึก ถ้าออกตอนนี้จะหายไป', 'ออกเลย')) return;
  await fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  for (const k of Object.keys(pending)) pending[k] = {};
  bad.clear(); showLogin();
};
$('retry').onclick = () => { $('loadFail').hidden = true; $('loading').hidden = false; load(); };

// ---------- แท็บ ----------
document.querySelectorAll('.seg-b').forEach(b => b.addEventListener('click', () => { view.tab = b.dataset.tab; render(); scrollTo(0, 0); }));
function render() {
  document.querySelectorAll('.seg-b').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === view.tab)));
  for (const t of ['items', 'cats', 'qr']) $('tab-' + t).hidden = view.tab !== t;
  if (view.tab === 'items') renderItems();
  if (view.tab === 'cats') renderCats();
  if (view.tab === 'qr') renderQr();
  updateSaveBar();
}

// ---------- รายการเมนู ----------
const FILTERS = [
  ['all', 'ทั้งหมด', () => true],
  ['noprice', 'ยังไม่ใส่ราคา', it => it.price === null],
  ['nopic', 'ยังไม่มีรูป', it => !it.image],
  ['out', 'หมด', it => it.sold_out],
];
const words = () => view.q.toLowerCase().replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
const matches = it => { const k = [it.no, it.name_th, it.name_en, it.description_th].join(' ').toLowerCase(); return words().every(w => k.includes(w)); };
function renderFilters() {
  const all = allItems().map(x => x.it);
  $('filters').replaceChildren(...FILTERS.map(([key, label, fn]) => {
    const n = all.filter(fn).length;
    return el('button', { type: 'button', class: 'chip' + (key !== 'all' && key !== 'out' && n ? ' warn' : ''), 'aria-pressed': String(view.filter === key),
      onclick: () => { view.filter = key; view.open = null; renderItems(); } }, label, el('span', { class: 'n', text: String(n) }));
  }));
}
function renderItems() {
  renderFilters();
  const flat = view.filter !== 'all' || words().length > 0;
  $('catChips').hidden = flat;
  $('catChips').replaceChildren(...data.categories.map(c => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(c.id === view.cat),
    onclick: () => { view.cat = c.id; view.open = null; view.adding = null; renderItems(); } }, c.name)));
  const list = $('list'), frag = document.createDocumentFragment();
  if (!data.categories.length) frag.append(el('p', { class: 'nothing', text: 'ยังไม่มีหมวด เพิ่มหมวดได้ที่แท็บ "หมวด / หัวข้อ" ครับ' }));
  if (flat) {
    const fn = FILTERS.find(f => f[0] === view.filter)[2];
    const hits = allItems().filter(x => fn(x.it) && matches(x.it));
    let lastSec = null, group = null;
    for (const x of hits) {
      if (x.sec !== lastSec) { group = el('div', { class: 'group' }, el('div', { class: 'group-h' }, el('p', { text: x.cat.name }), el('h2', { text: secTitle(x.sec) }))); frag.append(group); lastSec = x.sec; }
      group.append(itemRow(x.it, x.sec, null));
    }
    if (!hits.length && data.categories.length) frag.append(el('p', { class: 'nothing', text: 'ไม่พบเมนูที่ตรงกันครับ' }));
  } else {
    const c = data.categories.find(c => c.id === view.cat);
    if (c && !c.sections.length) frag.append(el('p', { class: 'nothing', text: 'หมวดนี้ยังไม่มีหัวข้อ เพิ่มหัวข้อได้ที่แท็บ "หมวด / หัวข้อ" ครับ' }));
    for (const s of c ? c.sections : []) {
      const g = el('div', { class: 'group' }, el('div', { class: 'group-h' }, el('h2', { text: secTitle(s) })));
      s.items.forEach((it, i) => g.append(itemRow(eff(it), s, { first: i === 0, last: i === s.items.length - 1 })));
      g.append(view.adding === s.id ? newItemForm(s)
        : el('button', { type: 'button', class: 'btn ghost add-item', onclick: () => { view.adding = s.id; view.open = null; renderItems(); setTimeout(() => $('new-name').focus(), 30); } }, '+ เพิ่มเมนูในหัวข้อนี้'));
      frag.append(g);
    }
  }
  list.replaceChildren(frag);
}
function badges(it) {
  return [
    it.price === null && el('span', { class: 'badge warn', text: 'ยังไม่ใส่ราคา' }),
    it.sold_out && el('span', { class: 'badge out', text: 'หมด' }),
    it.recommended && el('span', { class: 'badge rec', text: 'แนะนำ' }),
    it.kind === 'beer' && el('span', { class: 'badge kind', text: `เบียร์ ${it.bottles} ขวด` }),
    it.kind === 'ice' && el('span', { class: 'badge kind', text: 'น้ำแข็ง' }),
    pending.items[it.id] && el('span', { class: 'badge edit', text: 'ยังไม่บันทึก' }),
  ].filter(Boolean);
}
function itemRow(it, sec, pos) {
  const orig = findItem(it.id);
  const row = el('div', { class: 'ri' + (pending.items[it.id] ? ' dirty' : ''), id: 'ri-' + it.id });
  const badgeBox = el('div', { class: 'badges' }, badges(it));
  const refreshBadges = () => { const e = eff(orig); badgeBox.replaceChildren(...badges(e)); row.classList.toggle('dirty', !!pending.items[it.id]); renderFilters(); };
  const open = view.open === it.id;
  row.append(el('button', { type: 'button', class: 'ri-main', 'aria-expanded': String(open), onclick: () => { view.open = open ? null : it.id; view.adding = null; renderItems(); if (!open) document.getElementById('ri-' + it.id).scrollIntoView({ block: 'nearest' }); } },
    it.image ? el('img', { class: 'ri-pic', src: `/menu/img/${it.image}/thumb`, alt: '', width: 52, height: 52, loading: 'lazy' }) : el('span', { class: 'ri-nopic', text: 'ไม่มีรูป' }),
    el('span', { class: 'ri-text' },
      el('span', { class: 'ri-name' }, it.no ? el('span', { class: 'ri-no', text: it.no }) : null, nameOf(it)),
      it.name_th && it.name_en ? el('span', { class: 'ri-en', text: it.name_en }) : null,
      badgeBox),
    el('span', { class: 'ri-edit', text: open ? 'ปิด' : 'แก้ไข' })));

  // แก้เร็วจากแถว: ราคา / หมด / เลื่อน
  const hint = el('p', { class: 'hint', hidden: !bad.has(it.id), text: 'ราคาใส่เป็นตัวเลขจำนวนเต็มเท่านั้น (เว้นว่าง = ยังไม่ใส่ราคา)' });
  const price = el('input', { type: 'text', inputMode: 'numeric', autocomplete: 'off', placeholder: '—', maxLength: 6,
    value: it.price === null ? '' : String(it.price), 'aria-label': 'ราคา ' + nameOf(it), class: bad.has(it.id) ? 'bad' : '' });
  price.addEventListener('input', () => {
    const v = price.value.trim().replace(/[,\s]/g, '');
    const ok = /^\d{0,6}$/.test(v);
    price.classList.toggle('bad', !ok); hint.hidden = ok;
    if (ok) { bad.delete(it.id); setPending('items', it.id, 'price', v === '' ? null : Number(v), orig.price); }
    else { bad.add(it.id); updateSaveBar(); }
    refreshBadges();
  });
  const outBtn = el('button', { type: 'button', class: 'btn toggle', 'aria-pressed': String(it.sold_out), text: it.sold_out ? 'หมดแล้ว' : 'มีขาย' });
  outBtn.onclick = () => {
    const v = !eff(orig).sold_out;
    setPending('items', it.id, 'sold_out', v, orig.sold_out);
    outBtn.setAttribute('aria-pressed', String(v)); outBtn.textContent = v ? 'หมดแล้ว' : 'มีขาย';
    refreshBadges();
  };
  row.append(el('div', { class: 'ri-quick' },
    el('label', { class: 'price-box' }, 'ราคา', price),
    el('div', {}, el('span', { class: 'vh', text: 'สถานะ' }), outBtn),
    pos && el('button', { type: 'button', class: 'btn mv', disabled: pos.first, 'aria-label': 'เลื่อน ' + nameOf(it) + ' ขึ้น', onclick: () => moveIt('item', it.id, 'up') }, 'ขึ้น'),
    pos && el('button', { type: 'button', class: 'btn mv', disabled: pos.last, 'aria-label': 'เลื่อน ' + nameOf(it) + ' ลง', onclick: () => moveIt('item', it.id, 'down') }, 'ลง'),
    hint));
  if (open) row.append(itemForm(it, sec, orig, refreshBadges));
  return row;
}
function findItem(id) { for (const c of data.categories) for (const s of c.sections) for (const it of s.items) if (it.id === id) return it; return null; }
function field(label, input) { return el('label', {}, label, input); }
// ชนิดเมนู (ใช้ในหน้าคิดบิล): เบียร์นับขวดเพื่อสิทธิ์น้ำแข็งฟรี น้ำแข็งคือถังที่หักส่วนลดได้
const KIND_LABELS = [['normal', 'ปกติ (อาหาร/เครื่องดื่มทั่วไป)'], ['beer', 'เบียร์'], ['ice', 'น้ำแข็ง (ถัง)']];
const BOTTLES_HINT = 'จำนวนขวดต่อ 1 รายการ (เบียร์เดี่ยว 1, แพ็ก 4 ขวด ใส่ 4)';
function kindFields(kindNow, bottlesNow, onKind, onBottles) {
  const kind = el('select', {}, ...KIND_LABELS.map(([v, t]) => el('option', { value: v, selected: kindNow === v, text: t })));
  const bottles = el('input', { type: 'text', inputMode: 'numeric', maxLength: 2, value: String(bottlesNow >= 1 ? bottlesNow : 1) });
  const box = field(BOTTLES_HINT, bottles);
  box.hidden = kindNow !== 'beer';
  kind.addEventListener('change', () => { box.hidden = kind.value !== 'beer'; onKind && onKind(kind.value, Number(bottles.value) || 1); });
  bottles.addEventListener('input', () => {
    const ok = /^\d{1,2}$/.test(bottles.value) && Number(bottles.value) >= 1 && Number(bottles.value) <= 48;
    bottles.classList.toggle('bad', !ok);
    if (ok && onBottles) onBottles(Number(bottles.value));
  });
  return { kind, bottles, box, value: () => ({ kind: kind.value, bottles: kind.value === 'beer' ? Number(bottles.value) : 0 }) };
}
function textInput(it, orig, key, max, refresh, opts = {}) {
  const tag = opts.area ? 'textarea' : 'input';
  const i = el(tag, { maxLength: max, value: it[key] || '', ...(opts.area ? {} : { type: 'text' }), ...(opts.attrs || {}) });
  i.addEventListener('input', () => { setPending('items', it.id, key, i.value.trim(), orig[key]); refresh(); });
  return i;
}
function itemForm(it, sec, orig, refresh) {
  const lim = data.limits;
  const secSel = el('select', {}, ...data.categories.flatMap(c => c.sections.map(s => el('option', { value: String(s.id), selected: s.id === (it.section_id || sec.id), text: c.name + ' › ' + secTitle(s) }))));
  secSel.addEventListener('change', () => { setPending('items', it.id, 'section_id', Number(secSel.value), sec.id); refresh(); });
  const rec = el('input', { type: 'checkbox', checked: !!it.recommended });
  const kf = kindFields(it.kind || 'normal', it.bottles,
    (k, b) => {
      setPending('items', it.id, 'kind', k, orig.kind || 'normal');
      setPending('items', it.id, 'bottles', k === 'beer' ? b : (orig.kind === 'beer' ? 0 : orig.bottles), orig.bottles);
      refresh();
    },
    b => { setPending('items', it.id, 'bottles', b, orig.bottles); refresh(); });
  rec.addEventListener('change', () => { setPending('items', it.id, 'recommended', rec.checked, orig.recommended); refresh(); });
  return el('div', { class: 'form' },
    el('div', { class: 'two' },
      field('เลขเมนู', textInput(it, orig, 'no', lim.no, refresh, { attrs: { inputMode: 'text' } })),
      field('ชื่อไทย', textInput(it, orig, 'name_th', lim.name_th, refresh))),
    field('ชื่ออังกฤษ', textInput(it, orig, 'name_en', lim.name_en, refresh)),
    field('คำอธิบาย (ไม่บังคับ)', textInput(it, orig, 'description_th', lim.description_th, refresh, { area: true })),
    el('label', { class: 'check' }, rec, 'เมนูแนะนำ (มีตราแนะนำในหน้าเมนู)'),
    field('ชนิด (ใช้ในหน้าคิดบิล)', kf.kind), kf.box,
    field('อยู่ในหัวข้อ', secSel),
    photoBox(orig),
    el('div', { class: 'form-foot' },
      el('button', { type: 'button', class: 'btn ghost', onclick: () => { view.open = null; renderItems(); } }, 'ปิด'),
      el('button', { type: 'button', class: 'btn danger', onclick: () => deleteItem(orig) }, 'ลบเมนูนี้')));
}
async function deleteItem(it) {
  if (!await confirmBox('ลบเมนู', `ลบ "${nameOf(eff(it))}" ออกจากเมนู? ลบแล้วเอาคืนไม่ได้`)) return;
  try {
    await api('/api/menu/admin/item/delete', { id: it.id });
    delete pending.items[it.id]; bad.delete(it.id); view.open = null;
    toast('ลบเมนูแล้วครับ'); await load();
  } catch (e) { toast(e.message, true); }
}
async function moveIt(kind, id, dir) {
  try { await api(`/api/menu/admin/${kind}/move`, { id, dir }); await load(); }
  catch (e) { toast(e.message, true); }
}
function newItemForm(sec) {
  const lim = data.limits;
  const f = {
    no: el('input', { type: 'text', maxLength: lim.no }),
    name_th: el('input', { type: 'text', maxLength: lim.name_th, id: 'new-name' }),
    name_en: el('input', { type: 'text', maxLength: lim.name_en }),
    description_th: el('textarea', { maxLength: lim.description_th }),
    price: el('input', { type: 'text', inputMode: 'numeric', maxLength: 6, placeholder: 'เว้นว่างถ้ายังไม่รู้ราคา' }),
    recommended: el('input', { type: 'checkbox' }),
    kind: kindFields('normal', 1),
  };
  const msg = el('p', { class: 'msg', role: 'alert' });
  const save = el('button', { type: 'submit', class: 'btn primary' }, 'เพิ่มเมนูนี้');
  return el('form', { class: 'form', onsubmit: async e => {
    e.preventDefault();
    const p = f.price.value.trim().replace(/[,\s]/g, '');
    if (!/^\d{0,6}$/.test(p)) { msg.textContent = 'ราคาใส่เป็นตัวเลขจำนวนเต็มเท่านั้น'; f.price.focus(); return; }
    if (!f.name_th.value.trim() && !f.name_en.value.trim()) { msg.textContent = 'ใส่ชื่อเมนูอย่างน้อยหนึ่งช่องครับ'; f.name_th.focus(); return; }
    save.disabled = true;
    try {
      const r = await api('/api/menu/admin/item/create', { section_id: sec.id, no: f.no.value, name_th: f.name_th.value, name_en: f.name_en.value,
        description_th: f.description_th.value, price: p === '' ? null : Number(p), recommended: f.recommended.checked, ...f.kind.value() });
      view.adding = null; view.open = r.id;
      toast('เพิ่มเมนูแล้วครับ'); await load();
    } catch (err) { msg.textContent = err.message; save.disabled = false; }
  } },
    el('h2', { text: 'เพิ่มเมนูใหม่' }),
    el('div', { class: 'two' }, field('เลขเมนู', f.no), field('ชื่อไทย', f.name_th)),
    field('ชื่ออังกฤษ', f.name_en),
    field('คำอธิบาย (ไม่บังคับ)', f.description_th),
    field('ราคา', f.price),
    el('label', { class: 'check' }, f.recommended, 'เมนูแนะนำ'),
    field('ชนิด (ใช้ในหน้าคิดบิล)', f.kind.kind), f.kind.box,
    msg,
    el('div', { class: 'form-foot' },
      el('button', { type: 'button', class: 'btn ghost', onclick: () => { view.adding = null; renderItems(); } }, 'ยกเลิก'),
      save));
}

// ---------- รูป: ย่อในเบราว์เซอร์ก่อนส่ง (ด้านยาวสุด 900px JPEG) ----------
function loadImage(file) {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error('เปิดรูปนี้ไม่ได้ ลองเลือกรูปอื่นนะครับ')); };
    img.src = url;
  });
}
function toJpeg(img, maxSide, square, quality) {
  const w = img.naturalWidth, h = img.naturalHeight;
  let sx = 0, sy = 0, sw = w, sh = h;
  if (square) { const s = Math.min(w, h); sx = (w - s) / 2; sy = (h - s) / 2; sw = sh = s; }
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * scale)); c.height = Math.max(1, Math.round(sh * scale));
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); // PNG โปร่งใส → พื้นขาว
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}
const b64Size = d => Math.floor((d.length - d.indexOf(',') - 1) * 3 / 4);
async function prepareImage(file) {
  const img = await loadImage(file);
  let full, q = 0.8;
  do { full = toJpeg(img, IMG_MAX_SIDE, false, q); q -= 0.15; } while (b64Size(full) > SERVER_MAX - 8000 && q > 0.3);
  if (b64Size(full) > SERVER_MAX) throw new Error('รูปนี้ใหญ่เกินไป ลองรูปอื่นนะครับ');
  return { full, thumb: toJpeg(img, THUMB_SIDE, true, 0.8) };
}
function photoBox(it) {
  const status = el('p', { class: 'photo-status', role: 'status' });
  const prev = it.image ? el('img', { class: 'photo-prev', src: `/menu/img/${it.image}/thumb`, alt: 'รูปปัจจุบัน' }) : el('div', { class: 'photo-none', text: 'ยังไม่มีรูป' });
  const box = el('div', { class: 'photo' });
  const file = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/*', class: 'file', id: 'file-' + it.id });
  const pick = el('label', { class: 'btn', for: 'file-' + it.id, text: it.image ? 'เปลี่ยนรูป (เลือกรูป/ถ่ายรูป)' : 'เลือกรูป/ถ่ายรูป' });
  const actions = el('div', { class: 'photo-act' }, file, pick,
    it.image && el('button', { type: 'button', class: 'btn ghost', onclick: async () => {
      if (!await confirmBox('ลบรูป', `ลบรูปของ "${nameOf(eff(it))}"? ลบแล้วเอาคืนไม่ได้`)) return;
      try { await api('/api/menu/admin/image/delete', { id: it.id }); toast('ลบรูปแล้วครับ'); await load(); } catch (e) { toast(e.message, true); }
    } }, 'ลบรูป'), status);
  file.addEventListener('change', async () => {
    const f = file.files[0];
    if (!f) return;
    status.className = 'photo-status'; status.textContent = 'กำลังเตรียมรูป...';
    let img;
    try { img = await prepareImage(f); } catch (e) { status.className = 'photo-status err'; status.textContent = e.message; file.value = ''; return; }
    // ตัวอย่างก่อนบันทึก
    const shown = el('img', { class: 'photo-prev', src: img.full, alt: 'รูปใหม่' });
    box.replaceChildren(shown, el('div', { class: 'photo-act' },
      el('button', { type: 'button', class: 'btn primary', onclick: async ev => {
        ev.target.disabled = true;
        status.className = 'photo-status'; status.textContent = 'กำลังอัปโหลด...';
        try {
          await api('/api/menu/admin/image', { id: it.id, image: img.full, thumb: img.thumb });
          status.className = 'photo-status ok'; status.textContent = 'เสร็จแล้ว';
          toast('อัปโหลดรูปเสร็จแล้วครับ'); await load();
        } catch (e) { status.className = 'photo-status err'; status.textContent = e.message; ev.target.disabled = false; }
      } }, 'ใช้รูปนี้'),
      el('button', { type: 'button', class: 'btn ghost', onclick: () => { actions.append(status); status.textContent = ''; box.replaceChildren(prev, actions); } }, 'ยกเลิก'),
      status));
    status.textContent = 'ดูตัวอย่าง แล้วกด "ใช้รูปนี้"';
    file.value = '';
  });
  box.append(prev, actions);
  return el('div', {}, el('label', { text: 'รูป' }), box);
}

// ---------- หมวดและหัวข้อ ----------
const countItems = c => c.sections.reduce((n, s) => n + s.items.length, 0);
function renderCats() {
  const lim = data.limits;
  $('catList').replaceChildren(...data.categories.map((c, ci) => {
    const name = el('input', { type: 'text', maxLength: lim.name, value: (pending.categories[c.id] || {}).name ?? c.name });
    name.addEventListener('input', () => setPending('categories', c.id, 'name', name.value.trim(), c.name));
    const card = el('div', { class: 'cat-card' }, el('label', {}, 'ชื่อหมวด', name),
      el('div', { class: 'row-act' },
        el('button', { type: 'button', class: 'btn mv', disabled: ci === 0, 'aria-label': `เลื่อนหมวด ${c.name} ขึ้น`, onclick: () => moveIt('category', c.id, 'up') }, 'ขึ้น'),
        el('button', { type: 'button', class: 'btn mv', disabled: ci === data.categories.length - 1, 'aria-label': `เลื่อนหมวด ${c.name} ลง`, onclick: () => moveIt('category', c.id, 'down') }, 'ลง'),
        el('span', { class: 'count', text: `${c.sections.length} หัวข้อ · ${countItems(c)} รายการ` }),
        el('button', { type: 'button', class: 'btn danger', onclick: () => deleteCat(c) }, 'ลบหมวด')));
    c.sections.forEach((s, si) => {
      const p = pending.sections[s.id] || {};
      const en = el('input', { type: 'text', maxLength: lim.title_en, value: p.title_en ?? s.title_en });
      const th = el('input', { type: 'text', maxLength: lim.title_th, value: p.title_th ?? s.title_th });
      en.addEventListener('input', () => setPending('sections', s.id, 'title_en', en.value.trim(), s.title_en));
      th.addEventListener('input', () => setPending('sections', s.id, 'title_th', th.value.trim(), s.title_th));
      card.append(el('div', { class: 'sec-row' },
        el('label', {}, 'ชื่อหัวข้อ (อังกฤษ)', en), el('label', {}, 'ชื่อหัวข้อ (ไทย)', th),
        el('div', { class: 'row-act' },
          el('button', { type: 'button', class: 'btn mv', disabled: si === 0, 'aria-label': `เลื่อนหัวข้อ ${secTitle(s)} ขึ้น`, onclick: () => moveIt('section', s.id, 'up') }, 'ขึ้น'),
          el('button', { type: 'button', class: 'btn mv', disabled: si === c.sections.length - 1, 'aria-label': `เลื่อนหัวข้อ ${secTitle(s)} ลง`, onclick: () => moveIt('section', s.id, 'down') }, 'ลง'),
          el('span', { class: 'count', text: `${s.items.length} รายการ` }),
          el('button', { type: 'button', class: 'btn danger', onclick: () => deleteSec(s) }, 'ลบหัวข้อ'))));
    });
    const nen = el('input', { type: 'text', maxLength: lim.title_en }), nth = el('input', { type: 'text', maxLength: lim.title_th });
    card.append(el('form', { class: 'add-sec', onsubmit: async e => {
      e.preventDefault();
      if (!nen.value.trim() && !nth.value.trim()) { toast('ใส่ชื่อหัวข้ออย่างน้อยหนึ่งช่องครับ', true); nen.focus(); return; }
      try { await api('/api/menu/admin/section/create', { category_id: c.id, title_en: nen.value, title_th: nth.value }); toast('เพิ่มหัวข้อแล้วครับ'); await load(); }
      catch (err) { toast(err.message, true); }
    } }, el('h2', { text: 'เพิ่มหัวข้อในหมวด ' + c.name }), el('label', {}, 'ชื่อหัวข้อ (อังกฤษ)', nen), el('label', {}, 'ชื่อหัวข้อ (ไทย)', nth),
      el('button', { type: 'submit', class: 'btn' }, 'เพิ่มหัวข้อ')));
    return card;
  }));
}
async function deleteCat(c) {
  const n = countItems(c);
  const text = n || c.sections.length
    ? `หมวด "${c.name}" มี ${c.sections.length} หัวข้อ และเมนู ${n} รายการ ทั้งหมดจะหายไปด้วย ลบแล้วเอาคืนไม่ได้`
    : `ลบหมวด "${c.name}"? ลบแล้วเอาคืนไม่ได้`;
  if (!await confirmBox('ลบหมวด', text, n ? `ลบหมวดและเมนู ${n} รายการ` : 'ลบหมวด')) return;
  try { await api('/api/menu/admin/category/delete', { id: c.id }); toast('ลบหมวดแล้วครับ'); await load(); } catch (e) { toast(e.message, true); }
}
async function deleteSec(s) {
  const n = s.items.length;
  const text = n ? `หัวข้อ "${secTitle(s)}" มีเมนู ${n} รายการ จะหายไปด้วย ลบแล้วเอาคืนไม่ได้` : `ลบหัวข้อ "${secTitle(s)}"? ลบแล้วเอาคืนไม่ได้`;
  if (!await confirmBox('ลบหัวข้อ', text, n ? `ลบหัวข้อและเมนู ${n} รายการ` : 'ลบหัวข้อ')) return;
  try { await api('/api/menu/admin/section/delete', { id: s.id }); toast('ลบหัวข้อแล้วครับ'); await load(); } catch (e) { toast(e.message, true); }
}
$('addCat').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('newCat').value.trim();
  if (!name) { toast('ใส่ชื่อหมวดก่อนครับ', true); $('newCat').focus(); return; }
  try { const r = await api('/api/menu/admin/category/create', { name }); $('newCat').value = ''; view.cat = r.id; toast('เพิ่มหมวดแล้วครับ'); await load(); }
  catch (err) { toast(err.message, true); }
});

// ---------- QR และสวิตช์ขอเพลง ----------
const menuUrl = () => data.menuUrl || location.origin + '/menu';
let qrFor = null;
function renderQr() {
  const url = menuUrl();
  $('qrUrl').textContent = url;
  $('songSwitch').setAttribute('aria-pressed', String(!!data.songButton));
  $('songText').textContent = data.songButton ? 'เปิดอยู่' : 'ปิดอยู่';
  if (qrFor === url) return;
  if (!window.QRCode) { $('qrMsg').textContent = 'โหลดตัวสร้าง QR ไม่ได้ เช็กอินเทอร์เน็ตแล้วรีเฟรชนะครับ'; return; }
  $('qr').replaceChildren();
  new QRCode($('qr'), { text: url, width: 440, height: 440, correctLevel: QRCode.CorrectLevel.M });
  $('qrMsg').textContent = ''; qrFor = url;
}
$('qrDl').onclick = async () => {
  const src = $('qr').querySelector('canvas');
  if (!src) return toast('ยังสร้าง QR ไม่ได้ ลองรีเฟรชนะครับ', true);
  if (document.fonts) { try { await document.fonts.load('40px Chonburi'); } catch {} }
  const W = 720, H = 900, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#ecdcb4'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#2a180d'; g.lineWidth = 6; g.strokeRect(24, 24, W - 48, H - 48); g.lineWidth = 2; g.strokeRect(40, 40, W - 80, H - 80);
  g.fillStyle = '#ffffff'; g.fillRect(100, 150, 520, 520);
  g.imageSmoothingEnabled = false; g.drawImage(src, 120, 170, 480, 480);
  g.fillStyle = '#2a180d'; g.textAlign = 'center';
  g.font = '56px Chonburi, serif'; g.fillText('September', W / 2, 115);
  g.font = '44px Chonburi, serif'; g.fillText('สแกนดูเมนู', W / 2, 750);
  g.font = '24px Sarabun, sans-serif'; g.fillText(menuUrl().replace(/^https?:\/\//, ''), W / 2, 810);
  const a = el('a', { href: c.toDataURL('image/png'), download: 'september-menu-qr.png' });
  document.body.append(a); a.click(); a.remove();
  toast('ดาวน์โหลดรูป QR แล้วครับ');
};
$('songSwitch').onclick = async () => {
  try { const r = await api('/api/menu/admin/settings', { songButton: !data.songButton }); data.songButton = r.songButton; renderQr(); toast(r.songButton ? 'เปิดปุ่มขอเพลงแล้วครับ' : 'ปิดปุ่มขอเพลงแล้วครับ'); }
  catch (e) { toast(e.message, true); }
};

// ---------- ค้นหา / บันทึก ----------
$('q').addEventListener('input', () => { view.q = $('q').value; view.open = null; view.adding = null; renderItems(); });
$('saveAll').onclick = async () => {
  if (bad.size) return toast('มีราคาที่ใส่ไม่ถูกต้อง แก้ก่อนนะครับ', true);
  const body = {};
  for (const k of Object.keys(pending)) body[k] = Object.entries(pending[k]).map(([id, p]) => ({ id: Number(id), ...p }));
  $('saveAll').disabled = true;
  try {
    await api('/api/menu/admin/save', body);
    for (const k of Object.keys(pending)) pending[k] = {};
    toast('บันทึกแล้วครับ'); await load();
  } catch (e) { toast(e.message, true); }
  finally { $('saveAll').disabled = bad.size > 0; }
};
$('discard').onclick = async () => {
  if (!await confirmBox('ยกเลิกที่แก้', 'ที่แก้ไว้แต่ยังไม่บันทึกจะกลับเป็นแบบเดิม', 'ยกเลิกที่แก้')) return;
  for (const k of Object.keys(pending)) pending[k] = {};
  bad.clear(); render();
};

load();
