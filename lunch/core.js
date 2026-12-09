/**
 * Core.gs — 純邏輯（不依賴 Google 服務）
 * 這個檔案同時用在：Apps Script 後端、LIFF 網頁（liff/core.js 是同一份複本）、Node 測試。
 * 修改後請執行 `node tools/sync-core.js` 讓 liff/core.js 保持一致。
 */

var LUNCH_TZ_OFFSET_MIN = 480; // 台灣 UTC+8，沒有日光節約時間

function cleanText_(s, max) {
  s = (s === null || s === undefined) ? '' : String(s);
  s = s.replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}

/** 把 "$120"、"120元"、120 轉成整數；無法判斷回傳 null */
function toPrice_(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return isFinite(v) ? Math.round(v) : null;
  var digits = String(v).replace(/[０-９]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
  }).replace(/[^\d.\-]/g, '');
  if (!/\d/.test(digits)) return null;
  var n = Number(digits);
  return isFinite(n) ? Math.round(n) : null;
}

/** "大+10, 小、加蛋+15" → [{name:'大',add:10},{name:'小',add:0},{name:'加蛋',add:15}] */
function parseOptionsText_(text) {
  var out = [];
  String(text || '').split(/[,，、;；\/\n]+/).forEach(function (part) {
    part = cleanText_(part);
    if (!part) return;
    var m = part.match(/^(.*?)\s*([+＋\-－])\s*\$?\s*([0-9０-９]+)\s*元?$/);
    if (m && cleanText_(m[1])) {
      var add = toPrice_(m[3]) || 0;
      if (m[2] === '-' || m[2] === '－') add = -add;
      out.push({ name: cleanText_(m[1], 30), add: add });
    } else {
      out.push({ name: cleanText_(part, 30), add: 0 });
    }
  });
  return out;
}

function optionsToText_(opts) {
  return (opts || []).map(function (o) {
    if (!o.add) return o.name;
    return o.name + (o.add > 0 ? '+' : '') + o.add;
  }).join(', ');
}


/**
 * 有沒有「標準款」：品項有規格，但沒有任何一個規格是加價 0 的
 * （例如只寫「大 +10」，代表基本款就是標準，沒被列成規格）。
 * 這種品項點餐時才會多一個「標準」可以選。
 */
function hasStandardOption_(it) {
  var opts = (it && it.options) || [];
  return opts.length > 0 && !opts.some(function (o) { return !(o.add > 0); });
}

/**
 * 品項的預設規格（打開選品項視窗時先選好的那個）。
 * - 沒有規格 → ''
 * - 有規格且有加價 0 的（例如 麵/粄條/手工麵疙瘩+10）→ 第一個規格，不會有「標準」
 * - 有規格但全部都要加價（例如 大+10）→ ''（標準款）
 */
function defaultOption_(it) {
  var opts = (it && it.options) || [];
  if (!opts.length || hasStandardOption_(it)) return '';
  return opts[0].name;
}

/**
 * 決定某一行訂單要用哪個規格。
 * - 有列基本款的品項：沒傳規格、或傳了菜單上沒有的「標準」 → 用第一個規格（舊訂單、舊草稿相容）
 * - 只有加價規格的品項：沒傳規格 → 標準款（沿用原本的基本價格）
 * - 規格不在菜單上 → 丟錯誤
 * 回傳 { option, add }
 */
function resolveOption_(it, option) {
  option = cleanText_(option, 30);
  var opts = (it && it.options) || [];
  if (!opts.length) {
    if (option) throw new Error('「' + it.name + '」沒有「' + option + '」這個選項');
    return { option: '', add: 0 };
  }
  var found = null;
  opts.forEach(function (o) { if (o.name === option) found = o; });
  if (found) return { option: found.name, add: found.add || 0 };
  if (option === '' || option === '標準') {
    if (hasStandardOption_(it)) return { option: '', add: 0 };
    return { option: opts[0].name, add: opts[0].add || 0 };
  }
  throw new Error('「' + it.name + '」沒有「' + option + '」這個選項，請重新選擇規格');
}

/**
 * 規格排序：加價 0（基本款）的排前面，加價的排後面，同組維持原本順序。
 * 這樣「第一個規格」就是基本款，預設選它不會多收錢。
 */
