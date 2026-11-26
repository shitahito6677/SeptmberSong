const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createApp } = require('../server');
const { createYouTube, formatDuration } = require('../youtube');
const { openKeyStore, quotaDay, nextReset, thaiTime, keyHash } = require('../keystore');
const { createFileStorage } = require('../keystorage');

const mk = tag => 'AIzaSy' + tag.padEnd(33, 'x');
const K = { a: mk('alpha'), b: mk('bravo'), env: mk('env') };
const ALL = Object.values(K);
const vid = n => 'v' + String(n).padStart(10, '0');

// YouTube Data API ปลอม: search คืนตาม maxResults, videos คืนรายละเอียด
function fakeApi() {
  const calls = [];
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const error = (status, reason) => reply(status, { error: { code: status, message: reason, errors: [{ reason }] } });
  async function fetch(url) {
    const u = new URL(url), p = Object.fromEntries(u.searchParams), method = u.pathname.split('/').pop();
    calls.push({ method, ...p });
    if (!ALL.includes(p.key)) return error(400, 'keyInvalid');
    if (method === 'search') {
      if (p.q === 'หมดโควตา') return error(403, 'quotaExceeded');
      if (p.q === 'พังกลางทาง') return error(500, 'backendError');
      await new Promise(r => setTimeout(r, 20)); // ให้เห็นผลตอนกดรัว
      return reply(200, { items: Array.from({ length: Number(p.maxResults) }, (_, i) => ({ id: { kind: 'youtube#video', videoId: vid(i + 1) }, snippet: { title: `เพลง ${i + 1} &amp; เพื่อน` } })) });
    }
    if (method === 'videos') return reply(200, { items: p.id.split(',').map((id, i) => ({
      id, snippet: { title: `เพลง ${Number(id.slice(1))} & เพื่อน`, channelTitle: 'ช่อง ' + i, thumbnails: { medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } }, liveBroadcastContent: 'none' },
      contentDetails: { duration: 'PT4M5S' }, status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true } })) });
    if (method === 'playlists') return reply(200, { items: [] });
    return error(404, 'notFound');
  }
  return { fetch, calls, count: m => calls.filter(c => c.method === m).length };
}

async function start(t, opts = {}) {
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'search-'));
  const api = fakeApi();
  const server = createApp({ pin: '1234', envKey: K.env, getTitle: async id => 'ชื่อ ' + id, dataFile: path.join(dir, 'data.json'), youtube: createYouTube({ fetch: api.fetch }), ...opts.app });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const text = await r.text();
    for (const k of ALL) assert.ok(!text.includes(k), 'response ต้องไม่มี API key: ' + url);
    return { status: r.status, data: JSON.parse(text), text };
  };
  const login = async () => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) });
    cookie = r.headers.get('set-cookie').split(';')[0];
  };
  const keys = async () => (await call('/api/admin/state')).data.youtubeKeys;
  return { call, login, keys, api, dir, base, logout: () => { cookie = ''; } };
}

test('ความยาวคลิป', () => {
  assert.equal(formatDuration('PT4M13S'), '4:13');
  assert.equal(formatDuration('PT1H2M3S'), '1:02:03');
  assert.equal(formatDuration('PT45S'), '0:45');
  assert.equal(formatDuration('P0D'), '');
  assert.equal(formatDuration('garbage'), '');
});

test('ลูกค้าค้นหาได้: search.list ครั้งเดียว 40 ผล หน้าลูกค้ามีช่องค้นหาและเครดิต', async t => {
  const s = await start(t);
  const r = await s.call('/api/search', { q: '  เพลง   รัก ' });
  assert.equal(r.status, 200, 'ลูกค้าไม่ต้องล็อกอิน');
  assert.equal(r.data.cached, false);
  assert.equal(s.api.count('search'), 1);
  assert.equal(s.api.count('videos'), 1, 'รายละเอียด 40 คลิปขอครั้งเดียว');
  const sc = s.api.calls.find(c => c.method === 'search');
  assert.deepEqual([sc.part, sc.q, sc.type, sc.videoEmbeddable, sc.maxResults, sc.pageToken], ['snippet', 'เพลง รัก', 'video', 'true', '40', undefined]);
  assert.deepEqual(r.data.results.map(x => x.videoId), Array.from({ length: 40 }, (_, i) => vid(i + 1)));
  assert.deepEqual(r.data.results[0], { videoId: vid(1), title: 'เพลง 1 & เพื่อน', channelTitle: 'ช่อง 0', thumbnail: `https://i.ytimg.com/vi/${vid(1)}/mqdefault.jpg`, duration: '4:05' });
  assert.equal((await s.call('/api/search', { q: 'ก' })).status, 400);

  const html = await (await fetch(s.base + '/')).text();
  assert.match(html, /id="search"/);
  assert.match(html, /\/search\.js/);
  assert.match(html, /วางลิงก์ YouTube/);
  assert.match(html, /Develop by ธันวา/);
  for (const f of ['/app.css', '/search.js']) assert.equal((await fetch(s.base + f)).status, 200, f);
  assert.equal((await fetch(s.base + '/../server.js')).status, 404);
});

