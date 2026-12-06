// หน้าคิดบิล /cal: การคำนวณ (ฟังก์ชันล้วน) ราคาจากเมนูในระบบ สิทธิ์ และการตั้งชนิดเบียร์/น้ำแข็ง
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { newDb } = require('pg-mem');
const Bill = require('../bill');
const { createApp } = require('../server');
const { createYouTube } = require('../youtube');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bill-'));
const memDb = () => { const db = newDb(); return { pool: () => new (db.adapters.createPg().Pool)(), query: (q, p) => new (db.adapters.createPg().Pool)().query(q, p) }; };
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) });
const quiet = async fn => { const o = [console.log, console.error]; console.log = console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = o; } };

async function start(t, { dir = tmp(), pool = null, login = true } = {}) {
  const server = await quiet(async () => {
    const s = createApp({ pin: '1234', envKey: '', dataFile: path.join(dir, 'data.json'), pgPool: pool, getTitle: async id => id, youtube: createYouTube({ fetch: fakeFetch }) });
    await s.ready;
    return s;
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.shutdown().catch(() => {}));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body !== undefined ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let data = text; try { data = JSON.parse(text); } catch {}
    return { status: r.status, headers: r.headers, data };
  };
  if (login) cookie = (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) })).headers.get('set-cookie').split(';')[0];
  // ราคาทั้งหมดมาจากเมนูในระบบ (ไม่ฝังในเทสต์)
  const state = async () => (await call('/api/cal/state')).data;
  const item = async name => (await state()).items.find(i => i.name_th === name);
  return { call, server, base, state, item, dir };
}
// คิดบิลด้วยฟังก์ชันล้วน จากเมนูปัจจุบันในระบบ
async function quote(s, lines, extra = {}) {
  const st = await s.state(), id = n => { const it = st.items.find(i => i.name_th === n); assert.ok(it, 'ไม่พบเมนู ' + n); return it.id; };
  return Bill.compute({ items: st.items, settings: st.settings, ...extra, lines: lines.map(([n, qty, opt]) => ({ itemId: id(n), qty, ...opt })) });
}

test('ข้อมูลตั้งต้น: ตั้งชนิดเบียร์/น้ำแข็งโดยไม่เปลี่ยนชื่อหรือราคา', async t => {
  const s = await start(t);
  const st = await s.state();
  const pick = n => { const i = st.items.find(x => x.name_th === n); return [i.kind, i.bottles]; };
  for (const n of ['สิงห์', 'ลีโอ', 'ช้าง']) assert.deepEqual(pick(n), ['beer', 1], n);
  for (const n of ['สิงห์ 4 ขวด', 'ลีโอ 4 ขวด', 'ช้าง 4 ขวด']) assert.deepEqual(pick(n), ['beer', 4], n);
  for (const n of ['น้ำแข็งถังเล็ก', 'น้ำแข็งถังใหญ่']) assert.deepEqual(pick(n), ['ice', 0], n);
  assert.equal(st.items.filter(i => i.kind !== 'normal').length, 8, 'รายการอื่นเป็นชนิดปกติ');
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'menu-seed.json'), 'utf8')).categories.flatMap(c => c.sections.flatMap(x => x.items));
  assert.deepEqual(st.items.map(i => [i.name_th, i.name_en, i.price]), seed.map(i => [i.name_th, i.name_en, i.price]));
  assert.deepEqual(st.settings, { iceDiscount: 30, bottlesPerIce: 4, glassIce: 5 });
});

test('1. สิงห์ 4 ขวดเดี่ยว + ถัง 30 = 380 (ส่วนลด 30)', async t => {
  const s = await start(t);
  const r = await quote(s, [['สิงห์', 4], ['น้ำแข็งถังเล็ก', 1]]);
  assert.deepEqual([r.subtotal, r.discount, r.total, r.freeBuckets], [410, 30, 380, 1]);
  assert.deepEqual(r.discounts.map(d => [d.name, d.count, d.amount]), [['น้ำแข็งถังเล็ก', 1, 30]]);
  assert.match(Bill.text(r), /ส่วนลดน้ำแข็งฟรี \(ทุก 4 ขวด\) น้ำแข็งถังเล็ก x1 -30/);
  assert.match(Bill.text(r), /ยอดที่ต้องจ่าย 380 บาท/);
});

