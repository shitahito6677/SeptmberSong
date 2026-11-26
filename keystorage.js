// ที่เก็บ "บัญชีค้นหาเพลง" และตัวนับโควตาค้นหา
// - มี DATABASE_URL (เช่น Neon Postgres บน Render): เก็บในฐานข้อมูล ไม่หายเมื่อรีสตาร์ตหรือ deploy ใหม่
// - ไม่มี (รันในเครื่อง): เก็บในไฟล์ api-keys.json เหมือนเดิม
//
// ทุกแบบมีหน้าตาเดียวกัน:
//   load({ day }) → { meta: {nextId, activeKeyId, envStatus}, accounts: [...], usage: {keyHash: {day, count, exhausted}} }
//   saveMeta(meta) / saveAccounts(accounts) / saveUsage(hash, {day, count, exhausted}) / close()
const fs = require('fs');

const EMPTY_META = () => ({ nextId: 1, activeKeyId: null, envStatus: {} });

// ---------- ไฟล์ (รูปแบบเดียวกับ api-keys.json เดิม) ----------
function createFileStorage(file) {
  let doc = null;
  const write = () => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(doc, null, 2), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    fs.chmodSync(file, 0o600);
  };
  return {
    kind: 'file',
    async load() {
      doc = { ...EMPTY_META(), keys: [], usage: {}, ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}) };
      return { meta: { nextId: doc.nextId, activeKeyId: doc.activeKeyId, envStatus: doc.envStatus || {} }, accounts: doc.keys, usage: doc.usage || {} };
    },
    async saveMeta(meta) { Object.assign(doc, meta); write(); },
    async saveAccounts(accounts) { doc.keys = accounts; write(); },
    async saveUsage(hash, u) { doc.usage = { ...doc.usage, [hash]: u }; write(); },
    async close() {},
  };
}

// ---------- Postgres (Neon) ----------
const TABLES = {
  september_settings: `
create table september_settings (
  name text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
)`,
  september_search_usage: `
create table september_search_usage (
  key_hash text not null,
  day text not null, -- วันตามเวลาแปซิฟิก รูปแบบ YYYY-MM-DD (เรียงตามตัวอักษรได้ถูกต้อง)
  count integer not null default 0,
  exhausted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (key_hash, day)
)`,
};

// สร้างตารางเฉพาะที่ยังไม่มี (ไม่แตะตารางและข้อมูลที่มีอยู่แล้ว)
async function ensureTables(pool) {
  for (const [table, ddl] of Object.entries(TABLES)) {
    const exists = await pool.query(`select 1 from ${table} limit 1`).then(() => true, () => false);
    if (!exists) await pool.query(ddl);
  }
}