function orderOptions_(opts) {
  var base = [], extra = [];
  opts.forEach(function (o) { (o.add > 0 ? extra : base).push(o); });
  return base.concat(extra);
}

/**
 * 飲料判斷（沒有 isDrink 標記的舊菜單／舊常用店家用這個猜）。
 * 先排除容易誤判的食物（茶葉蛋、奶油、烏龍麵、冬瓜排骨…），再看品名或分類有沒有飲料關鍵字。
 */
var DRINK_NOT_RE_ = /茶葉蛋|茶葉|茶香|茶燻|茶油|茶鵝|茶鴨|茶凍|奶油|奶酥|奶皇|奶黃|奶酪|焗烤|起司|烏龍麵|冬瓜(?![茶露檸])|美式(?!咖啡)(?![\s（(]*(冰|熱)?$)/;
var DRINK_WORD_RE_ = /茶|拿鐵|咖啡|美式|卡布|摩卡|可可|果汁|汽水|可樂|冬瓜|多多|多綠|冰沙|豆漿|米漿|珍奶|珍珠奶|鮮奶|奶昔|優酪|優格|養樂多|思慕昔|檸檬汁|柳橙汁|氣泡|飲品|飲料|雪碧|紅茶|綠茶|烏龍/;
var DRINK_CAT_RE_ = /飲|茶|咖啡|果汁|冰品|手搖/;

function guessDrink_(name, category) {
  var n = cleanText_(name), c = cleanText_(category);
  if (DRINK_CAT_RE_.test(c) && !/湯|甜點/.test(c)) return true;
  if (!n) return false;
  if (DRINK_NOT_RE_.test(n)) return false;
  return DRINK_WORD_RE_.test(n);
}

/** 這個品項是不是飲料：有明確標記（管理員或 AI 設定）就用標記，沒有就用關鍵字猜 */
function isDrinkItem_(it) {
  if (!it) return false;
  if (it.isDrink === true || it.isDrink === false) return it.isDrink;
  return guessDrink_(it.name, it.category);
}

/** 把 true/false/'true'/'false'/1/0 轉成布林；其他（沒填）回傳 null */
function toBoolOrNull_(v) {
  if (v === true || v === false) return v;
  if (v === 1 || v === '1') return true;
  if (v === 0 || v === '0') return false;
  if (typeof v === 'string') {
    var t = v.trim().toLowerCase();
    if (t === 'true' || t === 'yes') return true;
    if (t === 'false' || t === 'no') return false;
  }
  return null;
}

/**
 * 加料（配料、加購）：菜單上「加料」區的品項，例如 珍珠 +10、蘆薈 +15。
 * 不單獨點，而是在點飲料時勾選，加在那一杯的價格上。
 * 有明確標記 isAddon（AI 或管理員設定）就用標記；沒有標記的舊資料看分類名稱猜。
 */
var ADDON_CAT_RE_ = /加料|配料|加購|加點|^加$|^可加|^另加|^加價|^\+$/;
function guessAddon_(name, category) {
  var c = cleanText_(category);
  return !!c && ADDON_CAT_RE_.test(c);
}
function isAddonItem_(it) {
  if (!it) return false;
  if (it.isAddon === true || it.isAddon === false) return it.isAddon;
  return guessAddon_(it.name, it.category);
}
/** 菜單上的加料清單 [{id,name,price}] */
function menuAddons_(items) {
  return (items || []).filter(isAddonItem_).map(function (a) { return { id: a.id, name: a.name, price: a.price || 0 }; });
}
/**
 * 這個品項可不可以加料：
 * - 菜單有飲料 → 只有飲料可以加料
 * - 菜單沒有飲料（例如豆花店）→ 每個品項都可以加料
 */
function addonAppliesTo_(it, items) {
  if (!it || isAddonItem_(it)) return false;
  var list = items || [];
  if (!list.some(isAddonItem_)) return false;
  var hasDrink = list.some(function (x) { return !isAddonItem_(x) && isDrinkItem_(x); });
  return hasDrink ? isDrinkItem_(it) : true;
}
/** 加料文字，例如「加 蘆薈、嫩仙草」 */
function addonText_(l) {
  var a = (l && l.addons) || [];
  return a.length ? '加 ' + a.map(function (x) { return x.name; }).join('、') : '';
}

var DRINK_SWEET_ = ['無糖', '微糖（3分）', '半糖', '少糖（7分）', '全糖'];
var DRINK_ICE_ = ['去冰', '微冰', '少冰', '正常冰'];

/** 甜度／冰塊：只接受清單裡的值，空白或看不懂的值當成沒選 */
function cleanDrinkChoice_(v, list) {
  var t = cleanText_(v, 20);
  return list.indexOf(t) >= 0 ? t : '';
}

/** 整理菜單品項，重新編號 id（i1, i2, ...）。發布後菜單就不再修改，所以 id 穩定。 */
function normalizeItems_(items) {
  var out = [];
  (Array.isArray(items) ? items : []).forEach(function (it) {
    if (!it) return;
    var name = cleanText_(it.name, 60);
    if (!name) return;
    var options = [];
    if (Array.isArray(it.options)) {
      it.options.forEach(function (o) {
        var oname = cleanText_(typeof o === 'string' ? o : (o && o.name), 30);
        if (!oname) return;
        options.push({ name: oname, add: (o && typeof o === 'object') ? (toPrice_(o.add) || 0) : 0 });
      });
    } else if (typeof it.options === 'string') {
      options = parseOptionsText_(it.options);
    }
    // 去除重複選項名稱
    var seen = {};
    options = options.filter(function (o) { if (seen[o.name]) return false; seen[o.name] = 1; return true; });
    options = orderOptions_(options);
    var item = {
      id: 'i' + (out.length + 1),
      name: name,
      price: toPrice_(it.price),
      category: cleanText_(it.category, 30),
      options: options
    };
    // isDrink：只有明確設定（true/false）才存；沒設定的舊資料由 isDrinkItem_ 用關鍵字判斷
    var drink = toBoolOrNull_(it.isDrink);
    if (drink !== null) item.isDrink = drink;
    var addon = toBoolOrNull_(it.isAddon);
    if (addon !== null) item.isAddon = addon;
    out.push(item);
  });
  return out;
}

/**
 * 驗證並計算某人的訂單。價格一律用菜單上的價格計算，不相信前端傳來的金額。
 * lines: [{itemId, option, qty, note}]
 */
function sanitizeLines_(lines, items) {
  if (!Array.isArray(lines)) throw new Error('訂單格式錯誤');
  if (lines.length > 30) throw new Error('品項太多了（最多 30 行）');
  var byId = {}, pos = {};
  (items || []).forEach(function (it, i) { byId[it.id] = it; pos[it.id] = i; });
  var out = [], merged = {}, amount = 0;
  lines.forEach(function (l) {
    var it = byId[l && l.itemId];
    if (!it) throw new Error('菜單上找不到這個品項，請重新整理頁面');
    var qty = Math.floor(Number(l.qty));
    if (!(qty >= 1 && qty <= 50)) throw new Error('「' + it.name + '」的份數要在 1～50 之間');
    var resolved = resolveOption_(it, l.option);
    var option = resolved.option, add = resolved.add;
    var note = cleanText_(l.note, 60);
    // 飲料的甜度／冰塊：只有飲料品項才保留；不是清單裡的值就當成沒選
    var drink = isDrinkItem_(it);
    var sweet = drink ? cleanDrinkChoice_(l.sweet, DRINK_SWEET_) : '';
    var ice = drink ? cleanDrinkChoice_(l.ice, DRINK_ICE_) : '';
    // 加料：只接受這份菜單上的加料品項，價格用菜單上的
    var addons = [], seenA = {};
    var wanted = Array.isArray(l.addons) ? l.addons : [];
    if (wanted.length) {
      if (!addonAppliesTo_(it, items)) throw new Error('「' + it.name + '」不能加料');
      if (wanted.length > 12) throw new Error('加料太多了');
      wanted.forEach(function (w) {
        var a = byId[w && typeof w === 'object' ? w.id : w];
        if (!a || !isAddonItem_(a)) throw new Error('找不到這個加料，請重新整理頁面');
        if (seenA[a.id]) return;
        seenA[a.id] = 1;
        addons.push({ id: a.id, name: a.name, price: a.price || 0 });
      });
      addons.sort(function (x, y) { return pos[x.id] - pos[y.id]; });
    }
    var addSum = addons.reduce(function (t, a) { return t + a.price; }, 0);
    var unit = (it.price || 0) + add + addSum;
    var key = it.id + '|' + option + '|' + note + '|' + sweet + '|' + ice + '|' + addons.map(function (a) { return a.id; }).join(',');
    if (merged[key]) {
      merged[key].qty += qty;
      merged[key].subtotal = merged[key].qty * merged[key].unitPrice;
    } else {
      merged[key] = {
        itemId: it.id, name: it.name, option: option, unitPrice: unit,
        qty: qty, note: note, subtotal: unit * qty, priceUnknown: it.price === null
      };
      if (sweet) merged[key].sweet = sweet;
      if (ice) merged[key].ice = ice;
      if (addons.length) merged[key].addons = addons;
      out.push(merged[key]);
    }
  });
  out.forEach(function (l) {
    if (l.qty > 50) throw new Error('「' + l.name + '」的份數太多了');
    amount += l.subtotal;
  });
  return { lines: out, amount: amount };
}

/**
 * 付款狀態：
 *   confirmed 管理員已確認收款（Orders 的 paid 欄 = TRUE，舊資料也是這個意思）
 *   claimed   本人按了「我付了」，等管理員確認（claimedAt 有時間）
 *   unpaid    未付
 */
function payStatusOf_(o) {
  if (o && (o.paid === true || String(o.paid).toUpperCase() === 'TRUE')) return 'confirmed';
  if (o && Number(o.claimedAt) > 0) return 'claimed';
  return 'unpaid';
}

var PAY_IMAGE_CHUNK = 45000;      // 試算表一格最多 50000 字，留一點空間
var PAY_IMAGE_MAX_CHUNKS = 3;     // 一張圖最多 135000 字（約 100KB）
var PAY_MAX_METHODS = 6;

/** 驗證收款圖片（data URL）。回傳整理過的字串；不合格丟錯誤 */
function validatePayImage_(dataUrl) {
  var s = String(dataUrl || '');
  var m = s.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+\/=]+)$/);
  if (!m) throw new Error('圖片格式不對，請選 JPG、PNG 或 WebP 圖片');
  if (s.length > PAY_IMAGE_CHUNK * PAY_IMAGE_MAX_CHUNKS) throw new Error('圖片太大了，請用小一點的圖（網頁會自動縮小，若還是太大請裁切成只剩 QR code）');
  return s;
}

