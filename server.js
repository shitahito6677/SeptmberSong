// September — เว็บขอเพลง (ไม่ต้องติดตั้งแพ็กเกจเพิ่ม)
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { createYouTube, playlistId, videoThumb, YouTubeError } = require('./youtube');
const { openKeyStore, nextReset, thaiClock } = require('./keystore');
const { createFileStorage, createPgStorage, createPool } = require('./keystorage');
const { createAppFileStorage, createAppPgStorage } = require('./appstorage');
const rotation = require('./rotation');
const { createSearchCache } = require('./searchcache');
const { createMenu } = require('./menu');

function videoId(text) {
  try {
    const raw = String(text).trim();
    const u = new URL(raw.match(/https?:\/\/\S+/)?.[0] || raw);
    const h = u.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (h === 'youtube.com') id = u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1];
    return /^[\w-]{11}$/.test(id || '') ? id : null;
  } catch { return null; }
}
async function youtubeTitle(id) {
  try {
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=https://youtu.be/' + id, { signal: AbortSignal.timeout(5000) });
    return (await r.json()).title;
  } catch { return 'วิดีโอ ' + id; }
}
function lanIP() {
  const all = Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal);
  return (all.find(i => /^(192\.168|10\.|172\.)/.test(i.address)) || all[0])?.address || 'localhost';
}

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };
const PREVIEW_TTL = 10 * 60e3, HISTORY_MAX = 300, UPCOMING_SHOW = 30;
// ทำคำค้นให้เทียบกันได้: ตัวพิมพ์เล็ก ช่องว่างเดียว
const norm = s => String(s ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

// คำขอนี้มาทาง HTTPS หรือจากเครื่องตัวเอง (localhost) หรือไม่
// เชื่อ X-Forwarded-Proto เฉพาะตอนอยู่หลัง proxy ที่ไว้ใจได้ (เช่น Render) เพราะ client ปลอม header เองได้
function isSecureRequest(req, trustProxy) {
  if (req.socket.encrypted) return true;
  if (trustProxy) return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
}
function createApp({
  pin = process.env.ADMIN_PIN || '1234', dataFile = path.join(__dirname, 'data.json'), getTitle = youtubeTitle, port = 3000,
  youtube = createYouTube(), envKey = process.env.YOUTUBE_API_KEY || '',
  // ไฟล์เก็บบัญชีค้นหาเพลงและแคชค้นหา แยกจาก data.json (อยู่ใน .gitignore ทั้งคู่)
  keysFile = path.join(path.dirname(dataFile), 'api-keys.json'),
  // มี DATABASE_URL (Neon Postgres): เก็บข้อมูลร้าน บัญชี และตัวนับโควตาในฐานข้อมูลแทนไฟล์ ไม่หายเมื่อ Render รีสตาร์ต/deploy ใหม่
  databaseUrl = process.env.DATABASE_URL || '',
  pgPool = null, keyStorage = null, appStorage = null, // ใช้ในเทสต์: ส่งฐานข้อมูล/ที่เก็บมาเอง
  // ที่อยู่เว็บจริงสำหรับ QR (บน Render มี RENDER_EXTERNAL_URL ให้อัตโนมัติ)
  publicUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '',
  now = () => new Date(),
  cacheFile = path.join(path.dirname(dataFile), 'search-cache.json'),
  // ใช้เฉพาะย้าย key ที่เวอร์ชันก่อนเข้ารหัสไว้ใน data.json ไม่ต้องตั้งก็ได้
  legacySecret = process.env.ENCRYPTION_SECRET,
  trustProxy = process.env.TRUST_PROXY === '1' || !!process.env.RENDER,
  // เมนูอาหาร: ไม่มี DATABASE_URL = เก็บใน menu.json และโฟลเดอร์ menu-images ข้าง data.json
  menuFile = path.join(path.dirname(dataFile), 'menu.json'), menuImageDir = path.join(path.dirname(dataFile), 'menu-images'),
  menuSeedFile = path.join(__dirname, 'menu-seed.json'), menuStorage = null,
} = {}) {
  // ---------- ที่เก็บข้อมูล: ฐานข้อมูล (มี DATABASE_URL) หรือไฟล์ ----------
  // ครั้งแรกที่ใช้ฐานข้อมูล ระบบย้าย data.json และ api-keys.json เดิมเข้าไปให้เอง (ไม่ทับข้อมูลที่มีอยู่ ไม่ลบไฟล์)
  const pool = pgPool || (databaseUrl ? createPool(databaseUrl) : null);
  const appStore = appStorage || (pool ? createAppPgStorage(pool, { importFile: dataFile }) : createAppFileStorage(dataFile));
  const storage = keyStorage || (pool ? createPgStorage(pool, { importFile: keysFile }) : createFileStorage(keysFile));
  let db = { nextId: 1, queue: [], current: null, playlists: [], activePlaylist: null, shuffle: false, rotation: null, history: [] };
  // บันทึกตามลำดับ และจะไม่บันทึกเลยจนกว่าจะโหลดข้อมูลเดิมสำเร็จ (ต่อฐานข้อมูลไม่ได้ = ไม่เขียนข้อมูลว่างทับของเดิม)
  let dbLoaded = false, dbChain = Promise.resolve(), dbFailed = null;
  const save = () => {
    if (!dbLoaded) return;
    const snapshot = JSON.parse(JSON.stringify(db));
    dbChain = dbChain.then(() => appStore.save(snapshot)).catch(e => { dbFailed ||= e; console.error('บันทึกข้อมูลร้านไม่สำเร็จ:', e.message); });
  };
  const flushDb = async () => { await dbChain; if (dbFailed) { dbFailed = null; fail(503, 'บันทึกข้อมูลไม่สำเร็จ ลองใหม่อีกครั้ง'); } };
  const sessions = new Set(), attempts = new Map();
  const searchCache = createSearchCache(cacheFile);
  // "เล่นครั้งนี้": เพลย์ลิสต์ชั่วคราวในหน่วยความจำ ไม่บันทึกลงไฟล์ (รีสตาร์ตแล้วหาย)
  let tempPlay = null;
  const previews = new Map(); // ผล "ดูเพลง" ล่าสุด ใช้ต่อกับ "บันทึก"/"เล่นครั้งนี้" ได้โดยไม่ต้องเรียก API ซ้ำ

  // ---------- โหลดข้อมูลร้านและบัญชีค้นหาเพลง ----------
  let keys = null;
  const ready = (async () => {
    // ไฟล์/ข้อมูลเสียหรือต่อฐานข้อมูลไม่ได้ = หยุด ไม่เริ่มใหม่ทับเพลย์ลิสต์เดิม
    const loaded = await appStore.load();
    if (loaded) db = { ...db, ...loaded };
    delete db.channelSource; delete db.cursor; // ระบบ @handle และตัวชี้ลำดับแบบเก่าถูกเอาออกแล้ว
    dbLoaded = true;
    keys = await openKeyStore(storage, { envKey, now });
    if (Array.isArray(db.apiKeys)) {
      // เวอร์ชันก่อนเก็บ key แบบเข้ารหัสไว้ใน data.json: ย้ายไปที่เก็บบัญชี แล้วลบออกจาก data.json
      keys.migrateLegacy(db.apiKeys, db.activeKeyId, legacySecret);
      await keys.flush();
      delete db.apiKeys; delete db.activeKeyId; delete db.envKeyStatus;
      save();
      await flushDb();
    }
  })();
  const menu = createMenu({ pool, file: menuFile, imageDir: menuImageDir, seedFile: menuSeedFile, publicUrl, storage: menuStorage, after: ready });
  // โหลดไม่สำเร็จ: ไม่เริ่มทำงานเลย (ไม่เขียนข้อมูลว่างทับของเดิม) ข้อความไม่มี URL หรือรหัสผ่าน
  ready.catch(e => console.error('เปิดที่เก็บข้อมูลไม่สำเร็จ:', e.message));
  // เรียก YouTube ด้วย key ที่เลือกอยู่ โควตาหมดให้จดไว้เพื่อแจ้งเตือน แต่ไม่สลับไปใช้ key อื่นเอง
  // Google ตอบว่าโควตาหมด = แสดงเหลือ 0 ทันที (ไม่สลับ key ให้ แอดมินเลือกเองเท่านั้น)
  async function useYouTube(fn, { search = false } = {}) {
    const { key } = keys.active();
    try {
      const r = await fn(key);
      if (search) keys.markOk(key); // ค้นได้แล้ว แปลว่าโควตาค้นหายังไม่หมด
      return r;
    } catch (e) {
      if (!(e instanceof YouTubeError)) throw e;
      if (e.kind === 'quota') keys.markExhausted(key);
      fail(e.status, e.message);
    }
  }

  const findPlaylist = id => db.playlists.find(p => p.id === id) || fail(404, 'ไม่พบเพลย์ลิสต์');
  const queueIndex = id => { const i = db.queue.findIndex(s => s.id === id); return i >= 0 ? i : fail(404, 'ไม่พบเพลงในคิว'); };
  const needVideo = link => videoId(link) ||
    fail(400, playlistId(link) ? 'ลิงก์นี้เป็นเพลย์ลิสต์ ส่งได้ทีละเพลง ให้วางลิงก์วิดีโอแทน' : 'ลิงก์ YouTube ไม่ถูกต้อง');
  async function newSong(link, name) {
    const id = needVideo(link);
    return { id: db.nextId++, videoId: id, name, title: await getTitle(id) };
  }

  // ---------- เพลย์ลิสต์จากลิงก์ ----------
  const needList = link => playlistId(link) || fail(400, videoId(link)
    ? 'ลิงก์นี้เป็นวิดีโอเพลงเดียว ไม่มีเพลย์ลิสต์ติดมา ให้เพิ่มที่แท็บคิว หรือวางลิงก์ที่มี list='
    : 'ลิงก์เพลย์ลิสต์ไม่ถูกต้อง วางลิงก์ที่มี list= เช่น https://www.youtube.com/playlist?list=...');
  // อ่านชื่อด้วย playlists.list และเพลงทุกหน้าด้วย playlistItems.list (ไม่ใช้ search.list)
  async function fetchList(listId, { fresh = false } = {}) {
    const hit = previews.get(listId);
    if (!fresh && hit && Date.now() - hit.at < PREVIEW_TTL) return hit.data;
    const info = await useYouTube(key => youtube.playlistsInfo([listId], key));
    const r = await useYouTube(key => youtube.playlistVideos(listId, key));
    const meta = info.get(listId) || { title: listId, channelTitle: '' };
    const data = { playlistId: listId, title: meta.title, channelTitle: meta.channelTitle, ...r };
    previews.set(listId, { at: Date.now(), data });
    if (previews.size > 20) previews.delete(previews.keys().next().value);
    return data;
  }
  const savedFor = listId => db.playlists.find(p => p.source?.playlistId === listId) || null;
  // บันทึก/ซิงก์เป็นเพลย์ลิสต์ในระบบ จับคู่ด้วย playlistId ต้นทาง ลิงก์เดิมจึงอัปเดตอันเดิม ไม่สร้างซ้ำ
  // เพลงจากต้นทางเรียงตามต้นทาง (เพลงเดิมคง id เดิม) เพลงที่แอดมินเพิ่มเองต่อท้ายไว้ไม่หาย
  function saveSource(d) {
    let p = savedFor(d.playlistId);
    const created = !p;
    if (!p) { p = { id: db.nextId++, name: '', songs: [] }; db.playlists.push(p); }
    p.name = String(d.title || d.playlistId).slice(0, 50);
    const old = new Map(p.songs.filter(s => s.fromSource).map(s => [s.videoId, s]));
    const fresh = d.videos.map(v => old.has(v.videoId) ? { ...old.get(v.videoId), title: v.title }
      : { id: db.nextId++, videoId: v.videoId, name: 'เพลย์ลิสต์', title: v.title, fromSource: true });
    const inSource = new Set(fresh.map(s => s.videoId));
    p.songs = [...fresh, ...p.songs.filter(s => !s.fromSource && !inSource.has(s.videoId))];
    p.source = { type: 'youtube', playlistId: d.playlistId, url: 'https://www.youtube.com/playlist?list=' + d.playlistId, syncedAt: Date.now() };
    return {
      id: p.id, playlistId: d.playlistId, name: p.name, created, songs: p.songs.length,
      added: fresh.filter(s => !old.has(s.videoId)).length, removed: [...old.keys()].filter(v => !inSource.has(v)).length,
      unavailable: d.unavailable, notEmbeddable: d.notEmbeddable,
    };
  }

  // ---------- ค้นหา ----------
  // ค้นในเพลงที่บันทึกและประวัติก่อน (ไม่ใช้โควตา) ทุกคำต้องอยู่ในชื่อเพลง
  function localSearch(q) {
    const words = norm(q).split(' ');
    const out = new Map();
    const consider = (s, from) => {
      if (out.size >= 20 || out.has(s.videoId) || !words.every(w => norm(s.title).includes(w))) return;
      out.set(s.videoId, { videoId: s.videoId, title: s.title, thumbnail: videoThumb(s.videoId), from });
    };
    for (const p of db.playlists) for (const s of p.songs) consider(s, 'เพลย์ลิสต์ ' + p.name);
    for (const s of db.history) consider(s, 'เคยเปิด');
    return [...out.values()];
  }
  // ค้นใน YouTube: ค้น 1 ครั้ง = search.list 1 ครั้ง (40 ผล) แคชลงไฟล์ คำค้นเดิมไม่เสียโควตาซ้ำ
  // กดรัว ๆ ด้วยคำเดิมพร้อมกัน ใช้คำขอเดียวกัน ไม่ยิงซ้ำ
  const inflight = new Map();
  async function youtubeSearch(q) {
    const id = norm(q), hit = searchCache.get(id);
    if (hit) return { results: hit, cached: true };
    if (inflight.has(id)) return inflight.get(id);
    const job = (async () => {
      let results;
      try { results = await useYouTube(key => youtube.searchVideos(q, key, { onRequest: () => keys.countSearch(key) }), { search: true }); }
      catch (e) {
        // ห้ามชวนให้สลับบัญชี บอกแค่เวลาที่ค้นได้อีกครั้ง และให้วางลิงก์แทน
        if (e.code === 429) fail(429, `วันนี้ค้นหาครบแล้ว ค้นได้อีกครั้งเวลา ${thaiClock(nextReset())} น. ระหว่างนี้วางลิงก์เพลงในช่องค้นหาได้`);
        throw e;
      }
      searchCache.set(id, results);
      return { results, cached: false };
    })().finally(() => inflight.delete(id));
    inflight.set(id, job);
    return job;
  }
  const searchText = b => {
    const q = String(b.q ?? '').trim().replace(/\s+/g, ' ').slice(0, 100);
    return q.length >= 2 ? q : fail(400, 'พิมพ์คำค้นอย่างน้อย 2 ตัวอักษร');
  };

  // ---------- เลือกเพลงถัดไป: คิวที่คนขอ > เล่นครั้งนี้ > เพลย์ลิสต์ที่เลือก ----------
  // แหล่งเพลงอัตโนมัติตอนนี้ พร้อมสถานะลำดับการเล่น (กำหนดล่วงหน้า รวมโหมดสุ่ม)
  function autoSource() {
    if (tempPlay) return { songs: tempPlay.songs, st: tempPlay.rotation, name: tempPlay.name, temp: true };
    const p = db.playlists.find(x => x.id === db.activePlaylist);
    if (!p) return null;
    if (db.rotation?.playlistId !== p.id) db.rotation = { playlistId: p.id, ...rotation.newState(db.shuffle) };
    return { songs: p.songs, st: db.rotation, name: p.name, temp: false };
  }
  function pickNext() {
    if (db.queue.length) return db.queue.shift();
    const src = autoSource();
    const s = src && rotation.take(src.songs, src.st);
    if (!s) return null;
    const { fromSource, ...song } = s;
    return { ...song, id: db.nextId++, name: 'เพลย์ลิสต์', by: 'playlist', from: src.name };
  }
  // ป้ายบอกที่มาของเพลง
  const labelOf = s => s.by === 'playlist' || s.name === 'เพลย์ลิสต์' || s.name === 'เล่นครั้งนี้' ? 'จากเพลย์ลิสต์: ' + (s.from || 'เพลย์ลิสต์')
    : s.by === 'admin' || s.name === 'แอดมิน' ? 'แอดมินเพิ่ม' : 'ลูกค้าขอ' + (s.name && s.name !== 'ลูกค้า' ? ': ' + s.name : '');
  // ลำดับที่จะเล่นจริง (สำหรับแอดมินเท่านั้น): คิวที่คนขอก่อน แล้วต่อด้วยเพลงที่เหลือในเพลย์ลิสต์
  function upcomingView() {
    const items = db.queue.map(s => ({ id: s.id, videoId: s.videoId, title: s.title, kind: 'queue', label: labelOf(s) }));
    const src = autoSource();
    let more = 0;
    if (src) {
      if (rotation.reconcile(src.songs, src.st)) save();
      const auto = rotation.upcoming(src.songs, src.st);
      more = Math.max(0, auto.length - UPCOMING_SHOW);
      items.push(...auto.slice(0, UPCOMING_SHOW).map(s => ({ videoId: s.videoId, title: s.title, kind: 'auto', label: 'จากเพลย์ลิสต์: ' + src.name })));
    }
    return { items, more, source: src && { name: src.name, temp: src.temp, shuffle: src.st.shuffle } };
  }
  function remember(song) {
    if (!song) return;
    db.history = [{ videoId: song.videoId, title: song.title, at: Date.now() }, ...db.history.filter(h => h.videoId !== song.videoId)].slice(0, HISTORY_MAX);
  }

  const publicRoutes = {
    async '/api/request'(b) {
      const vid = needVideo(b.link);
      const check = () => {
        if (db.queue.length >= 50) fail(400, 'คิวเต็มแล้ว');
        if (db.current?.videoId === vid || db.queue.some(s => s.videoId === vid)) fail(400, 'เพลงนี้อยู่ในคิวแล้ว');
      };
      check();
      // รับแค่ชื่อกับลิงก์ และต่อท้ายคิวเสมอ ลูกค้าจึงลัดคิวไม่ได้
      const song = { ...await newSong(b.link, String(b.name || '').trim().slice(0, 30) || 'ลูกค้า'), by: 'guest' };
      check();
      db.queue.push(song);
      return { song };
    },
    // ค้นหา (ลูกค้าและแอดมิน): ค้นในเพลงของร้านก่อน (ไม่เสียโควตา) แล้วค่อยค้นใน YouTube
    '/api/search/local': b => ({ results: localSearch(searchText(b)) }),
    '/api/search': b => youtubeSearch(searchText(b)),
    // วางลิงก์ในช่องค้นหา: ดูชื่อเพลงจากลิงก์ (oEmbed) ไม่ใช้โควตาค้นหา
    '/api/lookup': async b => { const id = needVideo(b.link); return { song: { videoId: id, title: await getTitle(id), thumbnail: videoThumb(id) } }; },
  };
  const adminRoutes = {
    '/api/admin/next'(b) {
      // ตรวจ id กันกดซ้ำหรือสองเครื่องสั่งพร้อมกันจนข้ามสองเพลง
      if ((db.current?.id ?? null) === (b.currentId ?? null)) { db.current = pickNext(); remember(db.current); }
      return { current: db.current };
    },
    '/api/admin/queue/add': async b => {
      const s = { ...await newSong(b.link, 'แอดมิน'), by: 'admin' };
      if (db.current?.videoId === s.videoId || db.queue.some(x => x.videoId === s.videoId)) fail(400, 'เพลงนี้อยู่ในคิวแล้ว');
      b.top ? db.queue.unshift(s) : db.queue.push(s);
      return { song: s };
    },
    '/api/admin/queue/remove': b => { db.queue.splice(queueIndex(b.id), 1); },
    '/api/admin/queue/move': b => {
      const i = queueIndex(b.id), [s] = db.queue.splice(i, 1);
      const to = b.to === 'top' ? 0 : b.to === 'up' ? Math.max(0, i - 1) : i + 1;
      db.queue.splice(to, 0, s);
    },
    '/api/admin/playlist/create': b => {
      const name = String(b.name || '').trim().slice(0, 50) || fail(400, 'ใส่ชื่อเพลย์ลิสต์');
      const p = { id: db.nextId++, name, songs: [] }; db.playlists.push(p); return { playlist: p };
    },
    '/api/admin/playlist/delete': b => { findPlaylist(b.id); db.playlists = db.playlists.filter(p => p.id !== b.id); if (db.activePlaylist === b.id) db.activePlaylist = null; },
    '/api/admin/playlist/add': async b => {
      findPlaylist(b.id);
      if (!videoId(b.link) && playlistId(b.link)) fail(400, 'ลิงก์นี้เป็นเพลย์ลิสต์ ให้วางในช่อง "เพิ่มเพลย์ลิสต์จากลิงก์" ด้านบน');
      const song = await newSong(b.link, 'เพลย์ลิสต์'), p = findPlaylist(b.id);
      if (p.songs.some(s => s.videoId === song.videoId)) fail(400, 'เพลงนี้อยู่ในเพลย์ลิสต์แล้ว');
      p.songs.push(song);
      return { song, playlist: p.name };
    },
    '/api/admin/playlist/remove': b => { const p = findPlaylist(b.id); p.songs = p.songs.filter(s => s.id !== b.songId); },
    '/api/admin/playlist/select': b => {
      if (b.id !== null) findPlaylist(b.id);
      // เปลี่ยนเพลย์ลิสต์หรือโหมดสุ่ม = เริ่มลำดับใหม่ เลือกอันเดิมโหมดเดิม = เล่นต่อจากเดิม
      if (db.activePlaylist !== b.id || db.shuffle !== !!b.shuffle) db.rotation = null;
      db.activePlaylist = b.id; db.shuffle = !!b.shuffle;
      tempPlay = null; // เลือกเพลย์ลิสต์ที่บันทึกไว้ = เลิกเล่นครั้งนี้
    },
    '/api/admin/playlist/sync': async b => {
      const p = findPlaylist(b.id);
      if (!p.source?.playlistId) fail(400, 'เพลย์ลิสต์นี้ไม่ได้เพิ่มจากลิงก์ YouTube จึงซิงก์ไม่ได้');
      const d = await fetchList(p.source.playlistId, { fresh: true });
      return saveSource(d);
    },

    // ---------- เพิ่มเพลย์ลิสต์จากลิงก์: ดูเพลง / บันทึก / เล่นครั้งนี้ ----------
    '/api/admin/link/preview': async b => {
      const d = await fetchList(needList(b.link));
      return { ...d, savedId: savedFor(d.playlistId)?.id ?? null };
    },
    '/api/admin/link/save': async b => saveSource(await fetchList(needList(b.link))),
    '/api/admin/link/play': async b => {
      const d = await fetchList(needList(b.link));
      if (!d.videos.length) fail(400, 'เพลย์ลิสต์นี้ไม่มีเพลงที่เล่นได้');
      tempPlay = { playlistId: d.playlistId, name: d.title, rotation: rotation.newState(b.shuffle),
        songs: d.videos.map((v, i) => ({ id: 't' + i, videoId: v.videoId, title: v.title })) };
      return { name: d.title, songs: d.videos.length, unavailable: d.unavailable, notEmbeddable: d.notEmbeddable };
    },

    // ---------- YouTube API key ----------
    '/api/admin/keys/add'(b, req) {
      // ไม่รับ key ผ่าน HTTP ธรรมดาจากเครื่องอื่น เพราะ key จะวิ่งในเครือข่ายแบบไม่เข้ารหัส
      if (!isSecureRequest(req, trustProxy)) fail(403, 'เพิ่มบัญชีได้เฉพาะตอนเปิดหน้าแอดมินบนเครื่องที่รันเซิร์ฟเวอร์ (localhost) หรือผ่าน HTTPS');
      return { id: keys.add({ name: b.name, key: b.key, replaceId: b.replaceId ?? null }) };
    },
    '/api/admin/keys/rename': b => { keys.rename(b.id, b.name); },
    '/api/admin/keys/delete': b => { keys.remove(b.id); },
    '/api/admin/keys/select': b => { keys.select(b.id ?? null); },
    '/api/admin/keys/test': async b => {
      const { key, status } = keys.keyFor(b.id ?? null);
      const r = await youtube.checkKey(key);
      keys.recordTest(key, status, r.result);
      return r;
    },
  };

  const send = (res, code, data, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(data)); };
  const page = (res, file, type = 'text/html; charset=utf-8') => {
    res.writeHead(200, { 'Content-Type': type, 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' });
    res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
  };
  // ไฟล์ร่วมของทั้งสองหน้า (กำหนดชื่อตายตัว ไม่อ่านไฟล์ตาม path ที่ส่งมา)
  const assets = { '/app.css': ['app.css', 'text/css; charset=utf-8'], '/search.js': ['search.js', 'text/javascript; charset=utf-8'],
    '/menu-theme.css': ['menu-theme.css', 'text/css; charset=utf-8'], '/menu-admin.css': ['menu-admin.css', 'text/css; charset=utf-8'],
    '/menu-admin.js': ['menu-admin.js', 'text/javascript; charset=utf-8'] };
  // ข้อมูลเกินขนาด: อ่านทิ้งจนจบแล้วตอบ 413 (ไม่เก็บไว้ในหน่วยความจำ)
  const readBody = (req, limit = 4000) => new Promise((ok, no) => {
    let b = '', over = false;
    req.setEncoding('utf8');
    req.on('data', c => { if (over) return; b += c; if (b.length > limit) { over = true; b = ''; } });
    req.on('error', no);
    req.on('end', () => {
      if (over) return no(new HttpError(413, 'ข้อมูลใหญ่เกินไป'));
      try { const v = JSON.parse(b); ok(v && typeof v === 'object' ? v : {}); } catch { ok({}); }
    });
  });
  const token = req => (req.headers.cookie || '').match(/(?:^|;\s*)sid=([a-f0-9]{48})/)?.[1];

  const server = http.createServer(async (req, res) => {
    try {
      const url = req.url.split('?')[0], admin = sessions.has(token(req));
      // ทุก API รอให้โหลดข้อมูลเสร็จก่อน (หน้าเว็บโหลดได้เลย แล้วจะขึ้น "กำลังเชื่อมต่อ" เอง)
      if (url.startsWith('/api/'))
        await ready.catch(() => fail(503, 'ระบบยังเชื่อมต่อที่เก็บข้อมูลไม่ได้ ลองใหม่อีกครั้ง'));
      if (req.method === 'GET') {
        if (url === '/') return page(res, 'guest.html');
        if (url === '/admin') return page(res, 'admin.html');
        if (Object.hasOwn(assets, url)) return page(res, ...assets[url]);
        if (url === '/menu/admin') return page(res, 'menu-admin.html');
        // หน้าคิดบิลแบบซ่อน: ไม่มีลิงก์จากที่ไหน ไม่อยู่ใน robots.txt ต้องเข้าสู่ระบบแอดมิน
        if (url === '/cal' || url === '/cal/') return menu.calPage(res, admin);
        if (url === '/api/cal/state') {
          if (!admin) return send(res, 401, { error: 'กรุณาเข้าสู่ระบบ' }, menu.HIDDEN);
          return send(res, 200, await menu.handleCal(url, {}), menu.HIDDEN);
        }
        if (await menu.handleGet(req, res, url, send)) return;
        if (url === '/api/menu/admin/state') return send(res, 200, admin ? await menu.adminState(req) : fail(401, 'กรุณาเข้าสู่ระบบ'));
        if (url === '/api/state') return send(res, 200, { current: db.current, queue: db.queue });
        if (url === '/api/admin/state') {
          if (!admin) fail(401, 'กรุณาเข้าสู่ระบบ');
          // key อยู่คนละไฟล์กับ db จึงไม่หลุดมาที่นี่ ส่งไปแค่ชื่อและสถานะ (ประวัติไม่ต้องส่งทุกรอบ)
          const { history, rotation: _r, ...rest } = db;
          return send(res, 200, {
            ...rest, upcoming: upcomingView(), currentLabel: db.current && labelOf(db.current), youtubeKeys: keys.view(), guestUrl: publicUrl ? publicUrl.replace(/\/+$/, '') + '/' : `http://${lanIP()}:${port}/`, publicUrl: !!publicUrl,
            tempPlay: tempPlay && { playlistId: tempPlay.playlistId, name: tempPlay.name, songs: tempPlay.songs.length, shuffle: tempPlay.rotation.shuffle },
          });
        }
        fail(404, 'ไม่พบหน้า');
      }
      // บังคับ JSON เพื่อกันเว็บอื่นส่งฟอร์มมาสั่งงาน
      if (req.method !== 'POST' || !(req.headers['content-type'] || '').startsWith('application/json')) fail(404, 'ไม่พบหน้า');
      // เมนูอาหาร: ทุกคำสั่งแก้ไขต้องเข้าสู่ระบบก่อน (ตรวจก่อนอ่านข้อมูล จะได้ไม่ต้องรับรูปจากคนที่ไม่ได้เข้าสู่ระบบ)
      if (url.startsWith('/api/menu/')) {
        if (!url.startsWith('/api/menu/admin/')) fail(404, 'ไม่พบหน้า');
        if (!admin) fail(401, 'กรุณาเข้าสู่ระบบ');
        const b = await readBody(req, url === '/api/menu/admin/image' ? 800_000 : 200_000);
        return send(res, 200, await menu.handleAdminPost(url, b));
      }
      if (url.startsWith('/api/cal/')) {
        if (!admin) return send(res, 401, { error: 'กรุณาเข้าสู่ระบบ' }, menu.HIDDEN);
        return send(res, 200, await menu.handleCal(url, await readBody(req, 64_000)), menu.HIDDEN);
      }
      const body = await readBody(req);
      if (url === '/api/login') {
        const ip = req.socket.remoteAddress, now = Date.now();
        let a = attempts.get(ip);
        if (!a || now > a.until) a = { count: 0, until: now + 5 * 60000 };
        if (a.count >= 5) fail(429, 'ใส่ผิดหลายครั้ง รอ 5 นาที');
        if (String(body.pin) !== pin) { a.count++; attempts.set(ip, a); fail(401, 'PIN ไม่ถูกต้อง'); }
        attempts.delete(ip);
        const sid = crypto.randomBytes(24).toString('hex'); sessions.add(sid);
        return send(res, 200, { ok: true }, { 'Set-Cookie': `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400` });
      }
      if (url === '/api/logout') { sessions.delete(token(req)); return send(res, 200, { ok: true }); }
      let handler = Object.hasOwn(publicRoutes, url) ? publicRoutes[url] : null;
      if (!handler && url.startsWith('/api/admin/')) {
        if (!admin) fail(401, 'กรุณาเข้าสู่ระบบ');
        if (Object.hasOwn(adminRoutes, url)) handler = adminRoutes[url];
      }
      if (!handler) fail(404, 'ไม่พบหน้า');
      const result = await handler(body, req);
      save();
      await flushDb();    // บันทึกข้อมูลร้านให้เสร็จก่อนตอบ
      await keys.flush(); // บันทึกบัญชี/ตัวนับลงที่เก็บให้เสร็จก่อนตอบ
      send(res, 200, result || { ok: true });
    } catch (e) {
      if (!e.code || typeof e.code !== 'number') console.error(e);
      send(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'ระบบขัดข้อง' });
    }
  });
  server.ready = Promise.all([ready, menu.ready]);
  server.menu = menu;
  server.storageKind = appStore.kind === 'postgres' || storage.kind === 'postgres' ? 'postgres' : 'file';
  // ปิดเซิร์ฟเวอร์: บันทึกที่ค้างให้เสร็จ แล้วปิดการเชื่อมต่อฐานข้อมูล
  server.shutdown = async () => {
    await new Promise(r => server.close(() => r()));
    await ready.then(() => Promise.all([flushDb(), keys.flush()])).catch(e => console.error('บันทึกก่อนปิดไม่สำเร็จ:', e.message));
    await storage.close(); await appStore.close(); await menu.close().catch(() => {});
    await pool?.end().catch(() => {});
  };
  return server;
}

module.exports = { createApp, videoId, isSecureRequest };
if (require.main === module) {
  // npm start / node server.js: อ่านค่าจากไฟล์ .env ถ้ามี (Node 20.12 ขึ้นไป) ค่าที่ตั้งใน environment อยู่แล้วจะไม่ถูกทับ
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    if (process.loadEnvFile) { process.loadEnvFile(envFile); console.log('อ่านค่าตั้งค่าจากไฟล์ .env แล้ว'); }
    else console.warn('พบไฟล์ .env แต่ Node.js เวอร์ชันนี้อ่านเองไม่ได้ (ต้องใช้ 20.12 ขึ้นไป) ให้ตั้งค่าผ่าน environment แทน');
  }
  // บน Render ใช้พอร์ตที่ Render กำหนดผ่าน PORT
  const port = Number(process.env.PORT) || 3000;
  const server = createApp({ port });
  console.log(server.storageKind === 'postgres'
    ? 'ที่เก็บข้อมูล: ฐานข้อมูล Postgres (DATABASE_URL) — คิว เพลย์ลิสต์ ประวัติ บัญชีค้นหาเพลง และตัวนับโควตา'
    : 'ที่เก็บข้อมูล: ไฟล์ data.json (คิว เพลย์ลิสต์ ประวัติ) และ api-keys.json (บัญชีค้นหาเพลง ตัวนับโควตา)');
  const publicUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  // เชื่อมต่อที่เก็บไม่ได้ = หยุดทันที (ไม่เปิดเว็บแล้วเขียนข้อมูลว่างทับของเดิม)
  server.ready.then(() => server.listen(port, '0.0.0.0', () => console.log(`พร้อมใช้งานที่พอร์ต ${port}\n` +
    (publicUrl ? `แอดมิน: ${publicUrl.replace(/\/+$/, '')}/admin\nลิงก์ลูกค้า (QR): ${publicUrl.replace(/\/+$/, '')}/\nเมนูอาหาร: ${publicUrl.replace(/\/+$/, '')}/menu (แอดมินเมนู /menu/admin)`
      : `แอดมิน (เครื่องเล่นเพลง): http://localhost:${port}/admin\nลิงก์ลูกค้า (QR): http://${lanIP()}:${port}/\nเมนูอาหาร: http://${lanIP()}:${port}/menu (แอดมินเมนู http://localhost:${port}/menu/admin)`))),
    () => { console.error('เริ่มระบบไม่สำเร็จ จึงหยุดทำงาน (ไม่ได้เขียนทับข้อมูลเดิม)'); process.exit(1); });
  // Render ส่ง SIGTERM ตอนรีสตาร์ต/deploy ใหม่: บันทึกที่ค้างให้เสร็จก่อนปิด
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => server.shutdown().finally(() => process.exit(0)));
}
