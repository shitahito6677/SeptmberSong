const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createYouTube, playlistId } = require('../youtube');
const { createApp, videoId } = require('../server');

const KEY = 'TEST-KEY-should-never-leak';
const vid = i => 'v' + String(i).padStart(10, '0'); // videoId 11 ตัวอักษร

// YouTube Data API ปลอม: เพลย์ลิสต์ PLbig มี 120 รายการ (3 หน้า)
// 0–99 ปกติ, 100–104 ถูกลบ (videos.list ไม่คืน), 105–107 ส่วนตัว, 108–110 ฝังไม่ได้,
// 111–114 ซ้ำกับ 0–3, 115 ไม่มี videoId, 116–119 ปกติ
function fakeApi() {
  const calls = [];
  const videos = new Map();
  const items = [];
  const addVideo = (i, status = {}) => videos.set(vid(i), {
    id: vid(i), snippet: { title: 'เพลง ' + i, channelTitle: 'ช่อง ' + i, thumbnails: { medium: { url: `https://i.ytimg.com/vi/${vid(i)}/mqdefault.jpg` } } },
    contentDetails: { duration: 'PT3M' + String(i % 60).padStart(2, '0') + 'S' },
    status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true, ...status },
  });
  for (let i = 0; i < 120; i++) {
    if (i >= 111 && i <= 114) { items.push(vid(i - 111)); continue; }
    if (i === 115) { items.push(null); continue; }
    items.push(vid(i));
    if (i >= 100 && i <= 104) continue;
    addVideo(i, { privacyStatus: i >= 105 && i <= 107 ? 'private' : 'public', embeddable: !(i >= 108 && i <= 110) });
  }
  addVideo(200, { privacyStatus: 'unlisted' });
  const lists = { PLbig: items, PLsmall: [vid(0), vid(1), vid(200)] };
  const titles = { PLbig: 'เพลงร้านใหญ่', PLsmall: 'เพลงชุดเล็ก' };

  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const error = (status, reason, extra = {}) => reply(status, { error: { code: status, message: extra.message || reason, errors: [{ reason }], ...extra } });
  async function fetch(url) {
    const u = new URL(url), p = Object.fromEntries(u.searchParams), method = u.pathname.split('/').pop();
    calls.push({ method, ...p });
    if (p.key !== KEY) return error(400, 'badRequest', { message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] });
    if (method === 'search') return error(500, 'should-not-search');
    if (method === 'playlists') return reply(200, { items: p.id.split(',').filter(id => titles[id]).map(id => ({ id, snippet: { title: titles[id], channelTitle: 'เจ้าของ' }, status: { privacyStatus: 'public' }, contentDetails: { itemCount: lists[id].length } })) });
    if (method === 'playlistItems') {
      if (p.playlistId === 'PLquota') return error(403, 'quotaExceeded');
      if (p.playlistId === 'PLprivate') return error(403, 'playlistItemsNotAccessible');
      if (p.playlistId === 'PLdown') throw new Error('network down ' + url);
      const all = lists[p.playlistId];
      if (!all) return error(404, 'playlistNotFound');
      const start = Number(p.pageToken || 0), size = Math.min(Number(p.maxResults || 5), 50);
      const page = all.slice(start, start + size).map(v => ({ contentDetails: v ? { videoId: v } : {} }));
      return reply(200, { items: page, ...(start + size < all.length && { nextPageToken: String(start + size) }) });
    }
    if (method === 'videos') {
      const ids = p.id.split(',');
      if (ids.length > 50) return error(400, 'tooManyIds');
      return reply(200, { items: ids.filter(id => videos.has(id)).map(id => videos.get(id)) });
    }
    return error(404, 'notFound');
  }
  return { fetch, calls, lists, titles, count: m => calls.filter(c => c.method === m).length };
}

