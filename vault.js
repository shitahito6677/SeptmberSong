// เข้ารหัส API key ก่อนบันทึก ด้วย AES-256-GCM และกุญแจที่สร้างจาก ENCRYPTION_SECRET
const crypto = require('crypto');
const MIN_SECRET = 16;

// คืน null ถ้าไม่ได้ตั้ง secret หรือสั้นเกินไป (เว็บจะไม่ยอมเพิ่ม key)
function createVault(secret) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET) return null;
  // ได้กุญแจ 64 ไบต์: 32 แรกใช้เข้ารหัส 32 หลังใช้ทำลายนิ้วมือตรวจ key ซ้ำ
  const material = crypto.scryptSync(secret, 'septembersong:api-keys:v1', 64);
  const encKey = material.subarray(0, 32), macKey = material.subarray(32);
  return {
    // aad ผูกข้อความเข้ารหัสไว้กับรายการ key นั้น ย้ายไปใส่รายการอื่นแล้วจะถอดไม่ได้
    encrypt(plain, aad) {
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
      c.setAAD(Buffer.from(String(aad)));
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
    },
    // คืน null ถ้าถอดไม่ได้ (secret เปลี่ยน หรือข้อมูลถูกแก้)
    decrypt(blob, aad) {
      try {
        if (!String(blob).startsWith('v1:')) return null;
        const raw = Buffer.from(blob.slice(3), 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', encKey, raw.subarray(0, 12));
        d.setAAD(Buffer.from(String(aad)));
        d.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
      } catch { return null; }
    },
    fingerprint: plain => crypto.createHmac('sha256', macKey).update(plain).digest('hex'),
  };
}

module.exports = { createVault, MIN_SECRET };
