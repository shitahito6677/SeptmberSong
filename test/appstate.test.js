// ข้อมูลร้าน (คิว เพลย์ลิสต์ ประวัติ) ในฐานข้อมูล/ไฟล์ การย้ายข้อมูล และการเริ่มระบบด้วย npm start
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { spawn } = require('child_process');
const { newDb } = require('pg-mem');
const { createApp } = require('../server');
const { createYouTube } = require('../youtube');
const { migrateAll } = require('../migrate');
const { keyHash } = require('../keystore');

const ROOT = path.join(__dirname, '..');
const KEY = 'AIzaSy' + 'appstate'.padEnd(33, 'x');
const vid = n => 'a' + String(n).padStart(10, '0');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'appstate-'));
const memDb = () => { const db = newDb(); return { pool: () => new (db.adapters.createPg().Pool)(), query: (q, p) => new (db.adapters.createPg().Pool)().query(q, p) }; };
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) });

async function start(t, { dir, pool }) {
  const server = createApp({ pin: '1234', envKey: KEY, dataFile: path.join(dir, 'data.json'), pgPool: pool || null, getTitle: async id => 'เพลง ' + id.slice(-2), youtube: createYouTube({ fetch: fakeFetch }) });
  await server.ready;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.shutdown().catch(() => {}));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
  const state = async () => (await call('/api/admin/state')).data;
  return { call, server, state, next: async () => (await call('/api/admin/next', { currentId: (await state()).current?.id ?? null })).data.current };
}
// สร้างข้อมูลร้านครบทุกแบบ: เพลย์ลิสต์ (สุ่ม) เพลงที่กำลังเล่น คิว ประวัติ
async function fillShop(s) {
  const p = (await s.call('/api/admin/playlist/create', { name: 'ร้าน' })).data.playlist;
  for (let n = 1; n <= 6; n++) await s.call('/api/admin/playlist/add', { id: p.id, link: 'https://youtu.be/' + vid(n) });
  await s.call('/api/admin/playlist/select', { id: p.id, shuffle: true });
  await s.next(); await s.next();
  await s.call('/api/request', { name: 'โต๊ะ 1', link: 'https://youtu.be/' + vid(50) });
  await s.call('/api/admin/queue/add', { link: 'https://youtu.be/' + vid(60), top: true });
}
const snapshot = async s => {
  const st = await s.state();
  return { current: st.current, queue: st.queue, playlists: st.playlists, active: st.activePlaylist, shuffle: st.shuffle,
    upcoming: st.upcoming.items.map(x => x.videoId), local: (await s.call('/api/search/local', { q: 'เพลง' })).data.results.map(x => x.videoId) };
};

test('ฐานข้อมูล: คิว เพลงที่กำลังเล่น เพลย์ลิสต์ ลำดับสุ่ม และประวัติ ไม่หายหลังรีสตาร์ต', async t => {
  const db = memDb(), dir = tmp();
  const s1 = await start(t, { dir, pool: db.pool() });
  assert.equal(s1.server.storageKind, 'postgres');
  await fillShop(s1);
  const before = await snapshot(s1);
  assert.equal(before.queue.length, 2);
  assert.ok(before.local.length >= 2, 'มีประวัติเพลงที่เปิดแล้ว');
  await s1.server.shutdown();
  assert.ok(!fs.existsSync(path.join(dir, 'data.json')), 'ไม่เขียนลงไฟล์');
  assert.deepEqual((await db.query(`select name from september_settings where name like 'app_%' order by name`)).rows.map(r => r.name), ['app_history', 'app_playlists', 'app_state']);

  const s2 = await start(t, { dir, pool: db.pool() });
  assert.deepEqual(await snapshot(s2), before);
  // เล่นต่อจากเดิมได้จริง
  assert.equal((await s2.next()).videoId, before.upcoming[0]);
});

test('ไฟล์ (ไม่มี DATABASE_URL): ข้อมูลร้านไม่หายหลังรีสตาร์ต', async t => {
  const dir = tmp();
  const s1 = await start(t, { dir });
  assert.equal(s1.server.storageKind, 'file');
  await fillShop(s1);
  const before = await snapshot(s1);
  await s1.server.shutdown();
  assert.ok(fs.existsSync(path.join(dir, 'data.json')));
  const s2 = await start(t, { dir });
  assert.deepEqual(await snapshot(s2), before);
});

