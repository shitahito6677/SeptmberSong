// ที่เก็บบัญชีค้นหาเพลงและตัวนับโควตา: ฐานข้อมูล (Neon Postgres ผ่าน DATABASE_URL) และไฟล์
// เทสต์ฐานข้อมูลใช้ pg-mem (Postgres จำลองในหน่วยความจำ) ถ้าตั้ง TEST_DATABASE_URL จะรันกับ Postgres จริงด้วย
// (ใช้ฐานข้อมูลทดสอบที่ว่างเท่านั้น เทสต์จะล้างตาราง september_*)
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { newDb } = require('pg-mem');
const { createApp } = require('../server');
const { createYouTube } = require('../youtube');
const { createPgStorage, createPgStorageFromUrl, createFileStorage } = require('../keystorage');
const { keyHash } = require('../keystore');
const { createVault } = require('../vault');

const mk = tag => 'AIzaSy' + tag.padEnd(33, 'x');
const K = { a: mk('alpha'), b: mk('bravo'), env: mk('env') };
const vid = n => 's' + String(n).padStart(10, '0');

function fakeYouTube() {
  const calls = [];
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  async function fetch(url) {
    const u = new URL(url), p = Object.fromEntries(u.searchParams), m = u.pathname.split('/').pop();
    calls.push({ method: m, ...p });
    if (m === 'search') return p.q === 'หมด' ? { ok: false, status: 403, json: async () => ({ error: { errors: [{ reason: 'quotaExceeded' }] } }) }
      : reply({ items: [1, 2, 3].map(n => ({ id: { videoId: vid(n) } })) });
    if (m === 'videos') return reply({ items: p.id.split(',').map(id => ({ id, snippet: { title: id }, status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true } })) });
    return reply({ items: [] });
  }
  return { fetch, calls };
}

// "ฐานข้อมูล" หนึ่งก้อน ที่สร้างการเชื่อมต่อใหม่ได้หลายครั้ง (= รีสตาร์ตเซิร์ฟเวอร์)
async function pgBackends() {
  const list = [['pg-mem', () => {
    const db = newDb();
    return { connect: opts => createPgStorage(new (db.adapters.createPg().Pool)(), opts), query: (sql, p) => new (db.adapters.createPg().Pool)().query(sql, p) };
  }]];
  if (process.env.TEST_DATABASE_URL) list.push(['Postgres จริง', () => {
    const url = process.env.TEST_DATABASE_URL, { Pool } = require('pg');
    return { connect: opts => createPgStorageFromUrl(url, opts), query: async (sql, p) => { const pool = new Pool({ connectionString: url }); try { return await pool.query(sql, p); } finally { await pool.end(); } } };
  }]);
  return list;
}
async function freshDb(make) {
  const db = make();
  await db.query('drop table if exists september_settings').catch(() => {});
  await db.query('drop table if exists september_search_usage').catch(() => {});
  return db;
}

async function start(t, { storage, dir, clock, envKey = K.env }) {
  const yt = fakeYouTube();
  const server = createApp({ pin: '1234', envKey, dataFile: path.join(dir, 'data.json'), keyStorage: storage, now: () => clock.now,
    getTitle: async id => id, youtube: createYouTube({ fetch: yt.fetch }) });
  await server.ready;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.shutdown());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const text = await r.text();
    for (const k of Object.values(K)) assert.ok(!text.includes(k), 'response ต้องไม่มีรหัสเชื่อมต่อ');
    return { status: r.status, data: JSON.parse(text) };
  };
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
  return { call, server, yt, keys: async () => (await call('/api/admin/state')).data.youtubeKeys };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'storage-'));
const at = iso => ({ now: new Date(iso) });

