// 網頁版額外功能的純函式（瀏覽器 classic script 與 Node CommonJS 共用）：
// 翻譯、CLIP token 估算、隨機組合、歷史紀錄、ComfyUI 工作流注入、同步狀態。
(function (root) {
'use strict';
var isObj = function (v) { return v !== null && typeof v === 'object' && !Array.isArray(v); };
var str = function (v) { return typeof v === 'string' ? v.trim() : ''; };

// ───────── 1. 翻譯（Google 免金鑰端點）─────────
var GTX = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=zh-TW&tl=en&dt=t&q=';
var DICT = 'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=zh-TW&tl=en&q=';
function gtxUrl(q) { return GTX + encodeURIComponent(q); }
function dictUrl(q) { return DICT + encodeURIComponent(q); }
function googleLink(q) { return 'https://translate.google.com/?sl=zh-TW&tl=en&text=' + encodeURIComponent(q || '') + '&op=translate'; }
// gtx：[[["譯文","原文",...],...],...]；dict-chrome-ex：["譯文"] 或 [["譯文","zh-TW"]]；代理：{text}
function parseTranslation(j) {
  if (isObj(j)) return typeof j.text === 'string' && j.text.trim() ? j.text.trim() : null;
  if (!Array.isArray(j) || !j.length) return null;
  if (Array.isArray(j[0]) && Array.isArray(j[0][0])) { // gtx
    var out = j[0].map(function (seg) { return Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''; }).join('');
    return out.trim() || null;
  }
  if (typeof j[0] === 'string') return j[0].trim() || null; // dict
  if (Array.isArray(j[0]) && typeof j[0][0] === 'string') return j[0][0].trim() || null;
  return null;
}
// 標籤欄：小寫、去掉結尾句點與多餘空白（詞庫的標籤用空格，不用底線）
function toTag(en) {
  return String(en || '').trim().replace(/[\s.。!?！？]+$/, '').replace(/\s+/g, ' ').toLowerCase();
}
function toPhrase(en) { return String(en || '').trim().replace(/[\s.。]+$/, '').replace(/\s+/g, ' '); }
// 依序嘗試：直接呼叫 gtx → 直接呼叫 dict → 同源代理 /translate。全部失敗回 {ok:false,error,link}。
// opts: { fetch, proxy: 'translate'（相對網址，null＝不用代理）, timeoutMs }
function translate(q, opts) {
  opts = opts || {};
  var text = str(q);
  var link = googleLink(text);
  if (!text) return Promise.resolve({ ok: false, error: '請先輸入中文', link: link });
  if (text.length > 2000) return Promise.resolve({ ok: false, error: '文字太長（最多 2000 字）', link: link });
  var f = opts.fetch || (typeof fetch === 'function' ? fetch.bind(root) : null);
  if (!f) return Promise.resolve({ ok: false, error: '這個環境無法連線翻譯', link: link });
  var ms = opts.timeoutMs || 8000;
  var urls = [gtxUrl(text), dictUrl(text)];
  if (opts.proxy) urls.push(opts.proxy + (opts.proxy.indexOf('?') >= 0 ? '&' : '?') + 'q=' + encodeURIComponent(text));
  var lastErr = '';
  var tryAt = function (i) {
    if (i >= urls.length) {
      return { ok: false, error: lastErr || '翻譯失敗', link: link };
    }
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, ms) : null;
    return Promise.resolve()
      .then(function () { return f(urls[i], ctl ? { signal: ctl.signal } : {}); })
      .then(function (res) {
        if (!res || !res.ok) { lastErr = res && res.status === 429 ? '翻譯服務暫時限制使用（429），請稍後再試' : '翻譯服務回應錯誤' + (res && res.status ? '（' + res.status + '）' : ''); return null; }
        return res.json().then(parseTranslation, function () { lastErr = '翻譯結果格式無法辨識'; return null; });
      }, function (e) {
        lastErr = (e && e.name === 'AbortError') ? '翻譯逾時，請檢查網路' : '連不到翻譯服務（可能離線）';
        return null;
      })
      .then(function (t) {
        if (timer) clearTimeout(timer);
        if (t) return { ok: true, text: t, tag: toTag(t), phrase: toPhrase(t), via: i };
        if (!lastErr) lastErr = '翻譯結果格式無法辨識';
        return tryAt(i + 1);
      });
  };
  return tryAt(0);
}

// ───────── 2. CLIP token 估算 ─────────
// 近似 SD 的 CLIP BPE：先去掉 <lora:...>、權重語法 (x:1.2) 的括號與數字；
// 英文單字：≤7 字母算 1，之後每 4 字母加 1；數字每位 1；標點各 1；中日文每字 1（CLIP 對 CJK 通常拆得更碎，只是估計）。
function stripSyntax(text) {
  return String(text || '')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/:\s*[+-]?(?:\d+\.?\d*|\.\d+)\s*\)/g, ')')
    .replace(/[()\[\]{}]/g, ' ')
    .replace(/\\/g, '');
}
function clipTokens(text) {
  var s = stripSyntax(text).toLowerCase();
  var re = /[a-z]+|[0-9]|[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]|[^\sa-z0-9]/g, m, n = 0;
  while ((m = re.exec(s))) {
    var w = m[0];
    if (/^[a-z]+$/.test(w)) n += w.length <= 7 ? 1 : 1 + Math.ceil((w.length - 7) / 4);
    else n += 1;
  }
  return n;
}
// 75 一段（A1111/Forge 會自動分段；ComfyUI 也會分段串接）。
function tokenInfo(text) {
  var n = clipTokens(text);
  var chunks = Math.max(1, Math.ceil(n / 75));
  var level = n > 225 ? 3 : n > 150 ? 2 : n > 75 ? 1 : 0;
  var msg = '約 ' + n + ' tokens';
  if (level === 1) msg += '，超過 75：會分成 ' + chunks + ' 段，後段效果較弱';
  else if (level >= 2) msg += '，已到第 ' + chunks + ' 段（每 75 一段），建議精簡';
  return { count: n, chunks: chunks, level: level, warn: n > 75, msg: msg, marks: [75, 150, 225] };
}

