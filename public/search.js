// ช่องค้นหาเพลง ใช้ร่วมกันทั้งหน้าลูกค้าและแอดมิน
// ค้นในเพลงของร้าน (ที่บันทึกและที่เคยเปิด) ก่อน ไม่เสียโควตา ถ้าไม่เจอจึงค้นใน YouTube ให้เอง
// ค้นใน YouTube 1 ครั้ง = search.list 1 ครั้ง (40 ผล ไม่มีโหลดเพิ่ม) คำเดิมใช้ผลจากแคชของเซิร์ฟเวอร์
// วางลิงก์ YouTube ในช่องค้นหาได้ (ไม่ใช้โควตาค้นหา) ระบบดึงชื่อเพลงแล้วเลือกให้เลย
(function () {
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids.filter(k => k !== null && k !== undefined && k !== false));
    return e;
  };
  const thumbOf = s => s.thumbnail || `https://i.ytimg.com/vi/${s.videoId}/mqdefault.jpg`;
  // การ์ดเพลง: รูปปกซ้าย ชื่อไม่เกิน 2 บรรทัด ชื่อช่องตัวเล็ก
  function songCard(s, sub, tag = 'div') {
    return el(tag, { className: 'song', ...(tag === 'button' && { type: 'button' }) },
      el('img', { src: thumbOf(s), alt: '', loading: 'lazy', width: 96, height: 54 }),
      el('span', { className: 'meta' }, el('span', { className: 't', textContent: s.title }), sub ? el('span', { className: 'c', textContent: sub }) : null));
  }
  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({ error: 'เซิร์ฟเวอร์ตอบกลับผิดปกติ' }));
    if (!r.ok) { const e = new Error(d.error || 'ทำรายการไม่สำเร็จ'); e.status = r.status; throw e; }
    return d;
  }

  // root: กล่องที่จะวางช่องค้นหา / onSelect(song|null) / onQuota(ข้อความ) เมื่อโควตาหมด
  const isLink = t => /(^|\s)(https?:\/\/)?((www|m|music)\.)?(youtube\.com|youtu\.be)\//i.test(t);
  function mount(root, { onSelect = () => {}, onQuota = () => {}, onSearched = () => {}, placeholder = 'ค้นหาชื่อเพลง หรือวางลิงก์ YouTube' } = {}) {
    const input = el('input', { type: 'search', placeholder, maxLength: 100, required: true, enterKeyHint: 'search', autocomplete: 'off' });
    const go = el('button', { textContent: 'ค้นหา' });
    const form = el('form', { className: 'searchbar', role: 'search' }, input, go);
    const status = el('div', { className: 'state', role: 'status', textContent: 'พิมพ์ชื่อเพลงแล้วกดค้นหา' });
    const list = el('div', { className: 'results', hidden: true });
    const ytBtn = el('button', { type: 'button', className: 'ghost', textContent: '🔎 ค้นใน YouTube' });
    root.append(form, status, list);

    let query = '', picked = null, busy = false;
    const setStatus = (text, cls = '') => { status.textContent = text; status.className = 'state ' + cls; status.hidden = !text; };
    function pick(card, song) {
      if (picked) picked.classList.remove('sel');
      picked = picked === card ? null : card; // กดซ้ำ = ยกเลิกเลือก
      if (picked) picked.classList.add('sel');
      onSelect(picked ? song : null);
    }
    const cards = (songs, subOf) => songs.map(s => { const c = songCard(s, subOf(s), 'button'); c.onclick = () => pick(c, s); return c; });

    async function searchYouTube() {
      if (busy || !query) return;
      busy = true; go.disabled = ytBtn.disabled = true;
      ytBtn.remove();
      setStatus('กำลังค้นใน YouTube…', 'loading');
      try {
        const d = await post('/api/search', { q: query });
        list.append(el('div', { className: 'group', textContent: `จาก YouTube (${d.results.length})` }),
          ...cards(d.results, s => [s.channelTitle, s.duration].filter(Boolean).join(' · ')));
        list.hidden = !list.children.length;
        setStatus(d.results.length ? '' : 'ไม่พบวิดีโอที่เล่นได้ ลองคำค้นอื่น');
      } catch (e) {
        setStatus('❌ ' + e.message, 'err');
        if (e.status === 429 || /โควตา/.test(e.message)) onQuota(e.message);
      } finally { busy = false; go.disabled = ytBtn.disabled = false; onSearched(); }
    }
    ytBtn.onclick = searchYouTube;

    form.onsubmit = async e => {
      e.preventDefault();
      if (busy) return; // กันกดรัว
      query = input.value.trim();
      if (isLink(query)) return lookup(query);
      if (query.length < 2) return setStatus('พิมพ์อย่างน้อย 2 ตัวอักษร', 'err');
      input.blur();
      if (picked) pick(picked);
      list.replaceChildren(); list.hidden = true; list.scrollTop = 0;
      busy = true; go.disabled = true; setStatus('กำลังค้นหา…', 'loading');
      let local = [];
      try { local = (await post('/api/search/local', { q: query })).results; }
      catch (err) { busy = false; go.disabled = false; return setStatus('❌ ' + err.message, 'err'); }
      busy = false; go.disabled = false;
      if (!local.length) return searchYouTube(); // ไม่มีในร้าน ค้นใน YouTube ให้เลย
      list.append(el('div', { className: 'group', textContent: `ในร้าน (${local.length}) · ไม่เสียโควตา` }), ...cards(local, s => s.from), ytBtn);
      list.hidden = false; setStatus('');
      onSearched();
    };
    // ลิงก์ YouTube: ดึงชื่อเพลงจากลิงก์ (ไม่ใช้โควตาค้นหา) แล้วเลือกเพลงนั้นให้เลย
    async function lookup(link) {
      input.blur();
      if (picked) pick(picked);
      list.replaceChildren(); list.hidden = true;
      busy = true; go.disabled = true; setStatus('กำลังเปิดลิงก์…', 'loading');
      try {
        const { song } = await post('/api/lookup', { link });
        const [card] = cards([song], () => 'จากลิงก์ที่วาง');
        list.append(el('div', { className: 'group', textContent: 'จากลิงก์' }), card);
        list.hidden = false; setStatus('');
        pick(card, song);
      } catch (e) { setStatus('❌ ' + e.message, 'err'); }
      finally { busy = false; go.disabled = false; }
    }
    return {
      clear() { if (picked) pick(picked); },
      focus() { input.focus(); },
      // ส่งสำเร็จแล้ว: ซ่อนผล ล้างช่องค้นหาและเพลงที่เลือก แล้วแสดงข้อความ
      reset(message = '') {
        if (picked) pick(picked);
        input.value = ''; query = '';
        list.replaceChildren(); list.hidden = true;
        setStatus(message, message ? 'ok' : '');
      },
    };
  }

  window.SongSearch = { mount, songCard, el, post };
})();
