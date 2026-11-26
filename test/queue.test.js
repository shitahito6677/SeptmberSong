const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createApp } = require('../server');
const { createYouTube } = require('../youtube');
const rotation = require('../rotation');

const KEY = 'AIzaSyQUEUEtestxxxxxxxxxxxxxxxxxxxxxxxxx';
const vid = n => 'q' + String(n).padStart(10, '0');

// YouTube ปลอมสำหรับ "เล่นครั้งนี้" (PLtemp มี 4 เพลง)
function fakeApi() {
  const calls = [];
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  async function fetch(url) {
    const u = new URL(url), p = Object.fromEntries(u.searchParams), m = u.pathname.split('/').pop();
    calls.push({ method: m, ...p });
    if (m === 'playlists') return reply({ items: [{ id: p.id, snippet: { title: 'ชั่วคราว' }, status: { privacyStatus: 'public' } }] });
    if (m === 'playlistItems') return reply({ items: [21, 22, 23, 24].map(n => ({ contentDetails: { videoId: vid(n) } })) });
    if (m === 'videos') return reply({ items: p.id.split(',').map(id => ({ id, snippet: { title: 'ชั่วคราว ' + id.slice(-2) }, status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true } })) });
    return { ok: false, status: 404, json: async () => ({}) };
  }
  return { fetch, calls };
}

async function start(t, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-'))) {
  const api = fakeApi();
  const server = createApp({ pin: '1234', envKey: KEY, dataFile: path.join(dir, 'data.json'), getTitle: async id => 'เพลง ' + id.slice(-2), youtube: createYouTube({ fetch: api.fetch }) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, data: JSON.parse(text), text };
  };
  const login = async () => {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) });
    cookie = r.headers.get('set-cookie').split(';')[0];
  };
  const state = async () => (await call('/api/admin/state')).data;
  const next = async () => (await call('/api/admin/next', { currentId: (await state()).current?.id ?? null })).data.current;
  // เพลย์ลิสต์ "ร้าน" 5 เพลง (q..01 – q..05)
  async function shopPlaylist(shuffle = false) {
    const p = (await call('/api/admin/playlist/create', { name: 'ร้าน' })).data.playlist;
    for (let n = 1; n <= 5; n++) await call('/api/admin/playlist/add', { id: p.id, link: 'https://youtu.be/' + vid(n) });
    await call('/api/admin/playlist/select', { id: p.id, shuffle });
    return p;
  }
  return { call, login, state, next, shopPlaylist, api, dir, logout: () => { cookie = ''; } };
}
const ids = items => items.map(x => x.videoId);

test('ลำดับ (unit): ตามลำดับ และโหมดสุ่มที่แสดงตรงกับที่เล่นจริง', () => {
  const songs = [1, 2, 3, 4, 5].map(n => ({ id: n }));
  const seq = rotation.newState(false);
  assert.deepEqual(rotation.upcoming(songs, seq).map(s => s.id), [1, 2, 3, 4, 5]);
  assert.equal(rotation.take(songs, seq).id, 1);
  assert.deepEqual(rotation.upcoming(songs, seq).map(s => s.id), [2, 3, 4, 5]);
  for (let i = 0; i < 4; i++) rotation.take(songs, seq);
  assert.deepEqual(rotation.upcoming(songs, seq).map(s => s.id), [1, 2, 3, 4, 5], 'เล่นครบรอบ = เริ่มรอบใหม่');

  for (let trial = 0; trial < 30; trial++) {
    const st = rotation.newState(true);
    rotation.reconcile(songs, st);
    const shown = rotation.upcoming(songs, st).map(s => s.id);
    assert.deepEqual([...shown].sort(), [1, 2, 3, 4, 5]);
    const played = shown.map(() => rotation.take(songs, st).id);
    assert.deepEqual(played, shown, 'เล่นตามที่แสดงทุกเพลง');
    const nextRound = rotation.upcoming(songs, st).map(s => s.id);
    assert.equal(nextRound.length, 5, 'เตรียมรอบถัดไปไว้แสดงล่วงหน้า');
    assert.notEqual(nextRound[0], played.at(-1), 'รอบใหม่ไม่เริ่มด้วยเพลงที่เพิ่งเล่น');
    assert.equal(rotation.take(songs, st).id, nextRound[0]);
  }
  // เพลงถูกลบ/เพิ่มระหว่างรอบ: ลำดับที่แสดงยังตรงกับที่เล่น
  const st = rotation.newState(true);
  rotation.reconcile(songs, st);
  const first = rotation.take(songs, st).id;
  const changed = songs.filter(s => s.id !== rotation.upcoming(songs, st)[0].id).concat({ id: 6 });
  rotation.reconcile(changed, st);
  const shown = rotation.upcoming(changed, st).map(s => s.id);
  assert.ok(shown.includes(6) && !shown.includes(first));
  assert.deepEqual(shown.map(() => rotation.take(changed, st).id), shown);
});

