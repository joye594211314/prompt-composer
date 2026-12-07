const { itemKey, toggle } = window.Composer;
const { makeCustomItem, hoverText } = window.NoteHelpers;
const F = window.Features;
const W = window.WebFx;

const STORE = 'promptComposer.custom.v1';
const $ = (id) => document.getElementById(id);
let data, rawData, current, mode = 'tag', target = 'pos', query = '', editing = null;
let parseTimer = null;                     // 使用者輸入後的解析延遲計時器
let parseNegTimer = null;                  // 反向英文框的解析計時器
let undoStack = [];                        // 復原堆疊（最近 20 步；只含已選、預設主詞、輸出格式，不含版面）
let defaultIdx = null;              // 預設主詞在正面清單的位置：null＝最前面；拖曳後記住位置
let defaultOn = true;               // 預設主詞（一位成年女性）是否仍帶著；使用者移除後不再自動加回
const sel = { pos: [], neg: [] };   // 正面 / 反向已選（依點選順序）
let custom = {};                    // { [categoryId]: [{zh,tag,phrase,note?}] }
let combos = [];                    // [{name,mode,pos:[snap],neg:[snap]}]
let overrides = {};                 // 內建詞的修改：{ [categoryId]: [{orig:{zh}, zh,tag,phrase,...}] }（tags.json 不動）
let dfltOv = null;                  // 預設主詞的修改 {zh,tag,phrase}；null＝用原始
let order = {};                     // 各分類的標籤排序：{ [categoryId]: [id] }
let history = [];                   // 最近 50 次複製：[{t,en,zh,neg,combo,kind?}]（存在同一個資料檔的 __history）
let reorderMode = false;            // 手機：開啟後才拖曳排序（避免和捲動、點選衝突）
const coarse = window.matchMedia ? window.matchMedia('(pointer: coarse)') : { matches: false };
const narrow = window.matchMedia ? window.matchMedia('(max-width: 720px)') : { matches: false };
// data＝套用修改後的有效詞庫（顯示、搜尋、組合、解析都用它）；rawData＝tags.json 原樣
const rebuild = () => { data = F.effectiveData(rawData, overrides, dfltOv); };
// 桌面版（Electron preload / lite 注入 window.desktop）存成檔案；瀏覽器版用 localStorage
const bridge = window.desktop || null;

// ───── 儲存與同步 ─────
// 桌面 exe：bridge 存檔。
// 網頁版：資料存在瀏覽器的 localStorage。若伺服器有 /api/data（web-server.mjs），
// 以伺服器為準並在變更後延遲上傳（最後寫入為準），手機與電腦共用同一份資料。
// GitHub Pages 等純靜態站（window.STATIC_SITE＝true）：不探測伺服器、不用翻譯代理；
// 每台裝置各自保存，用「匯出／匯入」搬家。
const staticSite = !!window.STATIC_SITE;
const DIRTY = 'promptComposer.dirty.v1', REV = 'promptComposer.rev.v1';
let serverMode = false, syncTimer = null, retryTimer = null, syncRev = '', syncBusy = false, syncState = '';
const storeObj = () => F.joinStore(custom, combos, { overrides, defaultSubject: dfltOv, order, history });
const readCache = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
const writeCache = (obj) => { try { localStorage.setItem(STORE, JSON.stringify(obj)); } catch {} };
const isDirty = () => { try { return localStorage.getItem(DIRTY) === '1'; } catch { return false; } };
const setDirty = (v) => { try { localStorage.setItem(DIRTY, v ? '1' : '0'); } catch {} };
const setRev = (r) => { syncRev = r || ''; try { localStorage.setItem(REV, syncRev); } catch {} };
async function getServer(ms) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), ms || 6000) : null;
  try {
    const r = await fetch('api/data', { cache: 'no-store', signal: ctl && ctl.signal });
    if (r.status === 404 || r.status === 405 || r.status === 501) return { none: true };
    if (!r.ok) return { error: true };
    const j = await r.json();
    if (!j || typeof j.data !== 'object' || j.data === null || Array.isArray(j.data)) return { none: true };
    return j;
  } catch { return { error: true }; } finally { if (t) clearTimeout(t); }
}
function setSync(state, note) {
  syncState = state;
  if (bridge) return;
  const box = $('syncBox'), dot = $('syncDot');
  if (!box) return;
  // 純靜態或沒有同步伺服器：隱藏狀態點與「從伺服器重新載入」，改提示用匯出／匯入搬家。
  if (staticSite || state === 'local') {
    box.hidden = false;
    box.setAttribute('aria-label', '資料保存方式');
    $('syncState').textContent = '資料只存在這個瀏覽器。搬家請用「匯出／匯入」。';
    $('syncState').className = 'sync-local';
    $('syncReload').hidden = true;
    if (dot) { dot.hidden = true; dot.removeAttribute('title'); }
    return;
  }
  box.hidden = false;
  box.setAttribute('aria-label', '同步');
  const label = W.syncLabel(state) + (note ? `（${note}）` : '');
  $('syncState').textContent = label;
  $('syncState').className = 'sync-' + state;
  $('syncReload').hidden = !serverMode;
  dot.hidden = false; dot.className = 'syncdot sync-' + state; dot.title = label;
}
async function loadStore() {
  let raw;
  if (bridge) {
    try { raw = (await bridge.loadCustom()) || {}; } catch { raw = {}; }
    return F.splitStore(raw);
  }
  const cache = readCache();
  if (staticSite || !/^https?:$/.test(location.protocol)) { setSync('local'); return F.splitStore(cache); }
  setSync('loading');
  const s = await getServer();
  if (!s.none && !s.error) {
    serverMode = true;
    const hasLocal = Object.keys(cache).length > 0;
    if ((isDirty() && hasLocal) || (!s.rev && hasLocal)) { // 離線時改過、或伺服器還是空的：把這台的資料推上去（最後寫入為準）
      syncRev = s.rev || '';
      setDirty(true); // 啟動完成後再上傳
      return F.splitStore(cache);
    }
    setRev(s.rev); writeCache(s.data); setDirty(false); setSync('synced');
    return F.splitStore(s.data);
  }
  let hadRev = null;
  try { hadRev = localStorage.getItem(REV); } catch {}
  if (s.error && hadRev != null) { serverMode = true; syncRev = hadRev; setSync('offline'); scheduleRetry(); }
  else setSync('local');
  return F.splitStore(cache);
}
function saveStore() {
  const obj = storeObj(); // 舊格式 + 保留鍵
  if (bridge) {
    window.__saving = bridge.saveCustom(obj).catch(() => {
      $('addMsg').textContent = '自訂詞存檔失敗';
    });
    return;
  }
  writeCache(obj);
  if (serverMode) { setDirty(true); queueSync(800); }
}
function queueSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(pushSync, ms == null ? 800 : ms); }
function scheduleRetry() { clearTimeout(retryTimer); retryTimer = setTimeout(() => { if (isDirty()) pushSync(); else pullSync(); }, 30000); }
async function pushSync() {
  if (!serverMode) return;
  if (syncBusy) { queueSync(500); return; }
  syncBusy = true; setSync('saving');
  const body = JSON.stringify(storeObj());
  try {
    const r = await fetch('api/data', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': syncRev }, body, cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.rev) {
      setRev(j.rev);
      if (JSON.stringify(storeObj()) === body) setDirty(false); else queueSync(300); // 上傳期間又改了：再傳一次
      setSync('synced');
      if (j.overwrote) toast('已同步（覆蓋了另一台裝置稍早的變更；伺服器保留最近 10 份備份）');
    } else if (r.status >= 400 && r.status < 500) {
      setSync('error', j.error || String(r.status));
    } else { setSync('offline'); scheduleRetry(); }
  } catch { setSync('offline'); scheduleRetry(); }
  finally { syncBusy = false; }
}
// 從伺服器載入並取代目前資料（force：手動「從伺服器重新載入」，會放棄這台未同步的變更）
async function pullSync(force) {
  if (!serverMode || syncBusy) return false;
  if (!force && (isDirty() || editing)) return false;
  const s = await getServer();
  if (s.none || s.error) { setSync('offline'); if (!force) scheduleRetry(); return false; }
  if (!force && s.rev === syncRev) { setSync('synced'); return false; }
  setRev(s.rev); writeCache(s.data); setDirty(false);
  applyStoreData(s.data);
  setSync('synced');
  return true;
}
function applyStoreData(raw) {
  ({ custom, combos, overrides, defaultSubject: dfltOv, order, history } = F.splitStore(raw));
  history = W.cleanHistory(history);
  rebuild();
  if (!catById(current)) current = data.categories[0].id;
  const c = F.makeCombo('x', sel.pos, sel.neg, mode, defaultOn, defaultIdx), a = F.applyCombo(c, data, custom, overrides);
  sel.pos = a.pos; sel.neg = a.neg; // 已選的詞對到新資料（改字、刪除的內建修改等）
  renderCats(); renderItems(); renderCombos(); renderResult();
  if ($('histDlg').open) renderHistory();
}