// ───────── 3. 隨機組合 ─────────
var RANDOM_DEFAULT = ['hair', 'body', 'clothing', 'pose', 'insertion', 'face', 'scene', 'camera', 'lighting'];
function cleanRandomCfg(v, catIds) {
  var ids = Array.isArray(catIds) ? catIds : null;
  var ok = function (id) { return typeof id === 'string' && (!ids || ids.indexOf(id) >= 0); };
  var en = isObj(v) && Array.isArray(v.enabled) ? v.enabled.filter(ok) : RANDOM_DEFAULT.filter(ok);
  var lk = isObj(v) && Array.isArray(v.locked) ? v.locked.filter(ok) : [];
  return { enabled: en, locked: lk };
}
// 每個啟用、未鎖定的分類：移除正面中該分類已選的詞，換成一個隨機詞（放在原本第一個的位置；沒有就加到最後）。
// 鎖定的分類保留目前的選擇不動。cats：[{cat, items:[{i, custom}] }]；makeEntry(cat, item) 產生已選項目。
function randomize(pos, cats, cfg, makeEntry, rng) {
  var rand = rng || Math.random;
  var out = pos.slice(), picked = [];
  cats.forEach(function (g) {
    var id = g.cat.id;
    if (cfg.enabled.indexOf(id) < 0 || cfg.locked.indexOf(id) >= 0) return;
    if (!g.items.length) return;
    var at = out.findIndex(function (s) { return s.categoryId === id; });
    out = out.filter(function (s) { return s.categoryId !== id; });
    var it = g.items[Math.min(g.items.length - 1, Math.floor(rand() * g.items.length))];
    var e = makeEntry(g.cat, it);
    if (out.some(function (s) { return s.key === e.key; })) return;
    if (at < 0 || at > out.length) out.push(e); else out.splice(at, 0, e);
    picked.push({ categoryId: id, zh: e.zh });
  });
  return { pos: out, picked: picked };
}

