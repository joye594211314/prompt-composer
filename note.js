// 自訂詞備註的純函式（不依賴瀏覽器）。備註只用於滑鼠提示，不參與 compose。
(function (root) {
'use strict';

// 新增自訂詞的存檔內容：備註可省略，空白備註不寫入。
// hasMan（只存 false）、characterLora（只存 true）、trigger（只在 characterLora 時存）同樣沒有就不寫入。
function makeCustomItem({ zh, tag, phrase, note, hasMan, characterLora, trigger }) {
  const item = { zh, tag, phrase };
  const n = typeof note === 'string' ? note.trim() : '';
  if (n) item.note = n;
  if (hasMan === false) item.hasMan = false;
  if (characterLora === true) {
    item.characterLora = true;
    const t = typeof trigger === 'string' ? trigger.trim() : '';
    if (t) item.trigger = t;
  }
  return item;
}

// 滑鼠停在詞上顯示的文字：有備註時先備註、再 標籤 | 短句；否則只有 標籤 | 短句。
function hoverText(item) {
  const base = `${item.tag} | ${item.phrase}`;
  const n = typeof item.note === 'string' ? item.note.trim() : '';
  return n ? `${n}\n${base}` : base;
}

var api = { makeCustomItem: makeCustomItem, hoverText: hoverText };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.NoteHelpers = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
