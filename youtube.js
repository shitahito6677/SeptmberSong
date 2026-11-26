// เรียก YouTube Data API v3 ด้วย API key (ไม่ต้อง OAuth)
// playlists.list / playlistItems.list / videos.list ใช้โควตาครั้งละ 1 หน่วย ได้ครั้งละไม่เกิน 50 รายการ
// search.list ใช้เฉพาะปุ่ม "ค้นใน YouTube" (โควตาค้นหามีน้อย) การดึงเพลย์ลิสต์ไม่ใช้ search.list
const API = 'https://www.googleapis.com/youtube/v3/';
const MAX_PAGES = 100; // YouTube จำกัดเพลย์ลิสต์ไว้ 5,000 คลิป = 100 หน้า
const QUOTA_RESET = 'รีเซ็ตเที่ยงคืนเวลาแปซิฟิก ประมาณ 14:00–15:00 น. เวลาไทย';
const MIX_MESSAGE = 'ลิงก์นี้เป็นเพลย์ลิสต์ Mix ที่ YouTube สร้างให้อัตโนมัติ ดึงผ่าน API ไม่ได้ กรุณาใช้เพลย์ลิสต์ที่มีคนสร้างไว้ (ลิงก์ youtube.com/playlist?list=...)';

// kind: nokey | invalid | disabled | restricted | quota | network | notFound | private | unsupported | error
class YouTubeError extends Error {
  constructor(status, message, kind = 'error') { super(message); this.status = status; this.kind = kind; }
}

// คืน playlistId จากลิงก์ที่มี list= : youtube.com/playlist?list=..., watch?v=...&list=...,
// music.youtube.com/playlist?list=..., music.youtube.com/watch?v=...&list=..., youtu.be/ID?list=...
// (ช่องขอเพลงทีละเพลงยังมองลิงก์ watch?v=...&list= เป็นวิดีโอเพลงเดียวเหมือนเดิม)
function playlistId(text) {
  try {
    const raw = String(text ?? '').trim();
    const u = new URL(raw.match(/https?:\/\/\S+/)?.[0] || raw);
    const h = u.hostname.replace(/^(www|m|music)\./, ''), p = u.pathname.replace(/\/+$/, '');
    const ok = (h === 'youtube.com' && ['/playlist', '/watch'].includes(p)) || h === 'youtu.be';
    const id = ok ? u.searchParams.get('list') || '' : '';
    return /^[\w-]{2,64}$/.test(id) ? id : null;
  } catch { return null; }
}
const isMix = id => /^RD/.test(id);

// ISO 8601 (PT4M13S) → "4:13", (PT1H2M3S) → "1:02:03"
function formatDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(iso || ''));
  if (!m) return '';
  const [d, h, min, s] = m.slice(1).map(x => Number(x || 0)), hours = d * 24 + h, pad = n => String(n).padStart(2, '0');
  if (!hours && !min && !s) return '';
  return hours ? `${hours}:${pad(min)}:${pad(s)}` : `${min}:${pad(s)}`;
}

// รับเฉพาะรูปจากโดเมนรูปของ YouTube
const THUMB_HOST = /^https:\/\/(i\d?\.ytimg\.com|yt\d\.ggpht\.com|yt\d\.googleusercontent\.com)\//;
const thumbnail = t => { const u = (t?.medium || t?.default || t?.high)?.url; return THUMB_HOST.test(u || '') ? u : null; };
// รูปปกมาตรฐานของวิดีโอ (ใช้กับเพลงที่บันทึกไว้ ไม่ต้องเรียก API)
const videoThumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const validPlaylistId = id => typeof id === 'string' && /^[\w-]{2,64}$/.test(id);

function unsupportedReason(id) {
  if (id === 'WL' || id === 'LL') return 'เพลย์ลิสต์ "ดูภายหลัง" และ "วิดีโอที่ชอบ" เป็นข้อมูลส่วนตัว ดึงไม่ได้';
  return null;
}

