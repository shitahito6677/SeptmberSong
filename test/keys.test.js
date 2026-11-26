const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createApp, isSecureRequest } = require('../server');
const { createYouTube } = require('../youtube');
const { createVault } = require('../vault');

const mk = (tag, last4) => 'AIzaSy' + tag.padEnd(29, 'x') + last4; // รูปแบบเหมือน key จริง 39 ตัว
const KEYS = { a: mk('alpha', 'AAA1'), b: mk('bravo', 'BBB2'), bad: mk('invalid', 'BAD3'), off: mk('disabled', 'OFF4'), quota: mk('quota', 'QQQ5'), env: mk('fromenv', 'ENV6'), c: mk('charlie', 'CCC7') };
const ALL = Object.values(KEYS);
const LAST4 = ALL.map(k => k.slice(-4));

// เก็บทุกอย่างที่พิมพ์ลง console ระหว่างเทสต์ เพื่อตรวจว่าไม่มี key หลุดลง log
const logged = [];
for (const m of ['log', 'error', 'warn', 'info']) {
  const orig = console[m];
  console[m] = (...a) => { logged.push(a.map(String).join(' ')); orig(...a); };
}

function fakeApi() {
  const calls = [];
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const error = (status, reason, extra = {}) => reply(status, { error: { code: status, message: extra.message || reason, errors: [{ reason }], details: extra.details || [] } });
  async function fetch(url) {
    const u = new URL(url), p = Object.fromEntries(u.searchParams);
    calls.push({ method: u.pathname.split('/').pop(), ...p });
    if (p.key === KEYS.off) return error(403, 'accessNotConfigured', { details: [{ reason: 'SERVICE_DISABLED' }] });
    if (p.key === KEYS.quota) return error(403, 'quotaExceeded');
    if (![KEYS.a, KEYS.b, KEYS.c, KEYS.env].includes(p.key)) return error(400, 'badRequest', { message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] });
    if (u.pathname.endsWith('/playlists')) return reply(200, { items: p.id.split(',').map(id => ({ id, snippet: { title: 'เพลย์ลิสต์ ' + id }, status: { privacyStatus: 'public' } })) });
    if (u.pathname.endsWith('/playlistItems')) return reply(200, { items: [{ contentDetails: { videoId: 'aaaaaaaaaaa' } }] });
    if (u.pathname.endsWith('/videos')) return reply(200, { items: p.id.split(',').map(id => ({ id, snippet: { title: 'เพลง ' + id }, status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true } })) });
    return error(404, 'notFound');
  }
  return { fetch, calls };
}

async function start(t, opts = {}) {
  const dataFile = opts.dataFile || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'keys-')), 'data.json');
  const api = fakeApi();
  // PIN 1234 และไม่ตั้ง ENCRYPTION_SECRET ก็ต้องเพิ่ม key ได้
  const server = createApp({ pin: '1234', envKey: '', legacySecret: undefined, getTitle: async id => id, dataFile, ...opts, youtube: createYouTube({ fetch: api.fetch }) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  async function call(url, body, headers = {}) {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body && JSON.stringify(body) });
    const text = await r.text();
    for (const k of ALL) assert.ok(!text.includes(k), `response ของ ${url} ต้องไม่มี key`);
    return { status: r.status, data: JSON.parse(text), text };
  }
  async function login() {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: opts.pin || '1234' }) });
    cookie = r.headers.get('set-cookie').split(';')[0];
  }
  const keys = async () => (await call('/api/admin/state')).data.youtubeKeys;
  // ใช้ลิงก์ใหม่ทุกครั้ง เพื่อไม่ให้ได้ผลจากแคช "ดูเพลง" (ต้องเห็นว่าเรียก API ด้วย key ไหน)
  let n = 0;
  const importList = () => call('/api/admin/link/save', { link: 'https://www.youtube.com/playlist?list=PLx' + n++ });
  const keysFile = path.join(path.dirname(dataFile), 'api-keys.json');
  return { call, login, keys, importList, api, dataFile, keysFile, logout: () => { cookie = ''; } };
}

test('ตรวจว่าเป็น localhost หรือ HTTPS', () => {
  const req = (remoteAddress, headers = {}, encrypted = false) => ({ socket: { remoteAddress, encrypted }, headers });
  assert.equal(isSecureRequest(req('127.0.0.1'), false), true);
  assert.equal(isSecureRequest(req('::1'), false), true);
  assert.equal(isSecureRequest(req('::ffff:127.0.0.1'), false), true);
  assert.equal(isSecureRequest(req('192.168.1.20'), false), false);
  assert.equal(isSecureRequest(req('192.168.1.20', {}, true), false), true);
  // ไม่อยู่หลัง proxy: header ปลอมไม่ช่วย
  assert.equal(isSecureRequest(req('192.168.1.20', { 'x-forwarded-proto': 'https' }), false), false);
  // อยู่หลัง proxy (Render): เชื่อ header ของ proxy
  assert.equal(isSecureRequest(req('10.0.0.5', { 'x-forwarded-proto': 'https' }), true), true);
  assert.equal(isSecureRequest(req('10.0.0.5', { 'x-forwarded-proto': 'http' }), true), false);
});