test('คิวผสมเพลย์ลิสต์: เพลงที่คนขอถัดไป แล้วเพลย์ลิสต์ต่อจากเดิม พร้อมป้ายชัดเจน', async t => {
  const s = await start(t);
  await s.login();
  await s.shopPlaylist();
  assert.equal((await s.next()).videoId, vid(1)); // กำลังเล่นเพลง 1 ของเพลย์ลิสต์
  assert.equal((await s.state()).currentLabel, 'จากเพลย์ลิสต์: ร้าน');

  await s.call('/api/request', { name: 'โต๊ะ 3', link: 'https://youtu.be/' + vid(50) });
  let up = (await s.state()).upcoming;
  assert.deepEqual(ids(up.items), [vid(50), vid(2), vid(3), vid(4), vid(5)]);
  assert.deepEqual(up.items.map(x => x.label), ['ลูกค้าขอ: โต๊ะ 3', 'จากเพลย์ลิสต์: ร้าน', 'จากเพลย์ลิสต์: ร้าน', 'จากเพลย์ลิสต์: ร้าน', 'จากเพลย์ลิสต์: ร้าน']);
  assert.deepEqual(up.source, { name: 'ร้าน', temp: false, shuffle: false });

  // แอดมินแทรกคิวแรก + ลูกค้าไม่ใส่ชื่อ
  await s.call('/api/admin/queue/add', { link: 'https://youtu.be/' + vid(60), top: true });
  await s.call('/api/request', { name: '   ', link: 'https://youtu.be/' + vid(70) });
  up = (await s.state()).upcoming;
  assert.deepEqual(ids(up.items).slice(0, 4), [vid(60), vid(50), vid(70), vid(2)]);
  assert.deepEqual(up.items.slice(0, 3).map(x => x.label), ['แอดมินเพิ่ม', 'ลูกค้าขอ: โต๊ะ 3', 'ลูกค้าขอ']);

  // เล่นจริงตามที่แสดง และเพลย์ลิสต์ไม่เริ่มใหม่หลังเพลงที่ขอ
  const shown = ids(up.items);
  const played = [];
  for (let i = 0; i < shown.length; i++) played.push((await s.next()).videoId);
  assert.deepEqual(played, shown);
  assert.equal((await s.next()).videoId, vid(1), 'ครบรอบแล้วเริ่มรอบใหม่');

  // แอดมินเพิ่มเพลงที่อยู่ในคิวแล้วซ้ำไม่ได้
  await s.call('/api/admin/queue/add', { link: 'https://youtu.be/' + vid(80) });
  assert.match((await s.call('/api/admin/queue/add', { link: 'https://youtu.be/' + vid(80) })).data.error, /อยู่ในคิวแล้ว/);
});