test('อ่านลิงก์เพลย์ลิสต์ทุกแบบ', () => {
  assert.equal(playlistId('https://www.youtube.com/playlist?list=PLabc_DEF-123'), 'PLabc_DEF-123');
  assert.equal(playlistId('https://youtube.com/playlist?list=PLabc&si=xyz'), 'PLabc');
  assert.equal(playlistId('https://music.youtube.com/playlist?list=OLAK5uy_abc'), 'OLAK5uy_abc');
  assert.equal(playlistId('ฟังอันนี้ https://m.youtube.com/playlist?list=PLabc'), 'PLabc');
  // ลิงก์ watch ที่มี list= และลิงก์จาก YouTube Music
  assert.equal(playlistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&index=3'), 'PLabc');
  assert.equal(playlistId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDCLAK5uy_x'), 'RDCLAK5uy_x');
  assert.equal(playlistId('https://youtu.be/dQw4w9WgXcQ?list=PLabc'), 'PLabc');
  // ช่องขอเพลงทีละเพลงยังมองลิงก์ watch ที่มี list= เป็นวิดีโอเพลงเดียว
  assert.equal(videoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc'), 'dQw4w9WgXcQ');
  for (const bad of ['https://evil.com/playlist?list=PLabc', 'https://www.youtube.com/playlist', 'https://www.youtube.com/playlist?list=<script>',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/@shop/playlists', 'ไม่ใช่ลิงก์'])
    assert.equal(playlistId(bad), null, bad);
});

test('ดึงครบทุกหน้า ข้ามคลิปลบ/ส่วนตัว/ฝังไม่ได้ ไม่ซ้ำ และมีรูปปก', async () => {
  const api = fakeApi(), yt = createYouTube({ key: KEY, fetch: api.fetch });
  const r = await yt.playlistVideos('PLbig');
  assert.deepEqual(r.videos.map(v => v.videoId), [...Array(100).keys(), 116, 117, 118, 119].map(vid));
  assert.deepEqual(r.videos[1], { videoId: vid(1), title: 'เพลง 1', channelTitle: 'ช่อง 1', thumbnail: `https://i.ytimg.com/vi/${vid(1)}/mqdefault.jpg`, duration: '3:01' });
  assert.deepEqual({ unavailable: r.unavailable, notEmbeddable: r.notEmbeddable, duplicates: r.duplicates, total: r.total },
    { unavailable: 5 + 3 + 1, notEmbeddable: 3, duplicates: 4, total: 120 });
  const pages = api.calls.filter(c => c.method === 'playlistItems');
  assert.deepEqual(pages.map(c => c.pageToken), [undefined, '50', '100']);
  assert.ok(pages.every(c => c.maxResults === '50' && c.playlistId === 'PLbig'));
  const vcalls = api.calls.filter(c => c.method === 'videos');
  assert.ok(vcalls.every(c => c.id.split(',').length <= 50 && c.part.includes('status')));
  assert.equal(vcalls.reduce((n, c) => n + c.id.split(',').length, 0), 115); // id ไม่ซ้ำ 0–110 และ 116–119 ส่งไปตรวจครั้งเดียว
  assert.equal(api.count('search'), 0, 'ดึงเพลย์ลิสต์ห้ามใช้ search.list');
});

test('ข้อผิดพลาดเป็นภาษาไทย (ส่วนตัว / Mix / ไม่พบ) และไม่หลุด API key', async () => {
  const api = fakeApi();
  const yt = createYouTube({ key: KEY, fetch: api.fetch });
  const cases = [
    [yt, 'PLnope', 404, /ไม่พบเพลย์ลิสต์/],
    [yt, 'PLprivate', 403, /ส่วนตัว/],
    [yt, 'PLquota', 429, /โควตา/],
    [yt, 'PLdown', 502, /เชื่อมต่อ YouTube ไม่ได้/],
    [yt, 'RDdQw4w9WgXcQ', 400, /Mix.*สร้างให้อัตโนมัติ/],
    [yt, 'WL', 400, /ดูภายหลัง/],
    [createYouTube({ key: 'wrong', fetch: api.fetch }), 'PLbig', 500, /ไม่ถูกต้อง/],
    [createYouTube({ key: '', fetch: api.fetch }), 'PLbig', 500, /ยังไม่มีบัญชีค้นหาเพลง/],
  ];
  for (const [client, id, status, msg] of cases) {
    await assert.rejects(client.playlistVideos(id), e => {
      assert.equal(e.status, status, id);
      assert.match(e.message, msg, id);
      assert.ok(!e.message.includes(KEY), 'ข้อความ error ต้องไม่มี key');
      return true;
    });
  }
  assert.ok(!api.calls.some(c => c.playlistId === 'WL'), '"ดูภายหลัง" ไม่ต้องเรียก API');
});

async function start(t, opts = {}) {
  const dataFile = opts.dataFile || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'song-')), 'data.json');
  const api = opts.api || fakeApi();
  const server = createApp({ pin: '1234', dataFile, getTitle: async id => 'ชื่อ ' + id, youtube: createYouTube({ fetch: api.fetch }), envKey: KEY });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const text = await r.text();
    assert.ok(!text.includes(KEY), 'ทุก response ต้องไม่มี API key: ' + url);
    return { status: r.status, data: JSON.parse(text), set: r.headers.get('set-cookie') };
  };
  const login = async () => { cookie = (await call('/api/login', { pin: '1234' })).set.split(';')[0]; };
  return { call, login, api, dataFile, state: async () => (await call('/api/admin/state')).data };
}
const listLink = id => 'https://www.youtube.com/playlist?list=' + id;

test('ดูเพลง → บันทึก: ลิงก์เดิมอัปเดตอันเดิม มีซิงก์ และอยู่หลังรีสตาร์ต', async t => {
  const s = await start(t);
  // ลูกค้าดู/บันทึกไม่ได้ และส่งลิงก์เพลย์ลิสต์มาขอเพลงไม่ได้
  for (const url of ['/api/admin/link/preview', '/api/admin/link/save', '/api/admin/link/play', '/api/admin/playlist/sync'])
    assert.equal((await s.call(url, { link: listLink('PLbig'), id: 1 })).status, 401, url);
  const guest = await s.call('/api/request', { link: listLink('PLbig') });
  assert.deepEqual([guest.status, /ทีละเพลง/.test(guest.data.error)], [400, true]);
  assert.equal(s.api.calls.length, 0);

  await s.login();
  const pv = await s.call('/api/admin/link/preview', { link: listLink('PLbig') });
  assert.equal(pv.status, 200);
  assert.deepEqual([pv.data.title, pv.data.channelTitle, pv.data.videos.length, pv.data.unavailable, pv.data.notEmbeddable, pv.data.savedId],
    ['เพลงร้านใหญ่', 'เจ้าของ', 104, 9, 3, null]);
  assert.ok(pv.data.videos.every(v => v.thumbnail && v.title));
  assert.equal(s.api.count('playlists'), 1, 'ชื่อเพลย์ลิสต์มาจาก playlists.list');
  assert.equal((await s.state()).playlists.length, 0, 'ดูเพลงอย่างเดียวยังไม่บันทึก');

  // บันทึกต่อจากดูเพลง ใช้ผลเดิม ไม่เรียก API ซ้ำ
  const before = s.api.calls.length;
  const saved = await s.call('/api/admin/link/save', { link: listLink('PLbig') });
  assert.equal(s.api.calls.length, before);
  assert.deepEqual([saved.data.created, saved.data.name, saved.data.songs, saved.data.unavailable, saved.data.notEmbeddable], [true, 'เพลงร้านใหญ่', 104, 9, 3]);
  let p = (await s.state()).playlists[0];
  assert.deepEqual([p.source.playlistId, p.source.url], ['PLbig', listLink('PLbig')]);
  assert.deepEqual(p.songs.slice(0, 2).map(x => [x.videoId, x.title]), [[vid(0), 'เพลง 0'], [vid(1), 'เพลง 1']]);
  const keepId = p.songs[1].id;

  // ลิงก์เดิมในรูปแบบอื่น (watch?v=...&list=) → อัปเดตอันเดิม ไม่สร้างซ้ำ
  await s.call('/api/admin/playlist/add', { id: p.id, link: 'https://youtu.be/' + vid(200) }); // เพลงที่แอดมินเพิ่มเอง
  s.api.lists.PLbig = [vid(1), vid(2), vid(116)];
  s.api.titles.PLbig = 'เพลงร้านใหญ่ (ใหม่)';
  const sync = await s.call('/api/admin/playlist/sync', { id: p.id });
  assert.deepEqual([sync.data.created, sync.data.added, sync.data.removed, sync.data.songs], [false, 0, 101, 4]);
  p = (await s.state()).playlists[0];
  assert.equal(p.name, 'เพลงร้านใหญ่ (ใหม่)');
  assert.deepEqual(p.songs.map(x => x.videoId), [vid(1), vid(2), vid(116), vid(200)], 'ตามลำดับต้นทาง แล้วต่อด้วยเพลงที่เพิ่มเอง');
  assert.equal(p.songs[0].id, keepId, 'เพลงเดิมคง id เดิม');

  const again = await s.call('/api/admin/link/save', { link: `https://www.youtube.com/watch?v=${vid(1)}&list=PLbig` });
  assert.equal(again.data.created, false);
  assert.equal((await s.state()).playlists.length, 1);
  assert.equal((await s.call('/api/admin/link/preview', { link: listLink('PLbig') })).data.savedId, p.id);

  // รีสตาร์ต: เพลย์ลิสต์ ชื่อเพลง และลิงก์ต้นทางยังอยู่
  const s2 = await start(t, { dataFile: s.dataFile });
  await s2.login();
  const after = (await s2.state()).playlists[0];
  assert.deepEqual([after.source.playlistId, after.songs.length], ['PLbig', 4]);
  assert.equal(s.api.count('search') + s2.api.count('search'), 0, 'ห้ามใช้ search.list');
});

test('เล่นครั้งนี้: เล่นได้เลยแต่ไม่บันทึก และคนขอเพลงยังมาก่อน', async t => {
  const s = await start(t);
  await s.login();
  const play = await s.call('/api/admin/link/play', { link: listLink('PLsmall') });
  assert.deepEqual([play.status, play.data.name, play.data.songs], [200, 'เพลงชุดเล็ก', 3]);
  let st = await s.state();
  assert.deepEqual([st.tempPlay.name, st.tempPlay.songs, st.playlists.length], ['เพลงชุดเล็ก', 3, 0]);
  assert.ok(!fs.readFileSync(s.dataFile, 'utf8').includes('เพลงชุดเล็ก'), 'ไม่บันทึกลงไฟล์');

  const next = async () => (await s.call('/api/admin/next', { currentId: (await s.state()).current?.id ?? null })).data.current;
  assert.deepEqual([(await next()).videoId, (await s.state()).currentLabel], [vid(0), 'จากเพลย์ลิสต์: เพลงชุดเล็ก']);
  await s.call('/api/request', { name: 'โต๊ะ 1', link: 'https://youtu.be/' + vid(50) });
  assert.equal((await next()).videoId, vid(50), 'คนขอมาก่อนเพลงอัตโนมัติ');
  assert.equal((await next()).videoId, vid(1));

  // เลือกเพลย์ลิสต์ที่บันทึกไว้ หรือกดหยุด = เลิกเล่นครั้งนี้
  await s.call('/api/admin/playlist/select', { id: null });
  st = await s.state();
  assert.equal(st.tempPlay, null);
  // รีสตาร์ตแล้วไม่มีเหลือ
  const s2 = await start(t, { dataFile: s.dataFile });
  await s2.login();
  await s2.call('/api/admin/link/play', { link: listLink('PLsmall') });
  const s3 = await start(t, { dataFile: s.dataFile });
  await s3.login();
  assert.equal((await s3.state()).tempPlay, null);
});

test('ลิงก์ผิด ส่วนตัว Mix และลิงก์วิดีโอเดี่ยว ขึ้นสาเหตุภาษาไทย', async t => {
  const s = await start(t);
  await s.login();
  const cases = [
    ['https://www.youtube.com/watch?v=' + vid(1), 400, /วิดีโอเพลงเดียว/],
    ['ไม่ใช่ลิงก์', 400, /ลิงก์เพลย์ลิสต์ไม่ถูกต้อง/],
    [listLink('PLprivate'), 403, /ส่วนตัว/],
    [listLink('PLnope'), 404, /ไม่พบเพลย์ลิสต์.*ส่วนตัว/],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', 400, /Mix/],
    [listLink('PLquota'), 429, /โควตา/],
  ];
  for (const [link, status, msg] of cases) {
    const r = await s.call('/api/admin/link/preview', { link });
    assert.equal(r.status, status, link);
    assert.match(r.data.error, msg, link);
  }
  const own = (await s.call('/api/admin/playlist/create', { name: 'ของร้าน' })).data.playlist;
  assert.match((await s.call('/api/admin/playlist/add', { id: own.id, link: listLink('PLbig') })).data.error, /เพิ่มเพลย์ลิสต์จากลิงก์/);
  assert.equal((await s.call('/api/admin/playlist/sync', { id: own.id })).status, 400);
  assert.equal((await s.state()).playlists.length, 1);
});
