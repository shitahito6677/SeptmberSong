// เก็บ YouTube API key ฝั่งเซิร์ฟเวอร์ในไฟล์แยก (api-keys.json อยู่ใน .gitignore)
// ไฟล์ตั้งสิทธิ์ 600 ให้อ่านได้เฉพาะเจ้าของเครื่อง หน้าเว็บได้แค่ชื่อและสถานะ ไม่เคยได้ key
const crypto = require('crypto');
const { createVault } = require('./vault');

class KeyError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new KeyError(code, msg); };

// ---------- เวลารีเซ็ตโควตา: เที่ยงคืน America/Los_Angeles (รองรับเวลาออมแสง) ----------
const QUOTA_TZ = 'America/Los_Angeles', SEARCH_LIMIT = 100;
const quotaDay = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: QUOTA_TZ }).format(now);
// เวลาท้องถิ่นของ tz ลบเวลา UTC (มิลลิวินาที) ณ ขณะนั้น
function tzOffset(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(date).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(date.getTime() / 1000) * 1000;
}
// เที่ยงคืนครั้งถัดไปตามเวลาแปซิฟิก เป็นเวลาสากล
function nextReset(now = new Date()) {
  const [y, m, d] = quotaDay(now).split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d + 1); // 00:00 ของวันพรุ่งนี้ (ถ้าเป็นเวลา UTC)
  let t = wall - tzOffset(new Date(wall), QUOTA_TZ);
  t = wall - tzOffset(new Date(t), QUOTA_TZ); // คิดซ้ำเผื่อข้ามช่วงเปลี่ยนเวลาออมแสง
  return new Date(t);
}
const thaiTime = date => new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date) + ' น.';
// เฉพาะเวลา เช่น "15:00" (โควตารีเซ็ตภายใน 24 ชั่วโมงเสมอ)
const thaiClock = date => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
// ใช้ hash ของ key เป็นตัวระบุการใช้โควตา จึงลบแล้วเพิ่ม key เดิมก็ไม่เริ่มนับใหม่ และไม่ต้องเก็บ key ซ้ำ
const keyHash = key => crypto.createHash('sha256').update(String(key)).digest('hex');