// pool: pg.Pool (หรือตัวที่หน้าตาเหมือนกัน) / importFile: ไฟล์ api-keys.json เดิมที่จะย้ายเข้าฐานข้อมูลเมื่อฐานข้อมูลยังว่าง
// ownsPool: ปิด pool ตอน close() ด้วยหรือไม่ (ถ้าใช้ pool ร่วมกับที่เก็บอื่น ผู้สร้าง pool เป็นคนปิด)
function createPgStorage(pool, { importFile = null, log = console.log, ownsPool = false } = {}) {
  const q = (text, params = [], db = pool) => db.query(text, params);
  const setSetting = (name, value, db) => q(
    `insert into september_settings (name, value, updated_at) values ($1, $2::jsonb, now())
     on conflict (name) do update set value = excluded.value, updated_at = now()`, [name, JSON.stringify(value)], db);
  const setUsage = (hash, u, db) => q(
    `insert into september_search_usage (key_hash, day, count, exhausted, updated_at) values ($1, $2, $3, $4, now())
     on conflict (key_hash, day) do update set count = excluded.count, exhausted = excluded.exhausted, updated_at = now()`,
    [hash, u.day, u.count, !!u.exhausted], db);

  // ย้ายข้อมูลจาก api-keys.json เข้าฐานข้อมูล (เฉพาะตอนฐานข้อมูลยังไม่มีข้อมูล จึงไม่ทับของเดิม)
  // ทำใน transaction เดียวบนการเชื่อมต่อเดียว: ย้ายได้ครบทั้งหมด หรือไม่ย้ายเลย
  async function migrateFromFile() {
    if (!importFile || !fs.existsSync(importFile)) return false;
    const doc = JSON.parse(fs.readFileSync(importFile, 'utf8'));
    const c = await pool.connect();
    try {
      await q('begin', [], c);
      await setSetting('search_meta', { nextId: doc.nextId || 1, activeKeyId: doc.activeKeyId ?? null, envStatus: doc.envStatus || {} }, c);
      await setSetting('search_accounts', doc.keys || [], c);
      for (const [hash, u] of Object.entries(doc.usage || {})) if (u?.day) await setUsage(hash, u, c);
      await q('commit', [], c);
    } catch (e) { await q('rollback', [], c).catch(() => {}); throw e; }
    finally { c.release(); }
    log(`ย้ายบัญชีค้นหาเพลง ${(doc.keys || []).length} บัญชี และตัวนับโควตา ${Object.keys(doc.usage || {}).length} รายการ จาก ${importFile} ไปฐานข้อมูลแล้ว`);
    return true;
  }

  return {
    kind: 'postgres',
    async load({ day }) {
      await ensureTables(pool);
      let rows = (await q(`select name, value from september_settings where name in ('search_meta', 'search_accounts')`)).rows;
      if (!rows.some(r => r.name === 'search_meta') && await migrateFromFile())
        rows = (await q(`select name, value from september_settings where name in ('search_meta', 'search_accounts')`)).rows;
      const get = name => { const v = rows.find(r => r.name === name)?.value; return typeof v === 'string' ? JSON.parse(v) : v; };
      // เอาเฉพาะตัวนับของวันนี้ (ตามเวลาแปซิฟิก) วันก่อนหน้าถือว่ารีเซ็ตแล้ว
      const usage = {};
      for (const r of (await q(`select key_hash, day, count, exhausted from september_search_usage where day = $1`, [day])).rows)
        usage[r.key_hash] = { day: String(r.day).slice(0, 10), count: Number(r.count), ...(r.exhausted && { exhausted: true }) };
      return { meta: { ...EMPTY_META(), ...get('search_meta') }, accounts: get('search_accounts') || [], usage };
    },
    saveMeta: meta => setSetting('search_meta', meta),
    saveAccounts: accounts => setSetting('search_accounts', accounts),
    saveUsage: setUsage,
    close: async () => { if (ownsPool) await pool.end(); },
  };
}

// pool จาก DATABASE_URL (Neon: ...?sslmode=require&channel_binding=require)
function createPool(url) {
  const { Pool } = require('pg');
  const u = new URL(url);
  // pg ตอนนี้ตีความ sslmode=require เป็น verify-full อยู่แล้ว เขียนให้ชัดเพื่อไม่ให้ขึ้นคำเตือน
  if (['require', 'prefer', 'verify-ca'].includes(u.searchParams.get('sslmode'))) u.searchParams.set('sslmode', 'verify-full');
  const channelBinding = u.searchParams.get('channel_binding') === 'require';
  u.searchParams.delete('channel_binding');
  // เปิดการเชื่อมต่อน้อย ๆ และปิดเมื่อว่าง เพื่อให้ Neon พักเครื่องได้ (ประหยัดชั่วโมงฟรี)
  const pool = new Pool({ connectionString: u.toString(), max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000, enableChannelBinding: channelBinding });
  // error ของการเชื่อมต่อที่ว่างอยู่ ไม่ให้ทำเซิร์ฟเวอร์ล่ม (ไม่พิมพ์ URL เพราะมีรหัสผ่าน)
  pool.on('error', e => console.error('การเชื่อมต่อฐานข้อมูลขัดข้อง:', e.message));
  return pool;
}
const createPgStorageFromUrl = (url, opts) => createPgStorage(createPool(url), { ...opts, ownsPool: true });

module.exports = { createFileStorage, createPgStorage, createPgStorageFromUrl, createPool, ensureTables };
