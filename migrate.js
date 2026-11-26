// ย้ายข้อมูลเดิมจากไฟล์เข้าฐานข้อมูล (ใช้โดย npm run migrate-db และเทสต์)
// - data.json (คิว เพลย์ลิสต์ ประวัติ) และ api-keys.json (บัญชีค้นหาเพลง ตัวนับโควตา) ตรวจแยกกัน:
//   ย้ายเฉพาะส่วนที่ฐานข้อมูลยังไม่มี จึงไม่ทับข้อมูลที่มีอยู่ (แม้บัญชีจะย้ายไปแล้วก็ยังย้ายข้อมูลร้านได้)
// - ไม่ลบหรือแก้ไฟล์เดิม
// - ต่อฐานข้อมูลไม่ได้ = ไม่เขียนอะไรเลย
const { createPgStorage } = require('./keystorage');
const { createAppPgStorage } = require('./appstorage');
const { quotaDay } = require('./keystore');

async function migrateAll({ pool, keysFile, dataFile, log = console.log }) {
  const moved = [];
  const note = m => { moved.push(m); log(m); };
  const app = await createAppPgStorage(pool, { importFile: dataFile, log: note }).load();
  const keys = await createPgStorage(pool, { importFile: keysFile, log: note }).load({ day: quotaDay() });
  return {
    moved,
    playlists: app?.playlists?.length ?? 0, queue: app?.queue?.length ?? 0, history: app?.history?.length ?? 0,
    accounts: keys.accounts.length, usageToday: Object.keys(keys.usage).length,
  };
}

module.exports = { migrateAll };