// ───── 版面（分割位置、輸出框高度）─────
// 網頁版存 localStorage；lite 桌面版每次啟動的本機埠不同（localStorage 留不住），改存 %APPDATA%\提示詞組合器\layout.json。
const LAYOUT_KEY = 'promptComposer.layout.v1';
const OUT_IDS = ['outEn', 'outZh', 'outNegEn', 'outNegZh'];
let layout = { split: 0.5, heights: {} };
let layoutTimer;
let applyRH = () => {};
async function loadLayout() {
  let raw;
  if (bridge && bridge.loadLayout) { try { raw = await bridge.loadLayout(); } catch {} }
  else { try { raw = JSON.parse(localStorage.getItem(LAYOUT_KEY)); } catch {} }
  return F.sanitizeLayout(raw);
}
function saveLayout() {
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => {
    layout = F.sanitizeLayout(layout);
    if (bridge && bridge.saveLayout) { try { bridge.saveLayout(layout).catch(() => {}); } catch {} }
    else { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch {} }
  }, 300);
}
function applyLayout() {
  $('result').style.setProperty('--split', layout.split);
}
function syncHeadH() {
  const h = document.querySelector('header');
  if (h) document.documentElement.style.setProperty('--head-h', h.offsetHeight + 'px');
}
function fitArea(el, minRows, maxRows) {
  if (!el) return;
  const cs = getComputedStyle(el);
  const lh = parseFloat(cs.lineHeight) || 21;
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
    + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  el.style.height = 'auto';
  const min = minRows * lh + pad;
  const max = maxRows != null ? maxRows * lh + pad : Infinity;
  const need = el.scrollHeight;
  el.style.height = Math.min(max, Math.max(min, need)) + 'px';
  el.style.overflowY = (maxRows != null && need > max + 1) ? 'auto' : 'hidden';
}
function fitOutputs() {
  fitArea($('outEn'), 6);
  fitArea($('outNegEn'), 6);
  fitArea($('outZh'), $('outZh').value.trim() ? 3 : 2);
  fitArea($('outNegZh'), $('outNegZh').value.trim() ? 3 : 2);
  if ($('trZh')) fitArea($('trZh'), 3, 16);
  if ($('trEn')) fitArea($('trEn'), 3, 16);
}
function wireLayout() {
  const sp = $('split'), res = $('result'), root = document.documentElement;
  const setCur = (cls, on) => root.classList.toggle(cls, on); // WebView2 常不理會元素的 cursor：直接強制整頁游標
  const clampH = (h) => Math.min(900, Math.max(64, Math.round(h)));
  const setSplit = (v) => { layout.split = Math.min(0.75, Math.max(0.25, v)); res.style.setProperty('--split', layout.split); };
  sp.addEventListener('pointerenter', () => setCur('cur-col', true));
  sp.addEventListener('pointerleave', () => { if (!sp.classList.contains('drag')) setCur('cur-col', false); });
  sp.addEventListener('pointerdown', (e) => {
    sp.setPointerCapture(e.pointerId); sp.classList.add('drag'); setCur('cur-col', true);
    const move = (ev) => { const r = res.getBoundingClientRect(); setSplit((ev.clientX - r.left - 9) / (r.width - 18)); };
    const up = () => {
      sp.classList.remove('drag'); setCur('cur-col', sp.matches(':hover'));
      sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); sp.removeEventListener('pointercancel', up); saveLayout();
    };
    sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up); sp.addEventListener('pointercancel', up);
  });
  sp.addEventListener('dblclick', () => { setSplit(0.5); saveLayout(); });
  sp.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); setSplit(layout.split + (e.key === 'ArrowLeft' ? -0.03 : 0.03)); saveLayout();
  });

  // 標籤區與提示詞卡片之間的水平分割把手：往上拖＝卡片（輸出框）變高
  const hs = $('hsplit'), main = document.querySelector('main');
  const stacked = () => window.matchMedia('(max-width:820px)').matches;
  const RMIN = () => (stacked() ? 380 : 330);            // 至少放得下：標題、已選列、英文＋中文框、複製鈕
  const rmax = () => { // 標籤區至少保留 190px
    const fixed = main.querySelector('.toolbar').offsetHeight + 190 + hs.offsetHeight + 2 * 10 + 24;
    return Math.max(RMIN(), main.clientHeight - fixed);
  };
  const clampR = (h) => Math.round(Math.min(rmax(), Math.max(RMIN(), h)));
  applyRH = () => {
    // 721px 以上改為頁面捲動、輸出框隨內容長高，不再套用固定卡片高度
    if (window.matchMedia('(min-width:721px)').matches || !layout.vsplit) {
      res.classList.remove('sized'); res.style.removeProperty('--rh'); return;
    }
    res.classList.add('sized'); res.style.setProperty('--rh', clampR(layout.vsplit) + 'px');
  };
  const nudge = (h) => { res.classList.add('sized'); res.style.setProperty('--rh', clampR(h) + 'px'); };
  hs.addEventListener('pointerenter', () => setCur('cur-ns', true));
  hs.addEventListener('pointerleave', () => { if (!hs.classList.contains('drag')) setCur('cur-ns', false); });
  hs.addEventListener('pointerdown', (e) => {
    hs.setPointerCapture(e.pointerId); hs.classList.add('drag'); setCur('cur-ns', true);
    const y0 = e.clientY, h0 = res.offsetHeight;
    const move = (ev) => nudge(h0 - (ev.clientY - y0));
    const up = () => {
      hs.classList.remove('drag'); setCur('cur-ns', hs.matches(':hover'));
      hs.removeEventListener('pointermove', move); hs.removeEventListener('pointerup', up); hs.removeEventListener('pointercancel', up);
      layout.vsplit = clampR(res.offsetHeight); saveLayout();
    };
    hs.addEventListener('pointermove', move); hs.addEventListener('pointerup', up); hs.addEventListener('pointercancel', up);
  });
  hs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    layout.vsplit = clampR(res.offsetHeight + (e.key === 'ArrowUp' ? 24 : -24)); applyRH(); saveLayout();
  });
  hs.addEventListener('dblclick', () => { delete layout.vsplit; applyRH(); saveLayout(); }); // 還原預設
  window.addEventListener('resize', () => { syncHeadH(); applyRH(); fitOutputs(); });
}

const catById = (id) => data.categories.find((c) => c.id === id);
// 備註、hasMan、characterLora、trigger 一併帶入（備註只供提示與組合快照；其餘見 features.js）
const entryOf = (cat, item) => F.entryFor(cat, item);

// ───── 復原 ─────
const curState = () => ({ pos: sel.pos, neg: sel.neg, defaultOn, defaultIdx, mode });
function pushUndo() { undoStack = F.pushUndo(undoStack, curState()); updateUndo(); }
function updateUndo() { $('undo').disabled = !undoStack.length; }
function undo() {
  const r = F.popUndo(undoStack);
  if (!r) return;
  undoStack = r.stack;
  sel.pos = r.state.pos; sel.neg = r.state.neg; defaultOn = r.state.defaultOn; defaultIdx = r.state.defaultIdx; mode = r.state.mode;
  document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
  updateUndo(); renderItems(); renderResult();
}

function renderCats() {
  const nav = $('cats');
  nav.replaceChildren();
  for (const c of data.categories) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = c.zh;
    if (c.id === current && !query.trim()) b.className = 'active';
    b.onclick = () => {
      current = c.id; query = ''; $('search').value = ''; cancelEdit(); $('addMsg').textContent = '';
      renderCats(); renderItems(); closeDrawer();
    };
    nav.append(b);
  }
  $('formTitle').textContent = formTitleText();
  syncLoraFields();
}
function formTitleText() {
  if (!editing) return `新增到「${catById(current).zh}」`;
  if (editing.dflt) return '編輯預設主詞';
  return `編輯「${catById(editing.catId).zh}」的${editing.builtin != null ? '內建詞' : '自訂詞'}`;
}

// 有備註的自訂詞：浮動提示（可多行，不受標籤區捲動裁切）
let tipEl;
function attachTip(wrap, pickBtn, text) {
  const show = () => {
    if (!tipEl) { tipEl = document.createElement('div'); tipEl.id = 'tip'; tipEl.setAttribute('role', 'tooltip'); document.body.append(tipEl); }
    pickBtn.dataset.title = pickBtn.title; pickBtn.removeAttribute('title'); // 避免與原生提示重複
    tipEl.textContent = text;
    tipEl.style.display = 'block';
    const r = wrap.getBoundingClientRect(), t = tipEl.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - t.width - 8));
    const top = r.bottom + 8 + t.height > window.innerHeight ? Math.max(8, r.top - t.height - 8) : r.bottom + 8;
    tipEl.style.left = left + 'px'; tipEl.style.top = top + 'px';
  };
  const hide = () => {
    if (pickBtn.dataset.title) pickBtn.title = pickBtn.dataset.title;
    if (tipEl) tipEl.style.display = 'none';
  };
  wrap.addEventListener('mouseenter', show);
  wrap.addEventListener('mouseleave', hide);
  pickBtn.addEventListener('focus', show);
  pickBtn.addEventListener('blur', hide);
}