test('2. แพ็กสิงห์ 4 ขวด 380 + ถัง 50 = 400 (ลูกค้าจ่ายส่วนต่าง 20)', async t => {
  const s = await start(t);
  const r = await quote(s, [['สิงห์ 4 ขวด', 1], ['น้ำแข็งถังใหญ่', 1]]);
  assert.deepEqual([r.subtotal, r.discount, r.total, r.countedBottles], [430, 30, 400, 4]);
});

test('3. เบียร์ 8 ขวด + ถัง 30 เพียง 1 ถัง → หักได้ 1 ถังเท่านั้น', async t => {
  const s = await start(t);
  const r = await quote(s, [['สิงห์', 8], ['น้ำแข็งถังเล็ก', 1]]);
  assert.deepEqual([r.countedBottles, r.iceBuckets, r.freeBuckets, r.discount, r.total], [8, 1, 1, 30, 760]);
  // มี 2 ถัง: หักได้ 2
  assert.equal((await quote(s, [['สิงห์', 8], ['น้ำแข็งถังเล็ก', 2]])).discount, 60);
  // นับรวมทุกยี่ห้อ และแพ็กกับเดี่ยวได้สิทธิ์เหมือนกัน
  assert.equal((await quote(s, [['ลีโอ', 2], ['ช้าง', 2], ['น้ำแข็งถังเล็ก', 1]])).discount, 30);
  assert.equal((await quote(s, [['ช้าง 4 ขวด', 1], ['สิงห์', 4], ['น้ำแข็งถังเล็ก', 3]])).freeBuckets, 2);
});

test('4. เบียร์ 3 ขวด + ถัง → ไม่มีส่วนลด', async t => {
  const s = await start(t);
  const r = await quote(s, [['สิงห์', 3], ['น้ำแข็งถังเล็ก', 1]]);
  assert.deepEqual([r.discount, r.discounts, r.total], [0, [], 315]);
  assert.ok(!Bill.text(r).includes('ส่วนลดน้ำแข็ง'));
});

test('ส่วนลดหักจากถังราคาสูงสุดก่อน และไม่เกินราคาถัง', async t => {
  const s = await start(t);
  const r = await quote(s, [['สิงห์', 4], ['น้ำแข็งถังเล็ก', 1], ['น้ำแข็งถังใหญ่', 1]]);
  assert.deepEqual(r.discounts.map(d => [d.name, d.amount]), [['น้ำแข็งถังใหญ่', 30]]);
  assert.equal(r.total, 380 + 30 + 50 - 30);
  // ส่วนลดตั้งไว้ 60 แต่ถังราคา 50 → ลดได้ 50 (ไม่ติดลบ)
  await s.call('/api/cal/settings', { iceDiscount: 60 });
  const r2 = await quote(s, [['สิงห์', 4], ['น้ำแข็งถังใหญ่', 1]]);
  assert.deepEqual([r2.discount, r2.total], [50, 380]);
});

test('5. สิงห์ 4 ขวดน้ำแข็งแก้ว = 400 และไม่มีบรรทัดน้ำแข็ง', async t => {
  const s = await start(t);
  const r = await quote(s, [['สิงห์', 4, { glassIce: true }]]);
  assert.deepEqual([r.lines[0].unit, r.total, r.iceBuckets, r.discounts.length, r.countedBottles], [100, 400, 0, 0, 0]);
  assert.match(Bill.text(r), /สิงห์ \(น้ำแข็งแก้ว\) x4 @100 = 400/);
  // ขวดน้ำแข็งแก้วไม่นับสิทธิ์ถังฟรี
  assert.equal((await quote(s, [['สิงห์', 4, { glassIce: true }], ['น้ำแข็งถังเล็ก', 1]])).discount, 0);
  // แพ็ก 4 ขวดน้ำแข็งแก้ว: +5 ต่อขวด = +20
  assert.equal((await quote(s, [['สิงห์ 4 ขวด', 1, { glassIce: true }]])).total, 400);
  // เลือกน้ำแข็งแก้วกับรายการที่ไม่ใช่เบียร์: ไม่มีผล
  assert.equal((await quote(s, [['โค้ก', 1, { glassIce: true }]])).total, 30);
});

test('6. ลีโอ 4 ขวดน้ำแข็งแก้ว = 380 (ค่าน้ำแข็งแก้วตั้งค่าได้)', async t => {
  const s = await start(t);
  assert.equal((await quote(s, [['ลีโอ', 4, { glassIce: true }]])).total, 380);
  await s.call('/api/cal/settings', { glassIce: 10 });
  assert.equal((await quote(s, [['ลีโอ', 4, { glassIce: true }]])).total, 400);
});

