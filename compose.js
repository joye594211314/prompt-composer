// 組合邏輯（瀏覽器 classic script 與 Node CommonJS 共用）
(function (root) {
// 已選項目格式：{ key, categoryId, keepRaw, zh, tag, phrase }

function itemKey(categoryId, item) {
  return JSON.stringify([categoryId, item.zh, item.tag, item.phrase]);
}

// 點選切換：已存在則移除，否則加到最後。回傳新陣列。
function toggle(selected, entry) {
  if (selected.some((s) => s.key === entry.key)) {
    return selected.filter((s) => s.key !== entry.key);
  }
  return [...selected, entry];
}

function needsDefault(selected, settings) {
  return !!(settings && settings.defaultSubject) &&
    !selected.some((s) => s.categoryId === 'character');
}

// 單一項目在該模式下的英文（LoRA 等 keepRaw 兩種模式都用 tag）。
function partOf(s, mode) {
  return s.keepRaw || mode !== 'phrase' ? s.tag : s.phrase;
}

// 標籤模式用「, 」連接；語句模式用句號：每段去掉結尾的 .、再各加一個 .，例如 a woman. with long hair. she is sitting.
function joinParts(parts, mode) {
  if (mode !== 'phrase') return parts.join(', ');
  return parts.map((p) => String(p).trim().replace(/[\s.]+$/, '')).filter(Boolean).map((p) => p + '.').join(' ');
}

function composeEnglish(selected, mode, settings) {
  const parts = [];
  if (needsDefault(selected, settings)) {
    const d = settings.defaultSubject;
    parts.push(mode === 'phrase' ? d.phrase : d.tag);
  }
  for (const s of selected) parts.push(partOf(s, mode));
  return joinParts(parts, mode);
}

function composeChinese(selected, settings) {
  const parts = [];
  if (needsDefault(selected, settings)) parts.push(settings.defaultSubject.zh);
  for (const s of selected) parts.push(s.zh);
  return parts.join('、');
}

var api = { partOf: partOf, joinParts: joinParts, itemKey: itemKey, toggle: toggle, composeEnglish: composeEnglish, composeChinese: composeChinese };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.Composer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