function makeChip(cat, rec, posKeys, negKeys, drag) {
  const { i, custom: isCustom, idx } = rec;
  const e = entryOf(cat, i);
  const wrap = document.createElement('span');
  wrap.className = 'item' + (isCustom ? ' custom' : '') + (!isCustom && F.isEdited(i) ? ' edited' : '') + (posKeys.has(e.key) ? ' pos' : '') + (negKeys.has(e.key) ? ' neg' : '');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'pick';
  b.textContent = i.zh;
  b.title = hoverText(i);
  if (!isCustom && F.isEdited(i)) b.title = '（已修改的內建詞）\n' + b.title;
  if (i.note) attachTip(wrap, b, hoverText(i)); // 內建與自訂詞都一樣：有備註就顯示浮動提示
  const openMenu = () => openChipMenu(wrap, i, () => (isCustom ? startEdit(cat, idx) : startEditBuiltin(cat, F.origOf(i).zh)));
  attachLongPress(wrap, openMenu); // 觸控：長按顯示備註與「編輯」
  b.onclick = () => {
    if (wrap.dataset.lp) { delete wrap.dataset.lp; return; } // 長按後的 click 不當成選取
    if (reorderMode && drag) return;                         // 調整順序模式：點一下不選取
    if (sel[target].some((x) => x.key === e.key)) pushUndo(); // 取消選取才記（新增不記）
    sel[target] = toggle(sel[target], e); renderItems(); renderResult();
  };
  wrap.append(b);
  if (i.note) { // 觸控用：點 ⓘ 看備註（滑鼠裝置以 CSS 隱藏，改用停留提示）
    const inf = document.createElement('button');
    inf.type = 'button'; inf.className = 'info'; inf.textContent = 'ⓘ'; inf.tabIndex = -1;
    inf.title = '看備註'; inf.setAttribute('aria-label', `${i.zh} 的備註`);
    inf.onclick = (ev) => { ev.stopPropagation(); openMenu(); };
    wrap.append(inf);
  }
  if (isCustom) {
    const ed = document.createElement('button');
    ed.type = 'button';
    ed.className = 'edit';
    ed.textContent = '✎';
    ed.title = '編輯這個自訂詞';
    ed.setAttribute('aria-label', `編輯 ${i.zh}`);
    ed.onclick = () => startEdit(cat, idx);
    const d = document.createElement('button');
    d.type = 'button';
    d.className = 'del';
    d.textContent = '✕';
    d.title = '刪除這個自訂詞';
    d.setAttribute('aria-label', `刪除 ${i.zh}`);
    d.onclick = () => {
      if (editing && editing.catId === cat.id && editing.idx === idx) cancelEdit();
      else if (editing && editing.catId === cat.id && editing.idx > idx) editing.idx--;
      if (sel.pos.some((s) => s.key === e.key) || sel.neg.some((s) => s.key === e.key)) pushUndo();
      sel.pos = sel.pos.filter((s) => s.key !== e.key);
      sel.neg = sel.neg.filter((s) => s.key !== e.key);
      order = F.dropOrderId(order, cat.id, F.orderId(true, i));
      custom[cat.id].splice(idx, 1);
      if (!custom[cat.id].length) delete custom[cat.id];
      saveStore(); renderItems(); renderResult();
    };
    wrap.append(ed, d);
  } else {
    const ed = document.createElement('button');
    ed.type = 'button';
    ed.className = 'edit bedit';
    ed.tabIndex = -1;
    ed.textContent = '✎';
    ed.title = '編輯這個內建詞';
    ed.setAttribute('aria-label', `編輯 ${i.zh}`);
    ed.onclick = () => startEditBuiltin(cat, F.origOf(i).zh);
    wrap.append(ed);
  }
  if (drag) wireChipDrag(wrap, cat, drag.recs, drag.n);
  return wrap;
}

function renderItems() {
  if (tipEl) tipEl.style.display = 'none';
  const box = $('items');
  box.replaceChildren();
  const posKeys = new Set(sel.pos.map((s) => s.key)), negKeys = new Set(sel.neg.map((s) => s.key));
  const q = query.trim();
  $('searchInfo').hidden = !q;
  $('orderBar').hidden = true;
  box.classList.remove('reorder');
  if (q) {
    const r = F.searchGroups(data, custom, q);
    $('searchCount').textContent = `找到 ${r.total} 項`;
    if (!r.total) {
      const p = document.createElement('span');
      p.className = 'empty';
      p.textContent = `找不到符合「${q}」的詞。換個關鍵字，或按「清除搜尋」回到分類。`;
      box.append(p);
    }
    for (const g of r.groups) {
      const h = document.createElement('h3');
      h.className = 'grp';
      h.textContent = `${g.cat.zh}（${g.recs.length}）`;
      box.append(h);
      for (const rec of g.recs) box.append(makeChip(g.cat, rec, posKeys, negKeys));
    }
    return;
  }
  const cat = catById(current);
  const all = F.orderedRecs(cat, custom, order);
  const hasOrder = !!(order[cat.id] && order[cat.id].length);
  $('orderBar').hidden = !(hasOrder || coarse.matches || reorderMode);
  $('orderReset').hidden = !hasOrder;
  box.classList.toggle('reorder', reorderMode);
  if (!all.length) {
    const p = document.createElement('span');
    p.className = 'empty';
    p.textContent = '此分類目前沒有項目，可在下方自行新增。';
    box.append(p);
  }
  all.forEach((rec, n) => box.append(makeChip(cat, rec, posKeys, negKeys, { recs: all, n })));
}

// ───── 分類內標籤拖曳排序（指標事件；移動超過 5px 才算拖曳，否則仍是點選）─────
function wireChipDrag(wrap, cat, recs, from) {
  wrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.edit,.del,.info')) return;
    if (e.pointerType !== 'mouse' && !reorderMode) return; // 觸控：要先按「調整順序」才拖曳，平常可捲動、點選
    const sx = e.clientX, sy = e.clientY, id = e.pointerId, box = $('items');
    let dragging = false, ghost = null, bar = null, slot = from;
    const chips = () => [...box.querySelectorAll('.item')];
    const slotAt = (x, y) => {
      let n = 0;
      for (const c of chips()) {
        const r = c.getBoundingClientRect();
        if (y > r.bottom || (y >= r.top && x > r.left + r.width / 2)) n++;
      }
      return n;
    };
    const place = () => {
      const cs = chips(), br = box.getBoundingClientRect();
      const r = cs[Math.min(slot, cs.length - 1)].getBoundingClientRect();
      bar.style.left = ((slot >= cs.length ? r.right + 1 : r.left - 7) - br.left + box.scrollLeft) + 'px';
      bar.style.top = (r.top - br.top + box.scrollTop) + 'px';
      bar.style.height = r.height + 'px';
    };
    const onMove = (ev) => {
      if (ev.pointerId !== id) return;
      if (!dragging) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        dragging = true;
        ghost = wrap.cloneNode(true);
        ghost.classList.add('ghost');
        document.body.append(ghost);
        bar = document.createElement('div');
        bar.className = 'dropbar';
        box.append(bar);
        wrap.classList.add('dragging');
        document.body.classList.add('reordering');
        if (tipEl) tipEl.style.display = 'none';
      }
      ghost.style.left = (ev.clientX + 8) + 'px';
      ghost.style.top = (ev.clientY - 12) + 'px';
      slot = slotAt(ev.clientX, ev.clientY);
      place();
    };
    const end = (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      ghost.remove(); bar.remove();
      wrap.classList.remove('dragging');
      document.body.classList.remove('reordering');
      const eat = (c) => { c.stopPropagation(); c.preventDefault(); }; // 拖曳結束後的 click 不當成選取
      window.addEventListener('click', eat, true);
      setTimeout(() => window.removeEventListener('click', eat, true), 60);
      if (ev.type === 'pointerup') {
        const to = F.slotToIndex(slot, from);
        if (to !== from) { order = F.setOrder(order, cat.id, F.moveOrder(recs, from, to)); saveStore(); renderItems(); }
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
}

function renderStrip(which) {
  const el = $(which === 'pos' ? 'selPos' : 'selNeg');
  el.replaceChildren();
  const list = sel[which];
  const dflt = which === 'pos' ? data.settings && data.settings.defaultSubject : null;
  const showDefault = !!dflt && F.effectiveDefault(sel.pos, defaultOn);
  if (dflt && !showDefault && !F.hasCharacter(sel.pos)) { // 已移除且沒選人物：提供加回（不是排序中的 chip）
    const r = document.createElement('button');
    r.type = 'button'; r.className = 'restore'; r.textContent = `＋ ${dflt.zh}`;
    r.title = '把預設主詞加回正面提示詞（放在最前面）'; r.setAttribute('aria-label', '加入預設主詞 ' + dflt.zh);
    r.onclick = () => { defaultOn = true; defaultIdx = null; renderResult(); };
    el.append(r);
  }
  if (!list.length && !showDefault) {
    const s = document.createElement('span');
    s.className = 'hint';
    s.textContent = which === 'pos' ? '上方選「正面」後點詞，會出現在這裡。' : '上方選「反向」後點詞，會出現在這裡。';
    el.prepend(s);
    return;
  }
  const mk = (cls, text, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = text; b.title = title; b.setAttribute('aria-label', title);
    b.onclick = fn;
    return b;
  };
  // 顯示順序 = 輸出順序；正面的預設主詞可排在任何位置
  const tokens = which === 'pos' ? F.displayTokens(sel.pos, defaultOn, defaultIdx) : list.map((entry) => ({ entry }));
  const move = (from, to) => {
    if (which === 'pos') { const r = F.reorderPos(sel.pos, defaultOn, defaultIdx, from, to); sel.pos = r.sel; defaultIdx = r.defaultIdx; }
    else sel.neg = F.moveItem(sel.neg, from, to);
    renderResult();
  };
  tokens.forEach((tk, pos) => {
    const c = document.createElement('span');
    const grip = document.createElement('span');
    grip.className = 'grip'; grip.textContent = '⋮⋮'; grip.title = '按住拖曳調整順序'; grip.setAttribute('aria-hidden', 'true');
    if (tk.dflt) {
      c.className = 'schip dflt' + (dfltOv ? ' edited' : '');
      const b = mk('nm', dflt.zh, `移除預設主詞「${dflt.zh}」（可拖曳調整位置）`, () => { pushUndo(); defaultOn = false; defaultIdx = null; renderResult(); });
      c.append(grip, b, mk('dedit', '✎', '編輯預設主詞', startEditDefault));
    } else {
      const s = tk.entry, w = F.weightOf(s);
      c.className = 'schip' + (w !== 1 ? ' weighted' : '') + (s.categoryId === '__adhoc' ? ' adhoc' : '');
      c.append(grip, mk('nm', s.zh, (s.categoryId === '__adhoc' ? `移除未建檔的詞「${s.zh}」（可拖曳調整順序）` : `取消選取「${s.zh}」（可拖曳調整順序）`), () => {
        pushUndo(); sel[which] = sel[which].filter((x) => x.key !== s.key); renderItems(); renderResult();
      }));
      if (!s.keepRaw) { // LoRA 等原樣保留的詞不套權重
        const step = (dir) => { sel[which] = F.bumpWeight(sel[which], s.key, dir); renderResult(); };
        c.append(mk('wm', '−', `${s.zh} 權重 −0.1`, () => step(-1)));
        if (w !== 1) c.append(mk('wv', F.fmtWeight(w), `${s.zh} 權重 ${F.fmtWeight(w)}，點一下重設為 1.0`, () => { sel[which] = F.setWeight(sel[which], s.key, 1); renderResult(); }));
        c.append(mk('wp', '+', `${s.zh} 權重 +0.1`, () => step(1)));
      }
    }
    // 鍵盤替代：在名稱上按 Alt+←／→ 移動一格
    c.querySelector('.nm').addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      const to = pos + (e.key === 'ArrowLeft' ? -1 : 1);
      if (to < 0 || to >= tokens.length) return;
      e.preventDefault(); move(pos, to);
      requestAnimationFrame(() => { const n = el.querySelectorAll('.schip')[to]; if (n) n.querySelector('.nm').focus(); });
    });
    startDragOn(c, el, pos, move);
    el.append(c);
  });
}