test('7. แก้ราคาในเมนูแล้วยอดเปลี่ยนตาม (ทั้งหน้า /cal และ API คิดบิล)', async t => {
  const s = await start(t);
  const singha = await s.item('สิงห์');
  const lines = [{ itemId: singha.id, qty: 4 }];
  assert.equal((await s.call('/api/cal/quote', { lines })).data.total, 380);
  await s.call('/api/menu/admin/save', { items: [{ id: singha.id, price: 100 }] });
  assert.equal((await s.item('สิงห์')).price, 100);
  assert.equal((await s.call('/api/cal/quote', { lines })).data.total, 400);
  assert.equal((await quote(s, [['สิงห์', 4]])).total, 400);
});

test('8. รายการราคา null เพิ่มได้เมื่อกรอกราคาเองเท่านั้น', async t => {
  const s = await start(t);
  assert.equal((await s.item('สปาเกตตีคาโบนาร่า')).price, null);
  const no = await quote(s, [['สปาเกตตีคาโบนาร่า', 1], ['โค้ก', 1]]);
  assert.deepEqual([no.lines[0].ok, no.lines[0].problem, no.total, no.incomplete], [false, 'price', 30, true]);
  for (const bad of [-5, '120', 1.5, null]) assert.equal((await quote(s, [['สปาเกตตีคาโบนาร่า', 1, { customPrice: bad }]])).lines[0].ok, false, String(bad));
  const yes = await quote(s, [['สปาเกตตีคาโบนาร่า', 2, { customPrice: 120 }], ['โค้ก', 1]]);
  assert.deepEqual([yes.lines[0].ok, yes.lines[0].customPrice, yes.total, yes.incomplete], [true, true, 270, false]);
  assert.match(Bill.text(yes), /สปาเกตตีคาโบนาร่า x2 @120 = 240 \*ราคากรอกเอง/);
  // เมนูที่มีราคาแล้ว: ไม่ใช้ราคาที่กรอกเอง (ใช้ราคาจากเมนูเสมอ)
  assert.equal((await quote(s, [['โค้ก', 1, { customPrice: 1 }]])).total, 30);
  // เมนูถูกลบ: ไม่คิดเงิน และแจ้งว่ายังไม่ครบ
  const r = Bill.compute({ items: [], lines: [{ itemId: 999, qty: 1 }] });
  assert.deepEqual([r.lines[0].problem, r.total, r.incomplete], ['missing', 0, true]);
});

test('9. ค่าเปิดขวดบวกเข้ายอดรวม พร้อมหมายเหตุ', async t => {
  const s = await start(t);
  const r = await quote(s, [['สิงห์', 4], ['น้ำแข็งถังเล็ก', 1]], { openFee: 100, openNote: 'ไวน์ 1 ขวด' });
  assert.deepEqual([r.subtotal, r.discount, r.openFee, r.total], [410, 30, 100, 480]);
  assert.match(Bill.text(r), /ค่าเปิดขวด \(ไวน์ 1 ขวด\) 100/);
  assert.equal((await quote(s, [['โค้ก', 1]], { openFee: -50 })).total, 30, 'ติดลบไม่นับ');
  const singha = await s.item('สิงห์');
  assert.equal((await s.call('/api/cal/quote', { lines: [{ itemId: singha.id, qty: 1 }], openFee: 50 })).data.total, 145);
  assert.equal((await s.call('/api/cal/quote', { lines: [], openFee: -1 })).status, 400);
});

