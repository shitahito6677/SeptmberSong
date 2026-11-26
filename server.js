// SeptemberSong — เว็บขอเพลง (ไม่ต้องติดตั้งแพ็กเกจเพิ่ม)
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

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

function createApp({ pin = process.env.ADMIN_PIN || '1234', dataFile = path.join(__dirname, 'data.json'), getTitle = youtubeTitle, port = 3000 } = {}) {
  let db = { nextId: 1, queue: [], current: null, playlists: [], activePlaylist: null, shuffle: false, cursor: 0 };
  // ถ้าไฟล์เสียให้หยุดทันที จะได้ไม่เขียนทับเพลย์ลิสต์เดิม
  if (fs.existsSync(dataFile)) db = { ...db, ...JSON.parse(fs.readFileSync(dataFile, 'utf8')) };
  const save = () => { fs.writeFileSync(dataFile + '.tmp', JSON.stringify(db, null, 2)); fs.renameSync(dataFile + '.tmp', dataFile); };
  const sessions = new Set(), attempts = new Map();

  const findPlaylist = id => db.playlists.find(p => p.id === id) || fail(404, 'ไม่พบเพลย์ลิสต์');
  const queueIndex = id => { const i = db.queue.findIndex(s => s.id === id); return i >= 0 ? i : fail(404, 'ไม่พบเพลงในคิว'); };
  async function newSong(link, name) {
    const id = videoId(link) || fail(400, 'ลิงก์ YouTube ไม่ถูกต้อง');
    return { id: db.nextId++, videoId: id, name, title: await getTitle(id) };
  }
  // ลำดับการเลือกเพลง: คิวที่ขอมาก่อนเสมอ ถ้าคิวว่างจึงเล่นเพลย์ลิสต์ที่เลือกไว้
  function pickNext() {
    if (db.queue.length) return db.queue.shift();
    const songs = db.playlists.find(p => p.id === db.activePlaylist)?.songs;
    if (!songs?.length) return null;
    let i = db.cursor % songs.length;
    if (db.shuffle && songs.length > 1) {
      do i = crypto.randomInt(songs.length); while (songs[i].videoId === db.current?.videoId);
    }
    db.cursor = i + 1;
    return { ...songs[i], id: db.nextId++, name: 'เพลย์ลิสต์' };
  }

  const publicRoutes = {
    async '/api/request'(b) {
      const vid = videoId(b.link) || fail(400, 'ลิงก์ YouTube ไม่ถูกต้อง');
      const check = () => {
        if (db.queue.length >= 50) fail(400, 'คิวเต็มแล้ว');
        if (db.current?.videoId === vid || db.queue.some(s => s.videoId === vid)) fail(400, 'เพลงนี้อยู่ในคิวแล้ว');
      };
      check();
      // รับแค่ชื่อกับลิงก์ และต่อท้ายคิวเสมอ ลูกค้าจึงลัดคิวไม่ได้
      const song = await newSong(b.link, String(b.name || 'ลูกค้า').slice(0, 30));
      check();
      db.queue.push(song);
      return { song };
    },
  };
  const adminRoutes = {
    '/api/admin/next'(b) {
      // ตรวจ id กันกดซ้ำหรือสองเครื่องสั่งพร้อมกันจนข้ามสองเพลง
      if ((db.current?.id ?? null) === (b.currentId ?? null)) db.current = pickNext();
      return { current: db.current };
    },
    '/api/admin/queue/add': async b => { const s = await newSong(b.link, 'แอดมิน'); b.top ? db.queue.unshift(s) : db.queue.push(s); return { song: s }; },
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
      const song = await newSong(b.link, 'เพลย์ลิสต์'), p = findPlaylist(b.id);
      if (p.songs.some(s => s.videoId === song.videoId)) fail(400, 'เพลงนี้อยู่ในเพลย์ลิสต์แล้ว');
      p.songs.push(song);
    },
    '/api/admin/playlist/remove': b => { const p = findPlaylist(b.id); p.songs = p.songs.filter(s => s.id !== b.songId); },
    '/api/admin/playlist/select': b => {
      if (b.id !== null) findPlaylist(b.id);
      if (db.activePlaylist !== b.id) db.cursor = 0;
      db.activePlaylist = b.id; db.shuffle = !!b.shuffle;
    },
  };

  const send = (res, code, data, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(data)); };
  const page = (res, file) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' });
    res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
  };
  const readBody = req => new Promise((ok, no) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 4000) req.destroy(); });
    req.on('error', no);
    req.on('end', () => { try { const v = JSON.parse(b); ok(v && typeof v === 'object' ? v : {}); } catch { ok({}); } });
  });
  const token = req => (req.headers.cookie || '').match(/(?:^|;\s*)sid=([a-f0-9]{48})/)?.[1];

  return http.createServer(async (req, res) => {
    try {
      const url = req.url.split('?')[0], admin = sessions.has(token(req));
      if (req.method === 'GET') {
        if (url === '/') return page(res, 'guest.html');
        if (url === '/admin') return page(res, 'admin.html');
        if (url === '/api/state') return send(res, 200, { current: db.current, queue: db.queue });
        if (url === '/api/admin/state') {
          if (!admin) fail(401, 'กรุณาเข้าสู่ระบบ');
          return send(res, 200, { ...db, guestUrl: `http://${lanIP()}:${port}/` });
        }
        fail(404, 'ไม่พบหน้า');
      }
      // บังคับ JSON เพื่อกันเว็บอื่นส่งฟอร์มมาสั่งงาน
      if (req.method !== 'POST' || !(req.headers['content-type'] || '').startsWith('application/json')) fail(404, 'ไม่พบหน้า');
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
      const result = await handler(body);
      save();
      send(res, 200, result || { ok: true });
    } catch (e) {
      if (!e.code || typeof e.code !== 'number') console.error(e);
      send(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'ระบบขัดข้อง' });
    }
  });
}

module.exports = { createApp, videoId };
if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createApp({ port }).listen(port, '0.0.0.0', () => console.log(`แอดมิน (เครื่องเล่นเพลง): http://localhost:${port}/admin\nลิงก์ลูกค้า: http://${lanIP()}:${port}/`));
}