test('npm run migrate-db: ย้าย data.json แม้บัญชีย้ายไปแล้ว ไม่ทับของเดิม และไม่ลบไฟล์', async t => {
  const db = memDb(), dir = tmp();
  const dataFile = path.join(dir, 'data.json'), keysFile = path.join(dir, 'api-keys.json');
  const shop = { nextId: 40, current: { id: 3, videoId: vid(3), name: 'โต๊ะ 2', title: 'เพลง 03' }, queue: [{ id: 4, videoId: vid(4), name: 'โต๊ะ 5', by: 'guest', title: 'เพลง 04' }],
    playlists: [{ id: 10, name: 'ร้าน', songs: [{ id: 11, videoId: vid(1), name: 'เพลย์ลิสต์', title: 'เพลง 01' }] }], activePlaylist: 10, shuffle: false,
    rotation: { playlistId: 10, shuffle: false, lastId: 11, upcoming: [], played: [] }, history: [{ videoId: vid(3), title: 'เพลง 03', at: 1 }] };
  fs.writeFileSync(dataFile, JSON.stringify(shop));
  fs.writeFileSync(keysFile, JSON.stringify({ nextId: 2, activeKeyId: 1, keys: [{ id: 1, name: 'ไฟล์', key: KEY }], usage: {} }));
  const fileBefore = { data: fs.readFileSync(dataFile, 'utf8'), keys: fs.readFileSync(keysFile, 'utf8') };

  // บัญชีถูกย้ายเข้าฐานข้อมูลไปก่อนแล้ว (ค่าในฐานข้อมูลต่างจากไฟล์)
  await db.query(`create table september_settings (name text primary key, value jsonb not null, updated_at timestamptz not null default now())`);
  await db.query(`insert into september_settings (name, value) values ('search_meta', '{"nextId":3,"activeKeyId":2,"envStatus":{}}'), ('search_accounts', '[{"id":2,"name":"ในฐานข้อมูล","key":"${KEY}"}]')`);

  const logs = [];
  const r1 = await migrateAll({ pool: db.pool(), keysFile, dataFile, log: m => logs.push(m) });
  assert.equal(r1.moved.length, 1, 'ย้ายเฉพาะข้อมูลร้าน');
  assert.match(logs[0], /ย้ายข้อมูลร้าน.*เพลย์ลิสต์ 1.*คิว 1.*ประวัติ 1/);
  assert.deepEqual([r1.playlists, r1.queue, r1.history, r1.accounts], [1, 1, 1, 1]);

  // เปิดเซิร์ฟเวอร์กับฐานข้อมูลนั้น: เห็นข้อมูลร้านจากไฟล์ และบัญชีจากฐานข้อมูล (ไม่ถูกทับ)
  const s = await start(t, { dir: tmp(), pool: db.pool() });
  const st = await s.state();
  assert.deepEqual([st.current.videoId, st.queue.map(x => x.videoId), st.playlists[0].name], [vid(3), [vid(4)], 'ร้าน']);
  assert.deepEqual(st.youtubeKeys.keys.map(k => k.name), ['ในฐานข้อมูล']);
  await s.call('/api/request', { link: 'https://youtu.be/' + vid(9) });
  await s.server.shutdown();

  // รันซ้ำหลังไฟล์เปลี่ยน: ไม่ทับข้อมูลที่มีอยู่
  fs.writeFileSync(dataFile, JSON.stringify({ ...shop, queue: [], playlists: [] }));
  const r2 = await migrateAll({ pool: db.pool(), keysFile, dataFile, log: m => logs.push(m) });
  assert.deepEqual([r2.moved.length, r2.queue, r2.playlists], [0, 2, 1]);
  // ไม่ลบไฟล์ และไม่แก้ไฟล์บัญชี
  assert.ok(fs.existsSync(dataFile));
  assert.equal(fs.readFileSync(keysFile, 'utf8'), fileBefore.keys);
});

