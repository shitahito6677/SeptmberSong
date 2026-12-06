// เมนูอาหาร: หน้าลูกค้า /menu, หน้าแอดมิน /menu/admin, API /api/menu และรูป /menu/img/<id>
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const { createMenuFileStorage, createMenuPgStorage, IMG_ID } = require('./menustorage');
const Bill = require('./bill');

const MAX_IMAGE = 400 * 1024, MAX_THUMB = 80 * 1024;
const LEN = { name: 40, title_en: 80, title_th: 120, no: 8, name_th: 120, name_en: 120, description_th: 500 };
const PUBLIC = path.join(__dirname, 'public');

const fail = (code, msg) => { const e = new Error(msg); e.code = code; throw e; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clone = o => JSON.parse(JSON.stringify(o));
const bySort = (a, b) => a.sort - b.sort || a.id - b.id;

// ---------- ตรวจข้อมูลจากผู้ใช้ ----------
function text(v, field, label, { multiline = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') fail(400, `${label}ต้องเป็นข้อความ`);
  v = v.normalize('NFC').replace(multiline ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '').trim();
  if (v.length > LEN[field]) fail(400, `${label}ยาวเกิน ${LEN[field]} ตัวอักษร`);
  return v;
}
function price(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 999999) fail(400, 'ราคาต้องเป็นจำนวนเต็มไม่ติดลบ (หรือเว้นว่างถ้ายังไม่ใส่ราคา)');
  return v;
}
function flag(v, label) {
  if (typeof v !== 'boolean') fail(400, `${label}ต้องเป็นใช่/ไม่ใช่`);
  return v;
}
const intId = (v, label = 'รหัส') => Number.isInteger(v) && v > 0 ? v : fail(400, `${label}ไม่ถูกต้อง`);

const ITEM_FIELDS = {
  no: v => text(v, 'no', 'เลขเมนู'),
  name_th: v => text(v, 'name_th', 'ชื่อไทย'),
  name_en: v => text(v, 'name_en', 'ชื่ออังกฤษ'),
  description_th: v => text(v, 'description_th', 'คำอธิบาย', { multiline: true }),
  price,
  recommended: v => flag(v, 'เมนูแนะนำ'),
  sold_out: v => flag(v, 'สถานะหมด'),
  kind: v => KINDS.includes(v) ? v : fail(400, 'ชนิดเมนูต้องเป็น ปกติ เบียร์ หรือน้ำแข็ง'),
  bottles: v => Number.isInteger(v) && v >= 0 && v <= 48 ? v : fail(400, 'จำนวนขวดต้องเป็นจำนวนเต็ม 0–48'),
};
// ชนิดเมนูสำหรับหน้าคิดบิล: เบียร์ต้องมีจำนวนขวดต่อรายการ ชนิดอื่นไม่นับขวด
const KINDS = ['normal', 'beer', 'ice'];
function fixKind(it) {
  if (!KINDS.includes(it.kind)) it.kind = 'normal';
  if (it.kind !== 'beer') it.bottles = 0;
  else if (!(it.bottles >= 1)) fail(400, 'เบียร์ต้องมีจำนวนขวดต่อรายการอย่างน้อย 1');
}
// ชนิดตั้งต้นของเมนูเดิม (จับคู่ชื่อไทยตรงตัว ไม่เปลี่ยนชื่อหรือราคา) ใช้ครั้งเดียวกับรายการที่ยังเป็นชนิดปกติ
const KIND_DEFAULTS = {
  'สิงห์': ['beer', 1], 'ลีโอ': ['beer', 1], 'ช้าง': ['beer', 1],
  'สิงห์ 4 ขวด': ['beer', 4], 'ลีโอ 4 ขวด': ['beer', 4], 'ช้าง 4 ขวด': ['beer', 4],
  'น้ำแข็งถังเล็ก': ['ice', 0], 'น้ำแข็งถังใหญ่': ['ice', 0],
};
function applyKindDefaults(items) {
  let n = 0;
  for (const it of items) {
    const d = KIND_DEFAULTS[String(it.name_th || '').trim()];
    if (d && (it.kind || 'normal') === 'normal') { [it.kind, it.bottles] = d; n++; }
  }
  return n;
}
// รับเฉพาะช่องที่ส่งมา (ช่องที่ไม่ส่ง = ไม่เปลี่ยน)
function itemPatch(b) {
  if (!b || typeof b !== 'object') fail(400, 'ข้อมูลไม่ถูกต้อง');
  const out = {};
  for (const [k, check] of Object.entries(ITEM_FIELDS)) if (Object.hasOwn(b, k)) out[k] = check(b[k]);
  return out;
}

// ---------- รูป: ตรวจชนิดจากข้อมูลจริง ไม่เชื่อนามสกุลหรือชนิดที่ส่งมา ----------
function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function decodeImage(s, max) {
  if (typeof s !== 'string' || !s) fail(400, 'ไม่พบรูป');
  s = s.replace(/^data:[^,]{0,100},/, '');
  if (s.length > Math.ceil(max / 3) * 4 + 4) fail(413, `รูปใหญ่เกินไป (ไม่เกิน ${Math.round(max / 1024)} KB)`);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) fail(400, 'ข้อมูลรูปไม่ถูกต้อง');
  const data = Buffer.from(s, 'base64');
  if (data.length > max) fail(413, `รูปใหญ่เกินไป (ไม่เกิน ${Math.round(max / 1024)} KB)`);
  return { data, mime: sniff(data) || fail(415, 'รับเฉพาะรูป JPEG, PNG หรือ WebP') };
}