test('โหมดสุ่ม: ลำดับที่แสดงคือลำดับที่เล่นจริง ทั้งตอนมีคนขอแทรกและข้ามรอบ', async t => {
  const s = await start(t);
  await s.login();
  await s.shopPlaylist(true);
  const shown = ids((await s.state()).upcoming.items);
  assert.equal(shown.length, 5);
  assert.deepEqual(ids((await s.state()).upcoming.items), shown, 'ดูซ้ำแล้วลำดับไม่เปลี่ยน');
  assert.equal((await s.next()).videoId, shown[0]);
  await s.call('/api/request', { name: 'โต๊ะ 9', link: 'https://youtu.be/' + vid(90) });
  const up = ids((await s.state()).upcoming.items);
  assert.deepEqual(up, [vid(90), ...shown.slice(1)]);
  const played = [];
  for (let i = 0; i < up.length; i++) played.push((await s.next()).videoId);
  assert.deepEqual(played, up);
  const nextRound = ids((await s.state()).upcoming.items);
  assert.equal(nextRound.length, 5);
  assert.equal((await s.next()).videoId, nextRound[0]);

  // รีสตาร์ต: ลำดับที่เหลือยังเหมือนเดิม
  const before = ids((await s.state()).upcoming.items);
  const s2 = await start(t, s.dir);
  await s2.login();
  assert.deepEqual(ids((await s2.state()).upcoming.items), before);

  // เลือกเพลย์ลิสต์เดิมโหมดเดิม = เล่นต่อ / เปลี่ยนโหมด = เริ่มลำดับใหม่
  const p = (await s2.state()).playlists[0];
  await s2.call('/api/admin/playlist/select', { id: p.id, shuffle: true });
  assert.deepEqual(ids((await s2.state()).upcoming.items), before);
  await s2.call('/api/admin/playlist/select', { id: p.id, shuffle: false });
  assert.deepEqual(ids((await s2.state()).upcoming.items), [1, 2, 3, 4, 5].map(vid));
});

test('เล่นครั้งนี้ก็แสดงลำดับที่จะเล่น และลบเพลงออกจากเพลย์ลิสต์แล้วหายจากลำดับ', async t => {
  const s = await start(t);
  await s.login();
  const p = await s.shopPlaylist();
  await s.call('/api/admin/link/play', { link: 'https://www.youtube.com/playlist?list=PLtemp', shuffle: true });
  let up = (await s.state()).upcoming;
  assert.deepEqual([up.source.name, up.source.temp, up.items.length], ['ชั่วคราว', true, 4]);
  assert.ok(up.items.every(x => x.label === 'จากเพลย์ลิสต์: ชั่วคราว'));
  const shown = ids(up.items), played = [];
  for (let i = 0; i < 4; i++) played.push((await s.next()).videoId);
  assert.deepEqual(played, shown);

  // กลับไปเพลย์ลิสต์ของร้าน แล้วลบเพลง 2 ออก
  await s.call('/api/admin/playlist/select', { id: p.id, shuffle: false });
  const song2 = (await s.state()).playlists[0].songs.find(x => x.videoId === vid(2));
  await s.call('/api/admin/playlist/remove', { id: p.id, songId: song2.id });
  up = (await s.state()).upcoming;
  assert.deepEqual(ids(up.items), [1, 3, 4, 5].map(vid));
});

test('สิทธิ์ลูกค้า: API ลูกค้าไม่ส่งรายการเพลย์ลิสต์ที่รอเล่น', async t => {
  const s = await start(t);
  await s.login();
  await s.shopPlaylist();
  await s.next();
  await s.call('/api/request', { name: 'โต๊ะ 1', link: 'https://youtu.be/' + vid(40) });
  s.logout();
  const g = await s.call('/api/state');
  assert.deepEqual(Object.keys(g.data).sort(), ['current', 'queue']);
  assert.deepEqual(ids(g.data.queue), [vid(40)], 'เฉพาะคิวที่คนขอ');
  for (const n of [2, 3, 4, 5]) assert.ok(!g.text.includes(vid(n)), 'ห้ามมีเพลงในเพลย์ลิสต์ที่รอเล่น');
  assert.ok(!/upcoming|rotation|playlists/.test(g.text));
  assert.equal((await s.call('/api/admin/state')).status, 401);
});

test('วางลิงก์ในช่องค้นหา: ดูชื่อเพลงจากลิงก์โดยไม่ใช้โควตาค้นหา', async t => {
  const s = await start(t);
  const r = await s.call('/api/lookup', { link: 'https://www.youtube.com/watch?v=' + vid(7) + '&list=PLx' });
  assert.deepEqual(r.data.song, { videoId: vid(7), title: 'เพลง 07', thumbnail: `https://i.ytimg.com/vi/${vid(7)}/mqdefault.jpg` });
  assert.equal(s.api.calls.length, 0, 'ไม่เรียก YouTube Data API');
  assert.match((await s.call('/api/lookup', { link: 'https://www.youtube.com/playlist?list=PLx' })).data.error, /ทีละเพลง/);
  assert.equal((await s.call('/api/lookup', { link: 'ไม่ใช่ลิงก์' })).status, 400);
});
