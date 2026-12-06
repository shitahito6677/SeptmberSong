// ที่เก็บเมนูอาหาร
// - มี DATABASE_URL: Postgres ตาราง september_menu_categories / _sections / _items / _images
//   และแถว menu_meta ใน september_settings (nextId, สวิตช์ปุ่มขอเพลง)
// - ไม่มี: ไฟล์ menu.json + โฟลเดอร์ menu-images/ ข้างไฟล์ data.json
//
// หน้าตาเดียวกันทุกแบบ:
//   load() → doc | null (ยังไม่เคยมีเมนู) / save(doc) / putImage(img) / getImage(id) / deleteImage(id) / close()
//   doc = { meta: {nextId, songButton}, categories: [...], sections: [...], items: [...] }
//   img = { id, mime, data: Buffer, thumbMime, thumb: Buffer }
const fs = require('fs'), path = require('path');
const { ensureTables } = require('./keystorage');

const COLS = {
  categories: ['id', 'name', 'sort'],
  sections: ['id', 'category_id', 'title_en', 'title_th', 'sort'],
  items: ['id', 'section_id', 'no', 'name_th', 'name_en', 'description_th', 'price', 'recommended', 'sold_out', 'sort', 'image_id', 'kind', 'bottles'],
};
const TABLE = { categories: 'september_menu_categories', sections: 'september_menu_sections', items: 'september_menu_items' };

// คอลัมน์ที่เพิ่มทีหลัง: ตารางที่สร้างไว้ก่อน (เช่น บน Neon) ได้คอลัมน์ใหม่เองตอนเริ่มระบบ ข้อมูลเดิมไม่เปลี่ยน
const ADDED = [
  ['september_menu_items', 'kind', `text not null default 'normal'`],   // normal | beer | ice (ใช้ในหน้าคิดบิล)
  ['september_menu_items', 'bottles', 'integer not null default 0'],     // จำนวนขวดต่อ 1 รายการ (เบียร์)
];
// ลำดับสำคัญ: ตารางแม่ก่อนตารางลูก
const DDL = {
  september_menu_categories: `
create table september_menu_categories (
  id integer primary key,
  name text not null,
  sort integer not null default 0
)`,
  september_menu_sections: `
create table september_menu_sections (
  id integer primary key,
  category_id integer not null references september_menu_categories(id) on delete cascade,
  title_en text not null default '',
  title_th text not null default '',
  sort integer not null default 0
)`,
  september_menu_items: `
create table september_menu_items (
  id integer primary key,
  section_id integer not null references september_menu_sections(id) on delete cascade,
  no text not null default '',
  name_th text not null default '',
  name_en text not null default '',
  description_th text not null default '',
  price integer,
  recommended boolean not null default false,
  sold_out boolean not null default false,
  sort integer not null default 0,
  image_id text,
  kind text not null default 'normal',
  bottles integer not null default 0
)`,
  // รูปเก็บเป็น base64 (ข้อความ) ใช้ได้เหมือนกันทั้ง Postgres จริงและตัวจำลองในเทสต์
  september_menu_images: `
create table september_menu_images (
  id text primary key,
  mime text not null,
  data text not null,
  thumb_mime text not null,
  thumb text not null,
  created_at timestamptz not null default now()
)`,
};

const IMG_ID = /^[a-f0-9]{24}$/;

// ---------- ไฟล์ ----------
function createMenuFileStorage(file, imageDir = path.join(path.dirname(file), 'menu-images')) {
  const imgPath = (id, thumb) => path.join(imageDir, id + (thumb ? '-t' : ''));
  return {
    kind: 'file',
    // ไฟล์เสีย = หยุด ไม่เริ่มใหม่ทับเมนูเดิม
    async load() { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; },
    async save(doc) { fs.writeFileSync(file + '.tmp', JSON.stringify(doc, null, 1)); fs.renameSync(file + '.tmp', file); },
    async putImage(img) {
      fs.mkdirSync(imageDir, { recursive: true });
      fs.writeFileSync(imgPath(img.id, true), img.thumb);
      fs.writeFileSync(imgPath(img.id), img.data);
    },
    async getImage(id, thumb) {
      if (!IMG_ID.test(id)) return null;
      try { return fs.readFileSync(imgPath(id, thumb)); } catch { return null; }
    },
    async deleteImage(id) {
      if (!IMG_ID.test(id)) return;
      for (const t of [false, true]) fs.rmSync(imgPath(id, t), { force: true });
    },
    async close() {},
  };
}