// ---------- ข้อมูลตั้งต้น ----------
function seedDoc(seed) {
  const bad = what => fail(500, `menu-seed.json ไม่ถูกต้อง: ${what}`);
  const s = v => typeof v === 'string' ? v : bad('ข้อความต้องเป็น string');
  const doc = { meta: { nextId: 1, songButton: false }, categories: [], sections: [], items: [] };
  const id = () => doc.meta.nextId++;
  if (!Array.isArray(seed?.categories)) bad('ไม่มี categories');
  seed.categories.forEach((c, ci) => {
    const cat = { id: id(), name: s(c.name), sort: ci };
    doc.categories.push(cat);
    (c.sections || []).forEach((sec, si) => {
      const row = { id: id(), category_id: cat.id, title_en: s(sec.title_en ?? ''), title_th: s(sec.title_th ?? ''), sort: si };
      doc.sections.push(row);
      (sec.items || []).forEach((it, ii) => {
        if (it.price !== null && !(Number.isInteger(it.price) && it.price >= 0)) bad(`ราคาของ ${it.name_th || it.name_en}`);
        doc.items.push({ id: id(), section_id: row.id, no: s(it.no ?? ''), name_th: s(it.name_th ?? ''), name_en: s(it.name_en ?? ''),
          description_th: s(it.description_th ?? ''), price: it.price, recommended: it.recommended === true, sold_out: false, sort: ii, image_id: null,
          kind: 'normal', bottles: 0 });
      });
    });
  });
  applyKindDefaults(doc.items);
  doc.meta.kinds = 1;
  return doc;
}

// ---------- หน้าตาข้อมูลที่ส่งออก ----------
function tree(menu) {
  return menu.categories.slice().sort(bySort).map(c => ({
    id: c.id, name: c.name,
    sections: menu.sections.filter(s => s.category_id === c.id).sort(bySort).map(s => ({
      id: s.id, title_en: s.title_en, title_th: s.title_th,
      items: menu.items.filter(i => i.section_id === s.id).sort(bySort).map(i => ({
        id: i.id, no: i.no, name_th: i.name_th, name_en: i.name_en, description_th: i.description_th,
        price: i.price, recommended: i.recommended, sold_out: i.sold_out, image: i.image_id || null, kind: i.kind || 'normal', bottles: i.bottles || 0,
      })),
    })),
  }));
}

