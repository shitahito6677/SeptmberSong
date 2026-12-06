// เมนูอาหาร: ข้อมูลตั้งต้น การแก้ไข สิทธิ์ รูป และการเก็บข้อมูล (ไฟล์ และ Postgres จำลองด้วย pg-mem)
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { newDb } = require('pg-mem');
const { createApp } = require('../server');
const { createYouTube } = require('../youtube');

const SEED = path.join(__dirname, '..', 'menu-seed.json');
const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
const seedItems = seed.categories.flatMap(c => c.sections.flatMap(s => s.items));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'menu-'));
const memDb = () => { const db = newDb(); return { pool: () => new (db.adapters.createPg().Pool)(), query: (q, p) => new (db.adapters.createPg().Pool)().query(q, p) }; };
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) });
const quiet = async fn => { const o = [console.log, console.error]; console.log = console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = o; } };

// รูปตัวอย่าง: หัวไฟล์จริงของแต่ละชนิด + ข้อมูลสุ่ม (เซิร์ฟเวอร์ตรวจจากหัวไฟล์ ไม่ถอดรหัสรูป)
const jpeg = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n - 4, 7)]);
const png = n => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n - 8, 3)]);
const webp = n => { const b = Buffer.alloc(n, 1); b.write('RIFF', 0, 'latin1'); b.write('WEBP', 8, 'latin1'); return b; };
const gif = n => Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(n - 6, 2)]);

async function start(t, { dir, pool = null, seedFile = SEED, login = true, env = {} }) {
  const server = await quiet(async () => {
    const s = createApp({ pin: '1234', envKey: '', dataFile: path.join(dir, 'data.json'), pgPool: pool, menuSeedFile: seedFile,
      getTitle: async id => id, youtube: createYouTube({ fetch: fakeFetch }), ...env });
    await s.ready;
    return s;
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.shutdown().catch(() => {}));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body, headers = {}) => {
    const r = await fetch(base + url, { method: body !== undefined ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, data: type.includes('json') ? await r.json() : type.startsWith('text/') ? await r.text() : Buffer.from(await r.arrayBuffer()) };
  };
  if (login) {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) });
    cookie = r.headers.get('set-cookie').split(';')[0];
  }
  const menu = async () => (await call('/api/menu')).data;
  const items = async () => (await menu()).categories.flatMap(c => c.sections.flatMap(s => s.items));
  const item = async name => (await items()).find(i => i.name_th === name || i.name_en === name);
  return { call, server, base, menu, items, item, logout: () => { cookie = ''; } };
}
const snapshot = async s => ({ menu: await s.menu(), page: (await s.call('/menu')).data });

test('โหลดข้อมูลตั้งต้นครบตามไฟล์ ครั้งเดียว (ไฟล์)', async t => {
  const dir = tmp();
  const s1 = await start(t, { dir });
  const m = await s1.menu();
  assert.deepEqual(m.categories.map(c => c.name), ['สเต็ก', 'ทานเล่น', 'กับข้าว', 'จานเดียว', 'เครื่องดื่ม']);
  const got = await s1.items();
  assert.equal(got.length, seedItems.length);
  // ข้อความและราคาตรงตามไฟล์ทุกตัวอักษร ไม่เดาราคา
  assert.deepEqual(got.map(i => [i.no, i.name_th, i.name_en, i.description_th, i.price, i.recommended]),
    seedItems.map(i => [i.no, i.name_th, i.name_en, i.description_th, i.price, i.recommended]));
  assert.equal(m.songButton, false, 'ปุ่มขอเพลงปิดเป็นค่าเริ่มต้น');
  await s1.server.shutdown();
  // รีสตาร์ต: ไม่ซ้ำ
  const s2 = await start(t, { dir });
  assert.equal((await s2.items()).length, seedItems.length);
});