/** 把長字串切成每段最多 n 字 */
function splitChunks_(s, n) {
  var out = [];
  for (var i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
  return out;
}

/** 整理收款方式（店名、備註、圖片是否存在），不含圖片資料 */
function cleanPayInput_(req) {
  var label = cleanText_(req && req.label, 20);
  if (!label) throw new Error('請填收款方式的名稱，例如「LINE Pay」');
  // 備註保留換行（銀行帳號常常分行寫）
  var note = String((req && req.note) || '').replace(/\r/g, '').split('\n').map(function (x) { return x.replace(/[ \t]+/g, ' ').trim(); })
    .filter(function (x) { return x; }).join('\n').slice(0, 300);
  return { label: label, note: note };
}

/** 給「還沒付款」名單用的分享文字（只列管理員還沒確認的人） */
function buildUnpaidText_(menu, summary) {
  var none = summary.people.filter(function (p) { return p.payStatus === 'unpaid'; });
  var claimed = summary.people.filter(function (p) { return p.payStatus === 'claimed'; });
  var t = '【' + (menu.store || '訂餐') + '】' + formatDate_(menu.cutoff || Date.now()) + ' 付款提醒';
  if (!none.length && !claimed.length) return t + '\n🎉 大家都付清了，謝謝！';
  if (none.length) {
    t += '\n\n💸 還沒付款（' + none.length + ' 人）';
    none.forEach(function (p) { t += '\n・' + p.name + ' $' + p.amount; });
  }
  if (claimed.length) {
    t += '\n\n🕓 已說付了、等我確認（' + claimed.length + ' 人）';
    claimed.forEach(function (p) { t += '\n・' + p.name + ' $' + p.amount; });
  }
  return t;
}

/** 一行訂單的名稱：品名（規格） 甜度 冰塊，例如「珍珠奶茶（大） 半糖 少冰」 */
function lineLabel_(l) {
  var a = addonText_(l);
  return l.name + (l.option ? '（' + l.option + '）' : '') + (l.sweet ? ' ' + l.sweet : '') + (l.ice ? ' ' + l.ice : '') + (a ? ' ' + a : '');
}

/** 飲料客製（甜度、冰塊）的文字，例如「半糖 少冰」 */
function drinkText_(l) {
  return [l && l.sweet, l && l.ice].filter(function (x) { return x; }).join(' ');
}

/**
 * 統計：每個品項的份數（相同備註合併）、每個人的明細與金額、總金額。
 * orders: [{userId, name, lines, amount, paid, updatedAt}]
 */
function computeSummary_(menuItems, orders) {
  var idx = {};
  (menuItems || []).forEach(function (it, i) { idx[it.id] = i; });
  var groups = {}, list = [], people = [];
  var grand = 0, qtyAll = 0, paidTotal = 0, claimedTotal = 0, unknown = false;
  (orders || []).slice().sort(function (a, b) { return (a.updatedAt || 0) - (b.updatedAt || 0); })
    .forEach(function (o) {
      var amt = 0;
      (o.lines || []).forEach(function (l) {
        var key = l.itemId + '|' + (l.option || '') + '|' + (l.sweet || '') + '|' + (l.ice || '') + '|' +
          ((l.addons || []).map(function (a) { return a.id; }).join(','));
        var g = groups[key];
        if (!g) {
          g = groups[key] = {
            itemId: l.itemId, name: l.name, option: l.option || '', label: lineLabel_(l),
            unitPrice: l.unitPrice, qty: 0, subtotal: 0, notes: [],
            _n: {}, _order: idx.hasOwnProperty(l.itemId) ? idx[l.itemId] : 9999
          };
          list.push(g);
        }
        g.qty += l.qty;
        g.subtotal += l.subtotal;
        var nk = cleanText_(l.note);
        var ng = g._n[nk];
        if (!ng) { ng = g._n[nk] = { note: nk, qty: 0, people: [] }; g.notes.push(ng); }
        ng.qty += l.qty;
        if (ng.people.indexOf(o.name) < 0) ng.people.push(o.name);
        amt += l.subtotal;
        qtyAll += l.qty;
        if (l.priceUnknown) unknown = true;
      });
      var ps = payStatusOf_(o);
      people.push({
        userId: o.userId, name: o.name, lines: o.lines || [], amount: amt, paid: ps === 'confirmed', payStatus: ps,
        claimedAt: Number(o.claimedAt) || 0, confirmedAt: Number(o.confirmedAt) || 0, updatedAt: o.updatedAt || 0
      });
      grand += amt;
      if (ps === 'confirmed') paidTotal += amt;
      else if (ps === 'claimed') claimedTotal += amt;
    });
  list.sort(function (a, b) {
    if (a._order !== b._order) return a._order - b._order;
    return a.label < b.label ? -1 : (a.label > b.label ? 1 : 0);
  });
  list.forEach(function (g) {
    delete g._n; delete g._order;
    g.notes.sort(function (a, b) {
      if (a.note === '') return -1;
      if (b.note === '') return 1;
      return b.qty - a.qty;
    });
    var plain = g.notes.filter(function (n) { return n.note === ''; })[0];
    g.plainQty = plain ? plain.qty : 0;
  });
  return {
    items: list, people: people, grandTotal: grand, totalQty: qtyAll,
    personCount: people.length, paidTotal: paidTotal, unpaidTotal: grand - paidTotal,
    paidCount: people.filter(function (p) { return p.payStatus === 'confirmed'; }).length,
    // 付款三種狀態：已確認 / 自稱已付（待確認）/ 未付。unpaidTotal = 還沒確認收到的總額（含自稱已付）
    confirmedTotal: paidTotal, claimedTotal: claimedTotal, noneTotal: grand - paidTotal - claimedTotal,
    claimedCount: people.filter(function (p) { return p.payStatus === 'claimed'; }).length,
    noneCount: people.filter(function (p) { return p.payStatus === 'unpaid'; }).length,
    hasUnknownPrice: unknown
  };
}

/** 打電話／傳給店家用的文字 */
function buildCallText_(menu, summary) {
  var lines = [];
  lines.push('【' + (menu.store || '訂餐') + '】' + formatDate_(menu.cutoff || Date.now()) + ' 訂餐');
  if (!summary.items.length) {
    lines.push('（目前沒有人點餐）');
    return lines.join('\n');
  }
  summary.items.forEach(function (g) {
    var s = '・' + g.label + ' ×' + g.qty;
    var noted = g.notes.filter(function (n) { return n.note; });
    if (noted.length) {
      s += '（' + noted.map(function (n) { return n.note + ' ×' + n.qty; }).join('、') + '）';
    }
    lines.push(s);
  });
  lines.push('共 ' + summary.totalQty + ' 份，總金額 $' + summary.grandTotal);
  if (summary.hasUnknownPrice) lines.push('（有品項沒有標價，金額僅供參考）');
  return lines.join('\n');
}

/** 管理員在群組輸入「統計」時回覆的文字 */
function buildStatsText_(menu, summary, isOpen) {
  var t = buildCallText_(menu, summary);
  t += '\n\n📋 每人明細（' + summary.personCount + ' 人，已確認 ' + summary.paidCount + ' 人' + (summary.claimedCount ? '，自稱已付 ' + summary.claimedCount + ' 人' : '') + '）';
  summary.people.forEach(function (p) {
    t += '\n' + (p.payStatus === 'confirmed' ? '✅ ' : (p.payStatus === 'claimed' ? '🟡 ' : '⬜ ')) + p.name + ' $' + p.amount + '：' +
      p.lines.map(function (l) { return lineLabel_(l) + '×' + l.qty + (l.note ? '(' + l.note + ')' : ''); }).join('、');
  });
  t += '\n\n狀態：' + (isOpen ? '開放點餐中，' + formatTime_(menu.cutoff) + ' 截止' : '已截止');
  if (t.length > 4900) t = t.slice(0, 4900) + '\n…（太長了，請到管理頁查看）';
  return t;
}

/** "2026-12-09T10:30" 或 "2026-12-09 10:30"（台灣時間）→ 毫秒時間戳 */
function parseCutoff_(s) {
  var m = String(s || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})/);
  if (!m) throw new Error('截止時間格式錯誤');
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - LUNCH_TZ_OFFSET_MIN * 60000;
}