// ───── 指標（pointer）拖曳排序：不依賴 HTML5 DnD，WebView2／觸控都可用 ─────
// 點 −／＋／權重數字不會開始拖曳；沒移動就當一般點擊（名稱＝取消選取）。
function startDragOn(chip, strip, from, move) {
  chip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.wm,.wp,.wv,.dedit')) return;
    if (e.pointerType === 'touch' && !e.target.closest('.grip')) return; // 觸控：只從 ⋮⋮ 把手拖曳，其餘位置可捲動
    const sx = e.clientX, sy = e.clientY, id = e.pointerId;
    let dragging = false, ghost = null, bar = null, slot = from;
    const chips = () => [...strip.querySelectorAll('.schip')];
    const slotAt = (x, y) => { // 指標之前有幾個 chip（依閱讀順序，含換行）
      let n = 0;
      for (const c of chips()) {
        const r = c.getBoundingClientRect();
        if (y > r.bottom || (y >= r.top && x > r.left + r.width / 2)) n++;
      }
      return n;
    };
    const place = () => {
      const cs = chips(), sr = strip.getBoundingClientRect();
      const ref = cs[Math.min(slot, cs.length - 1)], r = ref.getBoundingClientRect();
      const x = slot >= cs.length ? r.right + 1 : r.left - 7;
      bar.style.left = (x - sr.left + strip.scrollLeft) + 'px';
      bar.style.top = (r.top - sr.top + strip.scrollTop) + 'px';
      bar.style.height = r.height + 'px';
    };
    const onMove = (ev) => {
      if (ev.pointerId !== id) return;
      if (!dragging) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        dragging = true;
        ghost = chip.cloneNode(true);
        ghost.classList.add('ghost');
        ghost.removeAttribute('id');
        document.body.append(ghost);
        bar = document.createElement('div');
        bar.className = 'dropbar';
        strip.append(bar);
        chip.classList.add('dragging');
        document.body.classList.add('reordering');
        if (tipEl) tipEl.style.display = 'none';
      }
      ghost.style.left = (ev.clientX + 8) + 'px';
      ghost.style.top = (ev.clientY - 12) + 'px';
      slot = slotAt(ev.clientX, ev.clientY);
      place();
    };
    const end = (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      ghost.remove(); bar.remove();
      chip.classList.remove('dragging');
      document.body.classList.remove('reordering');
      // 拖曳結束後會接著觸發 click（名稱＝取消選取），攔下來
      const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener('click', eat, true);
      setTimeout(() => window.removeEventListener('click', eat, true), 60); // 沒有 click 時不要殘留
      if (ev.type === 'pointerup') {
        const to = F.slotToIndex(slot, from);
        if (to !== from) move(from, to);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
}

function renderResult(keepEn, keepNegEn) {
  if (F.hasCharacter(sel.pos)) { defaultOn = false; defaultIdx = null; } // 選了人物就取代預設；之後取消人物也不會自動帶回
  const nDefault = data.settings && data.settings.defaultSubject && F.effectiveDefault(sel.pos, defaultOn) ? 1 : 0;
  $('count').textContent = `已選 正面 ${sel.pos.length + nDefault} 項・反向 ${sel.neg.length} 項`;
  if (!keepEn) { // 程式自己寫入文字框：先取消待處理的貼上解析，且寫入不會觸發 input 事件
    cancelParse();
    $('outEn').value = F.composePositive(sel.pos, mode, data.settings, defaultOn, defaultIdx);
    $('parseInfo').textContent = '';
  }
  $('outZh').value = F.composeZh(sel.pos, data.settings, defaultOn, defaultIdx);
  if (!keepNegEn) { // 同上：程式寫入反向英文框前，取消待處理的反向解析
    cancelParseNeg();
    $('outNegEn').value = F.composeNegative(sel.neg, mode);
    $('parseNegInfo').textContent = '';
  }
  $('outNegZh').value = F.composeZh(sel.neg, null);
  renderStrip('pos'); renderStrip('neg');
  updateTokens();
  fitOutputs();
}
// CLIP token 估算：超過 75 警告，150、225 標出分段
function renderTok(el, text) {
  const t = W.tokenInfo(text);
  el.replaceChildren();
  el.className = 'tok lv' + t.level;
  if (!t.count) return;
  const bar = document.createElement('span'); bar.className = 'tbar';
  const max = Math.max(300, Math.ceil(t.count / 75) * 75);
  const fill = document.createElement('i'); fill.style.width = Math.min(100, t.count / max * 100) + '%'; bar.append(fill);
  for (const m of t.marks) { const k = document.createElement('b'); k.style.left = (m / max * 100) + '%'; k.title = m + ' tokens'; bar.append(k); }
  const msg = document.createElement('span'); msg.className = 'tmsg'; msg.textContent = t.msg;
  el.append(bar, msg);
}
function updateTokens() { renderTok($('tokPos'), $('outEn').value); renderTok($('tokNeg'), $('outNegEn').value); }

function renderCombos() {
  const ul = $('comboList');
  ul.replaceChildren();
  if (!combos.length) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = '還沒有組合。選好詞、取個名字，就能一鍵套用。';
    ul.append(li);
    return;
  }
  for (const c of combos) {
    const li = document.createElement('li');
    const a = document.createElement('button');
    a.type = 'button'; a.className = 'capply';
    a.title = `${c.name}\n套用（會取代目前的選擇）`;
    const n = document.createElement('span'); n.className = 'cname'; n.textContent = c.name; n.title = c.name;
    const m = document.createElement('small'); m.textContent = `正 ${c.pos.length}・反 ${c.neg.length}`;
    a.append(n, m);
    a.onclick = () => {
      pushUndo();
      const r = F.applyCombo(c, data, custom, overrides); // 依現行詞庫對應，詞庫改字後舊組合仍可用
      sel.pos = r.pos; sel.neg = r.neg; mode = r.mode; defaultOn = r.defaultOn; defaultIdx = r.defaultIdx;
      document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
      $('comboMsg').textContent = `已套用「${c.name}」`;
      renderItems(); renderResult(); closeDrawer(); toast(`已套用「${c.name}」`);
    };
    const u = document.createElement('button');
    u.type = 'button'; u.className = 'cupd'; u.textContent = '更新'; u.title = `用目前的選擇覆蓋「${c.name}」`; u.setAttribute('aria-label', `更新組合 ${c.name}`);
    u.onclick = () => {
      if (!F.canSaveCombo(sel.pos, sel.neg, defaultOn)) { $('comboMsg').textContent = '目前沒有選任何詞，無法儲存'; return; }
      combos = F.upsertCombo(combos, F.makeCombo(c.name, sel.pos, sel.neg, mode, defaultOn, defaultIdx)).combos;
      saveStore(); $('comboMsg').textContent = `已更新「${c.name}」`; renderCombos();
    };
    const d = document.createElement('button');
    d.type = 'button'; d.className = 'cdel'; d.textContent = '✕'; d.title = '刪除這個組合'; d.setAttribute('aria-label', `刪除組合 ${c.name}`);
    d.onclick = () => { combos = F.removeCombo(combos, c.name); saveStore(); $('comboMsg').textContent = `已刪除「${c.name}」`; renderCombos(); };
    li.append(a, u, d);
    ul.append(li);
  }
}

// 複製：exe 用 bridge；https 用 navigator.clipboard；被拒或 http 時改用暫時 textarea + execCommand
function legacyCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
  document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}
async function copyText(text) {
  if (bridge) { try { if ((await bridge.copy(text)) === true) return true; } catch {} }
  if (navigator.clipboard && window.isSecureContext) { try { await navigator.clipboard.writeText(text); return true; } catch {} }
  return legacyCopy(text);
}
async function copy(id, btn, kind) {
  const text = $(id).value;
  const ok = await copyText(text);
  if (kind && ok && text.trim()) recordHistory(kind);
  const old = btn.dataset.label || btn.textContent;
  btn.dataset.label = old;
  btn.textContent = ok ? '已複製' : '複製失敗';
  btn.classList.add('done');
  clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.textContent = old; btn.classList.remove('done'); }, 1000);
  if (!ok) toast('無法自動複製：請長按文字框選取後手動複製');
}