test('ไม่โหลดข้อมูลตั้งต้นซ้ำหรือทับที่แอดมินแก้ (แม้ลบทุกหมวด หรือไฟล์ตั้งต้นเปลี่ยน)', async t => {
  const dir = tmp(), seedCopy = path.join(dir, 'seed.json');
  fs.copyFileSync(SEED, seedCopy);
  const s1 = await start(t, { dir, seedFile: seedCopy });
  const carb = await s1.item('สปาเกตตีคาโบนาร่า');
  assert.equal(carb.price, null);
  assert.equal((await s1.call('/api/menu/admin/save', { items: [{ id: carb.id, price: 129, name_th: 'คาโบนาร่า (แก้แล้ว)' }] })).status, 200);
  const cat = (await s1.menu()).categories.find(c => c.name === 'เครื่องดื่ม');
  assert.equal((await s1.call('/api/menu/admin/category/delete', { id: cat.id })).data.removedItems, 28);
  await s1.server.shutdown();
  fs.writeFileSync(seedCopy, JSON.stringify({ categories: [{ name: 'ใหม่', sections: [] }] }));

  const s2 = await start(t, { dir, seedFile: seedCopy });
  const m = await s2.menu();
  assert.deepEqual(m.categories.map(c => c.name), ['สเต็ก', 'ทานเล่น', 'กับข้าว', 'จานเดียว']);
  assert.equal((await s2.item('คาโบนาร่า (แก้แล้ว)')).price, 129);
  // ลบทุกหมวด แล้วรีสตาร์ต: ยังว่าง ไม่โหลดตั้งต้นกลับมา
  for (const c of m.categories) await s2.call('/api/menu/admin/category/delete', { id: c.id });
  await s2.server.shutdown();
  fs.copyFileSync(SEED, seedCopy);
  const s3 = await start(t, { dir, seedFile: seedCopy });
  assert.deepEqual((await s3.menu()).categories, []);
  assert.match((await s3.call('/menu')).data, /ยังไม่มีเมนู/);
});

test('ไม่มีไฟล์ตั้งต้น: เริ่มด้วยเมนูว่าง และไม่บันทึกทับ (มีไฟล์ทีหลังจึงโหลดได้)', async t => {
  const dir = tmp(), seedCopy = path.join(dir, 'seed.json');
  const s1 = await start(t, { dir, seedFile: seedCopy });
  assert.deepEqual((await s1.menu()).categories, []);
  await s1.server.shutdown();
  assert.ok(!fs.existsSync(path.join(dir, 'menu.json')));
  fs.copyFileSync(SEED, seedCopy);
  const s2 = await start(t, { dir, seedFile: seedCopy });
  assert.equal((await s2.items()).length, seedItems.length);
});

test('ราคา null ไม่ถูกแสดง (ไม่ขึ้น 0 ไม่มีเส้นจุด) และชื่อไทยว่างใช้ชื่ออังกฤษ', async t => {
  const s = await start(t, { dir: tmp() });
  const page = (await s.call('/menu')).data;
  const row = name => page.match(new RegExp(`<li[^>]*>(?:(?!</li>).)*?${name}(?:(?!</li>).)*</li>`))?.[0];
  for (const name of ['สปาเกตตีคาโบนาร่า', 'สปาเกตตีขี้เมาเนื้อ']) {
    const r = row(name);
    assert.ok(r, name);
    assert.ok(!r.includes('class="pr"') && !r.includes('class="ld"'), 'ไม่มีราคาและเส้นจุด: ' + r);
    assert.ok(!/>\s*0\s*</.test(r) && !r.includes('บาท'));
  }
  assert.match(row('สเต็กเนื้อพิคานย่า'), /class="pr"><span class="vh">ราคา <\/span>249</);
  assert.match(row('สเต็กเนื้อพิคานย่า'), /class="stamp"/, 'เมนูแนะนำมีตรา');
  // name_th ว่าง: แสดง name_en
  const s2 = await s.call('/api/menu/admin/item/create', { section_id: (await s.menu()).categories[0].sections[0].id, name_th: '', name_en: 'Only English', price: null });
  assert.equal(s2.status, 200);
  assert.match((await s.call('/menu')).data, /<span class="nm">Only English<\/span><\/div><\/div><\/li>/);
  assert.equal((await s.item('Only English')).price, null);
});