test('ไฟล์เก็บ key อยู่ใน .gitignore', () => {
  const ignored = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8').split(/\r?\n/).map(s => s.trim());
  for (const f of ['api-keys.json', 'api-keys.json.tmp', 'data.json', '.env']) assert.ok(ignored.includes(f), f);
});

test('สิทธิ์: ต้องล็อกอินแอดมิน และลูกค้าไม่เห็นข้อมูล key', async t => {
  const s = await start(t);
  for (const url of ['add', 'rename', 'delete', 'select', 'test'])
    assert.equal((await s.call('/api/admin/keys/' + url, { id: 1, name: 'x', key: KEYS.a })).status, 401, url);
  assert.ok(!fs.existsSync(s.keysFile), 'ยังไม่ล็อกอินต้องบันทึก key ไม่ได้');
  await s.login();
  assert.equal((await s.call('/api/admin/keys/add', { name: 'ทัน', key: KEYS.a })).status, 200);
  s.logout();
  assert.equal((await s.call('/api/admin/state')).status, 401);
  const guest = await s.call('/api/state');
  assert.ok(!/youtubeKeys|ทัน|AAA1/.test(guest.text));
  assert.equal((await s.call('/api/admin/keys/test', { id: 1 })).status, 401);
  assert.equal(s.api.calls.length, 0, 'ยังไม่ล็อกอินต้องไม่ได้เรียก YouTube');
});

test('เพิ่มได้ทันที (PIN 1234 ไม่ต้องตั้ง secret) หน้าเว็บได้แค่ชื่อ', async t => {
  const s = await start(t);
  await s.login();
  const add = await s.call('/api/admin/keys/add', { name: '  ทัน  ', key: ' ' + KEYS.a + ' ' });
  assert.equal(add.status, 200);
  const state = await s.call('/api/admin/state');
  for (const l of LAST4) assert.ok(!state.text.includes(l), 'ไม่ส่งแม้แต่ 4 ตัวท้าย');
  const k = state.data.youtubeKeys.keys[0];
  assert.deepEqual(Object.keys(k).sort(), ['active', 'id', 'lastTest', 'name', 'needsKey', 'usage']);
  assert.deepEqual([k.name, k.active, k.needsKey], ['ทัน', true, false]);
  assert.deepEqual(Object.keys(state.data.youtubeKeys.env).sort(), ['active', 'lastTest', 'set', 'usage']);

  // key อยู่ในไฟล์แยกฝั่งเซิร์ฟเวอร์ (สิทธิ์ 600) ไม่อยู่ใน data.json
  assert.ok(!fs.readFileSync(s.dataFile, 'utf8').includes(KEYS.a));
  assert.equal(JSON.parse(fs.readFileSync(s.keysFile, 'utf8')).keys[0].key, KEYS.a);
  if (process.platform !== 'win32') assert.equal(fs.statSync(s.keysFile).mode & 0o777, 0o600);

  assert.match((await s.call('/api/admin/keys/add', { name: 'ซ้ำ', key: KEYS.a })).data.error, /เพิ่มไว้แล้ว/);
  assert.match((await s.call('/api/admin/keys/add', { name: 'x', key: 'abc' })).data.error, /รหัสเชื่อมต่อไม่ถูกต้อง/);
  assert.match((await s.call('/api/admin/keys/add', { name: ' ', key: KEYS.b })).data.error, /ใส่ชื่อ/);
});

test('รับ key เฉพาะ HTTPS เมื่ออยู่หลัง proxy', async t => {
  const px = await start(t, { trustProxy: true });
  await px.login();
  const plain = await px.call('/api/admin/keys/add', { name: 'ทัน', key: KEYS.a }, { 'X-Forwarded-Proto': 'http' });
  assert.equal(plain.status, 403);
  assert.match(plain.data.error, /HTTPS/);
  assert.equal((await px.call('/api/admin/keys/add', { name: 'ทัน', key: KEYS.a }, { 'X-Forwarded-Proto': 'https' })).status, 200);
});