// ---------- หน้าลูกค้า (สร้างเป็น HTML ที่เซิร์ฟเวอร์ ข้อความมาก่อน ไม่ต้องรอสคริปต์) ----------
const latin = s => /^[\x20-\x7e]*$/.test(s);
const searchKey = s => String(s).normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const STAMP = '<span class="stamp" aria-hidden="true"><svg focusable="false"><use href="#oval"/></svg><span>แนะนำ</span></span>';
function itemHtml(i) {
  const name = i.name_th || i.name_en, sub = i.name_th ? i.name_en : '';
  const q = searchKey([i.no, i.name_th, i.name_en, i.description_th].join(' '));
  const cls = ['it', i.sold_out && 'out', !i.no && 'nonum'].filter(Boolean).join(' ');
  return `<li class="${cls}" data-q="${esc(q)}">` +
    (i.no ? `<span class="no">${esc(i.no)}</span>` : '') +
    `<div class="bd"><div class="ln"><span class="nm">${esc(name)}${i.recommended ? '<span class="vh"> (เมนูแนะนำ)</span>' : ''}</span>` +
    (i.price !== null && i.price !== undefined ? `<span class="ld" aria-hidden="true"></span><span class="pr"><span class="vh">ราคา </span>${esc(i.price)}<span class="vh"> บาท</span></span>` : '') +
    `</div>` +
    (sub || i.description_th || i.image || i.recommended ? `<div class="sub"><div class="tx">` + (i.recommended ? STAMP : '') +
      (sub ? `<span class="en">${esc(sub)}</span>` : '') +
      (i.description_th ? `<p class="ds">${esc(i.description_th)}</p>` : '') + `</div>` +
      (i.image ? `<button type="button" class="ph" data-full="/menu/img/${esc(i.image)}" data-name="${esc(name)}" aria-label="ดูรูป ${esc(name)}"><img src="/menu/img/${esc(i.image)}/thumb" width="72" height="72" loading="lazy" decoding="async" alt=""></button>` : '') +
      `</div>` : '') +
    `</div>` + (i.sold_out ? `<span class="sold">หมด</span>` : '') + `</li>`;
}
// ลิงก์ตรงไปหมวด /menu#steak: หมวดตั้งต้นใช้ชื่ออังกฤษสั้น ๆ หมวดที่แอดมินเพิ่มใช้ชื่ออังกฤษ (ถ้ามี) หรือ cat-<id>
const SLUGS = { 'สเต็ก': 'steak', 'ทานเล่น': 'snacks', 'กับข้าว': 'sides', 'จานเดียว': 'plates', 'เครื่องดื่ม': 'drinks' };
const PAGE_IDS = new Set(['menu', 'q', 'qx', 'fs', 'top', 'lb', 'lbimg', 'lbcap', 'none', 'oval']);
function categorySlugs(categories) {
  const used = new Set();
  return categories.map(c => {
    let s = SLUGS[c.name.trim()] || c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    if (!/^[a-z]/.test(s)) s = 'cat-' + c.id;
    if (used.has(s) || PAGE_IDS.has(s)) s += '-' + c.id;
    used.add(s);
    return s;
  });
}
function renderMenuPage({ categories, songButton }, tpl) {
  const slugs = categorySlugs(categories);
  const tabs = categories.map((c, n) =>
    `<a class="tab" href="#${slugs[n]}" data-for="${slugs[n]}"${n === 0 ? ' aria-current="true"' : ''}>${esc(c.name)}</a>`).join('');
  const body = categories.length ? categories.map((c, n) => `<section class="cat" id="${slugs[n]}" data-id="${c.id}" aria-labelledby="h_${slugs[n]}">` +
    `<h2 class="cat-h" id="h_${slugs[n]}"><span>${esc(c.name)}</span></h2>` +
    c.sections.map(s => `<div class="sec"><header class="sh">` +
      (s.title_en ? `<h3 class="sh-en${latin(s.title_en) ? ' latin' : ''}">${esc(s.title_en)}</h3>` : '') +
      (s.title_th ? (s.title_en ? `<p class="sh-th">${esc(s.title_th)}</p>` : `<h3 class="sh-en">${esc(s.title_th)}</h3>`) : '') +
      `</header><ul class="items">${s.items.map(itemHtml).join('')}</ul></div>`).join('') +
    `</section>`).join('') : '<p class="empty">ยังไม่มีเมนูครับ</p>';
  const script = songButton ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Pattaya&display=swap&text=${encodeURIComponent('ขอเพลง')}" media="print" onload="this.media='all'">` : '';
  return tpl.html
    .replace('/*CSS*/', () => tpl.css)
    .replace('<!--FONTS-->', () => script)
    .replace('<!--TABS-->', () => tabs)
    .replace('<!--MENU-->', () => body)
    .replace('<!--SONG-->', () => songButton ? '<a class="song" href="/">ขอเพลง</a>' : '')
    .replace('/*JS*/', () => tpl.js);
}
const ERROR_PAGE = `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>September</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#17100b;color:#f3e6c4;
font-family:Sarabun,Thonburi,"Leelawadee UI",sans-serif;text-align:center;padding:24px;line-height:1.6}
a{display:inline-block;margin-top:16px;padding:12px 28px;min-height:48px;background:#7a2418;color:#f3e6c4;border:1px solid #d9b25f;text-decoration:none;font-size:18px}</style></head>
<body><div><p style="font-size:18px">ตอนนี้เปิดเมนูไม่ได้ ลองใหม่อีกครั้งนะครับ</p><a href="/menu">ลองใหม่</a></div></body></html>`;