test('แคช: คำเดิมไม่เรียกซ้ำ อยู่หลังรีสตาร์ต และกดรัวพร้อมกันยิงครั้งเดียว', async t => {
  const s = await start(t);
  await Promise.all([1, 2, 3, 4, 5].map(() => s.call('/api/search', { q: 'กดรัว' })));
  assert.equal(s.api.count('search'), 1, 'กดรัวพร้อมกัน = search.list ครั้งเดียว');
  const again = await s.call('/api/search', { q: 'กดรัว ' });
  assert.equal(again.data.cached, true);
  assert.equal(s.api.count('search'), 1);
  assert.ok(fs.existsSync(path.join(s.dir, 'search-cache.json')));

  const s2 = await start(t, { dir: s.dir });
  const r = await s2.call('/api/search', { q: 'กดรัว' });
  assert.deepEqual([r.data.cached, r.data.results.length, s2.api.count('search')], [true, 40, 0]);
});

test('ค้นในเพลงของร้านก่อน (เพลย์ลิสต์ที่บันทึกและที่เคยเปิด) ไม่เสียโควตา', async t => {
  const s = await start(t);
  await s.login();
  const p = (await s.call('/api/admin/playlist/create', { name: 'ร้าน' })).data.playlist;
  await s.call('/api/admin/playlist/add', { id: p.id, link: 'https://youtu.be/aaaaaaaaaaa' }); // ชื่อ "ชื่อ aaaaaaaaaaa"
  await s.call('/api/request', { name: 'โต๊ะ 2', link: 'https://youtu.be/bbbbbbbbbbb' });
  await s.call('/api/admin/next', { currentId: null }); // เปิดแล้วเข้าประวัติ
  s.logout();
  const r = await s.call('/api/search/local', { q: 'ชื่อ' });
  assert.deepEqual(r.data.results.map(x => [x.videoId, x.from]), [['aaaaaaaaaaa', 'เพลย์ลิสต์ ร้าน'], ['bbbbbbbbbbb', 'เคยเปิด']]);
  assert.equal(r.data.results[0].thumbnail, 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg');
  assert.deepEqual((await s.call('/api/search/local', { q: 'ชื่อ bbb' })).data.results.map(x => x.videoId), ['bbbbbbbbbbb']);
  assert.equal((await s.call('/api/search/local', { q: 'ไม่มีแน่นอน' })).data.results.length, 0);
  assert.equal(s.api.count('search'), 0);
});

test('นับโควตาแยกตาม key: นับครั้งที่ส่งจริงรวมที่ล้มเหลว แคชไม่นับ ลบแล้วเพิ่มใหม่นับต่อ', async t => {
  const s = await start(t);
  await s.login();
  const a = (await s.call('/api/admin/keys/add', { name: 'ทัน', key: K.a })).data.id;
  await s.call('/api/admin/keys/select', { id: a });
  await s.call('/api/search', { q: 'หนึ่ง' });
  await s.call('/api/search', { q: 'หนึ่ง' }); // แคช ไม่นับ
  assert.equal((await s.call('/api/search', { q: 'พังกลางทาง' })).status, 502); // ล้มเหลวหลังส่ง = นับ
  await s.call('/api/search', { q: 'สอง' });
  let kv = await s.keys();
  assert.deepEqual(kv.keys[0].usage, { used: 3, limit: 100, remaining: 97, exhausted: false });
  assert.deepEqual(kv.env.usage, { used: 0, limit: 100, remaining: 100, exhausted: false }, 'key อื่นแยกตัวนับ');
  assert.equal(s.api.count('search'), 3);
  assert.match(kv.resetThai, /\d{2}:\d{2} น\.$/);

  // บันทึกแยกตาม hash ไม่เก็บ key ซ้ำ
  const file = JSON.parse(fs.readFileSync(path.join(s.dir, 'api-keys.json'), 'utf8'));
  assert.deepEqual(file.usage[keyHash(K.a)].count, 3);
  assert.equal(JSON.stringify(file.usage).includes(K.a), false);

  // ลบแล้วเพิ่ม key เดิม: นับต่อ ไม่เริ่มใหม่
  await s.call('/api/admin/keys/delete', { id: a });
  const a2 = (await s.call('/api/admin/keys/add', { name: 'ทัน (ใหม่)', key: K.a })).data.id;
  kv = await s.keys();
  assert.equal(kv.keys.find(k => k.id === a2).usage.used, 3);

  // รีสตาร์ตแล้วยังอยู่
  const s2 = await start(t, { dir: s.dir });
  await s2.login();
  assert.equal((await s2.keys()).keys[0].usage.used, 3);
  // ลูกค้าไม่เห็นข้อมูลโควตา
  assert.ok(!/usage|remaining/.test((await s2.call('/api/state')).text));
});

test('Google แจ้งโควตาหมด: เหลือ 0 ทันที แจ้งภาษาไทย และไม่สลับ key เอง', async t => {
  const s = await start(t);
  await s.login();
  const a = (await s.call('/api/admin/keys/add', { name: 'ทัน', key: K.a })).data.id;
  await s.call('/api/admin/keys/add', { name: 'พี่ปู', key: K.b });
  await s.call('/api/admin/keys/select', { id: a });
  await s.call('/api/search', { q: 'ก่อนหมด' });
  const before = s.api.calls.length;
  const q = await s.call('/api/search', { q: 'หมดโควตา' });
  assert.equal(q.status, 429);
  assert.match(q.data.error, /^วันนี้ค้นหาครบแล้ว ค้นได้อีกครั้งเวลา \d{2}:\d{2} น\. ระหว่างนี้วางลิงก์เพลงในช่องค้นหาได้$/);
  assert.match(q.data.error, /วางลิงก์/);
  assert.ok(!/สลับ|key อื่น|บัญชีอื่น/.test(q.data.error), 'ห้ามชวนให้สลับบัญชี');
  assert.ok(s.api.calls.slice(before).every(c => c.key === K.a), 'ไม่ลองใช้ key อื่น');
  let kv = await s.keys();
  const ta = kv.keys.find(k => k.id === a);
  assert.deepEqual([ta.active, ta.usage.used, ta.usage.remaining, ta.usage.exhausted], [true, 2, 0, true]);
  assert.equal(kv.keys.find(k => k.id !== a).usage.remaining, 100);
  // ค้นสำเร็จอีกครั้ง (เช่น Google คืนโควตา) = เลิกแสดงว่าหมด
  await s.call('/api/search', { q: 'หลังหมด' });
  kv = await s.keys();
  assert.deepEqual([kv.keys.find(k => k.id === a).usage.exhausted, kv.keys.find(k => k.id === a).usage.remaining], [false, 97]);
});

test('รีเซ็ตเที่ยงคืน America/Los_Angeles รองรับเวลาออมแสง และแสดงเป็นเวลาไทย', async t => {
  // วันตามเวลาแปซิฟิก
  assert.equal(quotaDay(new Date('2026-11-28T07:59:59Z')), '2026-11-27'); // PST = UTC-8
  assert.equal(quotaDay(new Date('2026-11-28T08:00:00Z')), '2026-11-28');
  assert.equal(quotaDay(new Date('2026-07-01T06:59:59Z')), '2026-06-30'); // PDT = UTC-7
  assert.equal(quotaDay(new Date('2026-07-01T07:00:00Z')), '2026-07-01');
  // เที่ยงคืนครั้งถัดไป รวมวันเปลี่ยนเวลา (2026-03-08 และ 2026-11-01)
  const cases = [
    ['2026-11-27T12:00:00Z', '2026-11-28T08:00:00.000Z', '28 พ.ย. 15:00 น.'],
    ['2026-07-15T12:00:00Z', '2026-07-16T07:00:00.000Z', '16 ก.ค. 14:00 น.'],
    ['2026-03-07T12:00:00Z', '2026-03-08T08:00:00.000Z'], // ก่อนเปลี่ยน: ยังเป็น PST
    ['2026-03-08T12:00:00Z', '2026-03-09T07:00:00.000Z'], // วันที่เปลี่ยนเป็น PDT
    ['2026-10-31T12:00:00Z', '2026-11-01T07:00:00.000Z'], // ยังเป็น PDT
    ['2026-11-01T12:00:00Z', '2026-11-02T08:00:00.000Z'], // วันที่กลับเป็น PST
  ];
  for (const [now, expected, thai] of cases) {
    assert.equal(nextReset(new Date(now)).toISOString(), expected, now);
    if (thai) assert.equal(thaiTime(nextReset(new Date(now))), thai);
  }

  // ตัวนับเริ่มใหม่เมื่อข้ามวันแปซิฟิก
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reset-')), 'api-keys.json');
  let clock = new Date('2026-11-28T07:30:00Z'); // 23:30 PST ของ 27 พ.ย.
  const store = await openKeyStore(createFileStorage(file), { envKey: K.env, now: () => clock });
  store.countSearch(K.env); store.countSearch(K.env); store.markExhausted(K.env);
  assert.deepEqual(store.view().env.usage, { used: 2, limit: 100, remaining: 0, exhausted: true });
  assert.equal(store.view().resetAt, '2026-11-28T08:00:00.000Z');
  clock = new Date('2026-11-28T08:00:01Z'); // เลยเที่ยงคืนแปซิฟิก
  assert.deepEqual(store.view().env.usage, { used: 0, limit: 100, remaining: 100, exhausted: false });
  store.countSearch(K.env);
  await store.flush();
  // เปิดไฟล์ใหม่ (เหมือนรีสตาร์ต) วันเดียวกันยังเห็นค่าเดิม
  assert.equal((await openKeyStore(createFileStorage(file), { envKey: K.env, now: () => clock })).view().env.usage.used, 1);
});
