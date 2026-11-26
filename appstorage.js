// ที่เก็บข้อมูลหลักของร้าน (เดิมคือ data.json): คิว เพลงที่กำลังเล่น เพลย์ลิสต์ ลำดับการเล่น ประวัติ
// - มี DATABASE_URL: เก็บใน Postgres ตาราง september_settings (แบ่ง 3 แถว เขียนเฉพาะส่วนที่เปลี่ยน)
// - ไม่มี: เก็บในไฟล์ data.json เหมือนเดิม
//
// หน้าตาเดียวกันทุกแบบ: load() → doc | null (ยังไม่มีข้อมูล) / save(doc) / close()
const fs = require('fs');
const { ensureTables } = require('./keystorage');

// แบ่งเป็นส่วน ๆ: เพลย์ลิสต์ใหญ่ไม่ต้องเขียนใหม่ทุกครั้งที่คิวขยับ
const PARTS = { app_state: null, app_playlists: 'playlists', app_history: 'history' };
function split(doc) {
  const { playlists = [], history = [], ...state } = doc;
  return { app_state: state, app_playlists: playlists, app_history: history };
}
const join = parts => parts.app_state ? { ...parts.app_state, playlists: parts.app_playlists || [], history: parts.app_history || [] } : null;

// ---------- ไฟล์ ----------
function createAppFileStorage(file) {
  return {
    kind: 'file',
    // ไฟล์เสีย (อ่าน JSON ไม่ได้) = หยุด ไม่เริ่มใหม่ทับเพลย์ลิสต์เดิม
    async load() { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; },
    async save(doc) { fs.writeFileSync(file + '.tmp', JSON.stringify(doc, null, 2)); fs.renameSync(file + '.tmp', file); },
    async close() {},
  };
}

// ---------- Postgres ----------
// importFile: data.json เดิม ย้ายเข้าฐานข้อมูลเมื่อฐานข้อมูลยังไม่มีข้อมูลร้าน (ไม่ขึ้นกับว่าบัญชีย้ายไปแล้วหรือยัง)
function createAppPgStorage(pool, { importFile = null, log = console.log, ownsPool = false } = {}) {
  const lastSaved = {}; // JSON ล่าสุดที่อยู่ในฐานข้อมูลของแต่ละส่วน
  const upsert = (db, name, json) => db.query(
    `insert into september_settings (name, value, updated_at) values ($1, $2::jsonb, now())
     on conflict (name) do update set value = excluded.value, updated_at = now()`, [name, json]);
  async function readParts() {
    const rows = (await pool.query(`select name, value from september_settings where name in ('app_state', 'app_playlists', 'app_history')`)).rows;
    const parts = {};
    for (const r of rows) parts[r.name] = typeof r.value === 'string' ? JSON.parse(r.value) : r.value;
    return parts;
  }
  async function writeParts(parts, db = pool) {
    for (const name of Object.keys(PARTS)) {
      const json = JSON.stringify(parts[name]);
      if (lastSaved[name] === json) continue;
      await upsert(db, name, json);
      lastSaved[name] = json;
    }
  }
  // ย้าย data.json เข้าฐานข้อมูลใน transaction เดียว (ครบทั้งหมด หรือไม่ย้ายเลย) ไม่ลบไฟล์เดิม
  async function migrateFromFile() {
    if (!importFile || !fs.existsSync(importFile)) return null;
    const doc = JSON.parse(fs.readFileSync(importFile, 'utf8'));
    const parts = split(doc), c = await pool.connect();
    try {
      await c.query('begin');
      await writeParts(parts, c);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback').catch(() => {});
      for (const k of Object.keys(lastSaved)) delete lastSaved[k];
      throw e;
    } finally { c.release(); }
    log(`ย้ายข้อมูลร้านจาก ${importFile} ไปฐานข้อมูลแล้ว: เพลย์ลิสต์ ${parts.app_playlists.length} รายการ · คิว ${(parts.app_state.queue || []).length} เพลง · ประวัติ ${parts.app_history.length} เพลง`);
    return doc;
  }
  return {
    kind: 'postgres',
    async load() {
      await ensureTables(pool);
      const parts = await readParts();
      if (!parts.app_state) return migrateFromFile();
      for (const name of Object.keys(PARTS)) lastSaved[name] = JSON.stringify(parts[name] ?? (name === 'app_state' ? null : []));
      return join(parts);
    },
    save: doc => writeParts(split(doc)),
    close: async () => { if (ownsPool) await pool.end(); },
  };
}

module.exports = { createAppFileStorage, createAppPgStorage };
