(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var menu = $('menu'), strip = $('tabs'), wrap = strip.parentNode, bar = document.querySelector('.bar');
  var tabs = [].slice.call(strip.querySelectorAll('.tab'));
  var cats = [].slice.call(document.querySelectorAll('.cat'));
  var mq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  function motion() { return mq && mq.matches ? 'auto' : 'smooth'; }
  function scrollWin(top, how) {
    try { window.scrollTo({ top: top, behavior: how }); } catch (e) { window.scrollTo(0, top); }
  }

  // ---------- ความสูงแถบหมวด: ใช้เผื่อระยะไม่ให้แถบบังหัวป้ายหมวด ----------
  var barH = bar.offsetHeight;
  function measure() {
    barH = bar.offsetHeight;
    document.documentElement.style.setProperty('--bar-h', barH + 'px');
  }
  measure();

  // ---------- แท็บที่กำลังดูอยู่ ----------
  var current = null;
  function tabOf(id) { for (var i = 0; i < tabs.length; i++) if (tabs[i].getAttribute('data-for') === id) return tabs[i]; return null; }
  function center(tab, how) {
    var left = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
    if (how === 'auto') { strip.scrollLeft = left; return; }
    try { strip.scrollTo({ left: left, behavior: how || motion() }); } catch (e) { strip.scrollLeft = left; }
  }
  function setActive(id, how) {
    var shown = id || (cats.filter(function (c) { return !c.classList.contains('miss'); })[0] || {}).id;
    if (shown === current) return;
    current = shown;
    tabs.forEach(function (t) {
      if (t.getAttribute('data-for') === shown) t.setAttribute('aria-current', 'true'); else t.removeAttribute('aria-current');
    });
    var tab = tabOf(shown);
    if (tab) center(tab, how);
  }
  // ลิงก์ที่แชร์ได้: /menu#steak (อยู่เหนือหมวดแรก = ไม่มี #)
  var lastHash = location.hash;
  function setHash(id) {
    var h = id ? '#' + id : '';
    if (h === lastHash) return;
    lastHash = h;
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) {}
  }

  // หมวดที่หัวป้ายผ่านเส้นใต้แถบไปแล้วอันสุดท้าย = หมวดที่กำลังดู
  var locked = false;
  function line() { return barH + Math.min(window.innerHeight * 0.3, 220); }
  function compute() {
    if (locked) return;
    var y = line(), active = null, visible = cats.filter(function (c) { return !c.classList.contains('miss'); });
    for (var i = 0; i < visible.length; i++) if (visible[i].getBoundingClientRect().top <= y) active = visible[i].id;
    // เลื่อนจนสุดหน้าแล้ว หมวดสุดท้ายอาจขึ้นไม่ถึงเส้น
    if (visible.length && window.innerHeight + window.pageYOffset >= document.documentElement.scrollHeight - 2) active = visible[visible.length - 1].id;
    setActive(active);
    // หน้าบนสุด (หัวป้ายหมวดแรกยังไม่ถึงแถบ) = /menu เฉย ๆ
    var first = visible[0];
    setHash(first && active === first.id && first.getBoundingClientRect().top > barH + 40 ? null : active);
  }
  // IntersectionObserver: ทำงานเฉพาะตอนขอบหมวดผ่านแถบเส้นใต้แถบหมวด ไม่ต้องคำนวณทุกครั้งที่เลื่อน
  var io = null;
  function observe() {
    if (!('IntersectionObserver' in window)) return;
    if (io) io.disconnect();
    io = new IntersectionObserver(compute, { rootMargin: '-' + barH + 'px 0px -' + Math.max(0, window.innerHeight - line() - 1) + 'px 0px' });
    cats.forEach(function (c) { io.observe(c); });
  }
  observe();

  // ---------- วาร์ปไปหมวด ----------
  var idleTimer = null;
  function unlockLater() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { locked = false; compute(); }, 160);
  }
  function go(id, how) {
    var el = $(id);
    if (!el || !el.classList.contains('cat')) return false;
    locked = true;
    setActive(id, how);
    setHash(id);
    scrollWin(Math.max(0, el.getBoundingClientRect().top + window.pageYOffset - barH - 8), how);
    unlockLater();
    return true;
  }
  strip.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('.tab') : null;
    if (!a) return;
    e.preventDefault();
    go(a.getAttribute('data-for'), motion());
  });
  // #c-12 แบบเดิมยังเปิดได้
  function fromHash() {
    var h = decodeURIComponent(location.hash.slice(1));
    var old = h.match(/^c-(\d+)$/);
    if (old) { var c = document.querySelector('.cat[data-id="' + old[1] + '"]'); return c ? c.id : null; }
    return h && $(h) && $(h).classList.contains('cat') ? h : null;
  }
  window.addEventListener('hashchange', function () { var id = fromHash(); if (id) go(id, motion()); });
  var start = fromHash();
  if (start) {
    // เปิดลิงก์ที่มี # ตรง ๆ: ไปทันที แล้วจัดอีกครั้งเมื่อฟอนต์โหลดเสร็จ (ถ้าผู้ใช้ยังไม่ได้เลื่อนเอง)
    var moved = false;
    ['touchstart', 'wheel', 'keydown', 'mousedown'].forEach(function (ev) { window.addEventListener(ev, function () { moved = true; }, { passive: true, once: true }); });
    go(start, 'auto');
    var again = function () {
      if (moved || $('q').value) return;
      measure(); observe(); current = null; go(start, 'auto'); edges();
    };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(again);
    window.addEventListener('load', again);
  } else {
    setActive(null);
  }

  // ---------- เงาขอบแถบหมวดบอกว่ายังเลื่อนต่อได้ ----------
  function edges() {
    wrap.classList.toggle('l', strip.scrollLeft > 4);
    wrap.classList.toggle('r', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 4);
  }
  strip.addEventListener('scroll', edges, { passive: true });
  edges();

  // ---------- ค้นหา: กรองทั้งหน้า ซ่อนหมวด/หัวข้อที่ไม่มีรายการตรง ----------
  var q = $('q'), qx = $('qx'), none = $('none');
  var rows = [].slice.call(document.querySelectorAll('.it'));
  var secs = [].slice.call(document.querySelectorAll('.sec'));
  function norm(s) { return String(s).toLowerCase().replace(/\s+/g, ' ').trim(); }
  function filter() {
    var words = norm(q.value).split(' ').filter(Boolean), searching = words.length > 0, any = false;
    qx.hidden = !q.value;
    menu.classList.toggle('searching', searching);
    rows.forEach(function (r) {
      var key = r.getAttribute('data-q');
      r.classList.toggle('miss', searching && !words.every(function (w) { return key.indexOf(w) >= 0; }));
    });
    secs.forEach(function (s) { s.classList.toggle('miss', searching && !s.querySelector('.it:not(.miss)')); });
    cats.forEach(function (c) {
      var hit = !!c.querySelector('.it:not(.miss)');
      c.classList.toggle('miss', searching && !hit);
      var t = tabOf(c.id);
      if (t) t.hidden = searching && !hit;
      if (hit) any = true;
    });
    none.hidden = !searching || any;
    current = null;
    edges();
    compute();
  }
  function clearSearch() { q.value = ''; filter(); }
  q.addEventListener('input', filter);
  qx.addEventListener('click', function () { clearSearch(); q.focus(); });

  // ---------- ขนาดตัวอักษร ----------
  var fs = $('fs');
  function setBig(big) {
    document.documentElement.classList.toggle('big', big);
    fs.setAttribute('aria-pressed', String(big));
    fs.setAttribute('aria-label', big ? 'ลดขนาดตัวอักษร' : 'ขยายตัวอักษร');
    try { localStorage.setItem('menuText', big ? 'big' : 'normal'); } catch (e) {}
    measure(); observe(); edges(); compute();
  }
  fs.setAttribute('aria-pressed', String(document.documentElement.classList.contains('big')));
  fs.addEventListener('click', function () { setBig(!document.documentElement.classList.contains('big')); });

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { measure(); observe(); edges(); compute(); }, 150);
  });

  // ---------- ดูรูปเต็มจอ (ดึงรูปเต็มเมื่อแตะเท่านั้น) ----------
  var lb = $('lb'), lbImg = $('lbImg'), lbCap = $('lbCap'), opener = null;
  menu.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.ph') : null;
    if (!b) return;
    opener = b;
    lbImg.src = b.getAttribute('data-full');
    lbImg.alt = b.getAttribute('data-name');
    lbCap.textContent = b.getAttribute('data-name');
    lb.hidden = false;
    lb.setAttribute('tabindex', '-1');
    requestAnimationFrame(function () { lb.classList.add('show'); lb.focus(); });
  });
  function closeLb() {
    if (lb.hidden) return;
    lb.classList.remove('show');
    setTimeout(function () { lb.hidden = true; lbImg.removeAttribute('src'); if (opener) opener.focus(); }, motion() === 'auto' ? 0 : 180);
  }
  lb.addEventListener('click', closeLb);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeLb(); });

  // ---------- เลื่อน: ปุ่มขึ้นบนสุด (เกิน 2 หน้าจอ) และปลดล็อกหลังวาร์ปเสร็จ ----------
  var top = $('top'), ticking = false;
  window.addEventListener('scroll', function () {
    if (locked) unlockLater();
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      top.hidden = window.pageYOffset < window.innerHeight * 2;
      if (!io) compute(); // เบราว์เซอร์ที่ไม่มี IntersectionObserver
      ticking = false;
    });
  }, { passive: true });
  top.addEventListener('click', function () {
    locked = true;
    setActive(null);
    setHash(null);
    scrollWin(0, motion());
    unlockLater();
  });
})();
