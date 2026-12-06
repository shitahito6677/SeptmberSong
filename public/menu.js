(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var menu = $('menu'), tabs = [].slice.call(document.querySelectorAll('.tab'));
  var cats = [].slice.call(document.querySelectorAll('.cat'));
  var wrap = document.querySelector('.tabs-wrap'), strip = document.querySelector('.tabs');
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- หมวด ----------
  function center(tab) {
    var left = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
    try { strip.scrollTo({ left: left, behavior: reduce ? 'auto' : 'smooth' }); } catch (e) { strip.scrollLeft = left; }
  }
  function show(id, keepScroll) {
    tabs.forEach(function (t) { t.setAttribute('aria-selected', String(t.id === 't-' + id)); });
    cats.forEach(function (c) { c.classList.toggle('on', c.id === 'c-' + id); });
    var tab = $('t-' + id);
    if (tab) center(tab);
    if (!keepScroll) {
      var bar = document.querySelector('.bar'), top = menu.getBoundingClientRect().top + window.pageYOffset - bar.offsetHeight - 4;
      if (window.pageYOffset > top) window.scrollTo(0, top);
    }
    try { history.replaceState(null, '', '#c-' + id); } catch (e) {}
  }
  tabs.forEach(function (t) {
    t.addEventListener('click', function () {
      if ($('q').value) clearSearch();
      show(t.id.slice(2));
    });
  });
  // ลูกศรซ้าย/ขวาบนแถบหมวด
  strip.addEventListener('keydown', function (e) {
    var i = tabs.indexOf(document.activeElement);
    if (i < 0 || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    var n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    n.focus(); n.click(); e.preventDefault();
  });
  function edges() {
    wrap.classList.toggle('l', strip.scrollLeft > 4);
    wrap.classList.toggle('r', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 4);
  }
  strip.addEventListener('scroll', edges, { passive: true });
  window.addEventListener('resize', edges);
  var start = (location.hash.match(/^#c-(\d+)$/) || [])[1];
  if (start && $('c-' + start)) show(start, true);
  edges();

  // ---------- ค้นหา: ไทย อังกฤษ หรือเลขเมนู พิมพ์แล้วกรองทันที ----------
  var q = $('q'), qx = $('qx'), none = $('none');
  var rows = [].slice.call(document.querySelectorAll('.it'));
  function norm(s) { return String(s).toLowerCase().replace(/\s+/g, ' ').trim(); }
  function filter() {
    var words = norm(q.value).split(' ').filter(Boolean), any = false;
    qx.hidden = !q.value;
    menu.classList.toggle('searching', words.length > 0);
    rows.forEach(function (r) {
      var key = r.getAttribute('data-q');
      r.classList.toggle('miss', words.length > 0 && !words.every(function (w) { return key.indexOf(w) >= 0; }));
    });
    [].forEach.call(document.querySelectorAll('.sec'), function (s) {
      s.classList.toggle('miss', words.length > 0 && !s.querySelector('.it:not(.miss)'));
    });
    cats.forEach(function (c) {
      var hit = !!c.querySelector('.it:not(.miss)');
      c.classList.toggle('hit', words.length > 0 && hit);
      if (hit) any = true;
    });
    none.hidden = !words.length || any;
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
    edges();
  }
  fs.setAttribute('aria-pressed', String(document.documentElement.classList.contains('big')));
  fs.addEventListener('click', function () { setBig(!document.documentElement.classList.contains('big')); });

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
    setTimeout(function () { lb.hidden = true; lbImg.removeAttribute('src'); if (opener) opener.focus(); }, reduce ? 0 : 180);
  }
  lb.addEventListener('click', closeLb);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeLb(); });

  // ---------- ปุ่มขึ้นบนสุด: เลื่อนลงเกิน 2 หน้าจอ ----------
  var top = $('top'), ticking = false;
  window.addEventListener('scroll', function () {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () { top.hidden = window.pageYOffset < window.innerHeight * 2; ticking = false; });
  }, { passive: true });
  top.addEventListener('click', function () {
    try { window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  });
})();