// ───── 歷史紀錄（最近 50 次複製／送出）─────
function recordHistory(kind) {
  const en = $('outEn').value, neg = $('outNegEn').value;
  if (!en.trim() && !neg.trim()) return;
  const entry = { t: Date.now(), en, zh: $('outZh').value, neg, combo: F.makeCombo('history', sel.pos, sel.neg, mode, defaultOn, defaultIdx), kind };
  history = W.pushHistory(history, entry);
  saveStore();
  if ($('histDlg').open) renderHistory();
}
function renderHistory() {
  const ul = $('histList');
  ul.replaceChildren();
  if (!history.length) {
    const li = document.createElement('li'); li.className = 'hint'; li.textContent = '還沒有紀錄。按「複製」或「送到 ComfyUI」後會出現在這裡。'; ul.append(li); return;
  }
  history.forEach((h, n) => {
    const li = document.createElement('li');
    const a = document.createElement('button');
    a.type = 'button'; a.className = 'happly'; a.title = '還原這次的選擇';
    const tm = document.createElement('small'); tm.textContent = W.fmtTime(h.t) + (h.kind === 'comfy' ? '・ComfyUI' : h.kind === 'neg' ? '・反向' : '');
    const en = document.createElement('span'); en.className = 'hen'; en.textContent = h.en || '（正面空白）';
    const zh = document.createElement('span'); zh.className = 'hzh'; zh.textContent = h.zh;
    a.append(tm, en, zh);
    a.onclick = () => {
      pushUndo();
      const r = F.applyCombo(h.combo, data, custom, overrides);
      sel.pos = r.pos; sel.neg = r.neg; mode = r.mode; defaultOn = r.defaultOn; defaultIdx = r.defaultIdx;
      document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
      $('histDlg').close(); renderItems(); renderResult(); toast('已還原這筆紀錄（可按「復原」退回）');
    };
    const d = document.createElement('button');
    d.type = 'button'; d.className = 'hdel'; d.textContent = '✕'; d.title = '刪除這筆'; d.setAttribute('aria-label', '刪除這筆紀錄');
    d.onclick = () => { history = history.filter((_, k) => k !== n); saveStore(); renderHistory(); };
    li.append(a, d);
    ul.append(li);
  });
}

// ───── 小提示 ─────
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(t._t); t._t = setTimeout(() => { t.hidden = true; }, 2600);
}

// ───── 手機：抽屜、長按選單 ─────
function openDrawer() { document.body.classList.add('drawer-open'); $('scrim').hidden = false; $('menuBtn').setAttribute('aria-expanded', 'true'); }
function closeDrawer() { if (!document.body.classList.contains('drawer-open')) return; document.body.classList.remove('drawer-open'); $('scrim').hidden = true; $('menuBtn').setAttribute('aria-expanded', 'false'); }
function attachLongPress(wrap, fn) {
  let timer = null, sx = 0, sy = 0;
  const clear = () => { clearTimeout(timer); timer = null; };
  wrap.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || reorderMode || e.target.closest('.edit,.del,.info')) return;
    sx = e.clientX; sy = e.clientY; clear();
    timer = setTimeout(() => { timer = null; wrap.dataset.lp = '1'; setTimeout(() => { delete wrap.dataset.lp; }, 800); fn(); }, 480);
  });
  wrap.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) clear(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => wrap.addEventListener(t, clear));
  wrap.addEventListener('contextmenu', (e) => { if (coarse.matches || wrap.dataset.lp) e.preventDefault(); });
}
let menuEl = null;
function closeChipMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
function openChipMenu(wrap, item, onEdit) {
  closeChipMenu();
  if (tipEl) tipEl.style.display = 'none';
  const m = document.createElement('div');
  m.id = 'chipMenu'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-label', item.zh);
  const h = document.createElement('strong'); h.textContent = item.zh;
  const p = document.createElement('p'); p.textContent = hoverText(item);
  const row = document.createElement('div'); row.className = 'iorow';
  const ed = document.createElement('button'); ed.type = 'button'; ed.textContent = '編輯';
  ed.onclick = () => { closeChipMenu(); onEdit(); $('addForm').scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  const x = document.createElement('button'); x.type = 'button'; x.textContent = '關閉'; x.onclick = closeChipMenu;
  row.append(ed, x);
  m.append(h, p, row);
  document.body.append(m);
  const r = wrap.getBoundingClientRect(), t = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(r.left, window.innerWidth - t.width - 8)) + 'px';
  m.style.top = (r.bottom + 8 + t.height > window.innerHeight ? Math.max(8, r.top - t.height - 8) : r.bottom + 8) + 'px';
  menuEl = m;
}

// ───── 編輯自訂詞／內建詞／預設主詞（沿用新增表單）─────
function openEditForm(it, restoreLabel) {
  $('addZh').value = it.zh; $('addTag').value = it.tag; $('addPhrase').value = it.phrase; $('addNote').value = it.note || '';
  $('addCharLora').checked = it.characterLora === true; $('addTrigger').value = it.trigger || '';
  $('addMsg').textContent = '';
  $('addForm').classList.add('editing');
  $('addSubmit').textContent = '儲存修改';
  $('addCancel').hidden = false;
  $('addRestore').hidden = !restoreLabel;
  if (restoreLabel) $('addRestore').textContent = restoreLabel;
  $('formTitle').textContent = formTitleText();
  syncLoraFields();
  $('addZh').focus();
}
function startEdit(cat, idx) {
  editing = { catId: cat.id, idx };
  openEditForm(custom[cat.id][idx], null);
}
function startEditBuiltin(cat, origZh) {
  const it = cat.items.find((x) => F.origOf(x).zh === origZh);
  if (!it) return;
  editing = { catId: cat.id, builtin: origZh };
  openEditForm(it, F.isEdited(it) ? '還原內建' : null);
}
function startEditDefault() {
  editing = { dflt: true };
  $('addNote').hidden = true;
  openEditForm(data.settings.defaultSubject, dfltOv ? '還原預設' : null);
}
// 角色 LoRA 的欄位只在 lora 分類的新增／編輯表單顯示
function syncLoraFields() {
  const cid = editing ? editing.catId : current;
  $('loraFields').hidden = cid !== 'lora';
}
function cancelEdit() {
  if (!editing) return;
  editing = null;
  $('addForm').reset();
  $('addForm').classList.remove('editing');
  $('addSubmit').textContent = '確定新增';
  $('addCancel').hidden = true;
  $('addRestore').hidden = true;
  $('addNote').hidden = false;
  $('addMsg').textContent = '';
  if (data) { $('formTitle').textContent = formTitleText(); syncLoraFields(); }
}
// 內建詞改字／還原後：已選的同一項就地更新（順序與權重不變）
function applyBuiltinChange(r, catId) {
  overrides = r.overrides; rebuild();
  const ne = entryOf(catById(catId), r.item);
  sel.pos = F.replaceEntry(sel.pos, r.oldKey, ne);
  sel.neg = F.replaceEntry(sel.neg, r.oldKey, ne);
  saveStore(); cancelEdit(); renderItems(); renderResult();
}
function restoreEdited() {
  if (!editing) return;
  if (editing.dflt) { dfltOv = null; rebuild(); saveStore(); cancelEdit(); renderItems(); renderResult(); return; }
  if (editing.builtin == null) return;
  const r = F.restoreBuiltin(rawData.categories.find((c) => c.id === editing.catId), overrides, custom, editing.builtin);
  if (!r.ok) { $('addMsg').textContent = r.error; return; }
  applyBuiltinChange(r, editing.catId);
}

// ───── 匯出 / 匯入 ─────
const ioMsg = (t) => { $('ioMsg').textContent = t; };
async function doExport() {
  const text = JSON.stringify(F.buildExport(custom, combos, { overrides, defaultSubject: dfltOv, order }), null, 2);
  $('ioText').value = text; // 一律顯示文字，對話框失敗時可複製
  if (bridge && bridge.exportData) {
    try {
      const path = await bridge.exportData(text);
      ioMsg(path ? `已匯出到：${path}` : '已取消匯出。若要手動保存，可複製下方文字。');
      return;
    } catch { ioMsg('無法開啟存檔對話框。請按「複製文字」，貼到記事本存成 .json。'); return; }
  }
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'prompt-composer.json';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    ioMsg('已開始下載 prompt-composer.json。若沒有下載，可複製下方文字。');
  } catch { ioMsg('無法下載。請按「複製文字」，貼到記事本存成 .json。'); }
}
function runImport(text) {
  const p = F.parseImport(text);
  if (!p.ok) { ioMsg(`匯入失敗：${p.error}。現有資料沒有任何變動。`); return; }
  const r = F.mergeImport({ custom, combos, overrides, defaultSubject: dfltOv, order }, p, rawData);
  custom = r.custom; combos = r.combos; overrides = r.overrides; dfltOv = r.defaultSubject; order = r.order;
  rebuild();
  if (r.addedOverrides) { // 已選的內建詞對到新的寫法
    const c = F.makeCombo('x', sel.pos, sel.neg, mode, defaultOn, defaultIdx), a = F.applyCombo(c, data, custom, overrides);
    sel.pos = a.pos; sel.neg = a.neg;
  }
  saveStore(); renderItems(); renderCombos(); renderResult();
  ioMsg(F.importSummary(r));
}
async function doImport() {
  if (bridge && bridge.importData) {
    try {
      const text = await bridge.importData();
      if (!text) { ioMsg('已取消匯入。'); return; }
      runImport(text);
      return;
    } catch { ioMsg('無法開啟檔案對話框。請把 JSON 內容貼在下方，再按「貼上匯入」。'); return; }
  }
  $('ioFile').click();
}

