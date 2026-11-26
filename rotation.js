// ลำดับการเล่นเพลย์ลิสต์ (ใช้ทั้งเพลย์ลิสต์ที่บันทึกไว้และ "เล่นครั้งนี้")
// กำหนดลำดับไว้ล่วงหน้า รวมถึงโหมดสุ่ม สิ่งที่แอดมินเห็นจึงตรงกับที่จะเล่นจริง
// เพลงที่คนขอแทรกเข้ามาไม่ทำให้เพลย์ลิสต์เริ่มใหม่ เพราะจำแค่เพลงล่าสุดของเพลย์ลิสต์ (lastId)
//
// state: { shuffle, lastId, upcoming: [id ที่จะเล่นในรอบนี้ (โหมดสุ่ม)], played: [id ที่เล่นแล้วในรอบนี้ (โหมดสุ่ม)] }
const crypto = require('crypto');

const newState = shuffle => ({ shuffle: !!shuffle, lastId: null, upcoming: [], played: [] });

// สุ่มลำดับใหม่ทั้งรอบ ไม่ให้เพลงแรกของรอบใหม่ซ้ำกับเพลงที่เพิ่งเล่นจบ
function newRound(songs, st) {
  const ids = songs.map(s => s.id);
  for (let i = ids.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  if (ids.length > 1 && ids[0] === st.lastId) [ids[0], ids[1]] = [ids[1], ids[0]];
  st.upcoming = ids; st.played = [];
}

// ปรับลำดับสุ่มให้ตรงกับเพลงในเพลย์ลิสต์ตอนนี้ (มีเพลงถูกลบ/เพิ่ม/ซิงก์) คืน true ถ้ามีการเปลี่ยน
function reconcile(songs, st) {
  if (!st.shuffle) return false;
  const before = st.upcoming.join() + '|' + st.played.join();
  const ids = new Set(songs.map(s => s.id));
  st.upcoming = st.upcoming.filter(id => ids.has(id));
  st.played = st.played.filter(id => ids.has(id));
  const known = new Set([...st.upcoming, ...st.played]);
  // เพลงใหม่แทรกในตำแหน่งสุ่มครั้งเดียว แล้วจำไว้ จึงไม่เปลี่ยนไปมาทุกครั้งที่ดู
  for (const s of songs) if (!known.has(s.id)) st.upcoming.splice(crypto.randomInt(st.upcoming.length + 1), 0, s.id);
  if (!st.upcoming.length && songs.length) newRound(songs, st);
  return before !== st.upcoming.join() + '|' + st.played.join();
}

// เพลงที่จะเล่นต่อจากนี้ในรอบนี้ ตามลำดับจริง (ถ้าเพิ่งเล่นเพลงสุดท้ายของรอบ = รอบถัดไปทั้งหมด)
function upcoming(songs, st) {
  if (!songs?.length) return [];
  if (st.shuffle) {
    const byId = new Map(songs.map(s => [s.id, s]));
    return st.upcoming.map(id => byId.get(id)).filter(Boolean);
  }
  const i = songs.findIndex(s => s.id === st.lastId);
  return i < 0 || i === songs.length - 1 ? songs.slice() : songs.slice(i + 1);
}

// หยิบเพลงถัดไปของเพลย์ลิสต์ (เพลงแรกของ upcoming เสมอ)
function take(songs, st) {
  reconcile(songs, st);
  const s = upcoming(songs, st)[0];
  if (!s) return null;
  st.lastId = s.id;
  if (st.shuffle) {
    st.upcoming.shift(); st.played.push(s.id);
    if (!st.upcoming.length) newRound(songs, st); // เตรียมรอบถัดไปไว้เลย เพื่อให้แสดงล่วงหน้าได้
  }
  return s;
}

module.exports = { newState, reconcile, upcoming, take };