test('ฐานข้อมูล: บัญชี บัญชีที่เลือก และตัวนับโควตา ไม่หายหลังรีสตาร์ต', async t => {
  for (const [name, make] of await pgBackends()) {
    const db = await freshDb(make), dir = tmp(), clock = at('2026-11-27T20:00:00Z'); // 12:00 PST
    const s1 = await start(t, { storage: db.connect(), dir, clock });
    const a = (await s1.call('/api/admin/keys/add', { name: 'ทัน', key: K.a })).data.id;
    const b = (await s1.call('/api/admin/keys/add', { name: 'พี่ปู', key: K.b })).data.id;
    await s1.call('/api/admin/keys/select', { id: a });
    await s1.call('/api/admin/keys/rename', { id: b, name: 'พี่ปู (สำรอง)' });
    for (const q of ['หนึ่ง', 'สอง', 'สาม']) await s1.call('/api/search', { q });
    await s1.call('/api/search', { q: 'หนึ่ง' }); // แคช ไม่นับ
    await s1.server.shutdown();

    // ไม่มีอะไรถูกเขียนลงไฟล์ api-keys.json
    assert.ok(!fs.existsSync(path.join(dir, 'api-keys.json')), name);
    // อยู่ในตารางจริง
    const rows = (await db.query('select key_hash, day, count from september_search_usage')).rows;
    assert.deepEqual(rows.map(r => [r.key_hash, String(r.day).slice(0, 10), Number(r.count)]), [[keyHash(K.a), '2026-11-27', 3]], name);

    // รีสตาร์ต (เชื่อมต่อใหม่ ฐานข้อมูลเดิม)
    const s2 = await start(t, { storage: db.connect(), dir, clock });
    let kv = await s2.keys();
    assert.deepEqual(kv.keys.map(k => [k.name, k.active, k.usage.used]), [['ทัน', true, 3], ['พี่ปู (สำรอง)', false, 0]], name);
    await s2.call('/api/search', { q: 'สี่' });
    // ลบแล้วเพิ่มบัญชีเดิม: นับต่อ
    await s2.call('/api/admin/keys/delete', { id: a });
    const a2 = (await s2.call('/api/admin/keys/add', { name: 'ทัน', key: K.a })).data.id;
    await s2.call('/api/admin/keys/select', { id: a2 });
    // Google แจ้งโควตาหมด → เหลือ 0 ต้องอยู่หลังรีสตาร์ตด้วย
    assert.equal((await s2.call('/api/search', { q: 'หมด' })).status, 429);
    await s2.server.shutdown();

    const s3 = await start(t, { storage: db.connect(), dir, clock });
    kv = await s3.keys();
    const ta = kv.keys.find(k => k.name === 'ทัน');
    assert.deepEqual([ta.active, ta.usage.used, ta.usage.remaining, ta.usage.exhausted], [true, 5, 0, true], name);
  }
});

test('ฐานข้อมูล: ตัวนับรีเซ็ตเฉพาะเที่ยงคืน America/Los_Angeles (รีสตาร์ตไม่รีเซ็ต)', async t => {
  for (const [name, make] of await pgBackends()) {
    for (const [before, stillSameDay, afterMidnight] of [
      ['2026-11-28T07:00:00Z', '2026-11-28T07:59:59Z', '2026-11-28T08:00:01Z'], // ฤดูหนาว PST: เที่ยงคืน = 08:00 UTC (15:00 ไทย)
      ['2026-07-16T06:00:00Z', '2026-07-16T06:59:59Z', '2026-07-16T07:00:01Z'], // ฤดูร้อน PDT: เที่ยงคืน = 07:00 UTC (14:00 ไทย)
    ]) {
      const db = await freshDb(make), dir = tmp(), clock = at(before);
      const s1 = await start(t, { storage: db.connect(), dir, clock, envKey: K.env });
      await s1.call('/api/search', { q: 'ก่อนเที่ยงคืน 1' });
      await s1.call('/api/search', { q: 'ก่อนเที่ยงคืน 2' });
      await s1.server.shutdown();

      clock.now = new Date(stillSameDay); // รีสตาร์ตก่อนเที่ยงคืนแปซิฟิก 1 วินาที
      const s2 = await start(t, { storage: db.connect(), dir, clock, envKey: K.env });
      assert.equal((await s2.keys()).env.usage.used, 2, `${name} ${before}: รีสตาร์ตแล้วยังเป็น 2`);
      await s2.server.shutdown();

      clock.now = new Date(afterMidnight); // รีสตาร์ตหลังเที่ยงคืนแปซิฟิก
      const s3 = await start(t, { storage: db.connect(), dir, clock, envKey: K.env });
      assert.equal((await s3.keys()).env.usage.used, 0, `${name} ${afterMidnight}: วันใหม่เริ่มที่ 0`);
      await s3.call('/api/search', { q: 'วันใหม่' });
      assert.equal((await s3.keys()).env.usage.used, 1);
      // ตัวนับของวันก่อนยังเก็บไว้ในฐานข้อมูล (แยกแถวตามวัน)
      const rows = (await db.query('select day, count from september_search_usage order by day')).rows.map(r => [String(r.day).slice(0, 10), Number(r.count)]);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.map(r => r[1]), [2, 1]);
    }
  }
});