// ───── 貼上／輸入正面英文 → 解析並點亮標籤 ─────
// 只由使用者操作（trusted 的 input 事件）觸發；renderResult 寫入文字框不會呼叫這裡。
// 解析後不改寫使用者的文字（保持原樣），只更新已選、標籤亮起、中文對照；下一次點選／權重／拖曳時，英文由已選狀態重組（未建檔的詞、順序、權重都保留）。
function cancelParse() { clearTimeout(parseTimer); parseTimer = null; }
function cancelParseNeg() { clearTimeout(parseNegTimer); parseNegTimer = null; }
function parseFromBox() {
  cancelParse();
  const text = $('outEn').value;
  pushUndo();
  if (!text.trim()) { // 空白＝清空正面（預設主詞關閉，與「清空正面」相同），不動反向
    sel.pos = []; defaultOn = false; defaultIdx = null;
    renderItems(); renderResult(true); $('parseInfo').textContent = '';
    return;
  }
  const r = F.parsePrompt(text, data, custom);
  sel.pos = r.pos; defaultOn = r.defaultOn; defaultIdx = r.defaultIdx;
  renderItems(); renderResult(true);
  $('parseInfo').textContent = `已對上 ${r.matched} 個標籤，${r.unmatched} 個未建檔`;
}
// 反向英文框：同一套解析，但只寫入 sel.neg，不碰預設主詞（defaultOn／defaultIdx）與正面。
function parseNegFromBox() {
  cancelParseNeg();
  const text = $('outNegEn').value;
  pushUndo();
  if (!text.trim()) { // 空白＝只清空反向
    sel.neg = [];
    renderItems(); renderResult(true, true); $('parseNegInfo').textContent = '';
    return;
  }
  const r = F.parseReverse(text, data, custom);
  sel.neg = r.neg;
  renderItems(); renderResult(true, true);
  $('parseNegInfo').textContent = `已對上 ${r.matched} 個標籤，${r.unmatched} 個未建檔`;
}
function wire() {
  $('outEn').addEventListener('input', (ev) => {
    if (!F.shouldParse(ev)) return;
    cancelParse();
    if (/^insertFrom(Paste|Drop)/.test(ev.inputType || '')) parseFromBox(); // 貼上：立刻解析
    else parseTimer = setTimeout(parseFromBox, 400);                          // 打字：停手後解析
  });
  $('outEn').addEventListener('blur', () => { if (parseTimer) parseFromBox(); });
  $('outNegEn').addEventListener('input', (ev) => {
    if (!F.shouldParse(ev)) return;
    cancelParseNeg();
    if (/^insertFrom(Paste|Drop)/.test(ev.inputType || '')) parseNegFromBox();
    else parseNegTimer = setTimeout(parseNegFromBox, 400);
  });
  $('outNegEn').addEventListener('blur', () => { if (parseNegTimer) parseNegFromBox(); });
  $('undo').onclick = undo;
  document.addEventListener('keydown', (ev) => {
    if (document.querySelector('dialog[open]') || !F.isUndoKey(ev)) return;
    ev.preventDefault(); undo();
  });
  document.querySelectorAll('input[name=mode]').forEach((r) => {
    r.onchange = () => { mode = r.value; renderResult(); };
  });
  document.querySelectorAll('input[name=target]').forEach((r) => {
    r.onchange = () => { target = r.value; };
  });
  $('clear').onclick = () => { pushUndo(); sel.pos = []; sel.neg = []; defaultOn = false; defaultIdx = null; renderItems(); renderResult(); };
  $('clearPos').onclick = () => { pushUndo(); sel.pos = []; defaultOn = false; defaultIdx = null; renderItems(); renderResult(); };
  $('clearNeg').onclick = () => { pushUndo(); sel.neg = []; renderItems(); renderResult(); };
  $('copyEn').onclick = (e) => copy('outEn', e.currentTarget, 'pos');
  $('copyZh').onclick = (e) => copy('outZh', e.currentTarget, 'zh');
  $('copyNegEn').onclick = (e) => copy('outNegEn', e.currentTarget, 'neg');
  $('copyNegZh').onclick = (e) => copy('outNegZh', e.currentTarget);
  const fitOnInput = (id) => { const el = $(id); if (el) el.addEventListener('input', fitOutputs); };
  ['outEn','outNegEn','outZh','outNegZh','trZh','trEn'].forEach(fitOnInput);
  $('outEn').addEventListener('input', updateTokens);
  $('outNegEn').addEventListener('input', updateTokens);
  wireWeb();

  $('search').oninput = (e) => { query = e.target.value; renderCats(); renderItems(); };
  $('searchClear').onclick = () => { query = ''; $('search').value = ''; renderCats(); renderItems(); };

  $('addCancel').onclick = cancelEdit;
  $('addRestore').onclick = restoreEdited;
  $('orderReset').onclick = () => { order = F.clearOrder(order, current); saveStore(); renderItems(); };
  $('addForm').onsubmit = (ev) => {
    ev.preventDefault();
    const fields = { zh: $('addZh').value, tag: $('addTag').value, phrase: $('addPhrase').value, note: $('addNote').value };
    if (!$('loraFields').hidden && $('addCharLora').checked) { fields.characterLora = true; fields.trigger = $('addTrigger').value; }
    if (editing && editing.dflt) {
      const r = F.checkDefaultSubject(fields, rawData.settings.defaultSubject);
      if (!r.ok) { $('addMsg').textContent = r.error; return; }
      dfltOv = r.value; rebuild(); saveStore(); cancelEdit(); renderItems(); renderResult();
      return;
    }
    if (editing && editing.builtin != null) {
      const cur = catById(editing.catId).items.find((x) => F.origOf(x).zh === editing.builtin);
      if (cur && cur.hasMan === false) fields.hasMan = false;
      const r = F.editBuiltin(rawData.categories.find((c) => c.id === editing.catId), overrides, custom, editing.builtin, fields);
      if (!r.ok) { $('addMsg').textContent = r.error; return; }
      applyBuiltinChange(r, editing.catId);
      return;
    }
    if (editing) {
      const cat = catById(editing.catId);
      const old = custom[cat.id][editing.idx];
      if (old && old.hasMan === false) fields.hasMan = false; // 編輯不會弄丟 hasMan
      const r = F.editCustom(cat, custom, editing.idx, fields);
      if (!r.ok) { $('addMsg').textContent = r.error; return; }
      custom[cat.id][editing.idx] = r.item;
      order = F.renameOrderId(order, cat.id, F.orderId(true, old), F.orderId(true, r.item));
      const ne = entryOf(cat, r.item);
      sel.pos = F.replaceEntry(sel.pos, r.oldKey, ne); // 已選的同一項就地更新，順序與權重不變
      sel.neg = F.replaceEntry(sel.neg, r.oldKey, ne);
      saveStore(); cancelEdit(); renderItems(); renderResult();
      return;
    }
    const cat = catById(current);
    const r = F.checkFields(cat, custom, fields, -1);
    if (!r.ok) { $('addMsg').textContent = r.error; return; }
    (custom[cat.id] ||= []).push(makeCustomItem(r.item));
    saveStore();
    $('addForm').reset();
    $('addMsg').textContent = '';
    renderItems();
  };

  $('comboForm').onsubmit = (ev) => {
    ev.preventDefault();
    const name = $('comboName').value.trim();
    if (!name) { $('comboMsg').textContent = '請先輸入組合名稱'; return; }
    if (!F.canSaveCombo(sel.pos, sel.neg, defaultOn)) { $('comboMsg').textContent = '目前沒有選任何詞，無法儲存'; return; }
    const r = F.upsertCombo(combos, F.makeCombo(name, sel.pos, sel.neg, mode, defaultOn, defaultIdx));
    combos = r.combos;
    saveStore();
    $('comboName').value = '';
    $('comboMsg').textContent = r.replaced ? `已覆蓋同名組合「${name}」` : `已儲存「${name}」`;
    renderCombos();
  };

  $('openIo').onclick = () => { ioMsg(''); $('ioDlg').showModal(); };
  $('ioExport').onclick = doExport;
  $('ioImport').onclick = doImport;
  $('ioCopy').onclick = (e) => copy('ioText', e.target);
  $('ioPaste').onclick = () => runImport($('ioText').value);
  $('ioFile').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { runImport(F.decodeBytes(new Uint8Array(await f.arrayBuffer()))); }
    catch { ioMsg('讀取檔案失敗。請改用貼上文字的方式匯入。'); }
  };
}

// ───── 翻譯 ─────
const translateOpts = () => ({ proxy: serverMode ? 'translate' : null });
async function runTranslate(zh, btn, msgEl, linkEl) {
  const old = btn.dataset.label || btn.textContent;
  btn.dataset.label = old; btn.disabled = true; btn.textContent = '翻譯中…';
  linkEl.hidden = true;
  try {
    const r = await W.translate(zh, translateOpts());
    if (!r.ok) { msgEl.textContent = r.error; linkEl.href = r.link; linkEl.hidden = !zh.trim(); }
    return r;
  } finally { btn.disabled = false; btn.textContent = old; }
}

// ───── 隨機組合 ─────
const RAND_KEY = 'promptComposer.random.v1';
let randCfg = null;
function loadRandCfg() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(RAND_KEY)); } catch {}
  randCfg = W.cleanRandomCfg(raw, data.categories.map((c) => c.id));
}
function saveRandCfg() { try { localStorage.setItem(RAND_KEY, JSON.stringify(randCfg)); } catch {} }
function rollDice() {
  const groups = data.categories.map((cat) => ({ cat, items: F.orderedRecs(cat, custom, order).map((r) => r.i) }));
  const r = W.randomize(sel.pos, groups, randCfg, entryOf);
  if (!r.picked.length) { toast('沒有可隨機的分類：請按 ⚙ 勾選分類，或解除鎖定'); return; }
  pushUndo();
  sel.pos = r.pos;
  renderItems(); renderResult();
  toast('隨機：' + r.picked.map((p) => p.zh).join('、'));
}
function renderRandList() {
  const ul = $('randList');
  ul.replaceChildren();
  for (const c of data.categories) {
    const li = document.createElement('li');
    const lab = document.createElement('label'); lab.className = 'chk';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = randCfg.enabled.includes(c.id);
    cb.onchange = () => { randCfg.enabled = cb.checked ? [...new Set([...randCfg.enabled, c.id])] : randCfg.enabled.filter((x) => x !== c.id); saveRandCfg(); };
    lab.append(cb, ' ' + c.zh);
    const lk = document.createElement('button');
    const locked = randCfg.locked.includes(c.id);
    lk.type = 'button'; lk.className = 'lock' + (locked ? ' on' : ''); lk.textContent = locked ? '🔒 已鎖定' : '🔓 鎖定';
    lk.setAttribute('aria-pressed', String(locked));
    lk.onclick = () => { randCfg.locked = locked ? randCfg.locked.filter((x) => x !== c.id) : [...randCfg.locked, c.id]; saveRandCfg(); renderRandList(); };
    const cur = sel.pos.filter((x) => x.categoryId === c.id).map((x) => x.zh).join('、');
    const now = document.createElement('small'); now.textContent = cur ? `目前：${cur}` : '';
    li.append(lab, now, lk);
    ul.append(li);
  }
}