// เปิดที่เก็บบัญชี: storage คือไฟล์หรือฐานข้อมูล (ดู keystorage.js) โหลดครั้งเดียวตอนเริ่ม แล้วอ่านจากหน่วยความจำ
// ทุกการเปลี่ยนแปลงถูกส่งไปบันทึกตามลำดับ ผู้เรียกต้อง await flush() ก่อนตอบกลับ เพื่อให้แน่ใจว่าบันทึกแล้วจริง
async function openKeyStore(storage, { envKey = '', now = () => new Date() } = {}) {
  const loaded = await storage.load({ day: quotaDay(now()) });
  const data = { ...loaded.meta, envStatus: loaded.meta.envStatus || {}, keys: loaded.accounts || [], usage: loaded.usage || {} };
  let chain = Promise.resolve(), failed = null;
  const persist = fn => {
    chain = chain.then(fn).catch(e => {
      failed ||= e;
      console.error('บันทึกข้อมูลบัญชีค้นหาเพลงไม่สำเร็จ:', e.message); // ไม่มี key หรือ URL ในข้อความนี้
    });
  };
  const snap = v => JSON.parse(JSON.stringify(v));
  const saveMeta = () => { const m = snap({ nextId: data.nextId, activeKeyId: data.activeKeyId, envStatus: data.envStatus }); persist(() => storage.saveMeta(m)); };
  const saveAccounts = () => { const a = snap(data.keys); persist(() => storage.saveAccounts(a)); };
  const saveUsage = key => { const h = keyHash(key), u = snap(data.usage[h]); persist(() => storage.saveUsage(h, u)); };
  const find = id => data.keys.find(k => k.id === id) || fail(404, 'ไม่พบบัญชีนี้');
  const cleanName = v => String(v ?? '').trim().slice(0, 30) || fail(400, 'ใส่ชื่อเจ้าของบัญชี');
  const reenter = k => `บัญชี "${k.name}" ต้องใส่รหัสเชื่อมต่อใหม่ กด "ใส่รหัสใหม่" ที่บัญชีนั้นในเมนูตั้งค่า`;

  // ---------- การใช้โควตาค้นหา (แยกตาม key) ----------
  function usageOf(key, { create = false } = {}) {
    if (!key) return null;
    const h = keyHash(key), today = quotaDay(now());
    let u = data.usage[h];
    if (u && u.day !== today) u = data.usage[h] = { day: today, count: 0 }; // ข้ามวันแปซิฟิกแล้ว เริ่มนับใหม่
    if (!u && create) u = data.usage[h] = { day: today, count: 0 };
    return u || null;
  }
  function usageView(key) {
    const u = usageOf(key), used = u?.count || 0, exhausted = !!u?.exhausted;
    // Google ตอบว่าโควตาหมด = เหลือ 0 แม้ตัวนับยังไม่ครบ
    return { used, limit: SEARCH_LIMIT, remaining: exhausted ? 0 : Math.max(0, SEARCH_LIMIT - used), exhausted };
  }

  return {
    // ย้าย key จากเวอร์ชันก่อน (เข้ารหัสไว้ใน data.json) ถ้าถอดไม่ได้ให้เก็บชื่อไว้และแจ้งให้กรอกใหม่
    migrateLegacy(legacy, legacyActiveId, secret) {
      const vault = createVault(secret);
      for (const old of legacy) {
        const key = vault?.decrypt(old.enc, old.id) || null;
        if (key && data.keys.some(k => k.key === key)) continue;
        const id = data.nextId++;
        data.keys.push({ id, name: String(old.name || 'key เดิม').slice(0, 30), key, createdAt: old.createdAt || Date.now() });
        if (old.id === legacyActiveId) data.activeKeyId = id;
      }
      saveAccounts(); saveMeta();
    },
    // key ที่ใช้อยู่: key ที่เลือกในเว็บ ถ้าไม่ได้เลือกใช้ YOUTUBE_API_KEY จาก environment
    active() {
      const rec = data.keys.find(k => k.id === data.activeKeyId);
      if (!rec) return { key: envKey, status: data.envStatus };
      return { key: rec.key || fail(400, reenter(rec)), status: rec };
    },
    keyFor(id) {
      if (id == null) return { key: envKey || fail(400, 'ไม่มีบัญชีจากการตั้งค่าเซิร์ฟเวอร์'), status: data.envStatus };
      const rec = find(id);
      return { key: rec.key || fail(400, reenter(rec)), status: rec };
    },
    // เพิ่ม key ใหม่ หรือกรอก key ใหม่ให้รายการเดิม (replaceId)
    add({ name, key, replaceId }) {
      key = String(key ?? '').trim();
      if (!/^[\w-]{20,100}$/.test(key)) fail(400, 'รหัสเชื่อมต่อไม่ถูกต้อง คัดลอกจาก Google Cloud มาให้ครบทั้งหมด');
      const target = replaceId != null ? find(replaceId) : null;
      if (data.keys.some(k => k.key === key && k !== target)) fail(400, 'บัญชีนี้เพิ่มไว้แล้ว');
      if (target) {
        Object.assign(target, { key, name: name == null ? target.name : cleanName(name) });
        delete target.lastTest;
        saveAccounts();
        return target.id;
      }
      const id = data.nextId++;
      data.keys.push({ id, name: cleanName(name), key, createdAt: Date.now() });
      // ถ้ายังไม่มี key ใช้อยู่เลย ให้ใช้ key แรกที่เพิ่ม
      if (data.activeKeyId == null && !envKey) data.activeKeyId = id;
      saveAccounts(); saveMeta();
      return id;
    },
    rename(id, name) { find(id).name = cleanName(name); saveAccounts(); },
    // ลบ key แต่เก็บตัวนับโควตา (ผูกกับ hash) ไว้ เพิ่ม key เดิมกลับมาจะนับต่อ
    remove(id) {
      find(id);
      data.keys = data.keys.filter(k => k.id !== id);
      if (data.activeKeyId === id) data.activeKeyId = null; // กลับไปใช้ YOUTUBE_API_KEY (ถ้ามี)
      saveAccounts(); saveMeta();
    },
    select(id) {
      if (id != null) { const rec = find(id); if (!rec.key) fail(400, reenter(rec)); }
      data.activeKeyId = id ?? null;
      saveMeta();
    },
    // นับทุกครั้งที่ส่ง search.list ออกไปจริง (รวมที่ล้มเหลวหลังส่งแล้ว) ผลจากแคชไม่ผ่านตรงนี้
    countSearch(key) { const u = usageOf(key, { create: true }); if (u) { u.count++; saveUsage(key); } },
    // Google ตอบว่าโควตาหมด / ใช้งานได้อีกครั้ง
    markExhausted(key) { const u = usageOf(key, { create: true }); if (u && !u.exhausted) { u.exhausted = true; saveUsage(key); } },
    markOk(key) { const u = usageOf(key); if (u?.exhausted) { delete u.exhausted; saveUsage(key); } },
    // จดผลปุ่มทดสอบ (ทดสอบผ่าน videos.list ซึ่งคนละถังกับโควตาค้นหา จึงไม่ล้างสถานะ "โควตาค้นหาหมด")
    recordTest(key, status, result) {
      status.lastTest = { result, at: Date.now() };
      if (result === 'quota') this.markExhausted(key);
      status === data.envStatus ? saveMeta() : saveAccounts();
    },
    // รอให้ทุกการเปลี่ยนแปลงถูกบันทึกแล้ว (ถ้าบันทึกไม่สำเร็จ จะแจ้งเป็นข้อผิดพลาด 503)
    async flush() {
      await chain;
      if (failed) { failed = null; fail(503, 'บันทึกข้อมูลบัญชีค้นหาเพลงไม่สำเร็จ ลองใหม่อีกครั้ง'); }
    },
    storageKind: storage.kind,
    // สิ่งที่ส่งไปหน้าเว็บได้: ชื่อ สถานะ และการใช้โควตา ไม่มี key
    view() {
      const active = data.keys.find(k => k.id === data.activeKeyId), reset = nextReset(now());
      return {
        keys: data.keys.map(k => ({ id: k.id, name: k.name, active: k === active, needsKey: !k.key, lastTest: k.lastTest || null, usage: k.key ? usageView(k.key) : null })),
        env: { set: !!envKey, active: !active, lastTest: data.envStatus.lastTest || null, usage: envKey ? usageView(envKey) : null },
        resetAt: reset.toISOString(), resetThai: thaiTime(reset), resetClock: thaiClock(reset),
      };
    },
  };
}

module.exports = { openKeyStore, quotaDay, nextReset, thaiTime, thaiClock, keyHash, SEARCH_LIMIT };