// ───────── 4. 歷史紀錄（最近 50 筆複製）─────────
var HISTORY_MAX = 50;
function cleanHistory(v) {
  if (!Array.isArray(v)) return [];
  return v.filter(function (h) {
    return isObj(h) && typeof h.en === 'string' && isObj(h.combo) && Array.isArray(h.combo.pos) && Array.isArray(h.combo.neg);
  }).slice(0, HISTORY_MAX).map(function (h) {
    var o = { t: Number(h.t) || 0, en: h.en, zh: typeof h.zh === 'string' ? h.zh : '', neg: typeof h.neg === 'string' ? h.neg : '', combo: h.combo };
    if (h.kind) o.kind = String(h.kind);
    return o;
  });
}
// 新的放最前面；英文與反向都相同的舊紀錄移除（避免重複）；最多 50 筆。
function pushHistory(list, entry, max) {
  var m = max || HISTORY_MAX;
  var rest = (list || []).filter(function (h) { return !(h.en === entry.en && h.neg === entry.neg); });
  return [entry].concat(rest).slice(0, m);
}
function fmtTime(t) {
  var d = new Date(t);
  if (isNaN(d.getTime())) return '';
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// ───────── 5. ComfyUI ─────────
function normalizeComfyUrl(u) {
  var s = str(u) || 'http://127.0.0.1:8188';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}
// 解析工作流（必須是「API 格式」：{ "3": {class_type, inputs}, ... }）。
function parseWorkflow(text) {
  var j;
  if (isObj(text)) j = text;
  else {
    var t = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!t) return { ok: false, error: '請貼上或選擇工作流 JSON' };
    try { j = JSON.parse(t); } catch (e) { return { ok: false, error: '不是有效的 JSON' }; }
  }
  if (isObj(j) && isObj(j.prompt) && !j.class_type) j = j.prompt; // 也接受 {prompt:{...}}
  if (!isObj(j)) return { ok: false, error: '格式不符：最外層必須是物件' };
  if (Array.isArray(j.nodes) && Array.isArray(j.links)) return { ok: false, error: '這是 ComfyUI 一般存檔格式。請在 ComfyUI 用「Export (API)／匯出（API）」另存 API 格式後再貼上' };
  var ids = Object.keys(j).filter(function (k) { return isObj(j[k]) && typeof j[k].class_type === 'string'; });
  if (!ids.length) return { ok: false, error: '找不到任何節點（需要 API 格式，每個節點有 class_type）' };
  return { ok: true, workflow: j };
}
function textNodes(wf) {
  return Object.keys(wf).filter(function (k) {
    var n = wf[k];
    return isObj(n) && typeof n.class_type === 'string' && isObj(n.inputs) && Object.keys(n.inputs).some(function (x) { return typeof n.inputs[x] === 'string'; });
  }).map(function (k) {
    var n = wf[k], ins = Object.keys(n.inputs).filter(function (x) { return typeof n.inputs[x] === 'string'; });
    var title = n._meta && typeof n._meta.title === 'string' ? n._meta.title : '';
    return { id: k, classType: n.class_type, title: title, inputs: ins, clip: /CLIPTextEncode/i.test(n.class_type) };
  });
}
// 預設：取 KSampler 類節點的 positive / negative 所接的 CLIPTextEncode；否則取第一個 / 第二個 CLIPTextEncode。
function detectPromptNodes(wf) {
  var nodes = textNodes(wf), clip = nodes.filter(function (n) { return n.clip; });
  var pos = null, neg = null;
  Object.keys(wf).forEach(function (k) {
    var n = wf[k];
    if (!isObj(n) || !isObj(n.inputs)) return;
    var p = n.inputs.positive, q = n.inputs.negative;
    if (!pos && Array.isArray(p) && clip.some(function (c) { return c.id === String(p[0]); })) pos = String(p[0]);
    if (!neg && Array.isArray(q) && clip.some(function (c) { return c.id === String(q[0]); })) neg = String(q[0]);
  });
  if (!pos && clip.length) pos = clip[0].id;
  if (!neg) { var other = clip.filter(function (c) { return c.id !== pos; }); if (other.length) neg = other[0].id; }
  var inputOf = function (id) {
    var n = nodes.find(function (x) { return x.id === id; });
    if (!n) return 'text';
    return n.inputs.indexOf('text') >= 0 ? 'text' : n.inputs[0];
  };
  return { nodes: nodes, pos: pos, posInput: pos ? inputOf(pos) : 'text', neg: neg, negInput: neg ? inputOf(neg) : 'text' };
}
// 產生 POST /prompt 的內容（不改動原工作流）。cfg: {posNode,posInput,negNode,negInput,randomSeed}
function buildComfyPayload(wf, cfg, pos, neg, clientId, rng) {
  var w = JSON.parse(JSON.stringify(wf));
  var setText = function (id, input, text) {
    if (!id) return false;
    var n = w[id];
    if (!isObj(n) || !isObj(n.inputs)) return false;
    var k = input || 'text';
    if (Array.isArray(n.inputs[k])) return false; // 這個輸入接著別的節點，不覆蓋
    n.inputs[k] = text;
    return true;
  };
  if (!setText(cfg.posNode, cfg.posInput, pos)) return { ok: false, error: '找不到要放正面提示詞的節點（' + (cfg.posNode || '未設定') + '）' };
  if (cfg.negNode && typeof neg === 'string') setText(cfg.negNode, cfg.negInput, neg);
  if (cfg.randomSeed) {
    var r = rng || Math.random;
    Object.keys(w).forEach(function (k) {
      var n = w[k];
      if (!isObj(n) || !isObj(n.inputs)) return;
      ['seed', 'noise_seed'].forEach(function (s) { if (typeof n.inputs[s] === 'number') n.inputs[s] = Math.floor(r() * 1e15); });
    });
  }
  var body = { prompt: w };
  if (clientId) body.client_id = clientId;
  return { ok: true, body: body };
}
function comfyError(status, j) {
  if (isObj(j) && isObj(j.error)) {
    var m = j.error.message || j.error.type || '';
    var ne = isObj(j.node_errors) ? Object.keys(j.node_errors) : [];
    return 'ComfyUI 拒絕：' + m + (ne.length ? '（節點 ' + ne.join('、') + '）' : '');
  }
  return 'ComfyUI 回應錯誤（' + status + '）';
}
function sendToComfy(url, body, f) {
  var fx = f || (typeof fetch === 'function' ? fetch.bind(root) : null);
  if (!fx) return Promise.resolve({ ok: false, error: '這個環境無法連線' });
  return Promise.resolve().then(function () {
    return fx(normalizeComfyUrl(url) + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }).then(function (res) {
    return res.json().catch(function () { return null; }).then(function (j) {
      if (res.ok && isObj(j) && j.prompt_id) return { ok: true, promptId: j.prompt_id, number: j.number };
      return { ok: false, error: comfyError(res.status, j) };
    });
  }, function () {
    return { ok: false, error: '連不到 ComfyUI。請確認已在這台電腦啟動 ComfyUI，且啟動參數有 --enable-cors-header；網址預設 http://127.0.0.1:8188' };
  });
}

// ───────── 6. 同步（伺服器 /api/data）─────────
var MAX_BYTES = 5 * 1024 * 1024;
// 伺服器與用戶端共用：資料檔必須是物件；一般鍵（分類）必須是陣列；保留鍵型別寬鬆檢查。
function validateStore(obj) {
  if (!isObj(obj)) return '最外層必須是物件';
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i], v = obj[k];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return '不允許的鍵：' + k;
    if (k.length > 200) return '鍵名太長';
    if (k === '__combos' || k === '__history') { if (!Array.isArray(v)) return k + ' 必須是陣列'; continue; }
    if (k === '__overrides' || k === '__order') { if (!isObj(v)) return k + ' 必須是物件'; continue; }
    if (k === '__defaultSubject') { if (v !== null && !isObj(v)) return k + ' 必須是物件'; continue; }
    if (k.slice(0, 2) === '__') continue; // 未來的保留鍵：原樣保存
    if (!Array.isArray(v)) return '分類 ' + k + ' 必須是陣列';
  }
  return null;
}
function syncLabel(state) {
  return ({ local: '本機模式', loading: '讀取中…', saving: '同步中…', synced: '已同步', offline: '離線：先存在這台裝置', error: '同步失敗：先存在這台裝置' })[state] || '';
}

var api = {
  gtxUrl: gtxUrl, dictUrl: dictUrl, googleLink: googleLink, parseTranslation: parseTranslation, toTag: toTag, toPhrase: toPhrase, translate: translate,
  stripSyntax: stripSyntax, clipTokens: clipTokens, tokenInfo: tokenInfo,
  RANDOM_DEFAULT: RANDOM_DEFAULT, cleanRandomCfg: cleanRandomCfg, randomize: randomize,
  HISTORY_MAX: HISTORY_MAX, cleanHistory: cleanHistory, pushHistory: pushHistory, fmtTime: fmtTime,
  normalizeComfyUrl: normalizeComfyUrl, parseWorkflow: parseWorkflow, textNodes: textNodes, detectPromptNodes: detectPromptNodes,
  buildComfyPayload: buildComfyPayload, comfyError: comfyError, sendToComfy: sendToComfy,
  MAX_BYTES: MAX_BYTES, validateStore: validateStore, syncLabel: syncLabel
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.WebFx = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