// ───── ComfyUI ─────
const COMFY_KEY = 'promptComposer.comfy.v1';
let comfy = null;
function loadComfy() {
  try { comfy = JSON.parse(localStorage.getItem(COMFY_KEY)); } catch { comfy = null; }
  if (!comfy || typeof comfy !== 'object') comfy = { url: 'http://127.0.0.1:8188', randomSeed: true };
  $('mComfy').hidden = !comfy.wf;
}
// 桌面版（exe）：ComfyUI 的請求交給本程式的本機代理轉送，不受 CORS／區域網路權限限制。
const comfyViaExe = !!(window.desktop && window.desktop.comfyToken);
const comfyFx = comfyViaExe ? (() => {
  const fx = (u, o = {}) => fetch('__comfy?u=' + encodeURIComponent(u), {
    method: o.method || 'GET', body: o.body, cache: 'no-store', signal: o.signal,
    headers: Object.assign({ 'X-PC-Token': window.desktop.comfyToken }, o.headers || {}),
  }).then((r) => {
    if (r.status === 502 && r.headers.get('X-PC-Proxy-Error')) throw new TypeError('ComfyUI unreachable');
    return r;
  });
  fx.exe = true;
  return fx;
})() : undefined;
const comfyDiag = (url) => W.diagnoseComfy(url, { fetch: comfyFx, exe: comfyViaExe });
// 網路層失敗時，用診斷結果取代籠統的「連不到」
async function comfyNetMsg(url, r, long = true) {
  if (!r || r.code !== 'cors') return r && r.error;
  const d = await comfyDiag(url);
  if (d.ok) return r.error;
  return long ? d.message : d.short;
}
const CF_HINT_WEB = '在跑 ComfyUI 的<strong>同一台電腦</strong>開啟本頁。需要兩件事：① ComfyUI 啟動參數加 <code>--enable-cors-header</code>，並重新啟動；② 第一次連線時，Chrome／Edge 會問「尋找區域網路上的任何裝置並連線」，請按「允許」（被封鎖時，到網站設定的「區域網路存取權」改成允許）。不想設定這些，請改用<strong>桌面版 exe</strong>：由程式代為連線，什麼都不用設。設定只存在這個瀏覽器。';
const CF_HINT_EXE = '桌面版由程式本身代為連線 ComfyUI：<strong>不需要</strong> <code>--enable-cors-header</code>，也沒有瀏覽器的區域網路權限問題。只要 ComfyUI 已啟動、網址正確（預設 http://127.0.0.1:8188）即可。設定存在程式資料裡。';
const CF_PLACEHOLDER = '（先按上方「從 ComfyUI 抓最近一次執行的工作流」或載入工作流）';
function emptyComfySelects() {
  const o = () => { const e = document.createElement('option'); e.value = ''; e.textContent = CF_PLACEHOLDER; return e; };
  $('cfPos').replaceChildren(o()); $('cfNeg').replaceChildren(o());
}
function updateProbeLink() {
  const base = W.normalizeComfyUrl($('cfUrl').value || 'http://127.0.0.1:8188');
  $('cfProbe').href = base + '/system_stats';
  $('cfProbe').textContent = `在新分頁開啟 ${base}/system_stats`;
}
let cfDraft = null; // 對話框中尚未儲存的工作流
function fillComfySelects(wf, posSel, negSel) {
  const d = W.detectPromptNodes(wf);
  const opt = (n) => { const o = document.createElement('option'); o.value = n.id; o.textContent = `#${n.id} ${n.title || n.classType}`; return o; };
  $('cfPos').replaceChildren(...d.nodes.map(opt));
  const none = document.createElement('option'); none.value = ''; none.textContent = '（不放反向）';
  $('cfNeg').replaceChildren(none, ...d.nodes.map(opt));
  $('cfPos').value = posSel && d.nodes.some((n) => n.id === posSel) ? posSel : (d.pos || '');
  $('cfNeg').value = negSel != null && (negSel === '' || d.nodes.some((n) => n.id === negSel)) ? negSel : (d.neg || '');
  return d;
}
function applyApiWorkflow(wf, msg, shouldSave) {
  cfDraft = wf;
  $('cfWf').value = JSON.stringify(wf, null, 2);
  const d = fillComfySelects(cfDraft);
  const auto = d.nodes.length ? `找到 ${d.nodes.length} 個文字節點，已自動選好正面／反向（可修改）。` : '工作流裡沒有可放文字的節點。';
  const text = (msg ? msg + ' ' : '') + auto;
  $('cfMsg').textContent = text;
  if (shouldSave && saveComfy()) $('cfMsg').textContent = text + ' 已儲存。';
}
let cfConvertTimer = null;
async function ingestWorkflow(text, { save = false, fromFetch = false } = {}) {
  const r = W.parseWorkflow(text);
  if (r.ok) {
    applyApiWorkflow(r.workflow, fromFetch ? '已從 ComfyUI 抓到最近一次執行的工作流。' : '', save || fromFetch);
    return r;
  }
  if (r.ui) {
    $('cfMsg').textContent = '偵測到一般工作流格式，正在向 ComfyUI 查詢節點定義並轉換…';
    const c = await W.convertUiWorkflowFromServer(r.uiWorkflow, $('cfUrl').value, comfyFx);
    if (!c.ok) { cfDraft = null; emptyComfySelects(); $('cfMsg').textContent = c.code === 'cors' ? (await comfyNetMsg($('cfUrl').value, c)) + ' 轉換一般格式需要讀取 /object_info；也可以改按「從 ComfyUI 抓最近一次執行的工作流」。' : c.error; return c; }
    applyApiWorkflow(c.workflow, c.uncertain ? c.warning : '已把一般格式轉成 API 工作流。', save);
    return c;
  }
  cfDraft = null; emptyComfySelects();
  $('cfMsg').textContent = r.error;
  return r;
}
function readWf(text) {
  clearTimeout(cfConvertTimer);
  const r = W.parseWorkflow(text);
  if (r.ok) { applyApiWorkflow(r.workflow, '', false); return; }
  if (r.ui) {
    $('cfMsg').textContent = '偵測到一般工作流格式，即將向 ComfyUI 查詢並轉換…';
    cfConvertTimer = setTimeout(() => ingestWorkflow(text, { save: false }), 400);
    return;
  }
  if (!String(text || '').trim()) {
    cfDraft = null; emptyComfySelects(); $('cfMsg').textContent = '';
    return;
  }
  cfDraft = null; emptyComfySelects();
  $('cfMsg').textContent = r.error;
}
async function fetchLatestComfy() {
  const url = W.normalizeComfyUrl($('cfUrl').value);
  $('cfUrl').value = url;
  $('cfMsg').textContent = '正在從 ComfyUI 抓最近一次執行的工作流…（請先在 ComfyUI 把工作流跑一次）';
  $('cfFetch').disabled = true;
  try {
    const r = await W.fetchLatestWorkflow(url, comfyFx);
    if (!r.ok) { $('cfMsg').textContent = await comfyNetMsg(url, r); return; }
    applyApiWorkflow(r.workflow, '已從 ComfyUI 抓到最近一次執行的工作流。', true);
  } finally { $('cfFetch').disabled = false; }
}
async function loadComfyFile(file) {
  if (!file) return;
  try {
    const t = F.decodeBytes(new Uint8Array(await file.arrayBuffer()));
    $('cfWf').value = t;
    await ingestWorkflow(t, { save: false });
  } catch { $('cfMsg').textContent = '讀取檔案失敗'; }
}
function openComfy() {
  $('cfUrl').value = comfy.url || 'http://127.0.0.1:8188';
  $('cfSeed').checked = comfy.randomSeed !== false;
  cfDraft = comfy.wf || null;
  $('cfWf').value = cfDraft ? JSON.stringify(cfDraft) : '';
  if (cfDraft) fillComfySelects(cfDraft, comfy.posNode, comfy.negNode || ''); else { emptyComfySelects(); }
  $('cfHint').innerHTML = comfyViaExe ? CF_HINT_EXE : CF_HINT_WEB;
  $('cfProbeRow').hidden = comfyViaExe;
  updateProbeLink();
  $('cfMsg').textContent = !comfyViaExe && location.protocol === 'https:' ? '提示：手機上的 127.0.0.1 是手機自己，要在跑 ComfyUI 的那台電腦開這個網頁才能送出。' : '';
  $('comfyDlg').showModal();
}
function saveComfy() {
  if (!cfDraft) { $('cfMsg').textContent = '請先抓取、選擇或貼上工作流'; return false; }
  const d = W.detectPromptNodes(cfDraft);
  const inputOf = (id) => { const n = d.nodes.find((x) => x.id === id); return n ? (n.inputs.includes('text') ? 'text' : n.inputs[0]) : 'text'; };
  const pos = $('cfPos').value, neg = $('cfNeg').value;
  if (!pos) { $('cfMsg').textContent = '請選擇要放正面提示詞的節點'; return false; }
  if (neg && neg === pos) { $('cfMsg').textContent = '正面與反向不能放在同一個節點'; return false; }
  comfy = { url: W.normalizeComfyUrl($('cfUrl').value), wf: cfDraft, posNode: pos, posInput: inputOf(pos), negNode: neg, negInput: neg ? inputOf(neg) : 'text', randomSeed: $('cfSeed').checked };
  try { localStorage.setItem(COMFY_KEY, JSON.stringify(comfy)); } catch { $('cfMsg').textContent = '工作流太大，瀏覽器存不下'; return false; }
  $('mComfy').hidden = false;
  $('cfMsg').textContent = '已儲存';
  return true;
}
async function sendComfy(btn) {
  if (!comfy || !comfy.wf) { openComfy(); return; }
  const p = W.buildComfyPayload(comfy.wf, comfy, $('outEn').value, $('outNegEn').value, 'prompt-composer');
  if (!p.ok) { toast(p.error); return; }
  const old = btn.dataset.label || btn.textContent;
  btn.dataset.label = old; btn.disabled = true; btn.textContent = '送出中…';
  const r = await W.sendToComfy(comfy.url, p.body, comfyFx);
  if (!r.ok && r.code === 'cors') r.error = await comfyNetMsg(comfy.url, r, false);
  btn.disabled = false; btn.textContent = old;
  if (r.ok) { recordHistory('comfy'); toast(`已送到 ComfyUI（佇列 #${r.number != null ? r.number : r.promptId}）`); }
  else toast(r.error);
}