test('ย้ายข้อมูลเดิมจาก api-keys.json เข้าฐานข้อมูล (ครั้งเดียว ไม่ทับของเดิม)', async t => {
  for (const [name, make] of await pgBackends()) {
    const db = await freshDb(make), dir = tmp(), clock = at('2026-11-27T20:00:00Z');
    const file = path.join(dir, 'api-keys.json');
    fs.writeFileSync(file, JSON.stringify({
      nextId: 3, activeKeyId: 2, envStatus: {},
      keys: [{ id: 1, name: 'ทัน', key: K.a, createdAt: 1 }, { id: 2, name: 'พี่ปู', key: K.b, createdAt: 2, lastTest: { result: 'ok', at: 3 } }],
      usage: { [keyHash(K.b)]: { day: '2026-11-27', count: 41 }, [keyHash(K.a)]: { day: '2026-11-26', count: 99 } },
    }));
    const logs = [];
    const s1 = await start(t, { storage: db.connect({ importFile: file, log: m => logs.push(m) }), dir, clock });
    let kv = await s1.keys();
    assert.deepEqual(kv.keys.map(k => [k.id, k.name, k.active, k.usage.used, k.lastTest?.result ?? null]),
      [[1, 'ทัน', false, 0, null], [2, 'พี่ปู', true, 41, 'ok']], name + ': ย้ายครบ (ตัวนับเมื่อวานไม่นับวันนี้)');
    assert.match(logs.join(), /ย้ายบัญชีค้นหาเพลง 2 บัญชี/);
    // id ถัดไปต่อจากเดิม
    assert.equal((await s1.call('/api/admin/keys/add', { name: 'ใหม่', key: K.env })).data.id, 3);
    await s1.server.shutdown();

    // ไฟล์เปลี่ยนภายหลัง: ฐานข้อมูลมีข้อมูลแล้ว ต้องไม่ย้ายซ้ำหรือทับ
    fs.writeFileSync(file, JSON.stringify({ nextId: 1, activeKeyId: null, keys: [], usage: {} }));
    const s2 = await start(t, { storage: db.connect({ importFile: file, log: m => logs.push(m) }), dir, clock });
    kv = await s2.keys();
    assert.deepEqual(kv.keys.map(k => k.name), ['ทัน', 'พี่ปู', 'ใหม่'], name);
    assert.equal(logs.length, 1, 'ย้ายครั้งเดียว');
  }
});

test('ย้ายบัญชีจากเวอร์ชันเข้ารหัส (data.json) เข้าฐานข้อมูลได้', async t => {
  const [[, make]] = await pgBackends();
  const db = await freshDb(make), dir = tmp(), SECRET = 'old-secret-0123456789abcdef', vault = createVault(SECRET);
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ nextId: 9, queue: [], current: null, playlists: [], activeKeyId: 5,
    apiKeys: [{ id: 5, name: 'ทัน', enc: vault.encrypt(K.a, 5) }] }));
  const yt = fakeYouTube();
  const server = createApp({ pin: '1234', envKey: '', dataFile: path.join(dir, 'data.json'), keyStorage: db.connect(), legacySecret: SECRET, youtube: createYouTube({ fetch: yt.fetch }) });
  await server.ready;
  t.after(() => server.shutdown());
  const accounts = (await db.query(`select value from september_settings where name = 'search_accounts'`)).rows[0].value;
  const list = typeof accounts === 'string' ? JSON.parse(accounts) : accounts;
  assert.deepEqual(list.map(k => [k.name, k.key === K.a]), [['ทัน', true]]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8')).apiKeys, undefined);
});