test('ต้องเข้าสู่ระบบแอดมินจึงแก้ได้ ส่วนอ่านเมนูไม่ต้อง', async t => {
  const dir = tmp();
  const s = await start(t, { dir, login: false });
  assert.equal((await s.call('/menu')).status, 200);
  assert.equal((await s.call('/api/menu')).status, 200);
  assert.equal((await s.call('/menu/admin')).status, 200, 'หน้าแอดมินเปิดได้ (ขึ้นช่องใส่ PIN)');
  assert.equal((await s.call('/api/menu/admin/state')).status, 401);
  const before = fs.readFileSync(path.join(dir, 'menu.json'), 'utf8');
  for (const name of ['save', 'item/create', 'item/delete', 'item/move', 'category/create', 'category/delete', 'category/move',
    'section/create', 'section/delete', 'section/move', 'settings', 'image', 'image/delete', 'ไม่มีจริง']) {
    const r = await s.call('/api/menu/admin/' + name, { id: 1, name: 'x', songButton: true, image: jpeg(100).toString('base64') });
    assert.equal(r.status, 401, name);
  }
  // cookie ปลอม
  assert.equal((await s.call('/api/menu/admin/settings', { songButton: true }, { cookie: 'sid=' + 'a'.repeat(48) })).status, 401);
  assert.equal(fs.readFileSync(path.join(dir, 'menu.json'), 'utf8'), before, 'ไม่มีอะไรถูกแก้');
  // ส่งแบบฟอร์ม (ไม่ใช่ JSON) จากเว็บอื่นไม่ได้
  const r = await fetch(s.base + '/api/menu/admin/settings', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'songButton=true' });
  assert.equal(r.status, 404);
  // ใส่ PIN ผิดหลายครั้ง: ล็อกเหมือนระบบเดิม
  for (let i = 0; i < 5; i++) await s.call('/api/login', { pin: '0000' });
  assert.equal((await s.call('/api/login', { pin: '1234' })).status, 429);
});

test('ตรวจข้อมูลฝั่งเซิร์ฟเวอร์: ราคา ชนิด ความยาว', async t => {
  const s = await start(t, { dir: tmp() });
  const it = await s.item('สเต็กไก่'), sec = (await s.menu()).categories[0].sections[0].id;
  for (const p of [-1, 1.5, '90', 'abc', true, 1e9, {}, []])
    assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: it.id, price: p }] })).status, 400, 'ราคา ' + JSON.stringify(p));
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: it.id, name_th: 123 }] })).status, 400);
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: it.id, name_th: 'ก'.repeat(121) }] })).status, 400);
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: it.id, name_th: '', name_en: '' }] })).status, 400, 'ต้องมีชื่อ');
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: it.id, recommended: 'yes' }] })).status, 400);
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: 99999, price: 1 }] })).status, 404);
  assert.equal((await s.call('/api/menu/admin/save', { items: 'x' })).status, 400);
  assert.equal((await s.call('/api/menu/admin/item/create', { section_id: sec, name_th: 'x', description_th: 'ก'.repeat(501) })).status, 400);
  assert.equal((await s.call('/api/menu/admin/category/create', { name: '' })).status, 400);
  assert.equal((await s.call('/api/menu/admin/settings', { songButton: 'true' })).status, 400);
  // คำสั่งที่ผิดในชุดเดียวกัน: ไม่เปลี่ยนอะไรเลย
  const other = await s.item('สเต็กหมู');
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: other.id, price: 1 }, { id: it.id, price: -5 }] })).status, 400);
  assert.equal((await s.item('สเต็กหมู')).price, 99);
  // ราคา 0 และว่าง (null) ใช้ได้
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: it.id, price: 0 }, { id: other.id, price: null }] })).status, 200);
  assert.deepEqual([(await s.item('สเต็กไก่')).price, (await s.item('สเต็กหมู')).price], [0, null]);
});