function wireWeb() {
  // 抽屜
  $('menuBtn').onclick = () => (document.body.classList.contains('drawer-open') ? closeDrawer() : openDrawer());
  $('scrim').onclick = closeDrawer;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDrawer(); closeChipMenu(); } });
  document.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.contains(e.target) && !e.target.closest('.info')) closeChipMenu(); }, true);
  window.addEventListener('scroll', closeChipMenu, { passive: true });
  $('items').addEventListener('scroll', closeChipMenu, { passive: true });
  // 手機快速列
  $('mCopy').onclick = (e) => copy('outEn', e.currentTarget, 'pos');
  $('mCopyNeg').onclick = (e) => copy('outNegEn', e.currentTarget, 'neg');
  $('mComfy').onclick = (e) => sendComfy(e.currentTarget);
  $('mResult').onclick = () => $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  // 調整順序模式：手指按在標籤上時不要捲動頁面（否則瀏覽器會取消拖曳）
  let reorderTouch = false;
  $('items').addEventListener('touchstart', (e) => { reorderTouch = reorderMode && !!e.target.closest('.item') && !e.target.closest('.edit,.del,.info'); }, { passive: true });
  $('items').addEventListener('touchmove', (e) => { if (reorderTouch) e.preventDefault(); }, { passive: false });
  $('items').addEventListener('touchend', () => { reorderTouch = false; }, { passive: true });
  // 排序模式
  $('orderMode').onclick = () => {
    reorderMode = !reorderMode;
    $('orderMode').setAttribute('aria-pressed', String(reorderMode));
    $('orderMode').textContent = reorderMode ? '完成排序' : '調整順序';
    $('touchHint').textContent = reorderMode ? '按住標籤拖曳到新位置' : '長按標籤：看備註、編輯';
    renderItems();
  };
  // 同步
  $('syncReload').onclick = async () => {
    if (isDirty() && !confirm('這台裝置有尚未同步的變更，確定要放棄並改用伺服器上的資料？')) return;
    $('syncReload').disabled = true;
    const ok = await pullSync(true);
    $('syncReload').disabled = false;
    toast(ok ? '已從伺服器重新載入' : '連不到伺服器，稍後再試');
  };
  window.addEventListener('online', () => { if (serverMode) { if (isDirty()) queueSync(0); else pullSync(); } });
  window.addEventListener('offline', () => { if (serverMode) setSync('offline'); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && serverMode) { if (isDirty()) queueSync(0); else pullSync(); } });
  // 歷史
  $('openHist').onclick = () => { renderHistory(); $('histDlg').showModal(); };
  $('histClear').onclick = () => { if (!history.length || !confirm('清空全部歷史紀錄？')) return; history = []; saveStore(); renderHistory(); };
  // 隨機
  $('dice').onclick = rollDice;
  $('diceCfg').onclick = () => { renderRandList(); $('randDlg').showModal(); };
  $('randAll').onclick = () => { randCfg.enabled = data.categories.map((c) => c.id); saveRandCfg(); renderRandList(); };
  $('randNone').onclick = () => { randCfg.enabled = []; saveRandCfg(); renderRandList(); };
  $('randDefault').onclick = () => { randCfg = W.cleanRandomCfg(null, data.categories.map((c) => c.id)); saveRandCfg(); renderRandList(); };
  // 翻譯：表單
  $('addTrans').onclick = async () => {
    const zh = $('addZh').value;
    $('addMsg').textContent = '';
    const r = await runTranslate(zh, $('addTrans'), $('addMsg'), $('addTrLink'));
    if (r.ok) { $('addTag').value = r.tag; $('addPhrase').value = r.phrase; $('addMsg').textContent = ''; }
  };
  // 翻譯：中文 → 英文
  const trGo = async () => {
    $('trMsg').textContent = '';
    const r = await runTranslate($('trZh').value, $('trGo'), $('trMsg'), $('trLink'));
    if (r.ok) { $('trEn').value = r.phrase; $('trMsg').textContent = '可修改英文後按「插入」'; }
  };
  $('trGo').onclick = trGo;
  $('trZh').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); trGo(); } });
  $('trIns').onclick = () => {
    const en = $('trEn').value.trim();
    if (!en) { $('trMsg').textContent = '沒有英文可插入：先按「翻譯」或自己輸入'; return; }
    const zh = $('trZh').value.trim() || en;
    const e = { key: JSON.stringify(['__adhoc', 'tr', Date.now(), en]), categoryId: '__adhoc', keepRaw: false, zh, tag: W.toTag(en), phrase: W.toPhrase(en) };
    sel[target] = [...sel[target], e];
    renderItems(); renderResult();
    $('trMsg').textContent = `已插入到${target === 'pos' ? '正面' : '反向'}：${zh}`;
  };
  $('trSave').onclick = () => {
    const en = $('trEn').value.trim(), zh = $('trZh').value.trim();
    if (!en || !zh) { $('trMsg').textContent = '中文和英文都要有內容'; return; }
    cancelEdit();
    if (query.trim()) { query = ''; $('search').value = ''; renderCats(); renderItems(); }
    $('addZh').value = zh; $('addTag').value = W.toTag(en); $('addPhrase').value = W.toPhrase(en);
    $('addMsg').textContent = `確認內容後按「確定新增」，會存到「${catById(current).zh}」`;
    $('addForm').scrollIntoView({ block: 'center', behavior: 'smooth' });
    $('addZh').focus({ preventScroll: true });
  };
  // ComfyUI
  $('openComfy').onclick = openComfy;
  $('sendComfy').onclick = (e) => sendComfy(e.currentTarget);
  $('cfFetch').onclick = fetchLatestComfy;
  $('cfWf').addEventListener('input', () => readWf($('cfWf').value));
  $('cfFileBtn').onclick = () => $('cfFile').click();
  $('cfFile').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    await loadComfyFile(f);
  };
  const eat = (e) => { e.preventDefault(); };
  ['dragenter', 'dragover'].forEach((ev) => { $('comfyDlg').addEventListener(ev, eat); $('cfWf').addEventListener(ev, eat); });
  $('comfyDlg').addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) await loadComfyFile(f);
  });
  $('cfSave').onclick = () => { if (saveComfy()) setTimeout(() => $('comfyDlg').close(), 500); };
  $('cfTest').onclick = async () => {
    const url = W.normalizeComfyUrl($('cfUrl').value);
    $('cfUrl').value = url; updateProbeLink();
    $('cfMsg').textContent = '連線中…（瀏覽器若跳出「尋找區域網路上的任何裝置並連線」，請按「允許」）';
    $('cfTest').disabled = true;
    try { $('cfMsg').textContent = (await comfyDiag(url)).message; } finally { $('cfTest').disabled = false; }
  };
  $('cfUrl').addEventListener('input', updateProbeLink);
  new MutationObserver(() => { if ($('cfMsg').textContent) $('cfMsg').scrollIntoView({ block: 'nearest' }); }).observe($('cfMsg'), { childList: true, characterData: true, subtree: true });
  coarse.addEventListener && coarse.addEventListener('change', () => renderItems());
}

async function loadData() {
  // http(s)：優先讀最新的 tags.json；file://（fetch 被擋）改用 tags.data.js 內嵌的副本
  if (location.protocol !== 'file:') {
    try {
      const res = await fetch('./tags.json');
      if (res.ok) return await res.json();
    } catch {}
  }
  if (window.TAGS_DATA) return window.TAGS_DATA;
  throw new Error('no data');
}

(async () => {
try {
  rawData = await loadData();
  ({ custom, combos, overrides, defaultSubject: dfltOv, order, history } = await loadStore());
  history = W.cleanHistory(history);
  rebuild();
  current = data.categories[0].id;
  layout = await loadLayout();
  applyLayout();
  loadRandCfg(); loadComfy();
  wire(); wireLayout(); syncHeadH(); applyRH(); renderCats(); renderItems(); renderResult(); renderCombos(); updateUndo(); fitOutputs();
  if (serverMode && isDirty()) queueSync(0);
  // PWA：網頁版（http/https）才註冊 service worker；exe 內嵌與 file:// 不用
  if (!bridge && 'serviceWorker' in navigator && window.isSecureContext && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
} catch (err) {
  document.body.insertAdjacentHTML('beforeend', '<p style="padding:16px;color:#b3261e">無法載入詞庫。請執行 node build.mjs 產生 tags.data.js，或用 ./start.sh 啟動伺服器。</p>');
}
})();
