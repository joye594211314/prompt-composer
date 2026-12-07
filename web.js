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
// 解析工作流：API 格式 { "3": {class_type, inputs}, ... }；一般存檔（nodes + links）回 ui:true，交給 convertUiWorkflow。
function isUiWorkflow(j) {
  return isObj(j) && Array.isArray(j.nodes);
}
function parseWorkflow(text) {
  var j;
  if (isObj(text)) j = text;
  else {
    var t = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!t) return { ok: false, error: '請貼上或選擇工作流 JSON' };
    try { j = JSON.parse(t); } catch (e) { return { ok: false, error: '不是有效的 JSON' }; }
  }
  if (isUiWorkflow(j)) {
    return { ok: false, ui: true, uiWorkflow: j, error: '這是 ComfyUI 一般存檔格式。請按「從 ComfyUI 抓最近一次執行的工作流」，或讓本程式轉換（需連到 ComfyUI）。' };
  }
  if (isObj(j) && isObj(j.prompt) && !j.class_type && !Array.isArray(j.prompt)) j = j.prompt; // 也接受 {prompt:{...}}
  if (!isObj(j)) return { ok: false, error: '格式不符：最外層必須是物件' };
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
  var adopt = function (id) {
    id = String(id);
    if (nodes.some(function (n) { return n.id === id; })) return id;
    var t = wf[id];
    if (!isObj(t)) return id;
    var ins = isObj(t.inputs) ? Object.keys(t.inputs).filter(function (x) { return typeof t.inputs[x] === 'string'; }) : [];
    if (!ins.length) ins = ['text'];
    var title = t._meta && typeof t._meta.title === 'string' ? t._meta.title : '';
    nodes.push({ id: id, classType: t.class_type || '', title: title, inputs: ins, clip: /CLIPTextEncode/i.test(t.class_type || '') });
    return id;
  };
  Object.keys(wf).forEach(function (k) {
    var n = wf[k];
    if (!isObj(n) || !isObj(n.inputs)) return;
    var p = n.inputs.positive, q = n.inputs.negative;
    if (!pos && Array.isArray(p) && p[0] != null) pos = adopt(p[0]);
    if (!neg && Array.isArray(q) && q[0] != null) neg = adopt(q[0]);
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

// 從 /history 找出最新一筆，並取出 API 格式的 prompt 圖（history 裡 prompt[2]）。
function historyScore(entry) {
  var t = 0, num = 0;
  if (isObj(entry) && isObj(entry.status)) {
    if (typeof entry.status.timestamp === 'number') t = entry.status.timestamp;
    var msgs = entry.status.messages;
    if (Array.isArray(msgs)) {
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        if (Array.isArray(m) && isObj(m[1]) && typeof m[1].timestamp === 'number' && m[1].timestamp > t) t = m[1].timestamp;
      }
    }
  }
  if (isObj(entry) && Array.isArray(entry.prompt) && typeof entry.prompt[0] === 'number') num = entry.prompt[0];
  return t || num;
}
function graphFromHistoryEntry(entry) {
  if (!isObj(entry)) return null;
  if (Array.isArray(entry.prompt) && isObj(entry.prompt[2])) return entry.prompt[2];
  if (isObj(entry.prompt) && !Array.isArray(entry.prompt)) return entry.prompt; // 少數實作直接放圖
  return null;
}
function latestHistoryGraph(hist) {
  if (!isObj(hist) || Array.isArray(hist)) return null;
  var ids = Object.keys(hist), best = null, bestScore = -Infinity, found = false;
  for (var i = 0; i < ids.length; i++) {
    var e = hist[ids[i]];
    var g = graphFromHistoryEntry(e);
    if (!g) continue;
    found = true;
    var sc = historyScore(e);
    if (sc >= bestScore) { bestScore = sc; best = g; }
  }
  return found ? best : null;
}
function comfyCorsError(f) {
  if (f && f.exe) return '連不到 ComfyUI。請確認 ComfyUI 已啟動，網址與連接埠正確（預設 http://127.0.0.1:8188）。桌面版由程式代為連線，不需要任何 CORS 參數。';
  return '連不到 ComfyUI。可能是 ComfyUI 沒有啟動、啟動參數缺少 --enable-cors-header（改完要重新啟動），或瀏覽器擋住了區域網路存取。按「測試連線」會告訴你是哪一種。';
}
function comfyEmptyHistoryError() {
  return 'ComfyUI 還沒有執行紀錄。請先在 ComfyUI 把這個工作流跑一次（按「執行」／Queue），完成後再回來按「從 ComfyUI 抓最近一次執行的工作流」。';
}
function comfyGetJson(url, f) {
  var fx = f || (typeof fetch === 'function' ? fetch.bind(root) : null);
  if (!fx) return Promise.resolve({ error: 'cors' });
  return Promise.resolve().then(function () {
    return fx(url, { cache: 'no-store' });
  }).then(function (res) {
    return res.json().then(function (j) { return { ok: res.ok, status: res.status, data: j }; }, function () { return { ok: false, status: res.status }; });
  }, function () { return { error: 'cors' }; });
}
// GET {url}/history?max_items=1，失敗或沒有資料再改抓 /history，取最新一筆的 API 工作流。
function fetchLatestWorkflow(url, f) {
  var base = normalizeComfyUrl(url);
  var take = function (hist) { return latestHistoryGraph(hist); };
  return comfyGetJson(base + '/history?max_items=1', f).then(function (r) {
    if (r.error) return { ok: false, error: comfyCorsError(f), code: 'cors' };
    var g = r.ok ? take(r.data) : null;
    if (g) return { ok: true, workflow: g, via: 'max_items' };
    return comfyGetJson(base + '/history', f).then(function (r2) {
      if (r2.error) return { ok: false, error: comfyCorsError(f), code: 'cors' };
      if (!r2.ok) return { ok: false, error: r2.status === 0 ? comfyCorsError(f) : 'ComfyUI 回應錯誤（' + r2.status + '）', code: 'http' };
      var g2 = take(r2.data);
      if (!g2) return { ok: false, error: comfyEmptyHistoryError(), code: 'empty' };
      return { ok: true, workflow: g2, via: 'history' };
    });
  });
}

// ───────── 一般存檔（nodes + links）→ API 格式 ─────────
var UI_SKIP = { Note: 1, MarkdownNote: 1 };
var UI_VIRTUAL = { Note: 1, MarkdownNote: 1, Reroute: 1, PrimitiveNode: 1 };
var UI_CONTROL = { fixed: 1, increment: 1, decrement: 1, randomize: 1 };
var MODE_MUTE = 2, MODE_BYPASS = 4;
function isWidgetSpec(spec) {
  if (spec == null) return false;
  var typ = Array.isArray(spec) ? spec[0] : spec;
  if (typ === 'INT' || typ === 'FLOAT' || typ === 'STRING' || typ === 'BOOLEAN' || typ === 'COMBO') return true;
  if (Array.isArray(typ)) return true; // 下拉選單
  return false;
}
function specOpts(spec) {
  if (!Array.isArray(spec)) return {};
  for (var i = 1; i < spec.length; i++) if (isObj(spec[i])) return spec[i];
  return {};
}
function hasControlAfter(name, spec) {
  if (specOpts(spec).control_after_generate) return true;
  return name === 'seed' || name === 'noise_seed';
}
function infoInputList(info) {
  var list = [], inp = (info && info.input) || {}, order = (info && info.input_order) || {};
  ['required', 'optional'].forEach(function (sec) {
    var bag = inp[sec] || {};
    var names = Array.isArray(order[sec]) ? order[sec] : Object.keys(bag);
    names.forEach(function (name) {
      if (Object.prototype.hasOwnProperty.call(bag, name)) list.push({ name: name, spec: bag[name], section: sec });
    });
  });
  return list;
}
function parseLinkItem(item) {
  if (Array.isArray(item) && item.length >= 5) {
    return { id: item[0], from: item[1], fromSlot: item[2], to: item[3], toSlot: item[4], type: item[5] };
  }
  if (isObj(item) && item.origin_id != null && item.target_id != null) {
    return { id: item.id, from: item.origin_id, fromSlot: item.origin_slot, to: item.target_id, toSlot: item.target_slot, type: item.type };
  }
  return null;
}
function primitiveValue(node) {
  var v = node.widgets_values;
  if (Array.isArray(v)) {
    if (!v.length) return undefined;
    // Primitive 的 seed 也可能是 [數字, "randomize"]
    return v[0];
  }
  if (isObj(v)) {
    if (v.value != null) return v.value;
    var keys = Object.keys(v);
    return keys.length ? v[keys[0]] : undefined;
  }
  return v;
}
function convertUiWorkflow(ui, objectInfo) {
  if (!isUiWorkflow(ui)) return { ok: false, error: '不是 ComfyUI 一般存檔格式' };
  var infoMap = isObj(objectInfo) ? objectInfo : {};
  var nodes = {};
  (ui.nodes || []).forEach(function (n) { if (n && n.id != null) nodes[n.id] = n; });
  var linksById = {}, linksTo = {};
  function addLink(L) {
    if (!L) return;
    linksById[L.id] = L;
    var k = String(L.to) + ':' + String(L.toSlot);
    linksTo[k] = L;
    if (L.to != null) {
      if (!linksTo['to:' + L.to]) linksTo['to:' + L.to] = [];
      linksTo['to:' + L.to].push(L);
    }
  }
  (ui.links || []).forEach(function (item) { addLink(parseLinkItem(item)); });
  Object.keys(nodes).forEach(function (id) {
    var n = nodes[id], ins = n.inputs || [];
    for (var i = 0; i < ins.length; i++) {
      var inp = ins[i];
      if (!inp || inp.link == null) continue;
      var L = linksById[inp.link];
      if (!L) addLink({ id: inp.link, from: null, fromSlot: 0, to: n.id, toSlot: i, type: inp.type });
    }
  });
  function inputLink(node, slot, inputName) {
    var ins = node.inputs || [];
    var inp = (typeof slot === 'number' && ins[slot]) || null;
    if (!inp && inputName) {
      for (var i = 0; i < ins.length; i++) if (ins[i] && ins[i].name === inputName) { inp = ins[i]; slot = i; break; }
    }
    if (inp && inp.link != null && linksById[inp.link]) return linksById[inp.link];
    if (typeof slot === 'number') {
      var L = linksTo[String(node.id) + ':' + String(slot)];
      if (L) return L;
    }
    var all = linksTo['to:' + node.id] || [];
    if (inputName) {
      for (var j = 0; j < ins.length; j++) if (ins[j] && ins[j].name === inputName) {
        for (var k = 0; k < all.length; k++) if (all[k].toSlot === j) return all[k];
      }
    }
    return all[0] || null;
  }
  var uncertain = false, warnings = [];
  function resolveOrigin(fromId, fromSlot, depth, seen) {
    seen = seen || {};
    if (depth > 32) { uncertain = true; return null; }
    var key = String(fromId) + ':' + String(fromSlot);
    if (seen[key]) { uncertain = true; return null; }
    seen[key] = true;
    var node = nodes[fromId] != null ? nodes[fromId] : nodes[String(fromId)];
    if (!node) { uncertain = true; return null; }
    var typ = node.type || '';
    var mode = typeof node.mode === 'number' ? node.mode : 0;
    if (typ === 'Reroute' || mode === MODE_BYPASS) {
      var L = inputLink(node, 0);
      if (!L || L.from == null) { uncertain = true; return null; }
      return resolveOrigin(L.from, L.fromSlot, depth + 1, seen);
    }
    if (typ === 'PrimitiveNode') return { value: primitiveValue(node) };
    if (mode === MODE_MUTE || typ === 'Note' || typ === 'MarkdownNote') return null;
    return { id: String(node.id), slot: fromSlot };
  }
  var out = {};
  Object.keys(nodes).forEach(function (key) {
    var node = nodes[key];
    var typ = node.type || '';
    var mode = typeof node.mode === 'number' ? node.mode : 0;
    if (UI_SKIP[typ] || typ === 'Reroute' || typ === 'PrimitiveNode') return;
    if (mode === MODE_MUTE || mode === MODE_BYPASS) return;
    var info = infoMap[typ];
    if (!info) {
      uncertain = true;
      warnings.push(typ);
    }
    var inputs = {};
    var list = info ? infoInputList(info) : [];
    var widgetList = list.filter(function (x) { return isWidgetSpec(x.spec); });
    var linkedNames = {};
    (node.inputs || []).forEach(function (inp) {
      if (inp && inp.name && inp.link != null) linkedNames[inp.name] = true;
    });
    var vals = node.widgets_values;
    if (isObj(vals) && !Array.isArray(vals)) {
      Object.keys(vals).forEach(function (k) { inputs[k] = vals[k]; });
    } else if (Array.isArray(vals)) {
      var vi = 0;
      if (widgetList.length) {
        widgetList.forEach(function (w) {
          if (linkedNames[w.name]) return; // 已改成連線輸入，不會出現在 widgets_values
          if (vi >= vals.length) return;
          inputs[w.name] = vals[vi++];
          if (hasControlAfter(w.name, w.spec) && vi < vals.length && typeof vals[vi] === 'string' && UI_CONTROL[vals[vi]]) vi++;
        });
        if (vi < vals.length) uncertain = true;
      }
    }
    // 連線覆寫同名輸入（含接到 Primitive 的改成內聯值）
    var ins = node.inputs || [];
    for (var i = 0; i < ins.length; i++) {
      var inp = ins[i];
      var name = inp && inp.name;
      if (!name || (inp && inp.widget && inp.link == null)) continue;
      var L = inputLink(node, i, name);
      if (!L || L.from == null) continue;
      var origin = resolveOrigin(L.from, L.fromSlot, 0);
      if (!origin) continue;
      if (Object.prototype.hasOwnProperty.call(origin, 'value')) inputs[name] = origin.value;
      else inputs[name] = [origin.id, origin.slot];
    }
    // 沒有 object_info 時，仍把已連線的輸入放進去
    var apiNode = { class_type: typ, inputs: inputs };
    var title = typeof node.title === 'string' && node.title ? node.title : '';
    if (title) apiNode._meta = { title: title };
    out[String(node.id)] = apiNode;
  });
  if (!Object.keys(out).length) return { ok: false, error: '轉換後沒有可用的節點。請改用「從 ComfyUI 抓最近一次執行的工作流」。', uncertain: true };
  var result = { ok: true, workflow: out };
  if (uncertain) {
    result.uncertain = true;
    result.warning = '這個一般格式工作流有些節點轉換得不確定' + (warnings.length ? '（' + warnings.slice(0, 6).join('、') + '）' : '') + '。若送到 ComfyUI 失敗，請先在 ComfyUI 跑一次，再按「從 ComfyUI 抓最近一次執行的工作流」。';
  }
  return result;
}
function convertUiWorkflowFromServer(ui, url, f) {
  var base = normalizeComfyUrl(url);
  return comfyGetJson(base + '/object_info', f).then(function (r) {
    if (r.error) return { ok: false, error: comfyCorsError(f) + ' 轉換一般格式需要讀取 /object_info。也可以改用「從 ComfyUI 抓最近一次執行的工作流」（請先跑一次）。', code: 'cors' };
    if (!r.ok || !isObj(r.data)) return { ok: false, error: '無法向 ComfyUI 取得節點定義（/object_info）。請確認網址與 --enable-cors-header，或改用「從 ComfyUI 抓最近一次執行的工作流」。', code: 'http' };
    return convertUiWorkflow(ui, r.data);
  });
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
    return { ok: false, error: comfyCorsError(f), code: 'cors' };
  });
}