test('เลือก แก้ชื่อ ลบ: มีผลทันที และใช้ YOUTUBE_API_KEY เมื่อไม่ได้เลือก', async t => {
  const s = await start(t, { envKey: KEYS.env });
  await s.login();
  await s.call('/api/admin/playlist/create', { name: 'ร้าน' });
  const usedKey = () => s.api.calls.at(-1).key;

  // มี key จาก environment อยู่แล้ว: เพิ่ม key ใหม่แต่ยังไม่สลับเอง
  const a = (await s.call('/api/admin/keys/add', { name: 'ทัน', key: KEYS.a })).data.id;
  const b = (await s.call('/api/admin/keys/add', { name: 'พี่ปู', key: KEYS.b })).data.id;
  let kv = await s.keys();
  assert.deepEqual([kv.env.set, kv.env.active], [true, true]);
  await s.importList();
  assert.equal(usedKey(), KEYS.env);

  await s.call('/api/admin/keys/select', { id: a });
  await s.importList();
  assert.equal(usedKey(), KEYS.a);
  await s.call('/api/admin/keys/select', { id: b });
  kv = await s.keys();
  assert.deepEqual(kv.keys.map(k => k.active), [false, true]);
  assert.equal(kv.env.active, false);
  await s.importList();
  assert.equal(usedKey(), KEYS.b);

  await s.call('/api/admin/keys/rename', { id: b, name: 'พี่ปู (สำรอง)' });
  assert.equal((await s.keys()).keys[1].name, 'พี่ปู (สำรอง)');
  assert.equal((await s.call('/api/admin/keys/rename', { id: b, name: '' })).status, 400);
  assert.equal((await s.call('/api/admin/keys/select', { id: 999 })).status, 404);

  // ลบอันที่ใช้อยู่ → กลับไปใช้ environment และ key หายจากไฟล์จริง
  await s.call('/api/admin/keys/delete', { id: b });
  kv = await s.keys();
  assert.deepEqual(kv.keys.map(k => k.name), ['ทัน']);
  assert.equal(kv.env.active, true);
  assert.ok(!fs.readFileSync(s.keysFile, 'utf8').includes(KEYS.b));
  await s.importList();
  assert.equal(usedKey(), KEYS.env);
  assert.equal((await s.call('/api/admin/keys/delete', { id: b })).status, 404);
});

test('key อยู่ต่อหลังรีสตาร์ต และ key แรกถูกเลือกเองเมื่อไม่มี key อื่น', async t => {
  const s = await start(t);
  await s.login();
  await s.call('/api/admin/playlist/create', { name: 'ร้าน' });
  await s.call('/api/admin/keys/add', { name: 'ทัน', key: KEYS.a });
  assert.equal((await s.keys()).keys[0].active, true);

  const s2 = await start(t, { dataFile: s.dataFile });
  await s2.login();
  assert.deepEqual((await s2.keys()).keys.map(k => [k.name, k.active, k.needsKey]), [['ทัน', true, false]]);
  assert.equal((await s2.importList()).status, 200);
  assert.equal(s2.api.calls.at(-1).key, KEYS.a);
});

test('ย้าย key เก่าที่เข้ารหัสไว้: มี secret เดิมใช้ต่อได้ ไม่มีให้กรอกใหม่', async t => {
  const SECRET = 'old-secret-0123456789abcdef', vault = createVault(SECRET);
  const legacyData = () => {
    const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-')), 'data.json');
    fs.writeFileSync(dataFile, JSON.stringify({
      nextId: 10, queue: [], current: null, activePlaylist: null, shuffle: false, cursor: 0,
      playlists: [{ id: 1, name: 'ร้าน', songs: [] }], activeKeyId: 5, envKeyStatus: {},
      apiKeys: [{ id: 5, name: 'ทัน', last4: 'AAA1', enc: vault.encrypt(KEYS.a, 5), fp: 'x' }, { id: 6, name: 'พี่ปู', last4: 'BBB2', enc: vault.encrypt(KEYS.b, 6), fp: 'y' }],
    }));
    return dataFile;
  };

  // มี ENCRYPTION_SECRET เดิม: ย้ายเสร็จ ใช้ต่อได้ทันที และ data.json ไม่มีข้อมูล key แล้ว
  const s = await start(t, { dataFile: legacyData(), legacySecret: SECRET });
  await s.login();
  assert.deepEqual((await s.keys()).keys.map(k => [k.name, k.active, k.needsKey]), [['ทัน', true, false], ['พี่ปู', false, false]]);
  assert.equal((await s.importList()).status, 200);
  assert.equal(s.api.calls.at(-1).key, KEYS.a);
  const data = JSON.parse(fs.readFileSync(s.dataFile, 'utf8'));
  // เพลย์ลิสต์เดิมยังอยู่ + อันที่เพิ่งบันทึกจากลิงก์
  assert.deepEqual([data.apiKeys, data.activeKeyId, data.playlists.length, data.playlists[0].name], [undefined, undefined, 2, 'ร้าน']);

  // ไม่มี secret: เก็บชื่อไว้ แจ้งให้กรอกใหม่ ไม่แอบไปใช้ key อื่น
  const n = await start(t, { dataFile: legacyData(), envKey: KEYS.env });
  await n.login();
  let kv = await n.keys();
  assert.deepEqual(kv.keys.map(k => [k.name, k.active, k.needsKey]), [['ทัน', true, true], ['พี่ปู', false, true]]);
  const r = await n.importList();
  assert.equal(r.status, 400);
  assert.match(r.data.error, /ต้องใส่รหัสเชื่อมต่อใหม่/);
  assert.equal(n.api.calls.length, 0);
  assert.match((await n.call('/api/admin/keys/select', { id: kv.keys[1].id })).data.error, /ต้องใส่รหัสเชื่อมต่อใหม่/);
  assert.match((await n.call('/api/admin/keys/test', { id: kv.keys[0].id })).data.error, /ต้องใส่รหัสเชื่อมต่อใหม่/);

  // กรอก key ใหม่ให้รายการเดิม แล้วใช้ได้ทันที
  assert.equal((await n.call('/api/admin/keys/add', { replaceId: kv.keys[0].id, name: 'ทัน', key: KEYS.c })).status, 200);
  kv = await n.keys();
  assert.deepEqual(kv.keys.map(k => [k.name, k.active, k.needsKey]), [['ทัน', true, false], ['พี่ปู', false, true]]);
  assert.equal((await n.importList()).status, 200);
  assert.equal(n.api.calls.at(-1).key, KEYS.c);
});