test('10. /cal ไม่ล็อกอินเข้าไม่ได้ ไม่มีลิงก์จากหน้าอื่น และไม่ให้เครื่องมือค้นหาเก็บ', async t => {
  const s = await start(t, { login: false });
  const page = await fetch(s.base + '/cal');
  const html = await page.text();
  assert.equal(page.status, 401);
  assert.match(page.headers.get('x-robots-tag'), /noindex/);
  assert.match(html, /<meta name="robots" content="noindex/);
  assert.match(html, /ใส่ PIN แอดมิน/);
  // หน้าล็อกอินไม่มีเมนู ราคา หรือโค้ดคิดบิล
  assert.ok(!/compute|bottlesPerIce|api\/cal|สิงห์|ยอดที่ต้องจ่าย/.test(html));
  for (const [url, body] of [['/api/cal/state'], ['/api/cal/quote', { lines: [] }], ['/api/cal/settings', { iceDiscount: 0 }]]) {
    const r = await s.call(url, body);
    assert.equal(r.status, 401, url);
    assert.match(r.headers.get('x-robots-tag'), /noindex/);
  }
  assert.equal((await s.call('/cal/')).status, 401);
  // ไม่มีลิงก์หรือคำว่า /cal ในหน้าและไฟล์อื่นที่เว็บส่งออก และไม่มี robots.txt บอกเส้นทาง
  for (const url of ['/', '/admin', '/menu', '/menu/admin', '/app.css', '/search.js', '/menu-theme.css', '/menu-admin.css', '/menu-admin.js', '/api/menu']) {
    const r = await fetch(s.base + url);
    assert.ok(!/\/cal\b/.test(await r.text()), url);
  }
  const robots = await fetch(s.base + '/robots.txt');
  assert.ok(robots.status === 404 || !/cal/.test(await robots.text()));
  // ล็อกอินแล้วใช้ได้ (ยังมี noindex)
  const cookie = (await fetch(s.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) })).headers.get('set-cookie').split(';')[0];
  const ok = await fetch(s.base + '/cal', { headers: { cookie } });
  const app = await ok.text();
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('x-robots-tag'), /noindex/);
  assert.match(app, /<meta name="robots" content="noindex/);
  assert.match(app, /ยอดที่ต้องจ่าย/);
  // ราคามาจาก API ไม่ฝังในหน้า
  assert.ok(!/สิงห์|380|"price"/.test(app));
});

test('ตั้งค่าคิดบิล: ตรวจค่า และเก็บไว้ไม่หายหลังรีสตาร์ต', async t => {
  const dir = tmp();
  const s = await start(t, { dir });
  for (const bad of [{ iceDiscount: -1 }, { bottlesPerIce: 0 }, { glassIce: 1.5 }, { iceDiscount: '30' }])
    assert.equal((await s.call('/api/cal/settings', bad)).status, 400, JSON.stringify(bad));
  assert.deepEqual((await s.call('/api/cal/settings', { iceDiscount: 40, bottlesPerIce: 6 })).data.settings, { iceDiscount: 40, bottlesPerIce: 6, glassIce: 5 });
  assert.equal((await quote(s, [['สิงห์', 4], ['น้ำแข็งถังเล็ก', 1]])).discount, 0, '6 ขวดต่อถัง: 4 ขวดยังไม่ได้');
  assert.equal((await quote(s, [['สิงห์', 6], ['น้ำแข็งถังใหญ่', 1]])).discount, 40);
  await s.server.shutdown();
  const s2 = await start(t, { dir });
  assert.deepEqual((await s2.state()).settings, { iceDiscount: 40, bottlesPerIce: 6, glassIce: 5 });
});

test('แอดมินเมนู: แก้ชนิดและจำนวนขวดได้ และตรวจค่า', async t => {
  const s = await start(t);
  const coke = await s.item('โค้ก'), singha = await s.item('สิงห์');
  for (const p of [{ kind: 'wine' }, { kind: 'beer', bottles: 0 }, { bottles: 1.5 }, { bottles: 99 }])
    assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: singha.id, ...p }] })).status, 400, JSON.stringify(p));
  // เปลี่ยนเป็นเบียร์โดยไม่ใส่จำนวนขวด = 1 / เปลี่ยนกลับเป็นปกติ = 0 ขวด
  await s.call('/api/menu/admin/save', { items: [{ id: coke.id, kind: 'beer' }] });
  assert.deepEqual([(await s.item('โค้ก')).kind, (await s.item('โค้ก')).bottles], ['beer', 1]);
  await s.call('/api/menu/admin/save', { items: [{ id: coke.id, kind: 'normal' }] });
  assert.deepEqual([(await s.item('โค้ก')).kind, (await s.item('โค้ก')).bottles], ['normal', 0]);
  // น้ำแข็งขนาดใหม่ที่แอดมินเพิ่มเอง ใช้ได้ทันที
  const sec = (await s.call('/api/menu/admin/state')).data.categories.at(-1).sections.at(-1).id;
  await s.call('/api/menu/admin/item/create', { section_id: sec, name_th: 'น้ำแข็งถังกลาง', price: 40, kind: 'ice' });
  const r = await quote(s, [['สิงห์', 4], ['น้ำแข็งถังกลาง', 1]]);
  assert.deepEqual([r.discount, r.total], [30, 390]);
  // แพ็ก 6 ขวดที่เพิ่มเอง
  await s.call('/api/menu/admin/item/create', { section_id: sec, name_th: 'แพ็ก 6', price: 500, kind: 'beer', bottles: 6 });
  assert.equal((await quote(s, [['แพ็ก 6', 1], ['น้ำแข็งถังเล็ก', 1]])).countedBottles, 6);
});