function twParts_(ms) {
  var d = new Date(Number(ms) + LUNCH_TZ_OFFSET_MIN * 60000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), wd: d.getUTCDay() };
}
function pad2_(n) { return (n < 10 ? '0' : '') + n; }
function formatTime_(ms) { var p = twParts_(ms); return p.mo + '/' + p.d + ' ' + pad2_(p.h) + ':' + pad2_(p.mi); }
function formatDate_(ms) { var p = twParts_(ms); return p.mo + '/' + p.d + '（' + '日一二三四五六'.charAt(p.wd) + '）'; }
/** 給 <input type="datetime-local"> 用的字串 */
function toLocalInput_(ms) { var p = twParts_(ms); return p.y + '-' + pad2_(p.mo) + '-' + pad2_(p.d) + 'T' + pad2_(p.h) + ':' + pad2_(p.mi); }

function menuIsOpen_(menu, now) {
  return !!menu && menu.status === 'open' && (now || Date.now()) < Number(menu.cutoff);
}

/**
 * 點餐頁要列出的菜單（可以同時開好幾份，例如便當＋飲料）：
 * - 開放中的菜單全部列出（先發布的排前面）
 * - 已截止但截止不到 18 小時的也列出（還要看自己的訂單、付款）
 * - 都沒有的話，列出最新的一份（跟舊版一樣）
 * - wantId（分享連結指定的菜單）一定會列出
 * 最多 8 份。
 */
