const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createApp, videoId } = require('../server');

test('อ่านลิงก์ YouTube', () => {
  assert.equal(videoId('https://youtu.be/dQw4w9WgXcQ?si=1'), 'dQw4w9WgXcQ');
  assert.equal(videoId('https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=1'), 'dQw4w9WgXcQ');
  assert.equal(videoId('https://evil.com/watch?v=dQw4w9WgXcQ'), null);
});

test('สิทธิ์ คิว เพลย์ลิสต์ และ PIN', async t => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'song-')), 'data.json');
  const server = createApp({ pin: '1234', dataFile, getTitle: async id => id });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json(), set: r.headers.get('set-cookie') };
  };
  const link = c => 'https://youtu.be/' + c.repeat(11);
  await call('/api/request', { link: link('a') });
  await call('/api/request', { link: link('b'), top: true });
  assert.deepEqual((await call('/api/state')).data.queue.map(s => s.videoId[0]), ['a', 'b']);
  for (const url of ['/api/admin/next', '/api/admin/queue/move', '/api/admin/playlist/create'])
    assert.equal((await call(url, {})).status, 401);
  assert.equal((await call('/api/admin/state')).status, 401);
  assert.equal((await call('/api/login', { pin: '0000' })).status, 401);
  cookie = (await call('/api/login', { pin: '1234' })).set.split(';')[0];
  await call('/api/admin/queue/add', { link: link('c'), top: true });
  assert.deepEqual((await call('/api/state')).data.queue.map(s => s.videoId[0]), ['c', 'a', 'b']);
  const pl = (await call('/api/admin/playlist/create', { name: 'x' })).data.playlist;
  await call('/api/admin/playlist/add', { id: pl.id, link: link('p') });
  await call('/api/admin/playlist/select', { id: pl.id });
  let current = null; const played = [];
  for (let i = 0; i < 4; i++) { current = (await call('/api/admin/next', { currentId: current?.id ?? null })).data.current; played.push(current.videoId[0]); }
  assert.deepEqual(played, ['c', 'a', 'b', 'p']);
  assert.equal((await call('/api/admin/next', { currentId: 999 })).data.current.id, current.id);
  assert.equal(JSON.parse(fs.readFileSync(dataFile)).playlists[0].songs.length, 1);
  cookie = '';
  for (let i = 0; i < 5; i++) await call('/api/login', { pin: '0000' });
  assert.equal((await call('/api/login', { pin: '1234' })).status, 429);
});