test('ฐานข้อมูลใช้ไม่ได้: ไม่เริ่มทำงานกับบัญชี ไม่เขียนทับ และแจ้ง 503', async t => {
  const dir = tmp();
  // โหลดไม่ได้ตอนเริ่ม
  const broken = { kind: 'postgres', load: async () => { throw new Error('connect ECONNREFUSED'); }, close: async () => {} };
  const errors = [], orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const server = createApp({ pin: '1234', envKey: K.env, dataFile: path.join(dir, 'data.json'), keyStorage: broken, youtube: createYouTube({ fetch: fakeYouTube().fetch }) });
    await assert.rejects(server.ready);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post('/api/search', { q: 'เพลง' })).status, 503);
    // คิวมาจากที่เก็บเดียวกัน จึงตอบ 503 (หน้าเว็บขึ้น "กำลังเชื่อมต่อใหม่") แต่ตัวหน้าเว็บยังเปิดได้
    assert.equal((await fetch(base + '/api/state')).status, 503);
    assert.equal((await fetch(base + '/')).status, 200);

    // บันทึกไม่สำเร็จระหว่างใช้งาน: แจ้ง 503 และเมื่อกลับมาใช้ได้ก็บันทึกต่อได้
    let down = false;
    const flaky = createFileStorage(path.join(dir, 'api-keys.json'));
    const save = flaky.saveAccounts;
    flaky.saveAccounts = async a => { if (down) throw new Error('timeout'); return save(a); };
    const s = await start(t, { storage: flaky, dir: tmp(), clock: at('2026-11-27T20:00:00Z') });
    down = true;
    const r = await s.call('/api/admin/keys/add', { name: 'ทัน', key: K.a });
    assert.deepEqual([r.status, /บันทึกข้อมูลบัญชีค้นหาเพลงไม่สำเร็จ/.test(r.data.error)], [503, true]);
    down = false;
    assert.equal((await s.call('/api/admin/keys/rename', { id: r.data.id ?? 1, name: 'ทัน' })).status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'api-keys.json'), 'utf8')).keys.map(k => k.name), ['ทัน'], 'บันทึกครั้งถัดไปเขียนข้อมูลล่าสุดครบ');
  } finally { console.error = orig; }
  assert.ok(errors.every(e => !e.includes(K.a) && !/postgres(ql)?:\/\//.test(e)), 'log ไม่มีรหัสหรือ URL ฐานข้อมูล');
});

test('รันในเครื่อง (ไม่มี DATABASE_URL): ใช้ไฟล์ และรีสตาร์ตแล้วค่าไม่หาย', async t => {
  const dir = tmp(), clock = at('2026-11-27T20:00:00Z');
  const s1 = await start(t, { storage: null, dir, clock });
  assert.equal(s1.server.storageKind, 'file');
  const a = (await s1.call('/api/admin/keys/add', { name: 'ทัน', key: K.a })).data.id;
  await s1.call('/api/admin/keys/select', { id: a });
  await s1.call('/api/search', { q: 'หนึ่ง' });
  await s1.call('/api/search', { q: 'สอง' });
  await s1.server.shutdown();
  const s2 = await start(t, { storage: null, dir, clock });
  const kv = await s2.keys();
  assert.deepEqual(kv.keys.map(k => [k.name, k.active, k.usage.used]), [['ทัน', true, 2]]);
  assert.equal(fs.statSync(path.join(dir, 'api-keys.json')).mode & 0o777, 0o600);
});

test('DATABASE_URL: เลือกฐานข้อมูล และตั้ง SSL ตามลิงก์ของ Neon', async t => {
  const dir = tmp();
  // ใช้ที่อยู่ที่เชื่อมต่อไม่ได้แน่นอน: ต้องไม่ใช้ไฟล์แทนแบบเงียบ ๆ
  const errors = [], orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const server = createApp({ pin: '1234', dataFile: path.join(dir, 'data.json'), databaseUrl: 'postgresql://user:secret-pass@127.0.0.1:1/neondb?sslmode=require&channel_binding=require', youtube: createYouTube({ fetch: fakeYouTube().fetch }) });
    assert.equal(server.storageKind, 'postgres');
    await assert.rejects(server.ready);
    await server.shutdown();
  } finally { console.error = orig; }
  assert.ok(!fs.existsSync(path.join(dir, 'api-keys.json')), 'ไม่สร้างไฟล์แทน');
  assert.ok(errors.every(e => !e.includes('secret-pass')), 'log ไม่มีรหัสผ่านฐานข้อมูล');
});