// ---------- Postgres ----------
function createMenuPgStorage(pool, { ownsPool = false } = {}) {
  // แถวล่าสุดที่อยู่ในฐานข้อมูล (JSON ต่อ id) บันทึกเฉพาะแถวที่เปลี่ยน
  let last = null;
  const rowsOf = doc => {
    const out = {};
    for (const [k, cols] of Object.entries(COLS)) out[k] = new Map(doc[k].map(r => [r.id, JSON.stringify(cols.map(c => r[c] ?? null))]));
    return out;
  };
  const upsert = (k, row, db) => {
    const cols = COLS[k], ph = cols.map((_, i) => '$' + (i + 1));
    return db.query(`insert into ${TABLE[k]} (${cols.join(', ')}) values (${ph.join(', ')})
      on conflict (id) do update set ${cols.slice(1).map(c => `${c} = excluded.${c}`).join(', ')}`, cols.map(c => row[c] ?? null));
  };
  async function ensure() {
    await ensureTables(pool); // september_settings
    for (const [table, ddl] of Object.entries(DDL)) {
      const exists = await pool.query(`select 1 from ${table} limit 1`).then(() => true, () => false);
      if (!exists) await pool.query(ddl);
    }
    for (const [table, col, type] of ADDED) {
      const has = await pool.query(`select ${col} from ${table} limit 1`).then(() => true, () => false);
      if (!has) await pool.query(`alter table ${table} add column ${col} ${type}`);
    }
  }
  return {
    kind: 'postgres',
    async load() {
      await ensure();
      const meta = (await pool.query(`select value from september_settings where name = 'menu_meta'`)).rows[0]?.value;
      const doc = { meta: typeof meta === 'string' ? JSON.parse(meta) : meta || null };
      for (const k of Object.keys(COLS))
        doc[k] = (await pool.query(`select ${COLS[k].join(', ')} from ${TABLE[k]} order by sort, id`)).rows
          .map(r => ({ ...r, ...(k === 'items' && { price: r.price === null ? null : Number(r.price), bottles: Number(r.bottles) || 0 }) }));
      if (!doc.meta && !doc.categories.length) return null; // ยังไม่เคยมีเมนู
      const maxId = Math.max(0, ...['categories', 'sections', 'items'].flatMap(k => doc[k].map(r => r.id)));
      doc.meta = { songButton: false, ...doc.meta, nextId: Math.max(doc.meta?.nextId || 1, maxId + 1) };
      last = rowsOf(doc);
      return doc;
    },
    // บันทึกใน transaction เดียว: ครบทั้งหมดหรือไม่เปลี่ยนเลย
    async save(doc) {
      const now = rowsOf(doc), prev = last || { categories: new Map(), sections: new Map(), items: new Map() };
      const c = await pool.connect();
      try {
        await c.query('begin');
        await c.query(`insert into september_settings (name, value, updated_at) values ('menu_meta', $1::jsonb, now())
          on conflict (name) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(doc.meta)]);
        for (const k of ['items', 'sections', 'categories'])
          for (const id of prev[k].keys()) if (!now[k].has(id)) await c.query(`delete from ${TABLE[k]} where id = $1`, [id]);
        for (const k of ['categories', 'sections', 'items'])
          for (const r of doc[k]) if (prev[k].get(r.id) !== now[k].get(r.id)) await upsert(k, r, c);
        await c.query('commit');
        last = now;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally { c.release(); }
    },
    async putImage(img) {
      await pool.query(`insert into september_menu_images (id, mime, data, thumb_mime, thumb) values ($1, $2, $3, $4, $5)`,
        [img.id, img.mime, img.data.toString('base64'), img.thumbMime, img.thumb.toString('base64')]);
    },
    async getImage(id, thumb) {
      if (!IMG_ID.test(id)) return null;
      const r = (await pool.query(`select ${thumb ? 'thumb' : 'data'} as b from september_menu_images where id = $1`, [id])).rows[0];
      return r ? Buffer.from(r.b, 'base64') : null;
    },
    async deleteImage(id) { await pool.query(`delete from september_menu_images where id = $1`, [id]); },
    close: async () => { if (ownsPool) await pool.end(); },
  };
}

module.exports = { createMenuFileStorage, createMenuPgStorage, IMG_ID };