test('กัน XSS: ข้อความจากแอดมินถูก escape ในหน้าลูกค้า', async t => {
  const s = await start(t, { dir: tmp() });
  const sec = (await s.menu()).categories[0].sections[0];
  const evil = '<img src=x onerror=alert(1)>"\'&';
  await s.call('/api/menu/admin/item/create', { section_id: sec.id, no: '<b>', name_th: evil, name_en: evil, description_th: evil, price: 1 });
  await s.call('/api/menu/admin/save', { categories: [{ id: (await s.menu()).categories[0].id, name: '<script>x</script>' }], sections: [{ id: sec.id, title_en: '"><svg onload=1>' }] });
  const page = (await s.call('/menu')).data;
  assert.ok(!page.includes('<img src=x') && !page.includes('<script>x') && !page.includes('<svg onload') && !page.includes('<b>'));
  assert.ok(page.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;'));
  assert.ok(page.includes('&lt;script&gt;x&lt;/script&gt;'));
  // หน้าแอดมินใส่ข้อความผ่าน textContent เท่านั้น
  const adminJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'menu-admin.js'), 'utf8');
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(adminJs));
});

test('แก้ไข เรียงลำดับ ย้ายหัวข้อ หมด และปุ่มขอเพลง', async t => {
  const s = await start(t, { dir: tmp() });
  let m = await s.menu();
  const sec = m.categories[0].sections[0], names = () => s.menu().then(m => m.categories[0].sections[0].items.map(i => i.name_th));
  await s.call('/api/menu/admin/item/move', { id: sec.items[1].id, dir: 'up' });
  assert.deepEqual((await names()).slice(0, 3), ['สเต็กหมู', 'สเต็กไก่', 'สเต็กเนื้อพิคานย่า']);
  await s.call('/api/menu/admin/item/move', { id: sec.items[1].id, dir: 'up' }); // อยู่บนสุดแล้ว
  assert.equal((await names())[0], 'สเต็กหมู');
  await s.call('/api/menu/admin/category/move', { id: m.categories[4].id, dir: 'up' });
  assert.deepEqual((await s.menu()).categories.map(c => c.name).slice(3), ['เครื่องดื่ม', 'จานเดียว']);
  // ย้ายเมนูไปหัวข้ออื่น: ต่อท้าย
  const target = m.categories[1].sections[1];
  await s.call('/api/menu/admin/save', { items: [{ id: sec.items[0].id, section_id: target.id, sold_out: true }] });
  m = await s.menu();
  const moved = m.categories[1].sections[1].items.at(-1);
  assert.deepEqual([moved.name_th, moved.sold_out], ['สเต็กไก่', true]);
  assert.match((await s.call('/menu')).data, /<li class="it out"[^>]*>(?:(?!<\/li>).)*สเต็กไก่(?:(?!<\/li>).)*<span class="sold">หมด<\/span><\/li>/);
  // หัวข้อใหม่ / ลบหัวข้อพร้อมจำนวนรายการ
  const ns = (await s.call('/api/menu/admin/section/create', { category_id: m.categories[0].id, title_en: 'NEW', title_th: '' })).data.id;
  await s.call('/api/menu/admin/item/create', { section_id: ns, name_th: 'ก', price: 10 });
  assert.equal((await s.call('/api/menu/admin/section/delete', { id: ns })).data.removedItems, 1);
  // ปุ่มขอเพลง
  assert.ok(!(await s.call('/menu')).data.includes('class="song"'));
  await s.call('/api/menu/admin/settings', { songButton: true });
  assert.match((await s.call('/menu')).data, /<a class="song" href="\/">ขอเพลง<\/a>/);
  assert.equal((await s.menu()).songButton, true);
});