// ───────── 連線診斷：分辨「ComfyUI 沒開」「缺 CORS」「瀏覽器擋區域網路存取」─────────
function isLoopbackHost(h) {
  h = String(h || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || /\.localhost$/.test(h) || h === '::1' || /^127\./.test(h);
}
function isPrivateHost(h) {
  h = String(h || '').toLowerCase();
  return /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || /\.local$/.test(h);
}
function hostOf(base) { var m = /^https?:\/\/(\[[^\]]+\]|[^\/:?#]+)/i.exec(base); return m ? m[1] : ''; }
// Chrome 142+/Edge 143+：公開網站連到本機要有「區域網路存取」權限。權限名稱依版本不同。
function lnaPermNames(base) {
  var h = hostOf(base);
  if (isLoopbackHost(h)) return ['loopback-network', 'local-network-access'];
  if (isPrivateHost(h)) return ['local-network', 'local-network-access'];
  return [];
}
// 只有「公開的 https 網頁」連到本機／區網才受限；本機網頁（http://127.0.0.1、localhost、file://）不受影響，回傳 'n/a'。
function pageIsPublicHttps() {
  var loc = root.location;
  if (!loc || loc.protocol !== 'https:') return false;
  var h = String(loc.hostname || '');
  return !(isLoopbackHost(h) || isPrivateHost(h));
}
function browserLnaState(base) {
  var names = lnaPermNames(base);
  var nav = root.navigator;
  if (!pageIsPublicHttps()) return Promise.resolve('n/a');
  if (!names.length || !nav || !nav.permissions || !nav.permissions.query) return Promise.resolve(null);
  var i = 0;
  var next = function () {
    if (i >= names.length) return Promise.resolve(null);
    var n = names[i++];
    return nav.permissions.query({ name: n }).then(function (st) { return st && st.state; }, next);
  };
  return next();
}
var LNA_HOW = 'Chrome：按網址列最左邊的圖示 →「網站設定」→ 把「區域網路存取權」（新版叫「裝置上的應用程式」）改成「允許」；Edge：按網址列最左邊的圖示 →「此網站的權限」→ 把「區域網路存取」（或「裝置上的應用程式」）改成「允許」。改完請重新整理本頁，再按一次。也可以改用桌面版 exe（由程式代為連線，免設定）。';
// opts: { fetch, exe, perm(base) → Promise<'granted'|'prompt'|'denied'|null> }
// 回傳 { ok, kind, message, short, version? }；kind: ok / http / down / cors / lna-denied / lna-prompt / unknown
function diagnoseComfy(url, opts) {
  opts = opts || {};
  var base = normalizeComfyUrl(url);
  var f = opts.fetch || (typeof fetch === 'function' ? fetch.bind(root) : null);
  var exe = !!(opts.exe || (f && f.exe));
  var perm = opts.perm || browserLnaState;
  var stats = base + '/system_stats';
  if (!f) return Promise.resolve({ ok: false, kind: 'unknown', message: '這個環境無法連線。', short: '這個環境無法連線' });
  return comfyGetJson(stats, f).then(function (r) {
    if (!r.error) {
      if (r.ok) {
        var v = r.data && r.data.system && r.data.system.comfyui_version;
        return { ok: true, kind: 'ok', version: v || '', message: '連線成功：ComfyUI ' + (v || ''), short: '連線成功' };
      }
      return { ok: false, kind: 'http', message: 'ComfyUI 有回應但狀態是 ' + r.status + '。請確認網址是 ComfyUI 的位址（例如 ' + base + '）。', short: 'ComfyUI 回應 ' + r.status };
    }
    if (exe) {
      return { ok: false, kind: 'down', message: '連不到 ComfyUI：它可能沒有啟動，或網址／連接埠不對。請先啟動 ComfyUI，確認網址是 ' + base + '。桌面版由程式代為連線，不需要 --enable-cors-header。', short: '連不到 ComfyUI（沒啟動或網址不對）' };
    }
    // 網頁版：先看 ComfyUI 是不是活著（no-cors 的 GET 只要連得到就會成功，只是讀不到內容）。
    return Promise.resolve().then(function () { return f(stats, { mode: 'no-cors', cache: 'no-store' }); }).then(function () { return true; }, function () { return false; }).then(function (reachable) {
      if (reachable) {
        return { ok: false, kind: 'cors', message: 'ComfyUI 有在執行，但瀏覽器不讓這個網頁讀取它的回應：ComfyUI 沒有送出 CORS 許可。請確認啟動參數有加 --enable-cors-header（繪世啟動器：其他設定 → 自訂參數），存檔後把 ComfyUI「完全關閉再重新啟動」。不想設定的話，改用桌面版 exe 即可。', short: 'ComfyUI 有在執行，但缺 CORS 許可：請加 --enable-cors-header 並重啟，或改用桌面版' };
      }
      return Promise.resolve().then(function () { return perm(base); }).then(function (st) { return st || null; }, function () { return null; }).then(function (st) {
        if (st === 'denied') {
          return { ok: false, kind: 'lna-denied', message: '連不到 ComfyUI。你的瀏覽器目前把這個網頁的「區域網路存取」設成封鎖，會讓網頁無法連到你電腦上的 ComfyUI。' + LNA_HOW + ' 另外也請確認 ComfyUI 已經啟動（點下方連結，看得到一串文字才算啟動）。', short: '瀏覽器封鎖了區域網路存取：到網站設定改成「允許」，或改用桌面版' };
        }
        if (st === 'prompt') {
          return { ok: false, kind: 'lna-prompt', message: '連不到 ComfyUI。瀏覽器可能需要你的許可：請再按一次，並在跳出的「尋找區域網路上的任何裝置並連線」視窗按「允許」。如果沒有跳出視窗，請確認 ComfyUI 已啟動（可點下方連結確認），或改用桌面版 exe。', short: '請在瀏覽器跳出的視窗按「允許」，或確認 ComfyUI 已啟動' };
        }
        if (st === 'granted' || st === 'n/a') {
          return { ok: false, kind: 'down', message: '連不到 ComfyUI：它可能沒有啟動，或網址／連接埠不對。請先啟動 ComfyUI，並點下方連結確認能看到一串文字。', short: '連不到 ComfyUI（沒啟動或網址不對）' };
        }
        return { ok: false, kind: 'unknown', message: '連不到 ComfyUI。可能原因：(1) ComfyUI 沒有啟動或網址不對（點下方連結確認）；(2) 瀏覽器擋住了區域網路存取。' + LNA_HOW, short: '連不到 ComfyUI：確認已啟動，並到網站設定允許區域網路存取，或改用桌面版' };
      });
    });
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
  normalizeComfyUrl: normalizeComfyUrl, parseWorkflow: parseWorkflow, isUiWorkflow: isUiWorkflow, textNodes: textNodes, detectPromptNodes: detectPromptNodes,
  historyScore: historyScore, graphFromHistoryEntry: graphFromHistoryEntry, latestHistoryGraph: latestHistoryGraph,
  fetchLatestWorkflow: fetchLatestWorkflow, convertUiWorkflow: convertUiWorkflow, convertUiWorkflowFromServer: convertUiWorkflowFromServer,
  buildComfyPayload: buildComfyPayload, comfyError: comfyError, sendToComfy: sendToComfy,
  diagnoseComfy: diagnoseComfy, lnaPermNames: lnaPermNames, comfyCorsError: comfyCorsError,
  MAX_BYTES: MAX_BYTES, validateStore: validateStore, syncLabel: syncLabel
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.WebFx = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