// แปลง error ของ Google API เป็นข้อความภาษาไทย ไม่ส่งข้อความดิบออกไป
function explain(status, body) {
  const err = body?.error || {};
  const reasons = [...(err.errors || []).map(e => e.reason), ...(err.details || []).map(d => d.reason)].filter(Boolean);
  const has = (...r) => r.some(x => reasons.includes(x));
  if (has('playlistNotFound')) return new YouTubeError(404, 'ไม่พบเพลย์ลิสต์นี้ ลิงก์อาจผิด ถูกลบ หรือเป็นเพลย์ลิสต์ส่วนตัว (ต้องตั้งเป็น "สาธารณะ" หรือ "ไม่แสดงในรายการ")', 'notFound');
  if (has('playlistItemsNotAccessible')) return new YouTubeError(403, 'เพลย์ลิสต์นี้เป็นส่วนตัว ให้เจ้าของตั้งเป็น "สาธารณะ" หรือ "ไม่แสดงในรายการ" ก่อน', 'private');
  if (has('playlistOperationUnsupported')) return new YouTubeError(400, 'เพลย์ลิสต์ประเภทนี้ดึงผ่าน API ไม่ได้', 'unsupported');
  if (has('quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'RATE_LIMIT_EXCEEDED'))
    return new YouTubeError(429, `วันนี้บัญชีค้นหาเพลงใช้โควตาครบแล้ว (${QUOTA_RESET}) ระหว่างนี้วางลิงก์เพลงทีละเพลงได้`, 'quota');
  if (has('API_KEY_INVALID', 'keyInvalid') || (status === 400 && /api key/i.test(err.message || '')))
    return new YouTubeError(500, 'รหัสเชื่อมต่อจาก Google ไม่ถูกต้อง ตรวจที่เมนูตั้งค่า', 'invalid');
  if (has('accessNotConfigured', 'SERVICE_DISABLED'))
    return new YouTubeError(500, 'บัญชี Google นี้ยังไม่ได้เปิดบริการ YouTube Data API v3 (ดูวิธีใน README)', 'disabled');
  if (has('API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED', 'API_KEY_SERVICE_BLOCKED', 'ipRefererBlocked', 'forbidden'))
    return new YouTubeError(500, 'รหัสเชื่อมต่อถูกจำกัดสิทธิ์จนใช้จากเซิร์ฟเวอร์ไม่ได้ (อย่าจำกัดแบบ "HTTP referrers") ดูวิธีใน README', 'restricted');
  return new YouTubeError(502, 'ดึงข้อมูลจาก YouTube ไม่สำเร็จ ลองใหม่อีกครั้ง');
}

const noKey = () => new YouTubeError(500, 'ยังไม่มีบัญชีค้นหาเพลง แอดมินเพิ่มได้ที่เมนูตั้งค่า ระหว่างนี้วางลิงก์เพลงแทนได้', 'nokey');

// key ส่งเข้ามาทุกครั้งที่เรียก จึงเปลี่ยน key ได้ทันทีโดยไม่ต้องสร้างใหม่
function createYouTube({ key: defaultKey = process.env.YOUTUBE_API_KEY, fetch: doFetch = globalThis.fetch, timeoutMs = 10000 } = {}) {
  async function call(method, params, key, { onRequest } = {}) {
    const q = new URLSearchParams({ ...params, key });
    let r, body;
    try {
      onRequest?.(); // ใช้นับโควตา: นับตอนส่งคำขอออกไปจริง ไม่ว่าผลจะสำเร็จหรือไม่
      r = await doFetch(API + method + '?' + q, { signal: AbortSignal.timeout(timeoutMs) });
      body = await r.json().catch(() => null);
    } catch {
      // ไม่ใส่ URL หรือ error เดิมลงในข้อความ เพราะ URL มี API key อยู่
      throw new YouTubeError(502, 'เชื่อมต่อ YouTube ไม่ได้ เช็กอินเทอร์เน็ตแล้วลองใหม่', 'network');
    }
    if (!r.ok) throw explain(r.status, body);
    return body || {};
  }

  // ข้อมูลวิดีโอทีละ 50 (สถานะ ชื่อ ช่อง รูป ความยาว) คืน Map videoId → video
  async function videoDetails(ids, key) {
    const found = new Map();
    for (let i = 0; i < ids.length; i += 50) {
      const res = await call('videos', { part: 'snippet,status,contentDetails', id: ids.slice(i, i + 50).join(',') }, key);
      for (const v of res.items || []) found.set(v.id, v);
    }
    return found;
  }
  const playable = v => v && ['public', 'unlisted'].includes(v.status?.privacyStatus) && !['deleted', 'failed', 'rejected'].includes(v.status?.uploadStatus);
  const describe = (id, v) => ({
    videoId: id, title: String(v.snippet?.title || 'วิดีโอ ' + id).slice(0, 200), channelTitle: String(v.snippet?.channelTitle || '').slice(0, 100),
    thumbnail: thumbnail(v.snippet?.thumbnails) || videoThumb(id),
    duration: v.snippet?.liveBroadcastContent === 'live' ? 'สด' : formatDuration(v.contentDetails?.duration),
  });

  // ดึงทุกหน้าของเพลย์ลิสต์ แล้วตรวจสถานะคลิปด้วย videos.list ทีละ 50
  // คืน { videos: [{videoId, title, channelTitle, thumbnail, duration}] ตามลำดับ ไม่ซ้ำ, unavailable, notEmbeddable, duplicates, total }
  async function playlistVideos(id, key = defaultKey) {
    if (!key) throw noKey();
    const reason = unsupportedReason(id);
    if (reason) throw new YouTubeError(400, reason, 'unsupported');

    const ids = [];
    let pageToken = '', pages = 0, total = 0;
    try {
      do {
        const page = await call('playlistItems', { part: 'contentDetails', playlistId: id, maxResults: '50', ...(pageToken && { pageToken }) }, key);
        for (const item of page.items || []) {
          total++;
          const v = item.contentDetails?.videoId;
          if (v && /^[\w-]{11}$/.test(v)) ids.push(v);
        }
        pageToken = page.nextPageToken || '';
      } while (pageToken && ++pages < MAX_PAGES);
    } catch (e) {
      // Mix (RD...) ที่ YouTube สร้างเอง API มักตอบว่าไม่พบ ให้บอกสาเหตุที่แท้จริง
      if (e instanceof YouTubeError && ['notFound', 'unsupported'].includes(e.kind) && isMix(id)) throw new YouTubeError(400, MIX_MESSAGE, 'unsupported');
      throw e;
    }

    const unique = [...new Set(ids)];
    const found = await videoDetails(unique, key);
    const videos = [];
    let unavailable = total - ids.length, notEmbeddable = 0;
    for (const v of unique) {
      const info = found.get(v);
      // คลิปที่ถูกลบหรือเป็นส่วนตัว videos.list จะไม่ส่งกลับมา
      if (!playable(info)) unavailable++;
      else if (info.status.embeddable === false) notEmbeddable++;
      else videos.push(describe(v, info));
    }
    return { videos, unavailable, notEmbeddable, duplicates: ids.length - unique.length, total };
  }

  // ชื่อปัจจุบันของเพลย์ลิสต์ (ไม่เชื่อชื่อที่ส่งมาจากหน้าเว็บ) คืน Map id → {title, channelTitle, itemCount}
  async function playlistsInfo(ids, key = defaultKey) {
    if (!key) throw noKey();
    const out = new Map();
    for (let i = 0; i < ids.length; i += 50) {
      const res = await call('playlists', { part: 'snippet,status,contentDetails', id: ids.slice(i, i + 50).join(',') }, key);
      for (const p of res.items || []) {
        if (p.status?.privacyStatus === 'private') continue;
        out.set(p.id, { title: String(p.snippet?.title || p.id).slice(0, 100), channelTitle: String(p.snippet?.channelTitle || '').slice(0, 100), itemCount: Number(p.contentDetails?.itemCount) || 0 });
      }
    }
    return out;
  }

  // ค้นหาวิดีโอด้วยชื่อ: search.list ครั้งเดียว 40 ผล (ไม่มีโหลดเพิ่ม) แล้ว videos.list ครั้งเดียว
  // เพื่อเอาความยาวและชื่อที่ไม่ถูก escape คืนผลตามลำดับเดียวกับ YouTube [{videoId, title, channelTitle, thumbnail, duration}]
  async function searchVideos(q, key = defaultKey, { onRequest } = {}) {
    if (!key) throw noKey();
    try {
      const s = await call('search', { part: 'snippet', q, type: 'video', videoEmbeddable: 'true', maxResults: '40' }, key, { onRequest });
      const ids = [...new Set((s.items || []).map(i => i.id?.videoId).filter(v => /^[\w-]{11}$/.test(v || '')))];
      if (!ids.length) return [];
      const info = await videoDetails(ids, key);
      return ids.filter(id => playable(info.get(id)) && info.get(id).status.embeddable !== false).map(id => describe(id, info.get(id)));
    } catch (e) {
      if (e instanceof YouTubeError && e.kind === 'quota') {
        const quota = new YouTubeError(429, 'วันนี้ค้นหาครบแล้ว ระหว่างนี้วางลิงก์เพลงในช่องค้นหาได้', 'quota');
        quota.search = true;
        throw quota;
      }
      throw e;
    }
  }

  // ทดสอบ key ด้วย videos.list part=id ของวิดีโอเดียว ใช้โควตา 1 หน่วย (ต่ำสุดที่ API มี)
  // คืน { result: ok | invalid | disabled | restricted | quota | network | error, message }
  async function checkKey(key) {
    if (!key) return { result: 'nokey', message: noKey().message };
    try {
      await call('videos', { part: 'id', id: 'dQw4w9WgXcQ' }, key);
      return { result: 'ok', message: 'ใช้ได้' };
    } catch (e) {
      if (!(e instanceof YouTubeError)) throw e;
      return { result: e.kind, message: e.message };
    }
  }

  return { playlistVideos, playlistsInfo, searchVideos, checkKey };
}

module.exports = { createYouTube, playlistId, isMix, formatDuration, videoThumb, validPlaylistId, YouTubeError, MIX_MESSAGE };
