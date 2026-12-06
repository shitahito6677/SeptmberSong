// หน้าคิดบิล: ราคามาจาก /api/cal/state (เมนูในระบบ) ทุกครั้ง บิลในเครื่องเก็บแค่ id/จำนวน/ตัวเลือก ไม่เก็บราคา
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'september-bill-v1';
  var items = [], byId = {}, settings = window.Bill.settingsOf(null), loaded = false;
  var bill = readBill();

  function el(tag, props) {
    var e = document.createElement(tag), kids = [].slice.call(arguments, 2);
    Object.keys(props || {}).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), v);
      else if (k in e) e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    kids.forEach(function (c) { if (c !== null && c !== undefined && c !== false) e.append(c); });
    return e;
  }
  var toastTimer;
  function toast(msg, err) {
    var t = $('toast');
    t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, err ? 3500 : 1600);
  }
  function api(url, body) {
    return fetch(url, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .catch(function () { throw new Error('เชื่อมต่อไม่ได้ ลองใหม่อีกครั้งนะครับ'); })
      .then(function (r) {
        if (r.status === 401) { location.reload(); throw new Error('กรุณาเข้าสู่ระบบ'); }
        return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'ลองใหม่อีกครั้งนะครับ'); return d; });
      });
  }

  // ---------- บิลในเครื่อง (localStorage) ----------
  function readBill() {
    try {
      var b = JSON.parse(localStorage.getItem(KEY));
      if (b && Array.isArray(b.lines)) return { lines: b.lines.filter(function (l) { return l && typeof l.itemId === 'number'; }), openFee: b.openFee, openNote: b.openNote || '' };
    } catch (e) {}
    return { lines: [], openFee: null, openNote: '' };
  }
  function saveBill() { try { localStorage.setItem(KEY, JSON.stringify(bill)); } catch (e) {} }
  function result() {
    return window.Bill.compute({ items: byId, lines: bill.lines, settings: settings, openFee: bill.openFee, openNote: bill.openNote });
  }
  var nameOf = function (it) { return it.name_th || it.name_en || ''; };
  function kindBadge(it) {
    if (it.kind === 'beer') return el('em', { class: 'badge beer', text: 'เบียร์ ' + it.bottles + ' ขวด' });
    if (it.kind === 'ice') return el('em', { class: 'badge ice', text: 'น้ำแข็ง' });
    return null;
  }

  // ---------- โหลดเมนู (ราคาล่าสุด) ----------
  function load() {
    return api('/api/cal/state').then(function (d) {
      items = d.items; byId = {}; settings = d.settings; loaded = true;
      items.forEach(function (it) { byId[it.id] = it; });
      $('state').hidden = true;
      fillSettings(); renderIce(); search(); render();
    }).catch(function (e) {
      $('state').hidden = false;
      $('state').textContent = 'โหลดเมนูไม่ได้ ' + e.message;
    });
  }
  // กลับมาที่หน้านี้: โหลดราคาใหม่ (ราคาในเมนูอาจถูกแก้)
  document.addEventListener('visibilitychange', function () { if (!document.hidden && loaded) load(); });

  // ---------- เพิ่มรายการ ----------
  function add(it, customPrice) {
    var same = bill.lines.filter(function (l) { return l.itemId === it.id && !l.glassIce && (it.price !== null || l.customPrice === customPrice); })[0];
    if (same) same.qty = Math.min(999, same.qty + 1);
    else bill.lines.push({ itemId: it.id, qty: 1, glassIce: false, customPrice: it.price === null ? customPrice : null });
    render();
    var n = bill.lines.reduce(function (a, l) { return a + (l.itemId === it.id ? l.qty : 0); }, 0);
    toast('เพิ่ม ' + nameOf(it) + ' แล้ว (' + n + ')');
  }
  function parseMoney(v) {
    v = String(v).replace(/[,\s]/g, '');
    return /^\d{1,6}$/.test(v) ? Number(v) : null;
  }

  // ---------- ค้นหา ----------
  var openCustom = null;
  function norm(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
  function search() {
    var words = norm($('q').value).split(' ').filter(Boolean);
    $('qx').hidden = !$('q').value;
    var list = $('results');
    if (!words.length) { list.replaceChildren(); return; }
    var hits = items.filter(function (it) {
      var k = norm([it.no, it.name_th, it.name_en].join(' '));
      return words.every(function (w) { return k.indexOf(w) >= 0; });
    }).slice(0, 12);
    if (!hits.length) { list.replaceChildren(el('li', { class: 'state', text: 'ไม่พบเมนูที่ค้นหา' })); return; }
    list.replaceChildren.apply(list, hits.map(function (it) {
      var li = el('li');
      var btn = el('button', { type: 'button', class: 'res', 'aria-label': 'เพิ่ม ' + nameOf(it) },
        el('span', { class: 'res-no', text: it.no || '' }),
        el('span', { class: 'res-txt' },
          el('span', { class: 'res-name', text: nameOf(it) }),
          el('span', { class: 'res-sub' }, it.name_th && it.name_en ? it.name_en + ' ' : '', kindBadge(it),
            it.sold_out ? el('em', { class: 'badge out', text: 'หมด' }) : null,
            it.price === null ? el('em', { class: 'badge warn', text: 'ยังไม่ใส่ราคา' }) : null)),
        it.price !== null ? el('span', { class: 'res-price', text: String(it.price) }) : el('span', { class: 'res-add', text: 'กรอกราคา' }));
      btn.addEventListener('click', function () {
        if (it.price !== null) return add(it);
        openCustom = openCustom === it.id ? null : it.id; search();
        var i = document.getElementById('cp-' + it.id); if (i) i.focus();
      });
      li.append(btn);
      // ราคาในเมนูยังไม่ใส่: ห้ามเดา ต้องกรอกราคาเองก่อนเพิ่ม
      if (openCustom === it.id) {
        var input = el('input', { type: 'text', inputMode: 'numeric', maxLength: 6, id: 'cp-' + it.id, placeholder: 'ราคาต่อหน่วย' });
        var addBtn = el('button', { type: 'button', class: 'btn primary', text: 'เพิ่ม' });
        var go = function () {
          var p = parseMoney(input.value);
          if (p === null) { input.classList.add('bad'); toast('กรอกราคาเป็นตัวเลขก่อนครับ', true); return; }
          openCustom = null; add(it, p); search();
        };
        addBtn.addEventListener('click', go);
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
        li.append(el('div', { class: 'custom' }, el('label', {}, 'เมนูนี้ยังไม่ใส่ราคา กรอกราคาเอง', input), addBtn));
      }
      return li;
    }));
  }
  $('q').addEventListener('input', function () { openCustom = null; search(); });
  $('qx').addEventListener('click', function () { $('q').value = ''; search(); $('q').focus(); });

  // ปุ่มน้ำแข็ง: ค่าเริ่มต้นคือถังราคา 30 (ถ้าไม่มีใช้ถังที่ถูกสุด)
  function renderIce() {
    var ice = items.filter(function (it) { return it.kind === 'ice'; });
    var priced = ice.filter(function (it) { return it.price !== null; }).sort(function (a, b) { return a.price - b.price; });
    var def = priced.filter(function (it) { return it.price === 30; })[0] || priced[0];
    var order = def ? [def].concat(ice.filter(function (it) { return it !== def; })) : ice;
    $('ice').replaceChildren.apply($('ice'), order.map(function (it) {
      return el('button', { type: 'button', class: 'btn' + (it === def ? ' def' : ''), onclick: function () {
        if (it.price === null) { $('q').value = nameOf(it); openCustom = it.id; search(); return; }
        add(it);
      } }, '+ ' + nameOf(it) + (it.price !== null ? ' ' + it.price : ''));
    }));
  }

  // ---------- บิล ----------
  function render() {
    var r = result(), list = $('lines'), frag = document.createDocumentFragment();
    r.lines.forEach(function (x) {
      var l = bill.lines[x.index], it = byId[l.itemId];
      var li = el('li', { class: 'ln' + (x.ok ? '' : ' bad') });
      if (!it) {
        li.append(el('div', { class: 'ln-top' }, el('span', { class: 'ln-name', text: 'เมนูนี้ถูกลบออกจากเมนูแล้ว' })),
          el('div', { class: 'ln-ctl' }, el('button', { type: 'button', class: 'btn ghost del', text: 'ลบ', onclick: function () { remove(x.index); } })));
        frag.append(li); return;
      }
      li.append(el('div', { class: 'ln-top' },
        el('span', { class: 'ln-name' }, (it.no ? it.no + ' ' : '') + nameOf(it) + (x.glassIce ? ' (น้ำแข็งแก้ว)' : '')),
        el('span', { class: 'ln-total', text: x.ok ? String(x.total) : '—' })));
      li.append(el('div', { class: 'ln-meta' }, x.ok ? x.unit + ' × ' + x.qty + ' ' : '', kindBadge(it)));
      if (x.customPrice) {
        var price = el('input', { type: 'text', inputMode: 'numeric', maxLength: 6, value: l.customPrice === null || l.customPrice === undefined ? '' : String(l.customPrice), 'aria-label': 'ราคาต่อหน่วย ' + nameOf(it) });
        price.addEventListener('change', function () { l.customPrice = parseMoney(price.value); render(); });
        li.append(el('p', { class: 'ln-warn', text: x.ok ? 'ราคากรอกเอง (เมนูยังไม่ใส่ราคา)' : 'เมนูนี้ยังไม่ใส่ราคา กรอกราคาเองก่อนจึงจะคิดเงิน' }),
          el('label', { class: 'ln-price' }, 'ราคาต่อหน่วย (กรอกเอง)', price));
      }
      if (it.kind === 'beer') {
        var cb = el('input', { type: 'checkbox', checked: !!l.glassIce });
        cb.addEventListener('change', function () { l.glassIce = cb.checked; render(); });
        li.append(el('label', { class: 'glass' }, cb, 'น้ำแข็งแก้ว (+' + settings.glassIce + ' บาท/ขวด ไม่นับสิทธิ์ถังฟรี)'));
      }
      li.append(el('div', { class: 'ln-ctl' },
        el('button', { type: 'button', class: 'step', 'aria-label': 'ลดจำนวน ' + nameOf(it), disabled: l.qty <= 1, text: '−', onclick: function () { l.qty = Math.max(1, l.qty - 1); render(); } }),
        el('span', { class: 'qty', text: String(l.qty), 'aria-label': 'จำนวน ' + l.qty }),
        el('button', { type: 'button', class: 'step', 'aria-label': 'เพิ่มจำนวน ' + nameOf(it), text: '+', onclick: function () { l.qty = Math.min(999, l.qty + 1); render(); } }),
        el('button', { type: 'button', class: 'btn ghost del', text: 'ลบ', 'aria-label': 'ลบ ' + nameOf(it), onclick: function () { remove(x.index); } })));
      frag.append(li);
    });
    // บรรทัดส่วนลดน้ำแข็งฟรี และค่าเปิดขวด
    r.discounts.forEach(function (d) {
      frag.append(el('li', { class: 'disc' }, el('span', { text: 'ส่วนลดน้ำแข็งฟรี (ทุก ' + r.settings.bottlesPerIce + ' ขวด) ' + d.name + ' × ' + d.count }), el('b', { text: '−' + d.amount })));
    });
    if (r.openFee) frag.append(el('li', { class: 'disc fee-line' }, el('span', { text: 'ค่าเปิดขวด' + (r.openNote ? ' (' + r.openNote + ')' : '') }), el('b', { text: '+' + r.openFee })));
    if (r.countedBottles || r.iceBuckets) {
      frag.append(el('li', { class: 'info', text: 'นับสิทธิ์ได้ ' + r.countedBottles + ' ขวด → น้ำแข็งฟรีได้ ' + Math.floor(r.countedBottles / r.settings.bottlesPerIce) +
        ' ถัง · มีน้ำแข็งในบิล ' + r.iceBuckets + ' ถัง · ใช้สิทธิ์ ' + r.freeBuckets + ' ถัง' }));
    }
    list.replaceChildren(frag);
    $('empty').hidden = bill.lines.length > 0;
    var n = bill.lines.reduce(function (a, l) { return a + (l.qty || 0); }, 0);
    $('count').textContent = n ? '(' + n + ' รายการ)' : '';
    $('sSub').textContent = r.subtotal;
    $('sDisc').textContent = r.discount ? '−' + r.discount : '0';
    $('sFee').textContent = r.openFee;
    $('sTotal').textContent = r.total;
    $('sWarn').hidden = !r.incomplete;
    $('sWarn').textContent = 'มีรายการที่ยังไม่ได้คิดเงิน (ยังไม่ใส่ราคา หรือเมนูถูกลบ)';
    $('clear').disabled = !bill.lines.length && !bill.openFee && !bill.openNote;
    saveBill();
    measure();
  }
  function remove(i) { bill.lines.splice(i, 1); render(); }

  // ค่าเปิดขวด
  $('fee').value = bill.openFee ? String(bill.openFee) : '';
  $('feeNote').value = bill.openNote || '';
  $('fee').addEventListener('input', function () {
    var v = $('fee').value.trim(), p = v === '' ? 0 : parseMoney(v);
    $('fee').classList.toggle('bad', p === null);
    if (p !== null) { bill.openFee = p; render(); }
  });
  $('feeNote').addEventListener('input', function () { bill.openNote = $('feeNote').value.slice(0, 80); render(); });

  // ---------- คัดลอก / ล้าง ----------
  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise(function (ok, no) {
      var ta = el('textarea', { value: t, readOnly: true });
      ta.style.position = 'fixed'; ta.style.top = '-1000px';
      document.body.append(ta); ta.select();
      var done = false;
      try { done = document.execCommand('copy'); } catch (e) {}
      ta.remove();
      done ? ok() : no(new Error('copy'));
    });
  }
  $('copy').addEventListener('click', function () {
    var r = result();
    if (!bill.lines.length) return toast('ยังไม่มีรายการในบิลครับ', true);
    var when = new Date().toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
    copyText(window.Bill.text(r, { when: when })).then(function () { toast('คัดลอกบิลแล้วครับ'); }, function () { toast('คัดลอกไม่ได้ ลองใหม่อีกครั้งนะครับ', true); });
  });
  $('clear').addEventListener('click', function () {
    var m = $('modal'), last = document.activeElement;
    $('mTitle').textContent = 'ล้างบิล';
    $('mText').textContent = 'ล้างบิลนี้? รายการ ' + bill.lines.length + ' บรรทัดและค่าเปิดขวดจะหายไป';
    m.hidden = false; $('mCancel').focus();
    var close = function (yes) {
      m.hidden = true; $('mOk').onclick = $('mCancel').onclick = m.onkeydown = null;
      if (yes) { bill = { lines: [], openFee: null, openNote: '' }; $('fee').value = ''; $('feeNote').value = ''; render(); toast('ล้างบิลแล้วครับ'); }
      if (last) last.focus();
    };
    $('mOk').onclick = function () { close(true); };
    $('mCancel').onclick = function () { close(false); };
    m.onkeydown = function (e) { if (e.key === 'Escape') close(false); };
  });

  // ---------- ตั้งค่า ----------
  function fillSettings() { $('sIce').value = settings.iceDiscount; $('sPer').value = settings.bottlesPerIce; $('sGlass').value = settings.glassIce; }
  $('setBtn').addEventListener('click', function () {
    var open = $('settings').hidden;
    $('settings').hidden = !open; $('setBtn').setAttribute('aria-expanded', String(open));
    if (open) fillSettings();
  });
  $('setForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var body = { iceDiscount: parseMoney($('sIce').value), bottlesPerIce: parseMoney($('sPer').value), glassIce: parseMoney($('sGlass').value) };
    if (body.iceDiscount === null || body.bottlesPerIce === null || body.glassIce === null) { $('setMsg').textContent = 'ใส่เป็นตัวเลขจำนวนเต็มทุกช่องครับ'; return; }
    $('setMsg').textContent = '';
    api('/api/cal/settings', body).then(function (d) {
      settings = d.settings; fillSettings(); render(); toast('บันทึกค่าแล้วครับ');
      $('settings').hidden = true; $('setBtn').setAttribute('aria-expanded', 'false');
    }).catch(function (err) { $('setMsg').textContent = err.message; });
  });
  $('logout').addEventListener('click', function () {
    fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).finally(function () { location.reload(); });
  });

  // ความสูงแถบสรุป: เว้นที่ด้านล่างไม่ให้บังบิล
  function measure() { document.documentElement.style.setProperty('--sum-h', $('sum').offsetHeight + 'px'); }
  window.addEventListener('resize', measure);

  render();
  load();
})();