test('รูป: ปฏิเสธรูปเกินขนาดและชนิดผิด รับ JPEG/PNG/WebP และแคชด้วย ETag', async t => {
  const s = await start(t, { dir: tmp() });
  const it = await s.item('สเต็กไก่');
  const up = (image, thumb) => s.call('/api/menu/admin/image', { id: it.id, image: image.toString('base64'), ...(thumb && { thumb: thumb.toString('base64') }) });
  assert.equal((await up(jpeg(400 * 1024 + 1))).status, 413, 'เกิน 400 KB');
  assert.equal((await up(jpeg(1024), jpeg(81 * 1024))).status, 413, 'รูปย่อเกินขนาด');
  assert.equal((await up(gif(2000))).status, 415, 'GIF');
  // ชื่อไฟล์/ชนิดที่อ้างมาไม่มีผล ดูจากข้อมูลจริง
  assert.equal((await s.call('/api/menu/admin/image', { id: it.id, image: 'data:image/jpeg;base64,' + Buffer.from('<svg onload=alert(1)>').toString('base64') })).status, 415);
  assert.equal((await s.call('/api/menu/admin/image', { id: it.id, image: 'not base64 !!' })).status, 400);
  // ใหญ่มาก: ตอบ 413 ไม่ล่ม
  assert.equal((await s.call('/api/menu/admin/image', { id: it.id, image: 'A'.repeat(900_000) })).status, 413);
  assert.equal((await s.item('สเต็กไก่')).image, null);

  for (const [make, type] of [[png, 'image/png'], [webp, 'image/webp'], [jpeg, 'image/jpeg']]) {
    const full = make(300 * 1024), thumb = jpeg(5000);
    const r = await up(full, thumb);
    assert.equal(r.status, 200, type);
    const img = await s.call(`/menu/img/${r.data.image}`);
    assert.equal(img.headers.get('content-type'), type);
    assert.ok(img.data.equals(full));
    assert.match(img.headers.get('cache-control'), /max-age=\d+/);
    const etag = img.headers.get('etag');
    assert.ok(etag);
    assert.equal((await s.call(`/menu/img/${r.data.image}`, undefined, { 'If-None-Match': etag })).status, 304);
    assert.ok((await s.call(`/menu/img/${r.data.image}/thumb`)).data.equals(thumb));
  }
  const last = (await s.item('สเต็กไก่')).image;
  assert.match((await s.call('/menu')).data, new RegExp(`<img src="/menu/img/${last}/thumb" width="72" height="72" loading="lazy"`));
  // รูปที่ไม่มีเมนูไหนใช้แล้ว (ถูกแทนที่) เปิดไม่ได้ / id แปลก ๆ = 404
  assert.equal((await s.call('/menu/img/' + 'f'.repeat(24))).status, 404);
  assert.equal((await s.call('/menu/img/..%2Fdata.json')).status, 404);
  // ลบรูป: รายการที่ไม่มีรูปไม่มีช่องรูป
  await s.call('/api/menu/admin/image/delete', { id: it.id });
  assert.equal((await s.call(`/menu/img/${last}`)).status, 404);
  assert.ok(!/<li[^>]*>(?:(?!<\/li>).)*สเต็กไก่(?:(?!<\/li>).)*class="ph"/.test((await s.call('/menu')).data));
});

test('รีสตาร์ตแล้วเมนูและรูปไม่หาย: ไฟล์', async t => {
  const dir = tmp();
  const s1 = await start(t, { dir });
  const it = await s1.item('พอร์คชอป'), full = jpeg(200 * 1024), thumb = jpeg(3000);
  const img = (await s1.call('/api/menu/admin/image', { id: it.id, image: full.toString('base64'), thumb: thumb.toString('base64') })).data.image;
  await s1.call('/api/menu/admin/save', { items: [{ id: it.id, price: 169, sold_out: true }] });
  await s1.call('/api/menu/admin/settings', { songButton: true });
  const before = await snapshot(s1);
  await s1.server.shutdown();
  assert.ok(fs.existsSync(path.join(dir, 'menu.json')) && fs.existsSync(path.join(dir, 'menu-images', img)));

  const s2 = await start(t, { dir });
  assert.deepEqual((await snapshot(s2)).menu, before.menu);
  assert.ok((await s2.call('/menu/img/' + img)).data.equals(full));
  assert.ok((await s2.call(`/menu/img/${img}/thumb`)).data.equals(thumb));
});