test('ต่อฐานข้อมูลไม่ได้: ไม่เขียนข้อมูลว่างทับ (ทั้งย้ายข้อมูลและเปิดเซิร์ฟเวอร์)', async t => {
  const dir = tmp(), dataFile = path.join(dir, 'data.json');
  fs.writeFileSync(dataFile, JSON.stringify({ nextId: 5, queue: [{ id: 1, videoId: vid(1), name: 'x', title: 'y' }], playlists: [{ id: 2, name: 'ร้าน', songs: [] }] }));
  const before = fs.readFileSync(dataFile, 'utf8');
  const writes = [];
  const down = { query: async sql => { writes.push(sql); throw new Error('connect ECONNREFUSED'); }, connect: async () => { throw new Error('connect ECONNREFUSED'); }, end: async () => {} };
  await assert.rejects(migrateAll({ pool: down, keysFile: path.join(dir, 'api-keys.json'), dataFile, log: () => {} }));
  assert.ok(writes.every(sql => !/^\s*(insert|update|delete|drop|truncate)\b/i.test(sql)), 'ไม่มีคำสั่งเขียนข้อมูล');

  const orig = console.error; console.error = () => {};
  try {
    const server = createApp({ pin: '1234', dataFile, pgPool: down, youtube: createYouTube({ fetch: fakeFetch }) });
    await assert.rejects(server.ready);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(base + '/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: 'https://youtu.be/' + vid(2) }) })).status, 503);
    assert.equal((await fetch(base + '/api/state')).status, 503);
  } finally { console.error = orig; }
  assert.equal(fs.readFileSync(dataFile, 'utf8'), before, 'data.json เดิมไม่ถูกแตะ');
  assert.ok(!fs.existsSync(path.join(dir, 'api-keys.json')));

  // data.json เสีย: ไม่เริ่มใหม่ทับ
  fs.writeFileSync(dataFile, '{ broken');
  const s2 = createApp({ pin: '1234', dataFile, youtube: createYouTube({ fetch: fakeFetch }) });
  console.error = () => {};
  try { await assert.rejects(s2.ready); } finally { console.error = orig; }
  assert.equal(fs.readFileSync(dataFile, 'utf8'), '{ broken');
});

test('QR ใช้ที่อยู่เว็บจริงบน Render (RENDER_EXTERNAL_URL)', async t => {
  const old = process.env.RENDER_EXTERNAL_URL;
  process.env.RENDER_EXTERNAL_URL = 'https://september-xyz.onrender.com';
  try {
    const s = await start(t, { dir: tmp() });
    const st = await s.state();
    assert.deepEqual([st.guestUrl, st.publicUrl], ['https://september-xyz.onrender.com/', true]);
  } finally { if (old === undefined) delete process.env.RENDER_EXTERNAL_URL; else process.env.RENDER_EXTERNAL_URL = old; }
  const local = await start(t, { dir: tmp() });
  const st = await local.state();
  assert.equal(st.publicUrl, false);
  assert.match(st.guestUrl, /^http:\/\/[\d.]+:\d+\/$|^http:\/\/localhost:\d+\/$/);
});

// ---------- npm start ในโฟลเดอร์ทดสอบ (สำเนาโปรเจกต์ + .env ของมันเอง) ----------
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
function copyProject(env) {
  const dir = tmp();
  for (const f of fs.readdirSync(ROOT)) if (/\.js$/.test(f) || f === 'package.json') fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.cpSync(path.join(ROOT, 'public'), path.join(dir, 'public'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(dir, '.env'), Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  return dir;
}
function npmStart(dir) {
  const env = { ...process.env };
  for (const k of ['PORT', 'DATABASE_URL', 'ADMIN_PIN', 'RENDER_EXTERNAL_URL', 'PUBLIC_URL', 'RENDER', 'YOUTUBE_API_KEY']) delete env[k];
  const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['start'], { cwd: dir, env });
  let out = '';
  child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
  const exited = new Promise(r => child.on('exit', code => r(code)));
  const waitFor = (re, ms = 15000) => new Promise((ok, no) => {
    const t0 = Date.now(), tick = () => re.test(out) ? ok(out) : Date.now() - t0 > ms ? no(new Error('timeout:\n' + out)) : setTimeout(tick, 50);
    tick();
  });
  return { child, exited, waitFor, output: () => out };
}

test('npm start อ่าน .env ใช้ PORT และบอกว่าเก็บที่ไฟล์', async t => {
  const port = await freePort();
  const dir = copyProject({ PORT: port, ADMIN_PIN: '4321', RENDER_EXTERNAL_URL: 'https://september-test.onrender.com' });
  const app = npmStart(dir);
  t.after(() => app.child.kill('SIGKILL'));
  await app.waitFor(/พร้อมใช้งานที่พอร์ต/);
  const out = app.output();
  assert.match(out, /อ่านค่าตั้งค่าจากไฟล์ \.env แล้ว/);
  assert.match(out, /ที่เก็บข้อมูล: ไฟล์ data\.json/);
  assert.match(out, new RegExp(`พร้อมใช้งานที่พอร์ต ${port}`));
  assert.match(out, /ลิงก์ลูกค้า \(QR\): https:\/\/september-test\.onrender\.com\//);
  // PIN จาก .env ใช้ได้ = อ่าน .env จริง
  const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }) });
  assert.equal(login.status, 200);
  // Render ส่ง SIGTERM ตอนรีสตาร์ต: npm ส่งต่อให้เซิร์ฟเวอร์ ซึ่งบันทึกที่ค้างแล้วปิด
  app.child.kill('SIGTERM');
  await app.exited;
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/state`), 'เซิร์ฟเวอร์ปิดแล้ว');
  assert.ok(!/บันทึกก่อนปิดไม่สำเร็จ/.test(app.output()));
});

test('npm start: มี DATABASE_URL แต่ต่อไม่ได้ → บอกว่าเก็บที่ฐานข้อมูล แล้วหยุด ไม่เขียนทับไฟล์', async t => {
  const port = await freePort();
  const dir = copyProject({ PORT: port, DATABASE_URL: 'postgresql://user:very-secret-pass@127.0.0.1:1/neondb?sslmode=require' });
  fs.writeFileSync(path.join(dir, 'data.json'), '{"queue":[],"playlists":[{"id":1,"name":"ของเดิม","songs":[]}]}');
  const app = npmStart(dir);
  t.after(() => app.child.kill('SIGKILL'));
  const code = await app.exited;
  const out = app.output();
  assert.notEqual(code, 0);
  assert.match(out, /ที่เก็บข้อมูล: ฐานข้อมูล Postgres \(DATABASE_URL\)/);
  assert.match(out, /เริ่มระบบไม่สำเร็จ/);
  assert.ok(!out.includes('very-secret-pass'), 'ไม่พิมพ์รหัสผ่านฐานข้อมูล');
  assert.equal(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'), '{"queue":[],"playlists":[{"id":1,"name":"ของเดิม","songs":[]}]}');
  assert.ok(!fs.existsSync(path.join(dir, 'api-keys.json')));
});