var ACTIVE_RECENT_MS_ = 18 * 3600 * 1000;
function activeMenus_(menus, now, wantId) {
  now = now || Date.now();
  var all = (menus || []).slice().sort(function (a, b) { return b.createdAt - a.createdAt; });
  var act = all.filter(function (m) { return menuIsOpen_(m, now) || Number(m.cutoff) > now - ACTIVE_RECENT_MS_; });
  if (!act.length && all.length) act = [all[0]];
  var open = act.filter(function (m) { return menuIsOpen_(m, now); }).sort(function (a, b) { return a.createdAt - b.createdAt; });
  var closed = act.filter(function (m) { return !menuIsOpen_(m, now); });
  var out = open.concat(closed).slice(0, 8);
  if (wantId && !out.some(function (m) { return m.menuId === String(wantId); })) {
    var w = all.filter(function (m) { return m.menuId === String(wantId); })[0];
    if (w) out.push(w);
  }
  return out;
}

/** 從 start 開始，找出成對的最外層 JSON（物件或陣列），會忽略字串裡的括號。沒有結尾就回傳空字串 */
function balancedFrom_(t, start) {
  var open = t[start], close = open === '{' ? '}' : ']', depth = 0, inStr = false, esc = false;
  for (var j = start; j < t.length; j++) {
    var c = t[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return t.slice(start, j + 1);
    }
  }
  return '';
}

