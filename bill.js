// คิดบิล: ฟังก์ชันล้วน ใช้ทั้งในหน้า /cal (เบราว์เซอร์) และฝั่งเซิร์ฟเวอร์/เทสต์ เงินทุกจำนวนเป็นจำนวนเต็มบาท
// ราคามาจากเมนูในระบบเสมอ (ส่ง items เข้ามา) ไม่มีราคาฝังในไฟล์นี้
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Bill = factory();
})(this, function () {
  'use strict';
  var DEFAULTS = { iceDiscount: 30, bottlesPerIce: 4, glassIce: 5 };
  var LIMITS = { iceDiscount: [0, 10000], bottlesPerIce: [1, 100], glassIce: [0, 1000] };
  var MAX_QTY = 999, MAX_MONEY = 999999;

  function isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; }
  function money(v) { return isInt(v) && v >= 0 && v <= MAX_MONEY ? v : null; }

  // ค่าตั้งค่าที่ใช้ได้จริง (ค่าที่ผิดใช้ค่าเริ่มต้น)
  function settingsOf(s) {
    var out = {};
    for (var k in DEFAULTS) {
      var v = s && s[k], r = LIMITS[k];
      out[k] = isInt(v) && v >= r[0] && v <= r[1] ? v : DEFAULTS[k];
    }
    return out;
  }
  // ตรวจค่าตั้งค่าที่แอดมินส่งมา: คืนข้อความผิดพลาด หรือ null
  function settingsError(s) {
    for (var k in DEFAULTS) {
      if (!s || !Object.prototype.hasOwnProperty.call(s, k)) continue;
      var v = s[k], r = LIMITS[k];
      if (!isInt(v) || v < r[0] || v > r[1]) return k;
    }
    return null;
  }
  function nameOf(it) { return it.name_th || it.name_en || ''; }

  // input: { items: [{id, name_th, name_en, price, kind, bottles}] หรือ {id: item},
  //          lines: [{itemId, qty, glassIce, customPrice}], settings, openFee, openNote }
  function compute(input) {
    var s = settingsOf(input.settings), byId = {};
    var items = input.items || [];
    if (Array.isArray(items)) items.forEach(function (it) { byId[it.id] = it; }); else byId = items;

    var lines = [], subtotal = 0, counted = 0, buckets = [];
    (input.lines || []).forEach(function (l, index) {
      var it = byId[l && l.itemId], qty = l && l.qty;
      var line = { index: index, itemId: l && l.itemId, qty: qty, ok: false };
      lines.push(line);
      if (!it) { line.problem = 'missing'; return; }
      line.name = nameOf(it); line.no = it.no || ''; line.kind = it.kind || 'normal';
      if (!isInt(qty) || qty < 1 || qty > MAX_QTY) { line.problem = 'qty'; return; }
      // ราคาในเมนูเป็น null = ห้ามเดา ใช้ได้เฉพาะราคาที่กรอกเองในบรรทัดนี้
      var base = money(it.price);
      line.customPrice = base === null;
      if (base === null) {
        base = money(l.customPrice);
        if (base === null) { line.problem = 'price'; return; }
      }
      var beer = line.kind === 'beer';
      line.bottles = beer ? Math.max(1, isInt(it.bottles) ? it.bottles : 1) : 0;
      line.glassIce = beer && !!l.glassIce;
      line.base = base;
      line.unit = base + (line.glassIce ? s.glassIce * line.bottles : 0);
      line.total = line.unit * qty;
      line.ok = true;
      subtotal += line.total;
      // ขวดที่สั่งน้ำแข็งแก้วไม่นับสิทธิ์ถังฟรี
      if (beer && !line.glassIce) counted += line.bottles * qty;
      if (line.kind === 'ice') for (var k = 0; k < qty; k++) buckets.push({ itemId: it.id, name: line.name, price: line.unit, order: buckets.length });
    });

    // ถังฟรี = min(ถังในบิล, floor(ขวดที่นับได้ / ขวดต่อถัง)) หักจากถังราคาสูงสุดก่อน ครั้งละไม่เกินราคาถัง
    var free = Math.min(buckets.length, Math.floor(counted / s.bottlesPerIce));
    buckets.sort(function (a, b) { return b.price - a.price || a.order - b.order; });
    var discounts = [], discount = 0;
    for (var i = 0; i < free; i++) {
      var b = buckets[i], amount = Math.max(0, Math.min(s.iceDiscount, b.price));
      var d = discounts.filter(function (x) { return x.itemId === b.itemId && x.price === b.price; })[0];
      if (!d) { d = { itemId: b.itemId, name: b.name, price: b.price, count: 0, amount: 0 }; discounts.push(d); }
      d.count++; d.amount += amount; discount += amount;
    }
    var openFee = money(input.openFee) || 0;
    return {
      lines: lines, subtotal: subtotal, discount: discount, discounts: discounts, freeBuckets: free,
      countedBottles: counted, iceBuckets: buckets.length, openFee: openFee, openNote: String(input.openNote || '').trim(),
      total: subtotal - discount + openFee, incomplete: lines.some(function (x) { return !x.ok; }), settings: s,
    };
  }

  // บิลเป็นข้อความสำหรับคัดลอกส่งต่อ
  function text(r, opts) {
    opts = opts || {};
    var out = [opts.title || 'September · บิล'];
    if (opts.when) out.push(opts.when);
    out.push('');
    r.lines.forEach(function (l) {
      if (!l.ok) return;
      out.push(l.name + (l.glassIce ? ' (น้ำแข็งแก้ว)' : '') + ' x' + l.qty + ' @' + l.unit + ' = ' + l.total + (l.customPrice ? ' *ราคากรอกเอง' : ''));
    });
    out.push('');
    out.push('ยอดก่อนส่วนลด ' + r.subtotal);
    r.discounts.forEach(function (d) {
      out.push('ส่วนลดน้ำแข็งฟรี (ทุก ' + r.settings.bottlesPerIce + ' ขวด) ' + d.name + ' x' + d.count + ' -' + d.amount);
    });
    if (r.openFee) out.push('ค่าเปิดขวด' + (r.openNote ? ' (' + r.openNote + ')' : '') + ' ' + r.openFee);
    out.push('ยอดที่ต้องจ่าย ' + r.total + ' บาท');
    if (r.incomplete) out.push('* มีรายการที่ยังไม่ได้คิดเงิน');
    return out.join('\n');
  }

  return { DEFAULTS: DEFAULTS, LIMITS: LIMITS, compute: compute, text: text, settingsOf: settingsOf, settingsError: settingsError };
});