test('รีสตาร์ตแล้วเมนูและรูปไม่หาย: Postgres (จำลอง) ใช้ตารางแยก ไม่เขียนไฟล์', async t => {
  const db = memDb(), dir = tmp();
  const s1 = await start(t, { dir, pool: db.pool() });
  assert.equal(s1.server.menu.kind, 'postgres');
  const it = await s1.item('พอร์คชอป'), full = jpeg(399 * 1024), thumb = png(4000);
  const img = (await s1.call('/api/menu/admin/image', { id: it.id, image: full.toString('base64'), thumb: thumb.toString('base64') })).data.image;
  await s1.call('/api/menu/admin/save', { items: [{ id: it.id, price: 169 }] });
  const cat = (await s1.call('/api/menu/admin/category/create', { name: 'ของหวาน' })).data.id;
  const sec = (await s1.call('/api/menu/admin/section/create', { category_id: cat, title_th: 'หวาน' })).data.id;
  await s1.call('/api/menu/admin/item/create', { section_id: sec, name_th: 'ขนมปังปิ้ง', price: null });
  const before = await snapshot(s1);
  await s1.server.shutdown();
  assert.ok(!fs.existsSync(path.join(dir, 'menu.json')) && !fs.existsSync(path.join(dir, 'menu-images')), 'ไม่เขียนลงไฟล์');
  const count = async table => Number((await db.query(`select count(*) as n from ${table}`)).rows[0].n);
  assert.deepEqual([await count('september_menu_categories'), await count('september_menu_items'), await count('september_menu_images')], [6, seedItems.length + 1, 1]);

  const s2 = await start(t, { dir, pool: db.pool() });
  assert.deepEqual((await snapshot(s2)).menu, before.menu);
  assert.equal((await s2.item('ขนมปังปิ้ง')).price, null);
  assert.ok((await s2.call('/menu/img/' + img)).data.equals(full));
  assert.ok((await s2.call(`/menu/img/${img}/thumb`)).data.equals(thumb));
  // เปลี่ยนรูป: รูปเก่าถูกลบจากฐานข้อมูล
  const img2 = (await s2.call('/api/menu/admin/image', { id: it.id, image: jpeg(1000).toString('base64') })).data.image;
  assert.notEqual(img2, img);
  assert.equal(await count('september_menu_images'), 1);
  // ลบหมวดที่มีเมนู: หัวข้อและเมนูในฐานข้อมูลหายตาม
  await s2.call('/api/menu/admin/category/delete', { id: cat });
  assert.deepEqual([await count('september_menu_sections'), await count('september_menu_items')], [before.menu.categories.reduce((n, c) => n + c.sections.length, 0) - 1, seedItems.length]);
  await s2.server.shutdown();
  // รอบที่ 3: ข้อมูลตั้งต้นไม่ถูกโหลดซ้ำ
  const s3 = await start(t, { dir, pool: db.pool() });
  assert.equal((await s3.items()).length, seedItems.length);
  assert.equal((await s3.item('พอร์คชอป')).price, 169);
});

test('Postgres ต่อไม่ได้: หยุด ไม่เขียนข้อมูลว่างทับ และหน้าเมนูขึ้น "ลองใหม่"', async t => {
  const dir = tmp(), writes = [];
  const down = { query: async sql => { writes.push(sql); throw new Error('connect ECONNREFUSED'); }, connect: async () => { throw new Error('connect ECONNREFUSED'); }, end: async () => {} };
  const server = createApp({ pin: '1234', dataFile: path.join(dir, 'data.json'), pgPool: down, youtube: createYouTube({ fetch: fakeFetch }) });
  await quiet(() => assert.rejects(server.ready));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(base + '/menu');
  assert.equal(page.status, 503);
  assert.match(await page.text(), /ลองใหม่/);
  assert.equal((await fetch(base + '/api/menu')).status, 503);
  assert.ok(writes.every(sql => !/^\s*(insert|update|delete|drop|truncate)\b/i.test(sql)), 'ไม่มีคำสั่งเขียนข้อมูล');
  assert.ok(!fs.existsSync(path.join(dir, 'menu.json')));

  // menu.json เสีย: ไม่เริ่มใหม่ทับ
  fs.writeFileSync(path.join(dir, 'menu.json'), '{ broken');
  const s2 = createApp({ pin: '1234', dataFile: path.join(dir, 'data.json'), youtube: createYouTube({ fetch: fakeFetch }) });
  await quiet(() => assert.rejects(s2.ready));
  assert.equal(fs.readFileSync(path.join(dir, 'menu.json'), 'utf8'), '{ broken');
});