test('เมนูเดิมบน Postgres (ก่อนมีคอลัมน์ kind/bottles): เพิ่มคอลัมน์และตั้งชนิดให้ครั้งเดียว ไม่เปลี่ยนชื่อ/ราคา', async t => {
  const db = memDb();
  // ตารางแบบเวอร์ชันก่อน (เหมือนบน Neon ที่ deploy ไปแล้ว)
  await db.query(`create table september_settings (name text primary key, value jsonb not null, updated_at timestamptz not null default now())`);
  await db.query(`create table september_menu_categories (id integer primary key, name text not null, sort integer not null default 0)`);
  await db.query(`create table september_menu_sections (id integer primary key, category_id integer not null references september_menu_categories(id) on delete cascade, title_en text not null default '', title_th text not null default '', sort integer not null default 0)`);
  await db.query(`create table september_menu_items (id integer primary key, section_id integer not null references september_menu_sections(id) on delete cascade, no text not null default '', name_th text not null default '', name_en text not null default '', description_th text not null default '', price integer, recommended boolean not null default false, sold_out boolean not null default false, sort integer not null default 0, image_id text)`);
  await db.query(`insert into september_settings (name, value) values ('menu_meta', '{"nextId":10,"songButton":true}')`);
  await db.query(`insert into september_menu_categories values (1, 'เครื่องดื่ม', 0)`);
  await db.query(`insert into september_menu_sections values (2, 1, 'AMBER', 'ขวด', 0)`);
  await db.query(`insert into september_menu_items (id, section_id, name_th, name_en, price, sort) values (3, 2, 'สิงห์', 'Singha', 99, 0), (4, 2, 'น้ำแข็งถังใหญ่', '', 55, 1), (5, 2, 'สเต็กไก่', '', 89, 2)`);

  const s1 = await start(t, { pool: db.pool() });
  const st = await s1.state();
  assert.deepEqual(st.items.map(i => [i.name_th, i.price, i.kind, i.bottles]), [['สิงห์', 99, 'beer', 1], ['น้ำแข็งถังใหญ่', 55, 'ice', 0], ['สเต็กไก่', 89, 'normal', 0]]);
  assert.equal(st.items.length, 3, 'ไม่โหลดข้อมูลตั้งต้นทับเมนูเดิม');
  assert.equal((await s1.call('/api/menu')).data.songButton, true);
  // แอดมินเปลี่ยนสิงห์เป็นชนิดปกติ: รีสตาร์ตแล้วไม่ถูกตั้งกลับ
  await s1.call('/api/menu/admin/save', { items: [{ id: 3, kind: 'normal' }] });
  await s1.server.shutdown();
  const rows = (await db.query('select id, kind, bottles from september_menu_items order by id')).rows;
  assert.deepEqual(rows.map(r => [r.id, r.kind, Number(r.bottles)]), [[3, 'normal', 0], [4, 'ice', 0], [5, 'normal', 0]]);
  const s2 = await start(t, { pool: db.pool() });
  assert.equal((await s2.item('สิงห์')).kind, 'normal');
});

test('เมนูเดิมแบบไฟล์ (menu.json ไม่มี kind): ตั้งชนิดให้ครั้งเดียว', async t => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'menu.json'), JSON.stringify({
    meta: { nextId: 10, songButton: false }, categories: [{ id: 1, name: 'เครื่องดื่ม', sort: 0 }],
    sections: [{ id: 2, category_id: 1, title_en: 'BONUS', title_th: '', sort: 0 }],
    items: [{ id: 3, section_id: 2, no: '', name_th: 'ลีโอ 4 ขวด', name_en: 'The Best Seller', description_th: '', price: 360, recommended: false, sold_out: false, sort: 0, image_id: null }],
  }));
  const s = await start(t, { dir });
  const leo = await s.item('ลีโอ 4 ขวด');
  assert.deepEqual([leo.kind, leo.bottles, leo.price, leo.name_en], ['beer', 4, 360, 'The Best Seller']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'menu.json'), 'utf8')).meta.kinds, 1);
});