// pool: ใช้ Postgres / ไม่มี: ไฟล์ file + imageDir
// after: รอให้ที่เก็บอื่นเปิดเสร็จก่อน (สร้างตาราง september_settings ร่วมกัน ไม่ให้ชนกันตอนเริ่มครั้งแรก)
function createMenu({ pool = null, file, imageDir, seedFile = path.join(__dirname, 'menu-seed.json'), publicUrl = '', log = console.log, storage = null, after = null } = {}) {
  const store = storage || (pool ? createMenuPgStorage(pool) : createMenuFileStorage(file, imageDir));
  let menu = null, version = 0;
  const boot = crypto.randomBytes(4).toString('hex');

  const ready = (async () => {
    await after;
    const doc = await store.load(); // ต่อฐานข้อมูลไม่ได้/ไฟล์เสีย = throw ไม่เขียนอะไร
    if (doc) {
      menu = { meta: { nextId: 1, songButton: false, ...doc.meta }, categories: doc.categories || [], sections: doc.sections || [], items: doc.items || [] };
      for (const it of menu.items) { if (!KINDS.includes(it.kind)) it.kind = 'normal'; if (!Number.isInteger(it.bottles)) it.bottles = 0; }
      // เมนูที่มีอยู่ก่อนมีหน้าคิดบิล: ตั้งชนิดเบียร์/น้ำแข็งให้ครั้งเดียว (ไม่เปลี่ยนชื่อหรือราคา ไม่ทับที่แอดมินตั้งเอง)
      if (!menu.meta.kinds) {
        const n = applyKindDefaults(menu.items);
        menu.meta.kinds = 1;
        await store.save(menu);
        log(`ตั้งชนิดเบียร์/น้ำแข็งให้เมนูเดิม ${n} รายการ (ใช้ในหน้าคิดบิล)`);
      }
      return;
    }
    // ยังไม่เคยมีเมนู: โหลดข้อมูลตั้งต้นครั้งเดียว (บันทึกแล้วครั้งต่อไปจะไม่โหลดซ้ำ แม้แอดมินลบหมด)
    if (!fs.existsSync(seedFile)) {
      log('ไม่พบ menu-seed.json เริ่มด้วยเมนูว่าง');
      menu = { meta: { nextId: 1, songButton: false, kinds: 1 }, categories: [], sections: [], items: [] };
      return;
    }
    const seeded = seedDoc(JSON.parse(fs.readFileSync(seedFile, 'utf8')));
    await store.save(seeded);
    menu = seeded;
    log(`โหลดเมนูตั้งต้นแล้ว: ${seeded.categories.length} หมวด ${seeded.items.length} รายการ`);
  })();
  ready.catch(e => console.error('เปิดเมนูไม่สำเร็จ:', e.message));

  // แก้ไขทีละคำสั่งบนสำเนา บันทึกสำเร็จแล้วค่อยใช้จริง (บันทึกไม่สำเร็จ = เมนูไม่เปลี่ยน)
  let chain = Promise.resolve();
  function mutate(fn) {
    const run = chain.then(async () => {
      if (!menu) fail(503, 'ระบบยังเปิดเมนูไม่ได้ ลองใหม่อีกครั้งนะครับ');
      const draft = clone(menu);
      const result = await fn(draft);
      try { await store.save(draft); }
      catch (e) { console.error('บันทึกเมนูไม่สำเร็จ:', e.message); fail(503, 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้งนะครับ'); }
      const still = new Set(draft.items.map(i => i.image_id).filter(Boolean));
      const gone = menu.items.map(i => i.image_id).filter(id => id && !still.has(id));
      menu = draft; version++;
      for (const id of gone) { dropCache(id); await store.deleteImage(id).catch(e => console.error('ลบรูปเก่าไม่สำเร็จ:', e.message)); }
      return result;
    });
    chain = run.catch(() => {});
    return run;
  }

  const find = (m, kind, id, label) => m[kind].find(x => x.id === intId(id, label)) || fail(404, `ไม่พบ${label}`);
  const nextSort = rows => rows.reduce((n, r) => Math.max(n, r.sort + 1), 0);
  // เลื่อนขึ้น/ลงในกลุ่มเดียวกัน แล้วเรียงเลขลำดับใหม่ 0..n
  function move(rows, row, dir) {
    if (dir !== 'up' && dir !== 'down') fail(400, 'ทิศทางไม่ถูกต้อง');
    const list = rows.slice().sort(bySort), i = list.indexOf(row), j = dir === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
    list.forEach((r, n) => { r.sort = n; });
  }
  const itemsOfSection = (m, sid) => m.items.filter(i => i.section_id === sid);
  const sectionsOf = (m, cid) => m.sections.filter(s => s.category_id === cid);
  const needItemName = it => it.name_th || it.name_en || fail(400, 'ใส่ชื่อเมนู (ไทยหรืออังกฤษ) อย่างน้อยหนึ่งช่อง');

  // ---------- รูป: แคชในหน่วยความจำเล็ก ๆ (ฐานข้อมูลไม่ต้องตื่นทุกครั้งที่มีคนเปิดรูป) ----------
  const cache = new Map(); let cacheBytes = 0;
  const CACHE_MAX = 12 * 1024 * 1024;
  function dropCache(id) { for (const k of [id, id + 't']) { const b = cache.get(k); if (b) { cacheBytes -= b.length; cache.delete(k); } } }
  async function image(id, thumb) {
    const k = id + (thumb ? 't' : '');
    if (cache.has(k)) { const b = cache.get(k); cache.delete(k); cache.set(k, b); return b; }
    const b = await store.getImage(id, thumb);
    if (b && b.length < CACHE_MAX / 4) {
      cache.set(k, b); cacheBytes += b.length;
      while (cacheBytes > CACHE_MAX) { const [ok, ob] = cache.entries().next().value; cache.delete(ok); cacheBytes -= ob.length; }
    }
    return b;
  }

  const admin = {
    async save(b) {
      const items = b.items ?? [], categories = b.categories ?? [], sections = b.sections ?? [];
      if (![items, categories, sections].every(Array.isArray) || items.length + categories.length + sections.length > 500) fail(400, 'ข้อมูลไม่ถูกต้อง');
      return mutate(m => {
        for (const p of categories) {
          const c = find(m, 'categories', p?.id, 'หมวด');
          if (Object.hasOwn(p, 'name')) c.name = text(p.name, 'name', 'ชื่อหมวด') || fail(400, 'ใส่ชื่อหมวด');
        }
        for (const p of sections) {
          const s = find(m, 'sections', p?.id, 'หัวข้อ');
          if (Object.hasOwn(p, 'title_en')) s.title_en = text(p.title_en, 'title_en', 'ชื่อหัวข้อ (อังกฤษ)');
          if (Object.hasOwn(p, 'title_th')) s.title_th = text(p.title_th, 'title_th', 'ชื่อหัวข้อ (ไทย)');
          if (!s.title_en && !s.title_th) fail(400, 'ใส่ชื่อหัวข้ออย่างน้อยหนึ่งช่อง');
        }
        for (const p of items) {
          const it = find(m, 'items', p?.id, 'เมนู');
          Object.assign(it, itemPatch(p));
          if (Object.hasOwn(p, 'kind') && it.kind === 'beer' && !Object.hasOwn(p, 'bottles') && !(it.bottles >= 1)) it.bottles = 1;
          fixKind(it);
          if (Object.hasOwn(p, 'section_id') && p.section_id !== it.section_id) {
            find(m, 'sections', p.section_id, 'หัวข้อ');
            it.sort = nextSort(itemsOfSection(m, p.section_id)); it.section_id = p.section_id;
          }
          needItemName(it);
        }
        return { ok: true };
      });
    },
    'item/create': b => mutate(m => {
      const s = find(m, 'sections', b.section_id, 'หัวข้อ');
      const it = { id: m.meta.nextId++, section_id: s.id, no: '', name_th: '', name_en: '', description_th: '', price: null, recommended: false, sold_out: false,
        kind: 'normal', bottles: 0, ...itemPatch(b), sort: nextSort(itemsOfSection(m, s.id)), image_id: null };
      if (it.kind === 'beer' && !Object.hasOwn(b, 'bottles')) it.bottles = 1;
      needItemName(it);
      fixKind(it);
      m.items.push(it);
      return { id: it.id };
    }),
    'item/delete': b => mutate(m => { const it = find(m, 'items', b.id, 'เมนู'); m.items = m.items.filter(x => x !== it); }),
    'item/move': b => mutate(m => { const it = find(m, 'items', b.id, 'เมนู'); move(itemsOfSection(m, it.section_id), it, b.dir); }),
    'category/create': b => mutate(m => {
      const name = text(b.name, 'name', 'ชื่อหมวด') || fail(400, 'ใส่ชื่อหมวด');
      const c = { id: m.meta.nextId++, name, sort: nextSort(m.categories) };
      m.categories.push(c);
      return { id: c.id };
    }),
    'category/delete': b => mutate(m => {
      const c = find(m, 'categories', b.id, 'หมวด'), sids = new Set(sectionsOf(m, c.id).map(s => s.id));
      const removed = m.items.filter(i => sids.has(i.section_id)).length;
      m.items = m.items.filter(i => !sids.has(i.section_id));
      m.sections = m.sections.filter(s => !sids.has(s.id));
      m.categories = m.categories.filter(x => x !== c);
      return { removedItems: removed, removedSections: sids.size };
    }),
    'category/move': b => mutate(m => { move(m.categories, find(m, 'categories', b.id, 'หมวด'), b.dir); }),
    'section/create': b => mutate(m => {
      const c = find(m, 'categories', b.category_id, 'หมวด');
      const s = { id: m.meta.nextId++, category_id: c.id, title_en: text(b.title_en, 'title_en', 'ชื่อหัวข้อ (อังกฤษ)'),
        title_th: text(b.title_th, 'title_th', 'ชื่อหัวข้อ (ไทย)'), sort: nextSort(sectionsOf(m, c.id)) };
      if (!s.title_en && !s.title_th) fail(400, 'ใส่ชื่อหัวข้ออย่างน้อยหนึ่งช่อง');
      m.sections.push(s);
      return { id: s.id };
    }),
    'section/delete': b => mutate(m => {
      const s = find(m, 'sections', b.id, 'หัวข้อ'), removed = itemsOfSection(m, s.id).length;
      m.items = m.items.filter(i => i.section_id !== s.id);
      m.sections = m.sections.filter(x => x !== s);
      return { removedItems: removed };
    }),
    'section/move': b => mutate(m => { const s = find(m, 'sections', b.id, 'หัวข้อ'); move(sectionsOf(m, s.category_id), s, b.dir); }),
    settings: b => mutate(m => { if (Object.hasOwn(b, 'songButton')) m.meta.songButton = flag(b.songButton, 'ปุ่มขอเพลง'); return { songButton: m.meta.songButton }; }),
    async image(b) {
      const full = decodeImage(b.image, MAX_IMAGE);
      const thumb = b.thumb === undefined || b.thumb === null ? full : decodeImage(b.thumb, MAX_THUMB);
      const id = crypto.randomBytes(12).toString('hex');
      let stored = false;
      try {
        return await mutate(async m => {
          const it = find(m, 'items', b.id, 'เมนู');
          await store.putImage({ id, mime: full.mime, data: full.data, thumbMime: thumb.mime, thumb: thumb.data });
          stored = true;
          it.image_id = id;
          return { image: id };
        });
      } catch (e) {
        if (stored) await store.deleteImage(id).catch(() => {}); // บันทึกเมนูไม่สำเร็จ ไม่ทิ้งรูปค้าง
        throw e;
      }
    },
    'image/delete': b => mutate(m => { find(m, 'items', b.id, 'เมนู').image_id = null; }),
  };

  // ---------- หน้าลูกค้า: สร้างใหม่เฉพาะเมื่อเมนูเปลี่ยน ----------
  let tpl = null, built = null;
  function page() {
    if (built?.version === version) return built;
    tpl ||= {
      html: fs.readFileSync(path.join(PUBLIC, 'menu.html'), 'utf8'),
      css: fs.readFileSync(path.join(PUBLIC, 'menu-theme.css'), 'utf8') + fs.readFileSync(path.join(PUBLIC, 'menu.css'), 'utf8'),
      js: fs.readFileSync(path.join(PUBLIC, 'menu.js'), 'utf8'),
    };
    const html = Buffer.from(renderMenuPage({ categories: tree(menu), songButton: !!menu.meta.songButton }, tpl));
    built = { version, html, gz: zlib.gzipSync(html), etag: `"m-${boot}-${version}"` };
    return built;
  }
  const SEC_HEADERS = { 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' };

  // GET: คืน true ถ้าจัดการแล้ว
  async function handleGet(req, res, url, send) {
    if (url === '/menu' || url === '/menu/') {
      try { await ready; } catch {
        res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SEC_HEADERS });
        res.end(ERROR_PAGE); return true;
      }
      const p = page();
      if (req.headers['if-none-match'] === p.etag) { res.writeHead(304, { ETag: p.etag, 'Cache-Control': 'no-cache' }); res.end(); return true; }
      const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: p.etag, Vary: 'Accept-Encoding', ...SEC_HEADERS,
        ...(gz && { 'Content-Encoding': 'gzip' }) });
      res.end(gz ? p.gz : p.html);
      return true;
    }
    const im = url.match(/^\/menu\/img\/([^/]+)(\/thumb)?$/);
    if (im) {
      const [, id, thumb] = im, etag = `"${id}${thumb ? 't' : ''}"`;
      await ready.catch(() => fail(503, 'ระบบยังเปิดเมนูไม่ได้'));
      const known = IMG_ID.test(id) && menu.items.some(i => i.image_id === id);
      const buf = known && await image(id, !!thumb);
      if (!buf) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('ไม่พบรูป'); return true; }
      // รูปแต่ละรหัสไม่เปลี่ยนอีก (เปลี่ยนรูป = รหัสใหม่) จึงแคชได้ยาว
      const headers = { ETag: etag, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
      res.writeHead(200, { ...headers, 'Content-Type': sniff(buf) || 'application/octet-stream', 'Content-Length': buf.length });
      res.end(buf);
      return true;
    }
    if (url === '/api/menu') {
      await ready.catch(() => fail(503, 'ระบบยังเปิดเมนูไม่ได้ ลองใหม่อีกครั้งนะครับ'));
      send(res, 200, { categories: tree(menu), songButton: !!menu.meta.songButton });
      return true;
    }
    return false;
  }
  // GET /api/menu/admin/state (ตรวจสิทธิ์แล้วจากผู้เรียก)
  async function adminState(req) {
    await ready.catch(() => fail(503, 'ระบบยังเปิดเมนูไม่ได้ ลองใหม่อีกครั้งนะครับ'));
    return { categories: tree(menu), songButton: !!menu.meta.songButton,
      menuUrl: publicUrl ? publicUrl.replace(/\/+$/, '') + '/menu' : '', limits: { ...LEN, image: MAX_IMAGE, thumb: MAX_THUMB } };
  }
  async function handleAdminPost(url, body) {
    const name = url.slice('/api/menu/admin/'.length);
    if (!Object.hasOwn(admin, name)) fail(404, 'ไม่พบหน้า');
    await ready.catch(() => fail(503, 'ระบบยังเปิดเมนูไม่ได้ ลองใหม่อีกครั้งนะครับ'));
    return (await admin[name](body)) || { ok: true };
  }

  // ---------- หน้าคิดบิลแบบซ่อน /cal (เฉพาะแอดมิน) ----------
  const HIDDEN = { 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' };
  const billSettings = () => Bill.settingsOf(menu.meta.bill);
  // รายการทั้งหมดพร้อมราคาล่าสุดจากเมนู (ไม่มีราคาฝังในหน้า /cal)
  const calItems = () => tree(menu).flatMap(c => c.sections.flatMap(s => s.items.map(i => ({
    id: i.id, no: i.no, name_th: i.name_th, name_en: i.name_en, price: i.price, kind: i.kind, bottles: i.bottles, sold_out: i.sold_out,
    cat: c.name, sec: s.title_th || s.title_en,
  }))));
  let calTpl = null;
  // ไม่ได้เข้าสู่ระบบ: ได้แค่ช่องใส่ PIN (401) ไม่มีข้อมูลเมนูหรือโค้ดคิดบิล
  function calPage(res, isAdmin) {
    calTpl ||= {
      login: fs.readFileSync(path.join(PUBLIC, 'cal-login.html'), 'utf8'),
      app: fs.readFileSync(path.join(PUBLIC, 'cal.html'), 'utf8'),
      css: fs.readFileSync(path.join(PUBLIC, 'menu-theme.css'), 'utf8') + fs.readFileSync(path.join(PUBLIC, 'cal.css'), 'utf8'),
      js: fs.readFileSync(path.join(__dirname, 'bill.js'), 'utf8') + '\n' + fs.readFileSync(path.join(PUBLIC, 'cal.js'), 'utf8'),
    };
    const html = (isAdmin ? calTpl.app : calTpl.login).replace('/*CSS*/', () => calTpl.css).replace('/*JS*/', () => calTpl.js);
    res.writeHead(isAdmin ? 200 : 401, { 'Content-Type': 'text/html; charset=utf-8', ...HIDDEN });
    res.end(html);
  }
  async function handleCal(url, body) {
    await ready.catch(() => fail(503, 'ระบบยังเปิดเมนูไม่ได้ ลองใหม่อีกครั้งนะครับ'));
    if (url === '/api/cal/state') return { items: calItems(), settings: billSettings() };
    if (url === '/api/cal/quote') {
      if (!Array.isArray(body.lines) || body.lines.length > 200) fail(400, 'รายการในบิลไม่ถูกต้อง');
      if (body.openNote !== undefined && (typeof body.openNote !== 'string' || body.openNote.length > 80)) fail(400, 'หมายเหตุยาวเกิน 80 ตัวอักษร');
      if (body.openFee !== undefined && body.openFee !== null && !(Number.isInteger(body.openFee) && body.openFee >= 0 && body.openFee <= 999999))
        fail(400, 'ค่าเปิดขวดต้องเป็นจำนวนเต็มไม่ติดลบ');
      return Bill.compute({ items: calItems(), lines: body.lines, settings: billSettings(), openFee: body.openFee, openNote: body.openNote });
    }
    if (url === '/api/cal/settings') {
      const picked = {};
      for (const k of Object.keys(Bill.DEFAULTS)) if (Object.hasOwn(body, k)) picked[k] = body[k];
      const bad = Bill.settingsError(picked);
      if (bad) fail(400, { iceDiscount: 'ส่วนลดน้ำแข็งต้องเป็นจำนวนเต็ม 0–10000', bottlesPerIce: 'จำนวนขวดต่อถังฟรีต้องเป็นจำนวนเต็ม 1–100', glassIce: 'ค่าน้ำแข็งแก้วต้องเป็นจำนวนเต็ม 0–1000' }[bad]);
      return mutate(m => { m.meta.bill = Bill.settingsOf({ ...m.meta.bill, ...picked }); return { settings: m.meta.bill }; });
    }
    fail(404, 'ไม่พบหน้า');
  }

  return { ready, handleGet, adminState, handleAdminPost, calPage, handleCal, HIDDEN, kind: store.kind, close: () => chain.then(() => store.close()), view: () => tree(menu) };
}

module.exports = { createMenu, renderMenuPage, categorySlugs, sniff, esc, MAX_IMAGE, MAX_THUMB };
