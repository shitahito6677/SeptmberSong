// ย้ายข้อมูลเดิมจากไฟล์ไปฐานข้อมูล (DATABASE_URL)
//   data.json      → คิว เพลย์ลิสต์ ลำดับการเล่น ประวัติ
//   api-keys.json  → บัญชีค้นหาเพลง และตัวนับโควตา
// ใช้: ตั้ง DATABASE_URL ใน .env แล้วรัน  npm run migrate-db
// รันซ้ำได้: ส่วนที่ฐานข้อมูลมีอยู่แล้วจะไม่ย้ายซ้ำและไม่ทับ / ไม่ลบไฟล์เดิม / ต่อฐานข้อมูลไม่ได้ = ไม่เขียนอะไรเลย
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile) && process.loadEnvFile) process.loadEnvFile(envFile);
const { createPool } = require('../keystorage');
const { migrateAll } = require('../migrate');

(async () => {
  if (!process.env.DATABASE_URL) { console.error('ยังไม่ได้ตั้ง DATABASE_URL (ใส่ในไฟล์ .env หรือ environment)'); process.exit(1); }
  const pool = createPool(process.env.DATABASE_URL);
  try {
    const r = await migrateAll({ pool, keysFile: path.join(root, 'api-keys.json'), dataFile: path.join(root, 'data.json') });
    if (!r.moved.length) console.log('ไม่มีอะไรต้องย้าย (ฐานข้อมูลมีข้อมูลอยู่แล้ว หรือไม่พบไฟล์เดิม) ไม่ได้เขียนทับอะไร');
    console.log(`ในฐานข้อมูลตอนนี้: เพลย์ลิสต์ ${r.playlists} · คิว ${r.queue} เพลง · ประวัติ ${r.history} เพลง · บัญชีค้นหาเพลง ${r.accounts} · ตัวนับของวันนี้ ${r.usageToday}`);
    console.log('ไฟล์เดิมยังอยู่ ไม่ได้ลบ');
  } catch (e) {
    console.error('ย้ายไม่สำเร็จ:', e.message); // ข้อความนี้ไม่มี URL หรือรหัสผ่าน
    process.exitCode = 1;
  } finally { await pool.end().catch(() => {}); }
})();