test('บันทึกลง Postgres ไม่สำเร็จระหว่างใช้งาน: ตอบ 503 และเมนูไม่เปลี่ยน', async t => {
  const db = memDb(), pool = db.pool();
  const s = await start(t, { dir: tmp(), pool });
  const it = await s.item('สเต็กไก่');
  const connect = pool.connect.bind(pool);
  pool.connect = async () => { throw new Error('ECONNRESET'); };
  const r = await quiet(() => s.call('/api/menu/admin/save', { items: [{ id: it.id, price: 1 }] }));
  assert.equal(r.status, 503);
  assert.equal((await s.item('สเต็กไก่')).price, 89);
  pool.connect = connect;
  assert.equal((await s.call('/api/menu/admin/save', { items: [{ id: it.id, price: 1 }] })).status, 200);
  assert.equal((await s.item('สเต็กไก่')).price, 1);
});

test('QR: แอดมินได้ที่อยู่เว็บจริงจาก RENDER_EXTERNAL_URL / ไม่มีให้ใช้ที่อยู่ที่เปิดอยู่', async t => {
  const s = await start(t, { dir: tmp(), env: { publicUrl: 'https://september-xyz.onrender.com/' } });
  assert.equal((await s.call('/api/menu/admin/state')).data.menuUrl, 'https://september-xyz.onrender.com/menu');
  const local = await start(t, { dir: tmp(), env: { publicUrl: '' } });
  assert.equal((await local.call('/api/menu/admin/state')).data.menuUrl, '');
});

test('หน้าเมนูส่งแบบบีบอัดและใช้ ETag (โหลดเร็ว) หน้าเพลงเดิมยังอยู่', async t => {
  const s = await start(t, { dir: tmp() });
  const r = await fetch(s.base + '/menu', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  const etag = r.headers.get('etag');
  assert.equal((await fetch(s.base + '/menu', { headers: { 'If-None-Match': etag } })).status, 304);
  await s.call('/api/menu/admin/settings', { songButton: true });
  assert.equal((await fetch(s.base + '/menu', { headers: { 'If-None-Match': etag } })).status, 200, 'เมนูเปลี่ยน = ETag ใหม่');
  for (const url of ['/', '/admin', '/app.css', '/search.js', '/menu-theme.css', '/menu-admin.css', '/menu-admin.js'])
    assert.equal((await fetch(s.base + url)).status, 200, url);
  const html = (await s.call('/menu')).data;
  assert.match(html, /Develop by ธันวา/);
  assert.match(html, /<html lang="th">/);
});

test('หน้าเดียวเลื่อนยาว: ทุกหมวดอยู่ในหน้า มี id อังกฤษสั้น ๆ และแท็บเป็นลิงก์วาร์ป', async t => {
  const s = await start(t, { dir: tmp() });
  const page = (await s.call('/menu')).data;
  const ids = [...page.matchAll(/<section class="cat" id="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids, ['steak', 'snacks', 'sides', 'plates', 'drinks']);
  assert.deepEqual([...page.matchAll(/<a class="tab" href="#([^"]+)"/g)].map(m => m[1]), ids);
  assert.equal((page.match(/aria-current="true"/g) || []).length, 1);
  assert.ok(!page.includes('role="tab"') && !page.includes('class="cat on"'), 'ไม่ซ่อนหมวดแบบแท็บแล้ว');
  // ทุกรายการอยู่ในหน้าเดียว และข้อความ/ราคาไม่เปลี่ยน
  assert.equal((page.match(/<li class="it/g) || []).length, seedItems.length);
  assert.match(page, /<h2 class="cat-h" id="h_drinks"><span>เครื่องดื่ม<\/span><\/h2>/);
  // หมวดที่แอดมินเพิ่ม: ชื่ออังกฤษ → slug, ชื่อไทย/ซ้ำ/ชนกับ id ในหน้า → มีเลขต่อท้าย
  const add = async name => (await s.call('/api/menu/admin/category/create', { name })).data.id;
  const a = await add('Desserts & Cake'), b = await add('ของหวาน'), c = await add('Top'), d = await add('สเต็ก');
  const page2 = (await s.call('/menu')).data;
  const ids2 = [...page2.matchAll(/<section class="cat" id="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids2.slice(5), ['desserts-cake', `cat-${b}`, `top-${c}`, `steak-${d}`]);
  assert.equal(new Set(ids2).size, ids2.length);
  assert.ok(a);
});
