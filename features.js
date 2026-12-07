// 六項新功能的純邏輯（權重、反向、組合、搜尋、編輯、匯出入、存檔格式）。
// 瀏覽器 classic script 與 Node CommonJS 共用；不依賴 DOM。compose.js 需先載入。
(function (root) {
'use strict';
var C = (typeof module !== 'undefined' && module.exports && typeof require === 'function')
  ? require('./compose.js') : root.Composer;

var ADHOC = '__adhoc'; // 貼上後未建檔的詞（只存在已選清單，不進詞庫）
var RESERVED = ['__combos', '__overrides', '__defaultSubject', '__order', '__history', '__proto__'];
var isObj = function (v) { return v !== null && typeof v === 'object' && !Array.isArray(v); };
var str = function (v) { return typeof v === 'string' ? v.trim() : ''; };

// ───────── 1. 權重 ─────────
function clampWeight(w) {
  var n = Number(w);
  if (!isFinite(n)) return 1;
  return Math.min(2, Math.max(0.1, Math.round(n * 10) / 10));
}
function weightOf(e) { return e && e.weight != null ? clampWeight(e.weight) : 1; }
function fmtWeight(w) { return (Math.round(Number(w) * 10) / 10).toFixed(1); } // 固定一位小數：1.2、0.8、2.0
function stepWeight(w, dir) { return clampWeight((Math.round(clampWeight(w) * 10) + dir) / 10); }
function setWeight(list, key, w) {
  var v = clampWeight(w);
  return list.map(function (s) {
    if (s.key !== key) return s;
    var c = Object.assign({}, s);
    if (v === 1) delete c.weight; else c.weight = v;
    return c;
  });
}
function bumpWeight(list, key, dir) {
  var cur = list.find(function (s) { return s.key === key; });
  return cur ? setWeight(list, key, stepWeight(weightOf(cur), dir)) : list;
}
// 權重 ≠ 1 且非 keepRaw（LoRA）時，把 tag / phrase 包成 (內容:權重)；其餘原樣。
function applyWeights(selected) {
  return selected.map(function (s) {
    var w = weightOf(s);
    if (s.keepRaw || w === 1) return s;
    var t = fmtWeight(w);
    return Object.assign({}, s, { tag: '(' + s.tag + ':' + t + ')', phrase: '(' + String(s.phrase).trim().replace(/[\s.]+$/, '') + ':' + t + ')' });
  });
}
// ───────── 3. 正面 / 反向 ─────────
// 預設主詞（一位成年女性）：defaultOn 為 false（使用者已移除）時不加；有「人物」項目時一律不加。
// defaultOn 省略視為 true（與 compose.js 的純函式行為相同）。
function hasCharacter(list) { return list.some(function (s) { return s.categoryId === 'character'; }); }
function effectiveDefault(list, defaultOn) { return defaultOn !== false && !hasCharacter(list); }
// 預設主詞的位置 defaultIdx：null＝最前面（自動）；整數＝插在已選清單第 idx 個之前（使用者拖曳過）。
function clampIdx(i, n) { var v = Number(i); return !isFinite(v) ? 0 : Math.max(0, Math.min(n, Math.floor(v))); }
function insertDefault(parts, text, idx) { parts.splice(idx == null ? 0 : clampIdx(idx, parts.length), 0, text); return parts; }
function hasDefault(settings) { return !!(settings && settings.defaultSubject); }
// 額外欄位（備註以外）：hasMan（只存 false；僅保存，不影響輸出）、characterLora（只存 true）、trigger（只在 characterLora 時存）。
// 與 note 一樣：沒有就不寫入；絕不進入英文／中文輸出（trigger 例外，見 composePositive）。
function copyExtras(to, from) {
  if (from.hasMan === false) to.hasMan = false;
  if (from.characterLora === true) {
    to.characterLora = true;
    var t = str(from.trigger);
    if (t) to.trigger = t;
  }
  return to;
}
// 一段文字內所有「詞」（逗號與句號切開；(內容:權重) 另外加入內容本身），用來判斷某個詞是否已存在。
function tokenSet(texts) {
  var set = {};
  texts.forEach(function (t) {
    splitCommas(String(t), true).forEach(function (tok) {
      set[tok] = true;
      var m = tok.match(/^\(([\s\S]+):\s*[+-]?(?:\d+\.?\d*|\.\d+)\s*\)$/);
      if (m) splitCommas(m[1], true).forEach(function (x) { set[x] = true; });
    });
  });
  return set;
}
// 英文：預設主詞依 defaultIdx 插入。
// 角色 LoRA 觸發詞（兩種模式都加；反向不加）：每個已選、characterLora 且有 trigger 的 LoRA，依點選順序，各自成為獨立的一段，
// 放在「主詞區塊」（預設主詞與人物項目中最後出現的那個）之後；沒有主詞區塊則放最前面。該詞已存在時略過。<lora:...> 仍留在點選的位置。
function composePositive(sel, mode, settings, defaultOn, defaultIdx) {
  var parts = applyWeights(sel).map(function (s) { return { t: C.partOf(s, mode), role: s.categoryId === 'character' ? 'char' : 'item' }; });
  if (hasDefault(settings) && effectiveDefault(sel, defaultOn)) {
    var d = settings.defaultSubject;
    parts.splice(defaultIdx == null ? 0 : clampIdx(defaultIdx, parts.length), 0, { t: mode === 'phrase' ? d.phrase : d.tag, role: 'default' });
  }
  var texts = function () { return parts.map(function (p) { return p.t; }); };
  var trig = [], have = tokenSet(texts());
  sel.forEach(function (s) {
    var t = s.keepRaw && s.characterLora === true ? str(s.trigger) : '';
    if (!t) return;
    var toks = splitCommas(t, true);
    if (toks.every(function (x) { return have[x]; })) return;
    toks.forEach(function (x) { have[x] = true; });
    trig.push({ t: t, role: 'trigger' });
  });
  if (trig.length) {
    var last = -1;
    parts.forEach(function (p, i) { if (p.role === 'default' || p.role === 'char') last = i; });
    parts.splice.apply(parts, [last + 1, 0].concat(trig));
  }
  return C.joinParts(texts(), mode);
}
function composeNegative(sel, mode) { return C.joinParts(applyWeights(sel).map(function (s) { return C.partOf(s, mode); }), mode); } // 反向不套預設主詞
function composeZh(sel, settings, defaultOn, defaultIdx) {
  var parts = sel.map(function (s) { return s.zh; });
  if (hasDefault(settings) && effectiveDefault(sel, defaultOn)) insertDefault(parts, settings.defaultSubject.zh, defaultIdx);
  return parts.join('、');
}

// ───────── 排序（拖曳）─────────
function moveItem(list, from, to) {
  if (from < 0 || from >= list.length) return list;
  var out = list.slice(), m = out.splice(from, 1)[0];
  out.splice(clampIdx(to, out.length), 0, m);
  return out;
}
// 拖曳時的「插入縫隙」(0..n，在第 slot 個之前) 換算成移除後的目標位置。
function slotToIndex(slot, from) { return slot > from ? slot - 1 : slot; }
// 正面已選列的顯示順序：預設主詞（若有效）插在 defaultIdx 處。
function displayTokens(sel, on, idx) {
  var t = sel.map(function (e) { return { entry: e }; });
  if (effectiveDefault(sel, on)) t.splice(idx == null ? 0 : clampIdx(idx, sel.length), 0, { dflt: true });
  return t;
}
// 在顯示順序上把第 from 個移到 to，回傳新的 { sel, defaultIdx }。
function reorderPos(sel, on, idx, from, to) {
  var t = displayTokens(sel, on, idx);
  if (from < 0 || from >= t.length) return { sel: sel, defaultIdx: idx == null ? null : idx };
  var m = t.splice(from, 1)[0];
  t.splice(clampIdx(to, t.length), 0, m);
  var items = [], di = null;
  t.forEach(function (x) { if (x.dflt) di = items.length; else items.push(x.entry); });
  return { sel: items, defaultIdx: di === 0 ? null : di }; // 在最前面＝自動位置
}

// ───────── 版面（可拖曳調整大小）─────────
var LAYOUT_IDS = ['outEn', 'outZh', 'outNegEn', 'outNegZh'];
function sanitizeLayout(raw) {
  var out = { split: 0.5, heights: {} }; // heights：舊版每個框的高度，已不使用但仍可讀取（相容舊檔）
  if (!isObj(raw)) return out;
  var s = Number(raw.split);
  if (isFinite(s) && raw.split !== null) out.split = Math.round(Math.min(0.75, Math.max(0.25, s)) * 1000) / 1000;
  var v = Number(raw.vsplit); // 提示詞卡片區（#result）的高度 px；沒有＝預設
  if (isFinite(v) && raw.vsplit !== null && v > 0) out.vsplit = Math.round(Math.min(1600, Math.max(260, v)));
  if (isObj(raw.heights)) LAYOUT_IDS.forEach(function (k) {
    var h = Number(raw.heights[k]);
    if (isFinite(h) && raw.heights[k] !== null && h > 0) out.heights[k] = Math.round(Math.min(900, Math.max(64, h)));
  });
  return out;
}

// ───────── 2. 常用組合 ─────────
function snap(e) {
  var s = { categoryId: e.categoryId, keepRaw: !!e.keepRaw, zh: e.zh, tag: e.tag, phrase: e.phrase, weight: weightOf(e) };
  if (e.note) s.note = e.note;
  return copyExtras(s, e);
}
// 用目前詞庫（data 為套用過覆寫的有效詞庫；內建 + 自訂）找出快照對應的現行項目：
// 1 完全相同的 key（zh+tag+phrase）；2 同分類、同中文（內建優先，再自訂；自訂有多個時優先 tag+phrase 相同者，否則第一個）；
// 3 同分類、「原始內建中文」透過覆寫表對到被改過的內建項（快照可能還是舊的原文）。
function findLive(s, data, custom, overrides) {
  if (!data || !s || s.categoryId === ADHOC) return null;
  var cat = (data.categories || []).find(function (c) { return c.id === s.categoryId; });
  if (!cat) return null;
  var built = cat.items || [], cus = (custom && custom[cat.id]) || [];
  var k = C.itemKey(cat.id, s), same = function (i) { return C.itemKey(cat.id, i) === k; };
  var hit = built.find(same) || cus.find(same);
  if (!hit) hit = built.find(function (i) { return i.zh === s.zh; });
  if (!hit) {
    var z = cus.filter(function (i) { return i.zh === s.zh; });
    hit = z.find(function (i) { return i.tag === s.tag && i.phrase === s.phrase; }) || z[0];
  }
  if (!hit && overrides && Array.isArray(overrides[cat.id])) {
    var rec = overrides[cat.id].find(function (r) { return r.orig && r.orig.zh === s.zh; });
    if (rec) { var rk = C.itemKey(cat.id, rec); hit = built.find(function (i) { return C.itemKey(cat.id, i) === rk; }); }
  }
  return hit ? { cat: cat, item: hit } : null;
}
function fromSnap(s, idx, data, custom, overrides) {
  var live = findLive(s, data, custom, overrides), e;
  if (live) e = entryFor(live.cat, live.item); // 內容以現行詞庫為準，只保留快照的權重
  else {
    e = { key: s.categoryId === ADHOC ? JSON.stringify([ADHOC, idx || 0, s.tag]) : C.itemKey(s.categoryId, s), categoryId: s.categoryId, keepRaw: s.keepRaw === true, zh: s.zh, tag: s.tag, phrase: s.phrase };
    if (s.note) e.note = s.note;
    copyExtras(e, s);
  }
  var w = weightOf(s);
  if (w !== 1) e.weight = w;
  return e;
}
function makeCombo(name, pos, neg, mode, defaultOn, defaultIdx) {
  var eff = effectiveDefault(pos, defaultOn);
  var c = { name: str(name), mode: mode === 'phrase' ? 'phrase' : 'tag', defaultSubject: eff, pos: pos.map(snap), neg: neg.map(snap) };
  if (eff && defaultIdx != null && clampIdx(defaultIdx, pos.length) > 0) c.defaultIndex = clampIdx(defaultIdx, pos.length); // 預設主詞的位置
  return c;
}
// 同名直接覆蓋（保留原位置），不跳對話框。
function upsertCombo(combos, combo) {
  var i = combos.findIndex(function (c) { return c.name === combo.name; });
  if (i < 0) return { combos: combos.concat([combo]), replaced: false };
  var out = combos.slice(); out[i] = combo;
  return { combos: out, replaced: true };
}
// 目前沒有任何選擇（正反都空、預設主詞也沒帶）就不能存成組合。
function canSaveCombo(pos, neg, defaultOn) { return !!(pos.length || neg.length || effectiveDefault(pos, defaultOn)); }
function removeCombo(combos, name) { return combos.filter(function (c) { return c.name !== name; }); }
// 同一清單內解析後 key 相同的項目只留第一個（避免舊 / 新詞同時出現造成重複）。
function dedupeKeys(list) {
  var seen = {};
  return list.filter(function (e) { if (seen[e.key]) return false; seen[e.key] = true; return true; });
}
// 傳入 data（與 custom）時，會把快照對應到現行詞庫（詞庫改過字句後舊組合仍可用）；找不到的維持快照內容，不會丟掉。
function applyCombo(combo, data, custom, overrides) {
  // 舊組合沒有 defaultSubject 欄位：視為有（與當時行為一致）
  var pos = dedupeKeys(combo.pos.map(function (s, i) { return fromSnap(s, i, data, custom, overrides); }));
  return { pos: pos, neg: dedupeKeys(combo.neg.map(function (s, i) { return fromSnap(s, i, data, custom, overrides); })), mode: combo.mode === 'phrase' ? 'phrase' : 'tag', defaultOn: effectiveDefault(pos, combo.defaultSubject),
    defaultIdx: combo.defaultIndex > 0 ? clampIdx(combo.defaultIndex, pos.length) : null };
}

// ───────── 4. 搜尋 ─────────
function searchGroups(data, custom, query) {
  var q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  var hit = function (i) {
    return [i.zh, i.tag, i.phrase, i.note].some(function (f) { return typeof f === 'string' && f.toLowerCase().indexOf(q) >= 0; });
  };
  var groups = [], total = 0;
  data.categories.forEach(function (cat) {
    var recs = [];
    (cat.items || []).forEach(function (i) { if (hit(i)) recs.push({ i: i, custom: false }); });
    ((custom && custom[cat.id]) || []).forEach(function (i, idx) { if (hit(i)) recs.push({ i: i, custom: true, idx: idx }); });
    if (recs.length) { groups.push({ cat: cat, recs: recs }); total += recs.length; }
  });
  return { groups: groups, total: total };
}

// ───────── 5. 新增 / 編輯自訂詞 ─────────
function isDuplicate(cat, custom, fields, ignoreIdx) {
  var k = C.itemKey(cat.id, fields);
  if ((cat.items || []).some(function (i) { return C.itemKey(cat.id, i) === k; })) return true;
  return ((custom && custom[cat.id]) || []).some(function (i, n) { return n !== ignoreIdx && C.itemKey(cat.id, i) === k; });
}
function checkFields(cat, custom, f, ignoreIdx) {
  var zh = str(f.zh), tag = str(f.tag), phrase = str(f.phrase);
  if (!zh || !tag || !phrase) return { ok: false, error: '三個欄位都必須填寫' };
  var item = { zh: zh, tag: tag, phrase: phrase };
  if (isDuplicate(cat, custom, item, ignoreIdx)) return { ok: false, error: '已有相同的項目' };
  var n = typeof f.note === 'string' ? f.note.trim() : '';
  if (n) item.note = n;
  copyExtras(item, f); // hasMan / characterLora / trigger 原樣保留（編輯時由呼叫端帶入）
  return { ok: true, item: item };
}
// 回傳 {ok, item, oldKey, newKey} 或 {ok:false, error}；不修改傳入資料。
function editCustom(cat, custom, idx, fields) {
  var old = custom && custom[cat.id] && custom[cat.id][idx];
  if (!old) return { ok: false, error: '找不到要編輯的項目' };
  var r = checkFields(cat, custom, fields, idx);
  if (!r.ok) return r;
  return { ok: true, item: r.item, oldKey: C.itemKey(cat.id, old), newKey: C.itemKey(cat.id, r.item) };
}
// 把已選清單中的舊項目就地換成新內容（保留順序與權重）；若新 key 與別的已選項重複，只留第一個。
function replaceEntry(list, oldKey, newEntry) {
  var seen = {};
  return list.map(function (s) {
    if (s.key !== oldKey) return s;
    var e = Object.assign({}, newEntry);
    if (s.weight != null) e.weight = s.weight;
    return e;
  }).filter(function (s) { if (seen[s.key]) return false; seen[s.key] = true; return true; });
}


// ───────── 內建詞覆寫（只存在使用者資料；tags.json 不動）─────────
// overrides：{ [categoryId]: [{ orig:{zh}, zh, tag, phrase, note?, hasMan?, characterLora?, trigger? }] }，以「分類＋原始內建中文」為鍵。
var ORIG = typeof WeakMap === 'function' ? new WeakMap() : null; // 有效項目 → 原始內建項目
function origOf(item) { return (ORIG && ORIG.get(item)) || item; }
function isEdited(item) { return !!(ORIG && ORIG.get(item)); }
function sameItem(a, b) { return JSON.stringify(cleanItem(a)) === JSON.stringify(cleanItem(b)); }
function cleanOverrides(raw) {
  var out = {};
  if (!isObj(raw)) return out;
  Object.keys(raw).forEach(function (cid) {
    if (RESERVED.indexOf(cid) >= 0 || !Array.isArray(raw[cid])) return;
    var seen = {}, list = [];
    raw[cid].forEach(function (r) {
      if (!isObj(r) || !isObj(r.orig)) return;
      var oz = str(r.orig.zh), it = cleanItem(r);
      if (!oz || !it || seen[oz]) return;
      seen[oz] = true; list.push(Object.assign({ orig: { zh: oz } }, it));
    });
    if (list.length) out[cid] = list;
  });
  return out;
}
function countOverrides(ov) { return Object.keys(ov || {}).reduce(function (n, k) { return n + ov[k].length; }, 0); }
function applyOverrides(items, list) {
  if (!list || !list.length) return items;
  var by = Object.create(null);
  list.forEach(function (r) { by[r.orig.zh] = r; });
  return items.map(function (it) {
    if (!Object.prototype.hasOwnProperty.call(by, it.zh)) return it;
    var e = cleanItem(by[it.zh]);
    if (!e) return it;
    if (ORIG) ORIG.set(e, it);
    return e;
  });
}
function effectiveCat(cat, ov) {
  return ov && ov[cat.id] && ov[cat.id].length ? Object.assign({}, cat, { items: applyOverrides(cat.items || [], ov[cat.id]) }) : cat;
}
function cleanDefaultSubject(raw) {
  if (!isObj(raw)) return null;
  var zh = str(raw.zh), tag = str(raw.tag), phrase = str(raw.phrase);
  return zh && tag && phrase ? { zh: zh, tag: tag, phrase: phrase } : null;
}
// 詞庫（含預設主詞）套用使用者覆寫後的「有效詞庫」；不修改傳入的 data。
function effectiveData(data, ov, dflt) {
  var d = cleanDefaultSubject(dflt);
  return Object.assign({}, data, {
    categories: (data.categories || []).map(function (c) { return effectiveCat(c, ov); }),
    settings: d ? Object.assign({}, data.settings, { defaultSubject: d }) : data.settings
  });
}
function setOverride(ov, cid, origZh, item) {
  var out = Object.assign({}, ov), rec = Object.assign({ orig: { zh: origZh } }, cleanItem(item));
  var list = (out[cid] || []).filter(function (r) { return r.orig.zh !== origZh; });
  list.push(rec);
  out[cid] = list;
  return out;
}
function removeOverride(ov, cid, origZh) {
  var out = Object.assign({}, ov);
  var list = (out[cid] || []).filter(function (r) { return r.orig.zh !== origZh; });
  if (list.length) out[cid] = list; else delete out[cid];
  return out;
}
// 同分類「其他」有效項目（排除正在編輯的那個內建項），供重複檢查。
function othersCat(rawCat, ov, raw) {
  return Object.assign({}, rawCat, { items: applyOverrides(rawCat.items || [], ov && ov[rawCat.id]).filter(function (i) { return origOf(i) !== raw; }) });
}
// 編輯內建詞：回傳 {ok, item, oldKey, newKey, overrides} 或 {ok:false, error}；改回與原文相同就移除覆寫。
function editBuiltin(rawCat, ov, custom, origZh, fields) {
  var raw = (rawCat.items || []).find(function (i) { return i.zh === origZh; });
  if (!raw) return { ok: false, error: '找不到要編輯的項目' };
  var cur = applyOverrides([raw], ov && ov[rawCat.id])[0];
  var r = checkFields(othersCat(rawCat, ov, raw), custom, fields, -1);
  if (!r.ok) return r;
  var next = sameItem(r.item, raw) ? removeOverride(ov || {}, rawCat.id, origZh) : setOverride(ov || {}, rawCat.id, origZh, r.item);
  return { ok: true, item: r.item, oldKey: C.itemKey(rawCat.id, cur), newKey: C.itemKey(rawCat.id, r.item), overrides: next };
}
// 還原內建：回傳 {ok, item(原始), oldKey, newKey, overrides}；原文已被別的項目佔用時不還原。
function restoreBuiltin(rawCat, ov, custom, origZh) {
  var raw = (rawCat.items || []).find(function (i) { return i.zh === origZh; });
  if (!raw) return { ok: false, error: '找不到要還原的項目' };
  var cur = applyOverrides([raw], ov && ov[rawCat.id])[0];
  if (isDuplicate(othersCat(rawCat, ov, raw), custom, raw, -1)) return { ok: false, error: '無法還原：已有相同的項目' };
  return { ok: true, item: raw, oldKey: C.itemKey(rawCat.id, cur), newKey: C.itemKey(rawCat.id, raw), overrides: removeOverride(ov || {}, rawCat.id, origZh) };
}
// 預設主詞編輯：三個欄位都要填；與原始相同就回 null（＝移除覆寫）。
function checkDefaultSubject(f, original) {
  var d = cleanDefaultSubject(f);
  if (!d) return { ok: false, error: '三個欄位都必須填寫' };
  var o = cleanDefaultSubject(original);
  return { ok: true, value: o && o.zh === d.zh && o.tag === d.tag && o.phrase === d.phrase ? null : d };
}

// ───────── 標籤排序（每個分類各自記住）─────────
// order：{ [categoryId]: [id] }；內建 id＝"b:"+原始中文，自訂 id＝"c:"+中文|標籤|短句。
function orderId(isCustom, item) { return isCustom ? 'c:' + item.zh + '|' + item.tag + '|' + item.phrase : 'b:' + origOf(item).zh; }
// 分類顯示用的項目（內建在前、自訂在後）→ 依 order 排序：有列出的先依存檔順序，沒列出的（新增項目）接在後面維持原順序；不存在的 id 忽略。
function orderedRecs(cat, custom, order) {
  var recs = (cat.items || []).map(function (i) { return { i: i, custom: false, id: orderId(false, i) }; })
    .concat(((custom && custom[cat.id]) || []).map(function (i, idx) { return { i: i, custom: true, idx: idx, id: orderId(true, i) }; }));
  var ids = order && order[cat.id];
  if (!Array.isArray(ids) || !ids.length) return recs;
  var pool = Object.create(null), out = [];
  recs.forEach(function (r) { (pool[r.id] = pool[r.id] || []).push(r); });
  ids.forEach(function (id) { if (pool[id] && pool[id].length) out.push(pool[id].shift()); });
  recs.forEach(function (r) { if (pool[r.id].indexOf(r) >= 0) out.push(r); });
  return out;
}
// 把顯示中的第 from 個移到 to，回傳整個分類的新 id 清單。
function moveOrder(recs, from, to) { return moveItem(recs.map(function (r) { return r.id; }), from, to); }
function setOrder(order, cid, ids) { var out = Object.assign({}, order); out[cid] = ids; return out; }
function clearOrder(order, cid) { var out = Object.assign({}, order); delete out[cid]; return out; }
function renameOrderId(order, cid, oldId, newId) {
  if (!order || !Array.isArray(order[cid]) || oldId === newId) return order;
  var out = Object.assign({}, order), seen = {};
  out[cid] = order[cid].map(function (x) { return x === oldId ? newId : x; }).filter(function (x) { if (seen[x]) return false; seen[x] = true; return true; });
  return out;
}
function dropOrderId(order, cid, id) {
  if (!order || !Array.isArray(order[cid])) return order;
  var out = Object.assign({}, order), l = order[cid].filter(function (x) { return x !== id; });
  if (l.length) out[cid] = l; else delete out[cid];
  return out;
}
function cleanOrder(raw) {
  var out = {};
  if (!isObj(raw)) return out;
  Object.keys(raw).forEach(function (cid) {
    if (RESERVED.indexOf(cid) >= 0 || !Array.isArray(raw[cid])) return;
    var seen = {}, l = [];
    raw[cid].forEach(function (x) { if (typeof x === 'string' && x && !seen[x]) { seen[x] = true; l.push(x); } });
    if (l.length) out[cid] = l;
  });
  return out;
}

// ───────── 貼上提示詞 → 對應詞庫標籤 ─────────
// 比對用的正規化：不分大小寫、底線＝空白、合併連續空白。
function norm(s) { return String(s).toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim(); }
// 以逗號與句號切開；<...> 與 (...) 內的逗號、句號都不切（所以 <lora:a,b:0.8> 與 (c-cup, medium breasts:1.2) 各是一個詞）。
// 句號若是小數點（前一字是數字或「:」、後一字是數字，如 1.2、:.5）也不切。
// 括號不成對時，退回只保護 <...>。
function isDecimalDot(text, i) {
  var prev = text[i - 1] || '', next = text[i + 1] || '';
  return /\d/.test(next) && (/\d/.test(prev) || prev === ':');
}
function splitCommas(text, useParen) {
  var out = [], cur = '', a = 0, p = 0;
  for (var i = 0; i < text.length; i++) {
    var ch = text[i];
    if (ch === '<') a++; else if (ch === '>' && a > 0) a--;
    else if (useParen && ch === '(') p++; else if (useParen && ch === ')' && p > 0) p--;
    if ((ch === ',' || (ch === '.' && !isDecimalDot(text, i))) && a === 0 && p === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  if (useParen && (a !== 0 || p !== 0)) return splitCommas(text, false);
  return out.map(function (s) { return s.trim(); }).filter(Boolean);
}
function tokenize(text) { return splitCommas(String(text == null ? '' : text), true); }

function entryFor(cat, item) {
  var e = { key: C.itemKey(cat.id, item), categoryId: cat.id, keepRaw: cat.keepRaw === true, zh: item.zh, tag: item.tag, phrase: item.phrase };
  if (item.note) e.note = item.note;
  return copyExtras(e, item);
}
// 詞庫比對池（內建 + 自訂，依分類順序、內建在前）。
function buildPool(data, custom) {
  var entries = [], fullTags = {}, fullPhrases = {}, partIdx = {}, seqs = [], known = {};
  var add = function (map, k, v) { (map[k] = map[k] || []).push(v); };
  data.categories.forEach(function (cat) {
    (cat.items || []).concat((custom && custom[cat.id]) || []).forEach(function (item) {
      var ent = { entry: entryFor(cat, item), order: entries.length, isChar: cat.id === 'character' };
      ent.tagParts = splitCommas(item.tag, true).map(norm);
      ent.phraseParts = splitCommas(item.phrase, true).map(norm);
      entries.push(ent);
      var tn = norm(item.tag), pn = norm(item.phrase);
      add(fullTags, tn, ent); add(fullPhrases, pn, ent); known[tn] = known[pn] = true;
      if (ent.tagParts.length > 1) {
        seqs.push({ ent: ent, kind: 3, parts: ent.tagParts });
        ent.tagParts.forEach(function (p) { known[p] = true; if (!ent.isChar) add(partIdx, p, ent); }); // 人物項目不靠單一片段選取
      }
      if (ent.phraseParts.length > 1) { seqs.push({ ent: ent, kind: 2, parts: ent.phraseParts }); ent.phraseParts.forEach(function (p) { known[p] = true; }); }
    });
  });
  var d = data.settings && data.settings.defaultSubject;
  if (d) { known[norm(d.tag)] = known[norm(d.phrase)] = true; }
  return { entries: entries, fullTags: fullTags, fullPhrases: fullPhrases, partIdx: partIdx, seqs: seqs, known: known,
    dTag: d ? norm(d.tag) : null, dPhrase: d ? norm(d.phrase) : null };
}
// 單一詞：先看原樣是否是已知字串；不是才嘗試 (內容:權重) 或 內容:權重。<...> 原樣保留、不當權重。
function resolveToken(raw, pool) {
  var s = raw.trim();
  if (s.indexOf('<') >= 0) return { text: s, norm: norm(s), weight: 1, angle: true };
  if (pool.known[norm(s)]) return { text: s, norm: norm(s), weight: 1 };
  var m = s.match(/^\(([\s\S]+):\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*\)$/) || s.match(/^([^()][\s\S]*?)\s*:\s*([+-]?(?:\d+\.?\d*|\.\d+))$/);
  if (m && m[1].trim()) return { text: m[1].trim(), norm: norm(m[1]), weight: clampWeight(parseFloat(m[2])) };
  return { text: s, norm: norm(s), weight: 1 };
}

// 規則（依序；每個位置取「吃掉最多詞」者，同長度再比強度，再比詞庫順序）：
//  A 完整標籤：一個詞（含括號內含逗號的詞）或連續多個詞，依序等於 item.tag 的各片段（強度 3）
//  B 完整短句：同上，對 item.phrase（強度 2）
//  D 預設主詞：詞 ＝ 1girl / a woman（完全相同；與 人物「1girl, solo」不同）→ 開啟預設主詞（強度同 A/B）
//  C 單一片段：詞等於多片段標籤的其中一段（強度 1，不含「人物」分類）；多個項目共用該片段時，
//    選「附近（±片段數-1 個詞）涵蓋自己片段最多」的項目，同分取詞庫順序第一個。
//  同一項目只加一次；對不上的詞以「未建檔」項目原位保留（英文原樣、權重保留）。
// opts.noDefault：反向用——1girl / a woman 不會開啟預設主詞（照一般詞比對，對不上就是未建檔）。
function parsePrompt(text, data, custom, opts) {
  var noDefault = !!(opts && opts.noDefault);
  var res = { pos: [], defaultOn: false, defaultIdx: null, matched: 0, unmatched: 0 };
  var toks = tokenize(text);
  if (!toks.length) return res;
  var pool = buildPool(data, custom);
  var inf = toks.map(function (t) { return resolveToken(t, pool); });
  var n = inf.length, used = {}, i = 0;
  var window_ = function (i0, ent) {
    var m = ent.tagParts.length, seen = {}, c = 0;
    for (var j = Math.max(0, i0 - m + 1); j <= Math.min(n - 1, i0 + m - 1); j++) {
      var p = inf[j].norm;
      if (ent.tagParts.indexOf(p) >= 0 && !seen[p]) { seen[p] = 1; c++; }
    }
    return c;
  };
  while (i < n) {
    var best = null;
    var consider = function (c) {
      if (!best || c.k > best.k || (c.k === best.k && (c.pri > best.pri || (c.pri === best.pri && c.order < best.order)))) best = c;
    };
    pool.seqs.forEach(function (sq) {
      var k = sq.parts.length;
      if (i + k > n) return;
      for (var j = 0; j < k; j++) if (inf[i + j].norm !== sq.parts[j]) return;
      consider({ k: k, pri: sq.kind, order: sq.ent.order, ent: sq.ent });
    });
    var nm = inf[i].norm;
    (pool.fullTags[nm] || []).forEach(function (e) { consider({ k: 1, pri: 3, order: e.order, ent: e }); });
    (pool.fullPhrases[nm] || []).forEach(function (e) { consider({ k: 1, pri: 2, order: e.order, ent: e }); });
    if (!noDefault && (nm === pool.dTag || nm === pool.dPhrase)) consider({ k: 1, pri: nm === pool.dTag ? 3 : 2, order: -1, dflt: true });
    if (!best) {
      var cands = pool.partIdx[nm];
      if (cands) {
        var top = null, topScore = -1;
        cands.forEach(function (e) { var sc = window_(i, e); if (sc > topScore) { top = e; topScore = sc; } }); // 同分取先出現者（詞庫順序）
        consider({ k: 1, pri: 1, order: top.order, ent: top });
      }
    }
    if (best && best.dflt) {
      if (!res.defaultOn) { res.defaultOn = true; res.defaultIdx = res.pos.length === 0 ? null : res.pos.length; res.matched++; }
      i += 1; continue;
    }
    if (best) {
      var ent = best.ent, w = ent.entry.keepRaw ? 1 : inf[i].weight;
      if (!used[ent.entry.key]) {
        used[ent.entry.key] = true;
        var e = Object.assign({}, ent.entry);
        if (w !== 1) e.weight = w;
        res.pos.push(e); res.matched++;
      }
      i += best.k; continue;
    }
    // 未建檔：原位保留
    var t = inf[i], raw = !!t.angle;
    var ad = { key: JSON.stringify([ADHOC, res.pos.length, t.text]), categoryId: ADHOC, keepRaw: raw, zh: t.text, tag: t.text, phrase: t.text };
    if (!raw && t.weight !== 1) ad.weight = t.weight;
    res.pos.push(ad); res.unmatched++;
    i += 1;
  }
  if (res.pos.some(function (s) { return s.categoryId === 'character'; })) { res.defaultOn = false; res.defaultIdx = null; }
  else if (res.defaultOn && res.defaultIdx != null) res.defaultIdx = Math.min(res.defaultIdx, res.pos.length);
  return res;
}
// 反向英文框：同一套比對，但永遠不開啟預設主詞，結果寫入反向（neg）。
function parseReverse(text, data, custom) {
  var r = parsePrompt(text, data, custom, { noDefault: true });
  return { neg: r.pos, matched: r.matched, unmatched: r.unmatched };
}
// 只有使用者操作（trusted 的 input／paste／change）才解析；程式自己寫入文字框不會觸發。
function shouldParse(ev) {
  return !!ev && ev.isTrusted === true && (ev.type === 'input' || ev.type === 'paste' || ev.type === 'change');
}

// ───────── 復原（最近 20 步）─────────
var UNDO_MAX = 20;
function undoSnapshot(st) {
  return JSON.parse(JSON.stringify({ pos: st.pos || [], neg: st.neg || [], defaultOn: st.defaultOn !== false,
    defaultIdx: st.defaultIdx == null ? null : st.defaultIdx, mode: st.mode === 'phrase' ? 'phrase' : 'tag' }));
}
// 回傳新的堆疊（不改傳入的）。與堆疊最上面那筆相同時不重複記。
function pushUndo(stack, st) {
  var snapv = undoSnapshot(st), top = stack[stack.length - 1];
  if (top && JSON.stringify(top) === JSON.stringify(snapv)) return stack;
  var out = stack.concat([snapv]);
  return out.length > UNDO_MAX ? out.slice(out.length - UNDO_MAX) : out;
}
// 回傳 { state, stack }（state 是要還原的狀態、stack 是剩下的）；沒有可復原的回 null。
function popUndo(stack) {
  if (!stack.length) return null;
  return { state: undoSnapshot(stack[stack.length - 1]), stack: stack.slice(0, -1) };
}
// Ctrl+Z（或 Cmd+Z，不含 Shift／Alt）；焦點在文字框、輸入框、下拉選單或可編輯區時不攔截（交給瀏覽器自己的復原）。
function isUndoKey(ev) {
  if (!ev || String(ev.key).toLowerCase() !== 'z' || !(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey) return false;
  var t = ev.target || {}, tag = String(t.tagName || '').toUpperCase();
  return !(tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || t.isContentEditable === true);
}

// ───────── 6. 存檔格式、匯出、匯入 ─────────
function cleanItem(v) {
  if (!isObj(v)) return null;
  var zh = str(v.zh), tag = str(v.tag), phrase = str(v.phrase);
  if (!zh || !tag || !phrase) return null;
  var it = { zh: zh, tag: tag, phrase: phrase };
  var n = typeof v.note === 'string' ? v.note.trim() : '';
  if (n) it.note = n;
  return copyExtras(it, v);
}
function cleanSnap(v) {
  var it = cleanItem(v);
  if (!it || !str(v.categoryId)) return null;
  var s = { categoryId: str(v.categoryId), keepRaw: v.keepRaw === true, zh: it.zh, tag: it.tag, phrase: it.phrase, weight: weightOf(v) };
  if (it.note) s.note = it.note;
  return copyExtras(s, it);
}
// 回傳清理後的組合，或 null（無名稱或沒有任何有效項目）。bad 計入被丟棄的項目數。
function cleanCombo(v, bad) {
  if (!isObj(v) || !str(v.name)) return null;
  var pos = [], neg = [];
  [['pos', pos], ['neg', neg]].forEach(function (p) {
    (Array.isArray(v[p[0]]) ? v[p[0]] : []).forEach(function (x) {
      var s = cleanSnap(x);
      if (s) p[1].push(s); else bad.n++;
    });
  });
  if (!pos.length && !neg.length && v.defaultSubject === false) return null;
  var out = { name: str(v.name), mode: v.mode === 'phrase' ? 'phrase' : 'tag', defaultSubject: v.defaultSubject !== false, pos: pos, neg: neg };
  if (out.defaultSubject && Number.isInteger(v.defaultIndex) && v.defaultIndex > 0) out.defaultIndex = Math.min(v.defaultIndex, pos.length);
  return out;
}

// 存檔：舊格式 {分類:[詞]} 加上保留鍵 "__combos"、"__overrides"、"__defaultSubject"、"__order"；也接受 {version:2|3,custom,combos,overrides,defaultSubject,order}。
function cleanExtras(src) {
  return { overrides: cleanOverrides(src.overrides), defaultSubject: cleanDefaultSubject(src.defaultSubject), order: cleanOrder(src.order) };
}
function hasExtras(x) { return !!(x && (countOverrides(x.overrides) || x.defaultSubject || Object.keys(x.order || {}).length)); }
function splitStore(raw) {
  var custom = {}, combos = [], bad = { n: 0 };
  var empty = { custom: custom, combos: combos, overrides: {}, defaultSubject: null, order: {}, history: [] };
  if (!isObj(raw)) return empty;
  var src = raw, list = raw.__combos, ex = { overrides: raw.__overrides, defaultSubject: raw.__defaultSubject, order: raw.__order };
  if ((raw.version === 2 || raw.version === 3) && isObj(raw.custom)) { src = raw.custom; list = raw.combos; ex = raw; }
  Object.keys(src).forEach(function (k) { if (RESERVED.indexOf(k) < 0) custom[k] = src[k]; });
  (Array.isArray(list) ? list : []).forEach(function (c) { var x = cleanCombo(c, bad); if (x) combos.push(x); });
  var e = cleanExtras(ex);
  var hist = Array.isArray(raw.__history) ? raw.__history : [];
  return { custom: custom, combos: combos, overrides: e.overrides, defaultSubject: e.defaultSubject, order: e.order, history: hist };
}
function joinStore(custom, combos, extra) {
  var out = {};
  Object.keys(custom || {}).forEach(function (k) { if (RESERVED.indexOf(k) < 0) out[k] = custom[k]; });
  if (combos && combos.length) out.__combos = combos;
  if (extra) {
    if (countOverrides(extra.overrides)) out.__overrides = extra.overrides;
    if (extra.defaultSubject) out.__defaultSubject = extra.defaultSubject;
    if (extra.order && Object.keys(extra.order).length) out.__order = extra.order;
    if (Array.isArray(extra.history) && extra.history.length) out.__history = extra.history; // 歷史紀錄（不放進匯出檔）
  }
  return out;
}

// 匯出：沒有覆寫／預設主詞／排序時仍是 version 2（舊版也讀得懂）；有的話為 version 3。
function buildExport(custom, combos, extra) {
  var c = {};
  Object.keys(custom || {}).forEach(function (k) { if (RESERVED.indexOf(k) < 0 && Array.isArray(custom[k]) && custom[k].length) c[k] = custom[k]; });
  var out = { app: 'prompt-composer', version: 2, custom: c, combos: combos || [] };
  if (hasExtras(extra)) {
    out.version = 3;
    if (countOverrides(extra.overrides)) out.overrides = extra.overrides;
    if (extra.defaultSubject) out.defaultSubject = extra.defaultSubject;
    if (extra.order && Object.keys(extra.order).length) out.order = extra.order;
  }
  return out;
}

// 解析匯入文字。成功：{ok:true, custom, combos, overrides, defaultSubject, order, bad}；失敗：{ok:false, error}（zh-TW）。
function parseImport(text) {
  if (typeof text !== 'string') return { ok: false, error: '讀不到檔案內容' };
  var t = text.replace(/^﻿/, '').trim();
  if (!t) return { ok: false, error: '檔案是空的，沒有可匯入的內容' };
  var obj;
  try { obj = JSON.parse(t); } catch (e) { return { ok: false, error: '不是有效的 JSON 檔案，請確認選到的是從本程式匯出的檔案' }; }
  if (!isObj(obj)) return { ok: false, error: '格式不符：最外層必須是物件' };
  var srcCustom, srcCombos, exSrc;
  if (obj.app !== undefined || obj.version !== undefined || obj.custom !== undefined || obj.combos !== undefined) {
    if (obj.app !== undefined && obj.app !== 'prompt-composer') return { ok: false, error: '這不是提示詞組合器的匯出檔' };
    if (typeof obj.version !== 'number') return { ok: false, error: '格式不符：缺少版本資訊' };
    if (obj.version > 3) return { ok: false, error: '檔案版本較新（' + obj.version + '），請先更新本程式' };
    if (obj.custom !== undefined && !isObj(obj.custom)) return { ok: false, error: '格式不符：custom 必須是物件' };
    if (obj.combos !== undefined && !Array.isArray(obj.combos)) return { ok: false, error: '格式不符：combos 必須是陣列' };
    srcCustom = obj.custom || {}; srcCombos = obj.combos || [];
    exSrc = obj;
  } else {
    srcCustom = {};
    var keys = Object.keys(obj).filter(function (k) { return RESERVED.indexOf(k) < 0; });
    for (var i = 0; i < keys.length; i++) {
      if (!Array.isArray(obj[keys[i]])) return { ok: false, error: '無法辨識的檔案格式（不是本程式匯出的檔案，也不是舊版 custom-tags.json）' };
      srcCustom[keys[i]] = obj[keys[i]];
    }
    srcCombos = Array.isArray(obj.__combos) ? obj.__combos : [];
    exSrc = { overrides: obj.__overrides, defaultSubject: obj.__defaultSubject, order: obj.__order };
  }
  var bad = { n: 0 }, custom = Object.create(null), combos = [], good = 0;
  Object.keys(srcCustom).forEach(function (k) {
    if (RESERVED.indexOf(k) >= 0) return;
    if (!Array.isArray(srcCustom[k])) { bad.n++; return; }
    custom[k] = [];
    srcCustom[k].forEach(function (x) { var it = cleanItem(x); if (it) { custom[k].push(it); good++; } else bad.n++; });
  });
  srcCombos.forEach(function (c) { var x = cleanCombo(c, bad); if (x) { combos.push(x); good++; } else bad.n++; });
  var ex = cleanExtras(exSrc);
  good += countOverrides(ex.overrides) + (ex.defaultSubject ? 1 : 0) + Object.keys(ex.order).length;
  if (!good) return { ok: false, error: bad.n ? '檔案內容無法辨識，沒有任何有效的詞或組合' : '檔案中沒有可匯入的詞或組合' };
  return { ok: true, custom: custom, combos: combos, overrides: ex.overrides, defaultSubject: ex.defaultSubject, order: ex.order, bad: bad.n };
}

// 合併：只新增，不刪、不改現有資料；data 是原始詞庫（未套用覆寫）。
// 詞：同分類且 中文+標籤+短句 相同（含與有效內建詞相同）→ 略過；分類不存在於詞庫 → 略過。
// 內建覆寫：分類與原始中文都要存在、現有沒有同一項的覆寫、新寫法不與其他項目重複，才新增。預設主詞：現有沒有才採用。排序：現有該分類沒有才採用。
// 組合：內容與任一現有組合完全相同 → 略過；同名但內容不同 → 另存為「名稱 (2)」「(3)」…
function mergeImport(existing, incoming, data) {
  var custom = JSON.parse(JSON.stringify(existing.custom || {}));
  var combos = JSON.parse(JSON.stringify(existing.combos || []));
  var ov = JSON.parse(JSON.stringify(existing.overrides || {}));
  var order = JSON.parse(JSON.stringify(existing.order || {}));
  var dflt = existing.defaultSubject ? JSON.parse(JSON.stringify(existing.defaultSubject)) : null;
  var addedTags = 0, addedCombos = 0, addedOverrides = 0, skipped = incoming.bad || 0;
  var ids = {};
  data.categories.forEach(function (c) { ids[c.id] = c; });
  Object.keys(incoming.overrides || {}).forEach(function (cid) {
    incoming.overrides[cid].forEach(function (rec) {
      var cat = ids[cid], raw = cat && (cat.items || []).find(function (i) { return i.zh === rec.orig.zh; });
      if (!raw || (ov[cid] || []).some(function (r) { return r.orig.zh === rec.orig.zh; })) { skipped++; return; }
      var item = cleanItem(rec);
      if (!item || sameItem(item, raw) || isDuplicate(othersCat(cat, ov, raw), custom, item, -1)) { skipped++; return; }
      (ov[cid] = ov[cid] || []).push(Object.assign({ orig: { zh: rec.orig.zh } }, item)); addedOverrides++;
    });
  });
  if (incoming.defaultSubject) { if (!dflt) { dflt = incoming.defaultSubject; addedOverrides++; } else skipped++; }
  Object.keys(incoming.order || {}).forEach(function (cid) { if (ids[cid] && !order[cid]) order[cid] = incoming.order[cid].slice(); });
  Object.keys(incoming.custom).forEach(function (cid) {
    var items = incoming.custom[cid];
    if (!ids[cid]) { skipped += items.length; return; }
    items.forEach(function (it) {
      var cat = effectiveCat(ids[cid], ov);
      if (isDuplicate(cat, custom, it, -1)) { skipped++; return; }
      (custom[cid] = custom[cid] || []).push(it); addedTags++;
    });
  });
  var sig = function (c) { return JSON.stringify([c.mode, c.defaultSubject !== false, c.defaultIndex || 0, c.pos, c.neg]); };
  incoming.combos.forEach(function (c) {
    var s = sig(c);
    if (combos.some(function (x) { return sig(x) === s; })) { skipped++; return; }
    var name = c.name, n = 2;
    while (combos.some(function (x) { return x.name === name; })) name = c.name + ' (' + (n++) + ')';
    combos.push(Object.assign({}, c, { name: name })); addedCombos++;
  });
  return { custom: custom, combos: combos, overrides: ov, defaultSubject: dflt, order: order, addedTags: addedTags, addedCombos: addedCombos, addedOverrides: addedOverrides, skipped: skipped };
}
function importSummary(r) {
  return '匯入完成：新增 ' + r.addedTags + ' 個詞、' + r.addedCombos + ' 組合' + (r.addedOverrides ? '、' + r.addedOverrides + ' 項內建修改' : '') + '，略過 ' + r.skipped + '。';
}

// 依檔頭判斷編碼（UTF-8 / 含 BOM / UTF-16）。
function decodeBytes(u8) {
  var enc = 'utf-8';
  if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) enc = 'utf-16le';
  else if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) enc = 'utf-16be';
  return new TextDecoder(enc).decode(u8);
}

var api = {
  clampWeight: clampWeight, weightOf: weightOf, fmtWeight: fmtWeight, stepWeight: stepWeight, setWeight: setWeight, bumpWeight: bumpWeight,
  tokenize: tokenize, normText: norm, parsePrompt: parsePrompt, parseReverse: parseReverse, entryFor: entryFor, findLive: findLive, canSaveCombo: canSaveCombo,
  undoSnapshot: undoSnapshot, pushUndo: pushUndo, popUndo: popUndo, isUndoKey: isUndoKey, UNDO_MAX: UNDO_MAX, shouldParse: shouldParse, applyWeights: applyWeights, moveItem: moveItem, slotToIndex: slotToIndex, displayTokens: displayTokens, reorderPos: reorderPos, sanitizeLayout: sanitizeLayout, hasCharacter: hasCharacter, effectiveDefault: effectiveDefault, composePositive: composePositive, composeNegative: composeNegative, composeZh: composeZh,
  makeCombo: makeCombo, upsertCombo: upsertCombo, removeCombo: removeCombo, applyCombo: applyCombo,
  searchGroups: searchGroups, isDuplicate: isDuplicate, checkFields: checkFields, editCustom: editCustom, replaceEntry: replaceEntry,
  splitStore: splitStore, joinStore: joinStore, buildExport: buildExport, parseImport: parseImport, mergeImport: mergeImport,
  importSummary: importSummary, decodeBytes: decodeBytes,
  origOf: origOf, isEdited: isEdited, cleanOverrides: cleanOverrides, applyOverrides: applyOverrides, effectiveCat: effectiveCat, effectiveData: effectiveData,
  cleanDefaultSubject: cleanDefaultSubject, setOverride: setOverride, removeOverride: removeOverride, editBuiltin: editBuiltin, restoreBuiltin: restoreBuiltin,
  checkDefaultSubject: checkDefaultSubject, orderId: orderId, orderedRecs: orderedRecs, moveOrder: moveOrder, setOrder: setOrder, clearOrder: clearOrder,
  renameOrderId: renameOrderId, dropOrderId: dropOrderId, cleanOrder: cleanOrder, countOverrides: countOverrides
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.Features = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
