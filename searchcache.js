// แคชผลค้นหา YouTube ลงไฟล์ (search-cache.json อยู่ใน .gitignore) จึงอยู่ต่อหลังรีสตาร์ต
// คำค้นเดิมใช้ผลจากแคช ไม่เรียก search.list ซ้ำ (การนับโควตาแยกตาม key อยู่ใน keystore.js)
const fs = require('fs');

function createSearchCache(file, { ttlMs = 3 * 24 * 3600e3, max = 300 } = {}) {
  let data = { entries: {} };
  // แคชเสียไม่เป็นไร เริ่มใหม่ได้ (ต่างจาก data.json ที่ต้องหยุดเพื่อไม่ให้เพลย์ลิสต์หาย)
  try { if (fs.existsSync(file)) data = { entries: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const save = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); };
  return {
    get(q) {
      const hit = data.entries[q];
      return hit && Date.now() - hit.at < ttlMs ? hit.results : null;
    },
    set(q, results) {
      delete data.entries[q];
      data.entries[q] = { at: Date.now(), results };
      const names = Object.keys(data.entries); // เรียงตามเวลาที่ใส่ อันเก่าสุดอยู่หน้า
      for (const n of names.slice(0, Math.max(0, names.length - max))) delete data.entries[n];
      save();
    },
  };
}

module.exports = { createSearchCache };