test('ปุ่มทดสอบ: ใช้โควตาน้อยสุด และแยกผลได้', async t => {
  const s = await start(t, { envKey: KEYS.env });
  await s.login();
  const expect = { a: 'ok', bad: 'invalid', off: 'disabled', quota: 'quota' };
  const ids = {};
  for (const name of Object.keys(expect)) ids[name] = (await s.call('/api/admin/keys/add', { name, key: KEYS[name] })).data.id;
  for (const [name, result] of Object.entries(expect)) {
    const before = s.api.calls.length;
    const r = await s.call('/api/admin/keys/test', { id: ids[name] });
    assert.equal(r.data.result, result, name);
    const made = s.api.calls.slice(before);
    assert.equal(made.length, 1, 'ทดสอบต้องเรียก API ครั้งเดียว');
    assert.deepEqual([made[0].method, made[0].part], ['videos', 'id']); // videos.list part=id = 1 หน่วย
    assert.equal(made[0].key, KEYS[name]);
  }
  assert.equal((await s.call('/api/admin/keys/test', { id: null })).data.result, 'ok'); // key จาก environment
  const kv = await s.keys();
  assert.deepEqual(kv.keys.map(k => k.lastTest.result), ['ok', 'invalid', 'disabled', 'quota']);
  assert.deepEqual(kv.keys.map(k => k.usage.exhausted), [false, false, false, true]);
});

test('โควตาหมด: แจ้งเตือน และไม่สลับ key เอง', async t => {
  const s = await start(t);
  await s.login();
  await s.call('/api/admin/playlist/create', { name: 'ร้าน' });
  await s.call('/api/admin/keys/add', { name: 'ทัน', key: KEYS.a });
  const q = (await s.call('/api/admin/keys/add', { name: 'หมดโควตา', key: KEYS.quota })).data.id;
  await s.call('/api/admin/keys/select', { id: q });

  const before = s.api.calls.length;
  const r = await s.importList();
  assert.equal(r.status, 429);
  assert.match(r.data.error, /ใช้โควตาครบแล้ว/);
  assert.ok(!/สลับ|key อื่น|บัญชีอื่น/.test(r.data.error), 'ห้ามชวนให้สลับบัญชี');
  assert.ok(s.api.calls.slice(before).every(c => c.key === KEYS.quota), 'ต้องไม่ลองใช้ key อื่น');
  const quotaKey = (await s.keys()).keys.find(k => k.id === q);
  assert.deepEqual([quotaKey.active, quotaKey.usage.exhausted, quotaKey.usage.remaining], [true, true, 0]);
  // วางลิงก์วิดีโอทีละเพลงยังใช้ได้ (ไม่ต้องใช้ API key)
  assert.equal((await s.call('/api/admin/playlist/add', { id: 1, link: 'https://youtu.be/bbbbbbbbbbb' })).status, 200);
});

test('ไม่มี key หลุดลง log', () => {
  for (const line of logged) for (const k of ALL) assert.ok(!line.includes(k), 'log มี key: ' + line.slice(0, 80));
});