/** 找出文字裡所有完整的 JSON 物件／陣列（由前到後） */
function findJsonCandidates_(t) {
  var out = [];
  for (var i = 0; i < t.length && out.length < 20; i++) {
    if (t[i] !== '{' && t[i] !== '[') continue;
    var piece = balancedFrom_(t, i);
    if (!piece) continue;
    try {
      var v = JSON.parse(piece);
      if (v && typeof v === 'object') out.push(v);
      i += piece.length - 1; // 跳過這個 JSON 的內容
    } catch (e) {}
  }
  return out;
}

function isMenuShape_(d) {
  return !!d && typeof d === 'object' && (Array.isArray(d) || Array.isArray(d.items));
}

function snippet_(t, n) {
  t = String(t || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/**
 * 解析 Gemini 回傳的 JSON 文字。容忍：``` 包裝、前後有說明文字、最外層是陣列。
 * 失敗時丟出錯誤，錯誤訊息會附一小段原始回傳，方便除錯。
 */
function parseGeminiJson_(text) {
  var raw = String(text || '');
  var t = raw.trim()
    .replace(/^```(?:json|javascript|js)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  var data = null, err = null;
  try { data = JSON.parse(t); } catch (e) { err = e; }
  if (!isMenuShape_(data)) {
    var fixed = t.replace(/,\s*([}\]])/g, '$1'); // 常見小問題：結尾多逗號
    var cands = findJsonCandidates_(fixed);
    for (var k = 0; k < cands.length; k++) {
      if (isMenuShape_(cands[k])) { data = cands[k]; break; }
    }
  }
  if (!isMenuShape_(data)) {
    var e = new Error('AI 回傳的格式看不懂，請再試一次，或改成手動輸入品項' + (raw.trim() ? '（AI 回傳片段：「' + snippet_(raw, 80) + '」）' : ''));
    e.parseFailed = true;
    throw e;
  }
  if (Array.isArray(data)) data = { items: data };
  return {
    store: cleanText_(data.store, 40),
    phone: cleanText_(data.phone, 30),
    items: normalizeItems_(data.items)
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    cleanText_: cleanText_, toPrice_: toPrice_, parseOptionsText_: parseOptionsText_, optionsToText_: optionsToText_,
    normalizeItems_: normalizeItems_, sanitizeLines_: sanitizeLines_, computeSummary_: computeSummary_,
    buildCallText_: buildCallText_, buildStatsText_: buildStatsText_, parseCutoff_: parseCutoff_,
    formatTime_: formatTime_, formatDate_: formatDate_, toLocalInput_: toLocalInput_, menuIsOpen_: menuIsOpen_,
    payStatusOf_: payStatusOf_, validatePayImage_: validatePayImage_, splitChunks_: splitChunks_, cleanPayInput_: cleanPayInput_,
    buildUnpaidText_: buildUnpaidText_,
    parseGeminiJson_: parseGeminiJson_, lineLabel_: lineLabel_, defaultOption_: defaultOption_, hasStandardOption_: hasStandardOption_,
    isDrinkItem_: isDrinkItem_, guessDrink_: guessDrink_, drinkText_: drinkText_, DRINK_SWEET_: DRINK_SWEET_, DRINK_ICE_: DRINK_ICE_,
    resolveOption_: resolveOption_, findJsonCandidates_: findJsonCandidates_,
    isAddonItem_: isAddonItem_, guessAddon_: guessAddon_, menuAddons_: menuAddons_, addonAppliesTo_: addonAppliesTo_, addonText_: addonText_,
    activeMenus_: activeMenus_
  };
}
