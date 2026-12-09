/* 午餐點餐 LIFF 前端（點餐 + 管理） */
(function () {
  'use strict';
  var CFG = window.LUNCH_CONFIG || {};
  var params = new URLSearchParams(location.search);
  var MOCK = params.has('mock');
  var $app = document.getElementById('app');
  var $sheet = document.getElementById('sheet');


  var APP_BUILD = '20261209-2159';
  var pickerPending_ = false;

  /* ---------------- 除錯紀錄（給 iPhone 拍照問題用） ---------------- */
  var DBG_KEY = 'lunch_debug_log';
  var DBG = [];
  try { DBG = JSON.parse(sessionStorage.getItem(DBG_KEY) || '[]') || []; } catch (e) { DBG = []; }
  function dbgTime_() {
    var d = new Date();
    function p(n, w) { n = String(n); while (n.length < (w || 2)) n = '0' + n; return n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + p(d.getMilliseconds(), 3);
  }
  function dbg_(msg) {
    DBG.push(dbgTime_() + ' ' + msg);
    if (DBG.length > 250) DBG = DBG.slice(-250);
    try { sessionStorage.setItem(DBG_KEY, JSON.stringify(DBG)); } catch (e) {}
    var el = document.getElementById('dbgLog');
    if (el) { el.textContent = DBG.join('\n'); el.scrollTop = el.scrollHeight; }
  }
  function dbgFile_(f) {
    if (!f) return '（沒有檔案）';
    return (f.name || '?') + ' type=' + (f.type || '?') + ' size=' + Math.round((f.size || 0) / 1024) + 'KB';
  }
  var DEBUG_ON = /[?&]debug=1/.test(location.search + location.hash);
  try { if (sessionStorage.getItem('lunch_debug_on') === '1') DEBUG_ON = true; } catch (e) {}
  // 網址不好加 ?debug=1 時：連續點 5 下頁面底部的「版本」標籤，可以打開／關閉除錯面板
  var verTapCount_ = 0, verTapAt_ = 0;
  document.addEventListener('click', function (ev) {
    var v = ev.target.closest && ev.target.closest('.ver');
    if (!v) return;
    var now = Date.now();
    verTapCount_ = (now - verTapAt_ < 1500) ? verTapCount_ + 1 : 1;
    verTapAt_ = now;
    if (verTapCount_ >= 5) {
      verTapCount_ = 0;
      DEBUG_ON = !DEBUG_ON;
      try { sessionStorage.setItem('lunch_debug_on', DEBUG_ON ? '1' : '0'); } catch (e) {}
      dbg_('除錯面板 ' + (DEBUG_ON ? '打開' : '關閉'));
      render();
    }
  });
  function debugPanelHtml_() {
    if (!DEBUG_ON) return '';
    return '<details class="dbg" open><summary>🐞 除錯紀錄（拍照沒反應時請截這塊）</summary>' +
      '<div class="row" style="margin:6px 0"><button class="btn sm" data-act="dbgCopy">複製紀錄</button>' +
      '<button class="btn sm" data-act="dbgClear">清除</button></div>' +
      '<pre class="dbglog" id="dbgLog">' + esc(DBG.join('\n')) + '</pre></details>';
  }
  // 這次載入是不是重新載入
  (function () {
    var nav = '';
    try { var e = performance.getEntriesByType && performance.getEntriesByType('navigation')[0]; nav = e ? e.type : ''; } catch (e) {}
    var loads = 0;
    try { loads = Number(sessionStorage.getItem('lunch_loads') || 0) + 1; sessionStorage.setItem('lunch_loads', String(loads)); } catch (e) {}
    dbg_('=== 頁面載入 #' + loads + ' navigation=' + (nav || '?') + ' 版本 ' + APP_BUILD + ' UA=' + navigator.userAgent.slice(0, 120));
  })();
  window.addEventListener('error', function (e) { dbg_('JS 錯誤：' + (e.message || '') + ' @' + (e.filename || '').split('/').pop() + ':' + (e.lineno || '')); });
  window.addEventListener('unhandledrejection', function (e) { dbg_('未處理的 Promise 錯誤：' + ((e.reason && e.reason.message) || e.reason)); });
  ['visibilitychange', 'pageshow', 'pagehide', 'focus', 'blur'].forEach(function (n) {
    var tgt = (n === 'visibilitychange') ? document : window;
    tgt.addEventListener(n, function () {
      var fl = ['photoInput', 'storePhotoInput'].map(function (id) { var el = document.getElementById(id); return id + '.files=' + (el && el.files ? el.files.length : '?'); }).join(' ');
      dbg_('事件 ' + n + (n === 'visibilitychange' ? '(' + document.visibilityState + ')' : '') + ' ' + fl);
    });
  });
  document.addEventListener('click', function (ev) {
    var lab = ev.target.closest && ev.target.closest('label[for=photoInput],label[for=storePhotoInput],label[for=payImageInput]');
    if (lab) { pickerPending_ = true; dbg_('點了照片按鈕 → ' + lab.getAttribute('for')); }
  }, true);

  var S = {
    user: null, isAdmin: false, menu: null, myOrder: null, menuList: [],
    cart: [], dirty: false, saving: false,
    tab: 'order', adminView: 'publish',
    draft: null, photo: null, extracting: false, extractStart: 0, publishing: false, published: null,
    groups: [], menus: [], sumMenuId: '', sum: null, sumLoading: false,
    stores: [], storeEdit: null, publishedStore: null, savedStoreMsg: '',
    payMethods: null, payLoading: false, payBusy: false, payEdit: null
  };

  /* ---------------- 工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) { return '$' + (Number(n) || 0).toLocaleString('en-US'); }
  var toastTimer;
  function toast(msg, ms) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, ms || 2200);
  }
  function liffUrl(menuId) { return 'https://liff.line.me/' + (CFG.LIFF_ID || '') + (menuId ? '?menu=' + encodeURIComponent(menuId) : ''); }
  function copyText(text) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('已複製'); } catch (e) { toast('複製失敗，請長按文字手動複製'); }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已複製'); }, fallback);
    } else fallback();
  }
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.charset = 'utf-8'; s.onload = res;
      s.onerror = function () { rej(new Error('載入 LINE SDK 失敗，請檢查網路')); };
      document.head.appendChild(s);
    });
  }

  /* ---------------- API ---------------- */
  function api(action, data) {
    if (MOCK) return window.MockApi.call(action, data);
    if (liffReady) return liffReady.then(function () { return apiNow_(action, data); });
    return apiNow_(action, data);
  }
  function apiNow_(action, data) {
    var body = Object.assign({ action: action, accessToken: window.liff.getAccessToken() }, data || {});
    // 用 text/plain 送 POST：瀏覽器不會先送 OPTIONS 預檢，Apps Script 才不會有 CORS 問題。
    // Apps Script 會回 302 轉址到 googleusercontent.com，fetch 預設會自動跟過去。
    return fetch(CFG.API_URL, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) throw new Error('伺服器錯誤（' + r.status + '）');
      return r.text();
    }).then(function (t) {
      var j;
      try { j = JSON.parse(t); } catch (e) { throw new Error('後端回應不是 JSON，請確認 API_URL 是 /exec 結尾，且部署權限是「所有人」'); }
      if (!j.ok) throw new Error(j.error || '發生錯誤');
      return j;
    });
  }

  /* ---------------- 啟動 ---------------- */
  function fatal(msg) {
    $app.innerHTML = '<div class="card"><h2>😵 無法開啟</h2><p>' + esc(msg) + '</p>' +
      '<button class="btn primary" onclick="location.reload()">重新整理</button></div>';
  }

  /* 啟動流程（越快畫出畫面越好）：
   * 1. 先用上次存在手機裡的資料（localStorage）馬上畫出畫面，標示「更新中」
   * 2. 同時：載入 LINE SDK → liff.init；也先送一個 ping 叫醒後端
   * 3. 登入好之後只呼叫一次 bootstrap（菜單、我的訂單、收款方式；管理員再加菜單清單、店家、群組）
   * 4. 拿到新資料就重畫，並存回手機
   */
  var BOOT_KEY = 'lunch_boot_v1';
  var liffReady = null; // 登入好的 Promise；api() 會先等它
  var bootT0 = Date.now();
  function saveBootCache_(r) {
    try { localStorage.setItem(BOOT_KEY, JSON.stringify({ t: Date.now(), r: r })); }
    catch (e) {
      // 太大（收款圖片）就不存圖片
      try { var r2 = Object.assign({}, r); delete r2.payMethods; localStorage.setItem(BOOT_KEY, JSON.stringify({ t: Date.now(), r: r2 })); } catch (e2) {}
    }
  }
  function loadBootCache_() {
    try {
      var c = JSON.parse(localStorage.getItem(BOOT_KEY) || 'null');
      if (!c || !c.r || Date.now() - c.t > 3 * 86400e3) return null;
      // 快取裡的「開放中」可能已經過時，用現在時間重算
      (c.r.menus || []).forEach(function (x) { if (x.menu) x.menu.open = menuIsOpen_(x.menu, Date.now()); });
      return c.r;
    } catch (e) { return null; }
  }
  function applyBoot_(r, fromCache) {
    S.user = r.user; S.isAdmin = r.isAdmin;
    S.stale = !!fromCache;
    applyMenuList_(r, deepMenuId_());
    if (r.payMethods) S.payMethods = r.payMethods;
    if (r.admin) {
      S.menus = r.admin.menus || [];
      S.stores = r.admin.stores || [];
      S.groups = r.admin.groups || [];
      if (!S.sumMenuId && S.menus[0]) S.sumMenuId = (S.menus.filter(function (m) { return m.open; })[0] || S.menus[0]).menuId;
      if (!fromCache) S.adminLoadedAt = Date.now();
    }
    renderMe();
    if (S.isAdmin) document.getElementById('tabs').classList.remove('hidden');
  }
  function init() {
    var cached = loadBootCache_();
    var first = true;
    function firstView_() {
      if (!first) return;
      first = false;
      var v = params.get('view') || '';
      if (S.isAdmin && v.indexOf('admin') === 0) {
        S.tab = 'admin';
        if (v === 'admin-summary') S.adminView = 'summary';
        if (v === 'admin-pay') S.adminView = 'pay';
        enterAdmin();
      }
      if (params.get('demo') === 'cart' && S.menu) demoCart();
    }
    if (cached) {
      applyBoot_(cached, true);
      firstView_();
      render();
      dbg_('用手機裡的資料先畫面（' + (Date.now() - bootT0) + 'ms）');
    }
    if (MOCK) {
      liffReady = Promise.resolve();
      var f = document.createElement('div'); f.className = 'mockflag'; f.textContent = '模擬模式';
      document.body.appendChild(f);
    } else {
      if (!CFG.LIFF_ID || !CFG.API_URL) return fatal('config.js 裡的 LIFF_ID 或 API_URL 還沒填。請看 SETUP.md 第 8 步。');
      // 叫醒後端（不用登入、不等結果），和載入 LINE SDK 同時進行
      try { fetch(CFG.API_URL, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: '{"action":"ping"}' }).catch(function () {}); } catch (e) {}
      liffReady = (window.liff && window.liff.init ? Promise.resolve() : loadScript('https://static.line-scdn.net/liff/edge/2/sdk.js')).then(function () {
        return window.liff.init({ liffId: CFG.LIFF_ID });
      }).then(function () {
        if (!window.liff.isLoggedIn()) { window.liff.login({ redirectUri: location.href }); throw 'redirect'; }
        dbg_('LINE 登入好了（' + (Date.now() - bootT0) + 'ms）');
      });
    }
    liffReady.then(function () {
      return api('bootstrap', { menuId: deepMenuId_() }).catch(function (e) {
        // 後端還是舊版（沒有 bootstrap）→ 用舊的 getMenu
        if (/未知的動作/.test(e.message)) return api('getMenu', { menuId: deepMenuId_() });
        throw e;
      });
    }).then(function (r) {
      dbg_('後端資料到了（' + (Date.now() - bootT0) + 'ms）');
      syncMenuEntry_();
      applyBoot_(r, false);
      saveBootCache_(r);
      firstView_();
      render();
      if (S.myOrder && !r.payMethods) loadPayMethods();
    }).catch(function (e) {
      if (e === 'redirect') return;
      if (cached) { S.stale = false; S.staleError = (e && e.message) || String(e); render(); toast('更新失敗：' + S.staleError, 5000); return; }
      fatal(e && e.message ? e.message : String(e));
    });
  }

  function renderMe() {
    var u = S.user || {};
    document.getElementById('me').innerHTML =
      (u.picture ? '<img src="' + esc(u.picture) + '" alt="">' : '') + '<span>' + esc(u.name || '') + '</span>';
  }

  /* ----- 好幾份菜單同時開放（例如便當＋飲料） ----- */
  /** 分享連結指定的菜單：?menu=xxx（LIFF 也可能放在 liff.state 裡） */
  function deepMenuId_() {
    var q = new URLSearchParams(location.search);
    var id = q.get('menu') || '';
    if (!id && q.get('liff.state')) {
      try { id = new URLSearchParams(q.get('liff.state').replace(/^[^?]*\?/, '')).get('menu') || ''; } catch (e) {}
    }
    return /^[\w-]{1,40}$/.test(id) ? id : '';
  }
  var LAST_MENU_KEY = 'lunch_last_menu';
  /** 後端回傳的菜單清單（舊版後端只有 menu/myOrder，也能用） */
  function applyMenuList_(r, wantId) {
    var list = r.menus || (r.menu ? [{ menu: r.menu, myOrder: r.myOrder }] : []);
    S.menuList = list;
    var cur = S.menu ? S.menu.menuId : '';
    var last = '';
    try { last = localStorage.getItem(LAST_MENU_KEY) || ''; } catch (e) {}
    var has = function (id) { return id && list.some(function (x) { return x.menu.menuId === id; }); };
    var pickId = has(wantId) ? wantId : has(cur) ? cur : has(last) ? last :
      ((list.filter(function (x) { return x.menu.open; })[0] || list[0] || { menu: {} }).menu.menuId);
    var e = list.filter(function (x) { return x.menu.menuId === pickId; })[0];
    if (e) setMenu(e.menu, e.myOrder); else setMenu(null, null);
  }
  /** 目前這份菜單的「我的訂單」寫回清單，切換時才不會遺失 */
  function syncMenuEntry_() {
    if (!S.menu) return;
    S.menuList.forEach(function (x) { if (x.menu.menuId === S.menu.menuId) x.myOrder = S.myOrder; });
  }
  function switchMenu_(id) {
    syncMenuEntry_();
    var e = S.menuList.filter(function (x) { return x.menu.menuId === id; })[0];
    if (!e) return;
    try { localStorage.setItem(LAST_MENU_KEY, id); } catch (er) {}
    closeSheet();
    setMenu(e.menu, e.myOrder);
    render(); window.scrollTo(0, 0);
    if (S.myOrder) loadPayMethods();
  }
  function reloadMenus_() {
    return api('getMenu').then(function (r) { syncMenuEntry_(); applyMenuList_(r, ''); if (S.tab === 'order') render(); }).catch(function () {});
  }
  function staleHtml_() {
    if (S.staleError) return '<div class="banner err small">⚠️ 更新失敗，畫面是上次的資料：' + esc(S.staleError) + '</div>';
    return S.stale ? '<div class="stale"><span class="spinner inline"></span> 更新中…（先顯示上次的資料）</div>' : '';
  }
  function sameDay_(ms) { return formatTime_(ms).split(' ')[0] === formatTime_(Date.now()).split(' ')[0]; }
  function switcherHtml_() {
    if (S.menuList.length < 2) return '';
    return '<div class="menusw" role="tablist">' + S.menuList.map(function (x) {
      var m = x.menu, on = S.menu && m.menuId === S.menu.menuId;
      var o = on ? S.myOrder : x.myOrder;
      return '<button class="mtab' + (on ? ' on' : '') + (m.open ? '' : ' closed') + '" data-act="switchMenu" data-id="' + esc(m.menuId) + '" role="tab">' +
        '<span class="mname">' + esc(m.store) + '</span>' +
        '<span class="msub">' + (m.open ? '⏰ ' + esc(sameDay_(m.cutoff) ? m.cutoffText.replace(/^\d+\/\d+ /, '') : m.cutoffText) + ' 截止' : '已截止') + '</span>' +
        (o ? '<span class="mmine">✓ 已點 ' + money(o.amount) + '</span>' : '') + '</button>';
    }).join('') + '</div>';
  }

  function draftKey() { return 'lunch_cart_' + (S.menu ? S.menu.menuId : ''); }
  function setMenu(menu, myOrder) {
    S.menu = menu; S.myOrder = myOrder;
    S.cart = myOrder ? myOrder.lines.map(cartLine) : [];
    S.dirty = false;
    // 還沒送出的草稿（例如不小心關掉頁面）
    try {
      var d = menu && JSON.parse(localStorage.getItem(draftKey()) || 'null');
      if (d && d.length && menu.open) { S.cart = d; S.dirty = true; }
    } catch (e) {}
  }
  function cartLine(l) {
    var c = { itemId: l.itemId, option: l.option || '', qty: l.qty, note: l.note || '' };
    if (l.sweet) c.sweet = l.sweet;
    if (l.ice) c.ice = l.ice;
    if (l.addons && l.addons.length) c.addons = l.addons.map(function (a) { return typeof a === 'object' ? a.id : a; });
    return c;
  }
  /** 跟後端用同一套規則決定規格（見 Core.gs resolveOption_），舊訂單沒選規格時畫面和後端算出來的一樣 */
  function effOption(it, option) {
    if (!it) return option || '';
    try { return resolveOption_(it, option).option; } catch (e) { return option || ''; }
  }
  function saveDraft() {
    try {
      if (S.dirty) localStorage.setItem(draftKey(), JSON.stringify(S.cart));
      else localStorage.removeItem(draftKey());
    } catch (e) {}
  }
  function itemById(id) { return (S.menu.items || []).filter(function (i) { return i.id === id; })[0]; }
  function addonsSum_(ids) {
    var sum = 0;
    (ids || []).forEach(function (id) { var a = itemById(id); if (a) sum += a.price || 0; });
    return sum;
  }
  function addonNames_(ids) {
    return (ids || []).map(function (id) { var a = itemById(id); return a ? a.name : ''; }).filter(function (x) { return x; });
  }
  function unitPrice(it, option, addons) {
    var base;
    try { base = (it.price || 0) + resolveOption_(it, option).add; } catch (e) { base = it.price || 0; }
    return base + addonsSum_(addons);
  }
  function cartTotals() {
    var qty = 0, amt = 0;
    S.cart.forEach(function (l) { var it = itemById(l.itemId); if (!it) return; qty += l.qty; amt += unitPrice(it, l.option, l.addons) * l.qty; });
    return { qty: qty, amount: amt };
  }
  function demoCart() {
    S.cart = [{ itemId: 'i1', option: '', qty: 1, note: '少飯' }, { itemId: 'i8', option: '', qty: 1, note: '' }];
    S.dirty = true;
  }

  /* ---------------- 畫面 ---------------- */
  var renderCount_ = 0;
  function render() {
    renderCount_++;
    if (pickerPending_) dbg_('render #' + renderCount_ + '（照片選擇器可能還開著）');
    document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === S.tab); });
    var old = document.getElementById('bottombar');
    if (old) old.remove();
    if (S.tab === 'admin') return renderAdmin();
    renderOrder();
  }

  function statusChip(m) {
    if (m.open) return '<span class="chip open">開放點餐中</span>';
    return '<span class="chip closed">已截止</span>';
  }
  function remainText(m) {
    var ms = m.cutoff - Date.now();
    if (!m.open || ms <= 0) return '';
    var min = Math.floor(ms / 60000);
    return '（還剩 ' + (min >= 60 ? Math.floor(min / 60) + ' 小時 ' : '') + (min % 60) + ' 分）';
  }

  function renderOrder() {
    var m = S.menu;
    if (!m) {
      $app.innerHTML = staleHtml_() + '<div class="empty"><div class="big">🍽️</div><p>今天還沒有發布菜單</p>' +
        (S.isAdmin ? '<button class="btn primary" data-act="tab" data-tab="admin">去發布菜單</button>' : '<p class="muted">等管理員發布後再回來看看</p>') + '</div>' + myIdLink();
      return;
    }
    syncMenuEntry_();
    var h = staleHtml_() + switcherHtml_() + '<div class="card"><div class="row between">' + statusChip(m) +
      (m.phone ? '<a class="muted small" href="tel:' + esc(m.phone.replace(/[^\d+]/g, '')) + '">📞 ' + esc(m.phone) + '</a>' : '') + '</div>' +
      '<div class="store">' + esc(m.store) + '</div>' +
      '<div class="muted">⏰ ' + esc(m.cutoffText) + ' 截止 ' + remainText(m) + '</div>' +
      (m.note ? '<div class="muted" style="margin-top:4px">📝 ' + esc(m.note) + '</div>' : '') + '</div>';

    if (S.myOrder && !S.dirty) {
      h += '<div class="banner ok">✅ 你的訂單已送出（' + money(S.myOrder.amount) + '）' + (m.open ? '，截止前都可以修改或取消。' : '。') + '</div>';
      h += payCardHtml();
    } else if (S.dirty && m.open) {
      h += '<div class="banner warn">⚠️ 你的訂單有變更還沒送出，記得按下方「送出訂單」。</div>';
    }
    if (!m.open) h += '<div class="banner err">已經截止，不能再點餐或修改。有問題請直接找管理員。</div>';

    var counts = {};
    S.cart.forEach(function (l) { counts[l.itemId] = (counts[l.itemId] || 0) + l.qty; });
    var lastCat = null;
    (m.items || []).forEach(function (it) {
      if (isAddonItem_(it)) return; // 加料不單獨列出，在選品項時勾選
      var cat = it.category || '';
      if (cat !== lastCat) { if (cat) h += '<div class="cat">' + esc(cat) + '</div>'; lastCat = cat; }
      h += '<div class="item"><div class="info"><div class="name">' + esc(it.name) + '</div>' +
        (it.options && it.options.length ? '<div class="opts">' + esc(optionsToText_(it.options)) + '</div>' : '') + '</div>' +
        '<div class="price">' + (it.price === null ? '時價' : money(it.price)) + '</div>' +
        '<button class="addbtn" data-act="pick" data-id="' + esc(it.id) + '"' + (m.open ? '' : ' disabled') + ' aria-label="加入">＋' +
        (counts[it.id] ? '<span class="badge">' + counts[it.id] + '</span>' : '') + '</button></div>';
    });
    var addons = menuAddons_(m.items);
    if (addons.length) {
      h += '<div class="cat">加料</div><p class="muted small" style="margin:0 0 8px">' + esc(addons.map(function (a) { return a.name + ' +' + a.price; }).join('、')) +
        '<br>點' + (m.items.some(function (x) { return !isAddonItem_(x) && isDrinkItem_(x); }) ? '飲料' : '品項') + '時可以勾選加料。</p>';
    }
    $app.innerHTML = h + myIdLink();

    if (S.cart.length || S.myOrder) {
      var t = cartTotals();
      var bar = document.createElement('div');
      bar.id = 'bottombar'; bar.className = 'bottombar';
      bar.innerHTML = '<div class="inner"><div class="sum"><div class="muted small">我的訂單 ' + t.qty + ' 份</div><b>' + money(t.amount) + '</b></div>' +
        '<button class="btn" data-act="cart">查看</button>' +
        (m.open ? '<button class="btn primary" data-act="submit"' + (S.dirty && !S.saving ? '' : ' disabled') + '>' + (S.saving ? '送出中…' : (S.myOrder ? '更新訂單' : '送出訂單')) + '</button>' : '') +
        '</div>';
      document.body.appendChild(bar);
    }
    if (params.get('demo') === 'cart' && !S._demoShown) { S._demoShown = true; openCart(); }
  }

  function myIdLink() {
    return '<p class="muted small" style="text-align:center;margin-top:24px"><a href="#" data-act="myid" style="color:inherit">複製我的 LINE userId（設定管理員用）</a></p>' +
      '<p class="muted ver" style="text-align:center">版本 ' + APP_BUILD + '</p>';
  }

  /* ----- 選品項的底部視窗 ----- */
  var pick = null;
  function openPick(id) {
    var it = itemById(id);
    if (!it) return;
    pick = { it: it, option: defaultOption_(it), qty: 1, note: '', sweet: '', ice: '', drink: isDrinkItem_(it), warn: false,
      addons: [], canAddon: addonAppliesTo_(it, S.menu.items) };
    renderPick();
  }
  function renderPick() {
    var it = pick.it;
    var h = '<div class="sheet"><button class="close" data-act="closeSheet">✕</button><h3>' + esc(it.name) + '</h3>' +
      '<div class="muted">' + (it.price === null ? '時價（金額以店家為準）' : money(it.price)) + '</div>';
    if (it.options && it.options.length) {
      h += '<div class="label">規格</div><div>';
      // 只有「加價規格」（例如只寫 大+10）才多一個「標準」；欄位式規格（麵/粄條/手工麵疙瘩）每個都列在 options 裡，不再多一個標準
      if (hasStandardOption_(it)) h += '<button class="opt' + (pick.option === '' ? ' on' : '') + '" data-act="opt" data-v="">標準</button>';
      it.options.forEach(function (o) {
        h += '<button class="opt' + (pick.option === o.name ? ' on' : '') + '" data-act="opt" data-v="' + esc(o.name) + '">' +
          esc(o.name) + (o.add ? ' ' + (o.add > 0 ? '+' : '') + o.add : '') + '</button>';
      });
      h += '</div>';
    }
    h += '<div class="label">份數</div><div class="qtybox"><button data-act="pq" data-d="-1">−</button><span>' + pick.qty + '</span><button data-act="pq" data-d="1">＋</button></div>';
    // 飲料：甜度、冰塊兩個單選；餐點：沒有快速備註按鈕，只有自己輸入的備註
    if (pick.drink) {
      h += '<div class="label">甜度 <span class="req">（必選）</span></div><div>' + DRINK_SWEET_.map(function (v) {
        return '<button class="opt' + (pick.sweet === v ? ' on' : '') + '" data-act="sweet" data-v="' + esc(v) + '">' + esc(v) + '</button>';
      }).join('') + '</div>';
      h += '<div class="label">冰塊 <span class="req">（必選）</span></div><div>' + DRINK_ICE_.map(function (v) {
        return '<button class="opt' + (pick.ice === v ? ' on' : '') + '" data-act="ice" data-v="' + esc(v) + '">' + esc(v) + '</button>';
      }).join('') + '</div>';
    }
    if (pick.canAddon) {
      h += '<div class="label">加料 <span class="muted small">（可複選）</span></div><div>' + menuAddons_(S.menu.items).map(function (a) {
        return '<button class="opt addon' + (pick.addons.indexOf(a.id) >= 0 ? ' on' : '') + '" data-act="addon" data-v="' + esc(a.id) + '">' +
          esc(a.name) + ' +' + a.price + '</button>';
      }).join('') + '</div>';
    }
    h += '<div class="label">備註（選填）</div><input class="txt" id="pickNote" maxlength="60" placeholder="' + (pick.drink ? '例如：少冰一點、去珍珠' : '例如：少飯、不要香菜') + '" value="' + esc(pick.note) + '">';
    if (pick.drink && pick.warn && !(pick.sweet && pick.ice)) {
      h += '<div class="banner warn" style="margin-top:10px">請先選' + (!pick.sweet ? '「甜度」' : '') + (!pick.sweet && !pick.ice ? '和' : '') + (!pick.ice ? '「冰塊」' : '') + '</div>';
    }
    h += '<button class="btn primary block" style="margin-top:14px" data-act="addLine">加入 ' + money(unitPrice(it, pick.option, pick.addons) * pick.qty) + '</button>';
    h += '<p class="muted small">同一道菜想要不同備註（例如一份少飯、一份正常），請分開加入。</p></div>';
    showSheet(h);
  }
  function showSheet(h) { $sheet.innerHTML = h; $sheet.classList.remove('hidden'); }
  function closeSheet() { $sheet.classList.add('hidden'); $sheet.innerHTML = ''; pick = null; }

  function lineKey_(l) { return l.itemId + '|' + (l.option || '') + '|' + (l.note || '') + '|' + (l.sweet || '') + '|' + (l.ice || '') + '|' + (l.addons || []).join(','); }
  function addLine() {
    var note = cleanText_(document.getElementById('pickNote').value, 60);
    var nl = { itemId: pick.it.id, option: pick.option, qty: pick.qty, note: note };
    if (pick.drink && pick.sweet) nl.sweet = pick.sweet;
    if (pick.drink && pick.ice) nl.ice = pick.ice;
    if (pick.canAddon && pick.addons.length) {
      var order = menuAddons_(S.menu.items).map(function (a) { return a.id; });
      nl.addons = pick.addons.slice().sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); });
    }
    var key = lineKey_(nl);
    var ex = S.cart.filter(function (l) { return lineKey_(l) === key; })[0];
    if (ex) ex.qty = Math.min(50, ex.qty + pick.qty);
    else S.cart.push(nl);
    S.dirty = true; saveDraft();
    closeSheet(); render();
    toast('已加入，記得按「' + (S.myOrder ? '更新訂單' : '送出訂單') + '」');
  }


  /* ---------------- 付款（給點餐的人） ---------------- */
  function loadPayMethods(force) {
    if (S.payLoading || (S.payMethods && !force)) return Promise.resolve();
    S.payLoading = true;
    return api('getPayInfo').then(function (r) {
      S.payLoading = false; S.payMethods = r.methods || [];
      refreshPayUi();
    }).catch(function (e) {
      S.payLoading = false; S.payMethods = S.payMethods || [];
      refreshPayUi();
    });
  }
  function refreshPayUi() {
    if (S.tab === 'order') render();
    else if (S.tab === 'admin' && S.adminView === 'pay') render();
    if ($sheet && !$sheet.classList.contains('hidden') && $sheet.querySelector('[data-paycard]') && S.menu) openCart();
  }
  var STATUS_TEXT = { unpaid: '未付', claimed: '自稱已付', confirmed: '已確認' };

  function payMethodsHtml(methods) {
    return methods.map(function (m) {
      return '<div class="paym"><div class="row between"><b>' + esc(m.label) + '</b>' +
        (m.note ? '<button class="btn sm" data-act="copyNote" data-id="' + esc(m.payId) + '">複製備註</button>' : '') + '</div>' +
        (m.image ? '<img class="payqr" data-act="zoom" data-id="' + esc(m.payId) + '" src="' + esc(m.image) + '" alt="' + esc(m.label) + ' 收款碼">' : '') +
        (m.note ? '<div class="paynote">' + esc(m.note) + '</div>' : '') + '</div>';
    }).join('');
  }

  /** 我要付多少、收款碼、「我付了」按鈕。訂單有未送出的變更時不顯示 */
  function payCardHtml() {
    var o = S.myOrder;
    if (!o || S.dirty || !S.menu) return '';
    var st = o.payStatus || (o.paid ? 'confirmed' : (o.claimedAt ? 'claimed' : 'unpaid'));
    var h = '<div class="paycard" data-paycard="1"><div class="row between"><b style="font-size:16px">💰 付款</b>' +
      '<span class="chip ' + (st === 'confirmed' ? 'open' : (st === 'claimed' ? 'warn' : 'gray')) + '">' + STATUS_TEXT[st] + '</span></div>' +
      '<div class="owe">你要付 <b>' + money(o.amount) + '</b></div>';
    if (st === 'confirmed') {
      h += '<div class="banner ok">✅ 管理員已確認收到款項，謝謝！</div>';
    } else {
      if (S.payMethods === null) h += '<div class="muted small"><span class="spinner inline"></span> 載入收款方式…</div>';
      else if (!S.payMethods.length) h += '<div class="banner warn">管理員還沒有設定收款方式，請直接付給他。</div>';
      else h += payMethodsHtml(S.payMethods);
      if (st === 'claimed') {
        h += '<div class="banner warn">🕓 你在 ' + esc(formatTime_(o.claimedAt)) + ' 說已經付了，等管理員確認。</div>' +
          '<button class="btn block" data-act="claimPaid" data-v="0"' + (S.payBusy ? ' disabled' : '') + '>↩ 我還沒付（取消「我付了」）</button>';
      } else {
        h += '<button class="btn primary block" style="margin-top:10px" data-act="claimPaid" data-v="1"' + (S.payBusy ? ' disabled' : '') + '>✅ 我付了</button>' +
          '<p class="muted small">付款後再按，管理員確認收到款項後會標記為「已確認」。</p>';
      }
    }
    return h + '</div>';
  }

  function claimPaid(claimed) {
    if (S.payBusy || !S.menu) return;
    S.payBusy = true; refreshPayUi();
    api('claimPaid', { menuId: S.menu.menuId, claimed: claimed }).then(function (r) {
      S.payBusy = false; S.myOrder = r.myOrder; syncMenuEntry_();
      refreshPayUi();
      toast(claimed ? '已通知管理員，等他確認收款' : '已取消');
    }).catch(function (e) { S.payBusy = false; refreshPayUi(); toast(e.message, 4000); });
  }

  /* ----- 我的訂單 ----- */
  function openCart() {
    var m = S.menu, t = cartTotals();
    var h = '<div class="sheet"><button class="close" data-act="closeSheet">✕</button><h3>我的訂單</h3>' +
      '<div class="muted">' + esc(m.store) + '・' + esc(m.cutoffText) + ' 截止</div>';
    if (!S.cart.length) h += '<div class="empty">還沒有選任何品項</div>';
    S.cart.forEach(function (l, i) {
      var it = itemById(l.itemId);
      if (!it) return;
      var eo = effOption(it, l.option);
      var an = addonNames_(l.addons);
      var dk = [drinkText_({ sweet: l.sweet, ice: l.ice }), an.length ? '加 ' + an.join('、') : ''].filter(function (x) { return x; }).join(' ');
      h += '<div class="line"><div class="info"><div><b>' + esc(it.name) + '</b>' + (eo ? '（' + esc(eo) + '）' : '') + (dk ? ' <span class="drinktag">' + esc(dk) + '</span>' : '') + '</div>' +
        (l.note ? '<div class="note">備註：' + esc(l.note) + '</div>' : '') +
        '<div class="muted small">' + money(unitPrice(it, l.option, l.addons)) + ' × ' + l.qty + ' = ' + money(unitPrice(it, l.option, l.addons) * l.qty) + '</div></div>' +
        (m.open ? '<div class="qtybox sm"><button data-act="lq" data-i="' + i + '" data-d="-1">−</button><span>' + l.qty + '</span><button data-act="lq" data-i="' + i + '" data-d="1">＋</button></div>' : '<b>×' + l.qty + '</b>') +
        '</div>';
    });
    h += '<div class="row between" style="margin:12px 0"><b>合計 ' + t.qty + ' 份</b><b style="font-size:20px">' + money(t.amount) + '</b></div>';
    if (m.open) {
      h += '<button class="btn primary block" data-act="submit"' + (S.dirty ? '' : ' disabled') + '>' + (S.myOrder ? '更新訂單' : '送出訂單') + '</button>';
      if (S.myOrder) h += '<button class="btn danger block" style="margin-top:8px" data-act="cancelOrder">取消我的整筆訂單</button>';
      if (S.dirty && S.myOrder) h += '<button class="btn block" style="margin-top:8px" data-act="revert">放棄變更，回到已送出的內容</button>';
    }
    h += payCardHtml();
    h += '</div>';
    showSheet(h);
  }

  function submit() {
    if (S.saving) return;
    S.saving = true; render();
    api('saveOrder', { menuId: S.menu.menuId, lines: S.cart }).then(function (r) {
      S.saving = false; S.myOrder = r.myOrder; syncMenuEntry_();
      S.cart = r.myOrder ? r.myOrder.lines.map(cartLine) : [];
      S.dirty = false; saveDraft();
      closeSheet(); render();
      if (r.myOrder) { loadPayMethods(); openCart(); }
      toast(r.myOrder ? '✅ 已送出！付款後記得按「我付了」' : '已清空訂單');
    }).catch(function (e) {
      S.saving = false; render(); toast(e.message, 4000);
    });
  }
  function cancelOrder() {
    if (!confirm('確定要取消你的整筆訂單嗎？')) return;
    api('cancelOrder', { menuId: S.menu.menuId }).then(function () {
      S.myOrder = null; syncMenuEntry_(); S.cart = []; S.dirty = false; saveDraft();
      closeSheet(); render(); toast('已取消你的訂單');
    }).catch(function (e) { toast(e.message, 4000); });
  }

  /* ---------------- 管理 ---------------- */
  function defaultCutoff() {
    var hm = (CFG.DEFAULT_CUTOFF || '10:30').split(':');
    var today = toLocalInput_(Date.now()).slice(0, 10);
    var s = today + 'T' + ('0' + hm[0]).slice(-2) + ':' + ('0' + (hm[1] || '0')).slice(-2);
    if (parseCutoff_(s) <= Date.now() + 10 * 60000) s = toLocalInput_(Date.now() + 60 * 60000);
    return s;
  }
  function loadDraft() {
    try { S.draft = JSON.parse(localStorage.getItem('lunch_admin_draft') || 'null'); } catch (e) {}
    if (!S.draft) S.draft = { store: '', phone: '', note: '', cutoff: '', items: [], pushGroupId: '' };
    if (!S.draft.cutoff || parseCutoff_(S.draft.cutoff) <= Date.now()) S.draft.cutoff = defaultCutoff();
  }
  function saveAdminDraft() { try { localStorage.setItem('lunch_admin_draft', JSON.stringify(S.draft)); } catch (e) {} }

  function enterAdmin() {
    if (!S.draft) loadDraft();
    // bootstrap 剛拿過管理資料（1 分鐘內）就不用再分開抓；只有統計頁要另外讀
    if (S.adminLoadedAt && Date.now() - S.adminLoadedAt < 60000) {
      if (S.adminView === 'summary') loadSummary();
    } else {
      api('listGroups').then(function (r) { S.groups = r.groups || []; if (S.tab === 'admin') render(); }).catch(function () {});
      loadMenus();
      loadStores();
      loadPayMethods(true);
    }
    if (!S.storeEdit) {
      try { var se = JSON.parse(localStorage.getItem('lunch_store_edit') || 'null'); if (se) S.storeEdit = se; } catch (e) {}
    }
  }
  function loadMenus() {
    return api('listMenus').then(function (r) {
      S.menus = r.menus || [];
      if (!S.sumMenuId && S.menus[0]) S.sumMenuId = (S.menus.filter(function (m) { return m.open; })[0] || S.menus[0]).menuId;
      if (S.adminView === 'summary') loadSummary();
      else if (S.tab === 'admin') render();
    }).catch(function (e) { toast(e.message, 4000); });
  }
  function loadSummary() {
    if (!S.sumMenuId) { render(); return; }
    S.sumLoading = true; render();
    api('getSummary', { menuId: S.sumMenuId }).then(function (r) {
      S.sumLoading = false; S.sum = r; render();
    }).catch(function (e) { S.sumLoading = false; render(); toast(e.message, 4000); });
  }

  function renderAdmin() {
    var h = '<div class="seg">' + [['publish', '發布菜單'], ['stores', '常用店家'], ['summary', '統計收錢'], ['pay', '收款方式']].map(function (v) {
      return '<button data-act="aview" data-v="' + v[0] + '" class="' + (S.adminView === v[0] ? 'on' : '') + '">' + v[1] + '</button>';
    }).join('') + '</div>';
    h += S.adminView === 'publish' ? publishHtml() : (S.adminView === 'stores' ? storesHtml() : (S.adminView === 'pay' ? payAdminHtml() : summaryHtml()));
    h += '<p class="muted ver" style="text-align:center">版本 ' + APP_BUILD + '</p>';
    $app.innerHTML = h;
  }

  function itemsEditorHtml_(items, scope) {
    var sc = scope ? ' data-scope="' + scope + '"' : '';
    var h = '<div class="card"><h2>' + (scope === 'store' ? '品項' : '② 核對品項') + '（' + items.length + '）</h2>';
    if (!items.length) h += '<p class="muted">還沒有品項。可以用 AI 辨識，或按下面按鈕手動新增。</p>';
    items.forEach(function (it, i) {
      h += '<div class="edit-item"><div class="r1">' +
        '<input class="txt" data-edit="name" data-i="' + i + '"' + sc + ' placeholder="品名" value="' + esc(it.name) + '">' +
        '<input class="txt" data-edit="price" data-i="' + i + '"' + sc + ' inputmode="numeric" placeholder="價格" value="' + (it.price == null ? '' : esc(it.price)) + '">' +
        '<button class="iconbtn" data-act="delItem" data-i="' + i + '"' + sc + ' aria-label="刪除">🗑</button></div>' +
        '<div class="r2"><input class="txt" data-edit="category" data-i="' + i + '"' + sc + ' placeholder="分類" value="' + esc(it.category || '') + '">' +
        '<input class="txt" data-edit="optionsText" data-i="' + i + '"' + sc + ' placeholder="規格，例如：麵, 粄條, 手工麵疙瘩+10" value="' + esc(it.optionsText || '') + '"></div>' +
        '<div class="chkrow"><label class="drinkchk"><input type="checkbox" data-drink="1" data-i="' + i + '"' + sc + (draftIsDrink_(it) ? ' checked' : '') + '> 🥤 飲料（點餐時可選甜度、冰塊）</label>' +
        '<label class="drinkchk"><input type="checkbox" data-addon="1" data-i="' + i + '"' + sc + (draftIsAddon_(it) ? ' checked' : '') + '> 🧋 加料（不單點，點餐時勾選加在品項上）</label></div></div>';
    });
    h += '<button class="btn block" data-act="addItem"' + sc + '>＋ 新增品項</button>' +
      (items.length ? '<button class="btn danger sm" style="margin-top:8px" data-act="clearItems"' + sc + '>清空全部品項</button>' : '') + '</div>';
    return h;
  }
  /** 編輯器裡的品項是不是加料：管理員勾過就用勾的，沒勾過就看分類（加料／配料／加購） */
  function draftIsAddon_(it) {
    var b = typeof it.isAddon === 'boolean' ? it.isAddon : null;
    return b !== null ? b : guessAddon_(it.name, it.category);
  }
  /** 編輯器裡的品項是不是飲料：管理員勾過就用勾的，沒勾過就用關鍵字猜 */
  function draftIsDrink_(it) {
    var b = typeof it.isDrink === 'boolean' ? it.isDrink : null;
    return b !== null ? b : guessDrink_(it.name, it.category);
  }
  function editTarget_(scope) { return scope === 'store' ? S.storeEdit : S.draft; }
  function saveEditTarget_(scope) { if (scope === 'store') saveStoreEdit(); else saveAdminDraft(); }
  function itemsFromDraft_(list) {
    return normalizeItems_((list || []).map(function (it) {
      return { name: it.name, price: it.price === '' ? null : it.price, category: it.category, options: parseOptionsText_(it.optionsText), isDrink: typeof it.isDrink === 'boolean' ? it.isDrink : undefined, isAddon: typeof it.isAddon === 'boolean' ? it.isAddon : undefined };
    }));
  }

  function publishHtml() {
    var d = S.draft, h = '';
    if (S.published) {
      h += '<div class="card"><h2>🎉 已發布「' + esc(S.published.store) + '」</h2>' +
        (S.publishedPush ? '<div class="banner ' + (S.publishedPush.ok ? 'ok">已推播到群組' : 'err">' + esc(S.publishedPush.error)) + '</div>' : '') +
        '<p class="muted">接下來把點餐連結給大家（以下兩種都不會用到推播額度）：</p>' +
        '<button class="btn primary block" data-act="share">用我的 LINE 分享到群組</button>' +
        '<button class="btn block" style="margin-top:8px" data-act="copyLink">複製點餐連結</button>' +
        '<p class="muted small">或在群組輸入「今日菜單」，機器人會回覆所有開放中菜單的點餐按鈕。</p>' +
        '<p class="muted small">其他開放中的菜單不受影響，大家在點餐頁上方可以切換（例如便當＋飲料）。</p>' +
        '<button class="btn block" style="margin-top:8px" data-act="newDraft">再發布另一份菜單</button></div>';
      var ps = S.publishedStore;
      if (ps) {
        var same = findStoreByName_(ps.store);
        h += '<div class="card"><h2>⭐ 常用店家</h2>';
        if (S.savedStoreMsg) h += '<div class="banner ok">' + esc(S.savedStoreMsg) + (S.storeSaving ? ' <span class="muted small"><span class="spinner inline"></span> 同步中…</span>' : '') + '</div>' +
          '<div class="storechips"><span class="btn sm">' + (S.storeSaving ? '<span class="spinner inline"></span> ' : '⭐ ') + esc(S.publishedStore.store) + '</span></div>';
        else if (same) {
          h += '<p class="muted">常用店家裡已經有「' + esc(same.name) + '」（' + same.itemCount + ' 項，更新於 ' + esc(same.updatedText) + '）。</p>' +
            '<button class="btn block" data-act="savePublishedStore" data-mode="replace">用這次的菜單更新「' + esc(same.name) + '」</button>' +
            '<button class="btn block" style="margin-top:8px" data-act="savePublishedStore" data-mode="merge">合併到「' + esc(same.name) + '」（同名品項更新價格，新品項加在後面）</button>';
        } else {
          h += '<p class="muted">把這家存成常用店家，下次不用再拍照。</p>' +
            '<button class="btn block" data-act="savePublishedStore" data-mode="replace">⭐ 存成常用店家</button>';
        }
        h += '</div>';
      }
      return h;
    }
    if (S.stores.length) {
      h += '<div class="card"><h2>⭐ 常用店家</h2><div class="storechips">' + S.stores.map(function (st) {
        return '<button class="btn sm" data-act="useStore" data-id="' + esc(st.storeId) + '">' + esc(st.name) + ' <span class="muted small">' + st.itemCount + ' 項</span></button>';
      }).join('') + '</div><p class="muted small">點一下就帶入那家的菜單，只要設定截止時間就能發布。</p></div>';
    }
    h += '<div class="card"><h2>① 拍菜單，讓 AI 辨識</h2>' +
      '<label class="btn primary block" for="photoInput">📷 拍照或選照片</label>' +
      photoStatusHtml_('') +
      (S.photo && !S.photoLoading ? '<img class="photo" src="' + S.photo.dataUrl + '" alt="菜單照片">' : '') +
      (S.extractError ? '<div class="banner err detail">' + esc(S.extractError) + '</div>' : '') +
      (S.photo && !S.photoLoading ? '<button class="btn block" data-act="extract"' + (S.extracting ? ' disabled' : '') + '>' +
        (S.extracting ? '<span class="spinner inline"></span> <span id="extractProgress">' + extractProgressText() + '</span>' : '🤖 用 AI 辨識這張照片') + '</button>' : '') +
      '<p class="muted small">照片會先在手機上縮小再上傳。AI 可能會看錯，請務必核對下面的品項和價格。</p>' +
      debugPanelHtml_() + '</div>';

    h += itemsEditorHtml_(d.items, '');
    h += '<div class="card"><h2>③ 店家與截止時間</h2>' +
      '<div class="label">店名 *</div><input class="txt" data-field="store" maxlength="40" value="' + esc(d.store) + '" placeholder="例如：好味便當">' +
      '<div class="label">店家電話（選填）</div><input class="txt" data-field="phone" inputmode="tel" maxlength="30" value="' + esc(d.phone) + '">' +
      '<div class="label">點餐截止時間 *</div><input class="txt" type="datetime-local" data-field="cutoff" value="' + esc(d.cutoff) + '">' +
      '<div class="label">給大家的備註（選填）</div><input class="txt" data-field="note" maxlength="100" value="' + esc(d.note) + '" placeholder="例如：12:00 送到 3 樓">' +
      '<div class="label">發布後推播到群組？</div><select class="txt" data-field="pushGroupId"><option value="">不推播（建議，省額度）</option>' +
      S.groups.map(function (g) { return '<option value="' + esc(g.groupId) + '"' + (d.pushGroupId === g.groupId ? ' selected' : '') + '>推播到：' + esc(g.name) + '</option>'; }).join('') +
      '</select><p class="muted small">推播會用掉 LINE 免費額度，群組有幾個人就算幾則。不推播的話，可以用「分享」按鈕或在群組輸入「今日菜單」，都不用錢。' +
      (S.groups.length ? '' : '<br>（機器人還沒加入任何群組，或群組裡還沒人說過話。）') + '</p>' +
      '<button class="btn primary block" style="margin-top:10px" data-act="publish"' + (S.publishing ? ' disabled' : '') + '>' + (S.publishing ? '發布中…' : '🚀 發布今日菜單') + '</button></div>';
    return h;
  }

  function summaryHtml() {
    var h = '<div class="card"><div class="row"><select class="txt" id="sumMenu" style="flex:1">' +
      (S.menus.length ? '' : '<option>（還沒有菜單）</option>') +
      S.menus.map(function (m) {
        return '<option value="' + esc(m.menuId) + '"' + (m.menuId === S.sumMenuId ? ' selected' : '') + '>' + esc(m.cutoffText + ' ' + m.store + (m.open ? '（開放中）' : '')) + '</option>';
      }).join('') + '</select><button class="btn sm" data-act="refresh">↻ 重新整理</button></div></div>';
    if (S.sumLoading && !S.sum) return h + '<div class="loading"><div class="spinner"></div>統計中…</div>';
    var r = S.sum;
    if (!r || !r.menu) return h + '<div class="empty">還沒有資料</div>';
    var m = r.menu, s = r.summary;
    h += '<div class="card"><div class="row between">' + statusChip(m) + '<span class="muted small">' + esc(m.cutoffText) + ' 截止</span></div>' +
      '<div class="store">' + esc(m.store) + '</div>' +
      '<div class="grid3" style="margin:10px 0">' +
      '<div class="stat"><b>' + s.totalQty + '</b><span>總份數</span></div>' +
      '<div class="stat"><b>' + s.personCount + '</b><span>點餐人數</span></div>' +
      '<div class="stat"><b>' + money(s.grandTotal) + '</b><span>總金額</span></div>' +
      '<div class="stat st-ok"><b>' + money(s.confirmedTotal) + '</b><span>✅ 已確認收款（' + s.paidCount + ' 人）</span></div>' +
      '<div class="stat st-warn"><b>' + money(s.claimedTotal) + '</b><span>🕓 自稱已付（' + s.claimedCount + ' 人）</span></div>' +
      '<div class="stat st-none"><b>' + money(s.noneTotal) + '</b><span>⬜ 未付（' + s.noneCount + ' 人）</span></div></div>' +
      '<div class="muted small" style="margin:-4px 0 10px">還沒確認收到的總額：<b>' + money(s.unpaidTotal) + '</b></div>' +
      (m.open
        ? '<button class="btn danger block" data-act="closeMenu">⏹ 現在結單（停止點餐）</button>'
        : '<button class="btn block" data-act="reopen">↩️ 重新開放點餐</button>') +
      '<div class="row" style="margin-top:8px"><button class="btn sm" data-act="share">分享點餐連結</button>' +
      (S.groups.length ? '<button class="btn sm" data-act="pushAgain">推播到群組</button>' : '') + '</div></div>';

    h += '<div class="card"><h2>📞 打給店家用</h2><pre class="calltext">' + esc(r.callText) + '</pre>' +
      '<div class="row"><button class="btn primary sm" data-act="copyCall">複製文字</button>' +
      (m.phone ? '<a class="btn sm" href="tel:' + esc(m.phone.replace(/[^\d+]/g, '')) + '">撥打 ' + esc(m.phone) + '</a>' : '') + '</div></div>';

    h += '<div class="card"><h2>🍱 品項統計</h2>';
    if (!s.items.length) h += '<p class="muted">還沒有人點餐</p>';
    s.items.forEach(function (g) {
      h += '<div class="agg"><div class="top"><span>' + esc(g.label) + '</span><span><span class="qty">×' + g.qty + '</span> <span class="muted small">' + money(g.subtotal) + '</span></span></div><ul>';
      g.notes.forEach(function (n) {
        h += '<li>' + (n.note ? '<b>' + esc(n.note) + '</b>' : '無備註') + ' ×' + n.qty + ' <span class="who">（' + esc(n.people.join('、')) + '）</span></li>';
      });
      h += '</ul></div>';
    });
    h += '</div>';

    h += '<div class="card"><h2>👥 每人明細・收錢</h2>';
    if (!s.people.length) h += '<p class="muted">還沒有人點餐</p>';
    s.people.forEach(function (p) {
      var st = p.payStatus || (p.paid ? 'confirmed' : 'unpaid');
      var when = st === 'confirmed' ? (p.confirmedAt ? '確認於 ' + formatTime_(p.confirmedAt) : '') : (st === 'claimed' && p.claimedAt ? '按「我付了」於 ' + formatTime_(p.claimedAt) : '');
      h += '<div class="person2 pst-' + st + '"><div class="info"><div class="row between"><span class="nm">' + esc(p.name) +
        ' <span class="chip ' + (st === 'confirmed' ? 'open' : (st === 'claimed' ? 'warn' : 'gray')) + '">' + STATUS_TEXT[st] + '</span></span><b>' + money(p.amount) + '</b></div>' +
        '<div class="muted">' + p.lines.map(function (l) {
          return esc(lineLabel_(l)) + ' ×' + l.qty + (l.note ? '（' + esc(l.note) + '）' : '');
        }).join('、') + '</div>' + (when ? '<div class="muted small">' + esc(when) + '</div>' : '') + '</div>' +
        (st === 'confirmed'
          ? '<button class="btn sm" data-act="confirmPay" data-uid="' + esc(p.userId) + '" data-v="0">取消確認</button>'
          : '<button class="btn primary sm" data-act="confirmPay" data-uid="' + esc(p.userId) + '" data-v="1">確認收款</button>') + '</div>';
    });
    if (s.people.length) {
      h += '<p class="muted small">已確認 ' + money(s.confirmedTotal) + '，自稱已付待確認 ' + money(s.claimedTotal) + '，未付 ' + money(s.noneTotal) + '。收到錢（或同事說已付、你查過帳）再按「確認收款」。</p>' +
        '<div class="row"><button class="btn sm" data-act="shareUnpaid">分享未付名單到群組</button><button class="btn sm" data-act="copyUnpaid">複製未付名單</button></div>';
    }
    if (s.hasUnknownPrice) h += '<p class="banner warn">有品項沒有標價（時價），金額以 $0 計算，請自己補收。</p>';
    h += '</div>';
    return h;
  }

  /**
   * 讀照片並縮小成 JPEG。iPhone（LINE 內建瀏覽器）偶爾第一次讀不到圖，所以：
   *   1. 優先用 createImageBitmap（比較穩，也會處理照片方向）
   *   2. 不行再用 <img> + blob 網址
   *   3. 再不行用 FileReader 讀成 data URL
   *   每一種都有逾時，失敗會自動換下一種，不會「什麼都沒發生」。
   */
  function withTimeout_(promise, ms, msg) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; reject(new Error(msg || 'timeout')); } }, ms);
      promise.then(function (v) { if (!done) { done = true; clearTimeout(t); resolve(v); } },
        function (e) { if (!done) { done = true; clearTimeout(t); reject(e); } });
    });
  }
  function drawToJpeg_(src, sw, sh, max, quality) {
    var scale = Math.min(1, max / Math.max(sw, sh));
    var w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(src, 0, 0, w, h);
    var dataUrl = c.toDataURL('image/jpeg', quality || 0.8);
    if (!dataUrl || dataUrl.length < 100 || dataUrl.indexOf('data:image/jpeg') !== 0) throw new Error('empty');
    return { dataUrl: dataUrl, base64: dataUrl.split(',')[1] };
  }
  function decodeViaBitmap_(file, max) {
    if (typeof window.createImageBitmap !== 'function') return Promise.reject(new Error('no bitmap'));
    return withTimeout_(window.createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return window.createImageBitmap(file); }), 15000, 'bitmap timeout')
      .then(function (bmp) {
        try { return drawToJpeg_(bmp, bmp.width, bmp.height, max); }
        finally { if (bmp.close) bmp.close(); }
      });
  }
  function decodeViaImg_(src, max, revoke) {
    return withTimeout_(new Promise(function (resolve, reject) {
      var img = new Image();
      var finish = function () {
        if (!img.naturalWidth || !img.naturalHeight) { reject(new Error('empty image')); return; }
        try { resolve(drawToJpeg_(img, img.naturalWidth, img.naturalHeight, max)); } catch (e) { reject(e); }
      };
      img.onload = function () {
        if (img.decode) img.decode().then(finish, finish); else finish();
      };
      img.onerror = function () { reject(new Error('img error')); };
      img.src = src;
    }), 15000, 'img timeout').then(function (v) { if (revoke) revoke(); return v; }, function (e) { if (revoke) revoke(); throw e; });
  }
  function decodeViaObjectUrl_(file, max) {
    if (!window.URL || !URL.createObjectURL) return Promise.reject(new Error('no object url'));
    var url = URL.createObjectURL(file);
    return decodeViaImg_(url, max, function () { URL.revokeObjectURL(url); });
  }
  function decodeViaFileReader_(file, max) {
    return withTimeout_(new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result)); };
      fr.onerror = function () { reject(new Error('read error')); };
      fr.readAsDataURL(file);
    }), 15000, 'reader timeout').then(function (dataUrl) { return decodeViaImg_(dataUrl, max); });
  }
  /** 把 File 內容複製成新的 Blob，避免之後清空 input 導致原檔失效 */
  function snapshotFile_(file) {
    if (!file.arrayBuffer) return Promise.resolve(file);
    return withTimeout_(file.arrayBuffer(), 20000, '讀取照片內容逾時').then(function (buf) {
      dbg_('照片內容已複製到記憶體 ' + Math.round(buf.byteLength / 1024) + 'KB');
      return new Blob([buf], { type: file.type || 'image/jpeg' });
    }).catch(function (e) { dbg_('複製照片內容失敗，改用原檔：' + e.message); return file; });
  }

  function resizeImage(file, max) {
    var errs = [];
    dbg_('解碼開始：' + dbgFile_(file));
    return decodeViaBitmap_(file, max).then(function (v) { dbg_('解碼成功（createImageBitmap）'); return v; })
      .catch(function (e) { errs.push('bitmap:' + e.message); dbg_('createImageBitmap 失敗：' + e.message + ' → 改用 blob 網址'); return decodeViaObjectUrl_(file, max); })
      .then(function (v) { if (!errs.length) return v; dbg_('解碼成功（blob 網址）'); return v; })
      .catch(function (e) { errs.push('url:' + e.message); dbg_('blob 網址失敗：' + e.message + ' → 改用 FileReader'); return decodeViaFileReader_(file, max); })
      .then(function (v) { if (errs.length === 2) dbg_('解碼成功（FileReader）'); return v; })
      .catch(function (e) {
        errs.push('reader:' + e.message);
        dbg_('三種解碼都失敗：' + errs.join('；'));
        var type = (file && file.type) || '未知格式';
        var err = new Error('讀不到這張照片（' + type + '）。請再選一次，或改用「照片圖庫」裡的 JPG 照片');
        err.detail = errs.join('；');
        throw err;
      });
  }

  function photoStatusHtml_(scope) {
    var loading = scope === 'store' ? S.storePhotoLoading : S.photoLoading;
    var err = scope === 'store' ? S.storePhotoError : S.photoError;
    if (loading) return '<div class="banner info"><span class="spinner inline"></span> 讀取照片中…（iPhone 第一次可能要幾秒）</div>';
    if (err) return '<div class="banner err">⚠️ ' + esc(err) + '</div>';
    return '';
  }
  var photoSeq_ = { '': 0, store: 0 };
  var lastPhotoSig_ = '', lastPhotoSigAt_ = 0;
  /** 選好照片：立刻清空 input（同一張再選也會觸發 change）、顯示讀取中、讀好才顯示預覽並開始辨識 */
  function handlePhotoPicked_(input) {
    var scope = input.id === 'storePhotoInput' ? 'store' : '';
    var file = input.files && input.files[0];
    if (!file) return;
    // 同一個檔案可能同時收到 change、input、回到頁面檢查，只處理一次
    var sig = input.id + '|' + file.name + '|' + file.size + '|' + file.lastModified;
    if (sig === lastPhotoSig_ && Date.now() - lastPhotoSigAt_ < 8000) { dbg_('同一個檔案重複通知，略過'); return; }
    lastPhotoSig_ = sig; lastPhotoSigAt_ = Date.now();
    pickerPending_ = false;
    dbg_('收到照片：' + input.id + ' files=' + input.files.length + ' ' + dbgFile_(file));
    if (scope === 'store' && !S.storeEdit) return;
    var seq = ++photoSeq_[scope];
    if (scope === 'store') { S.storePhotoLoading = true; S.storePhotoError = ''; }
    else { S.photoLoading = true; S.photoError = ''; }
    render();
    // 先把照片內容複製到記憶體，再清空欄位：清空 input 在某些 iOS 版本會讓原本的 File 失效
    snapshotFile_(file).then(function (safeFile) {
      try { input.value = ''; } catch (e) {}
      return resizeImage(safeFile, 1600);
    }).then(function (p) {
      if (seq !== photoSeq_[scope]) { dbg_('已經又選了別張，丟棄這張的結果'); return; }
      dbg_('預覽準備好，大小 ' + Math.round(p.dataUrl.length / 1024) + 'KB（文字）');
      if (scope === 'store') {
        S.storePhotoLoading = false;
        if (!S.storeEdit) return;
        S.storeEdit.photo = p; S.storeEdit.recognized = null; render(); storeExtract();
      } else {
        S.photoLoading = false; S.photo = p; persistPhoto_(); render(); extract();
      }
    }).catch(function (e) {
      if (seq !== photoSeq_[scope]) return;
      dbg_('處理照片失敗：' + e.message + (e.detail ? '（' + e.detail + '）' : ''));
      if (scope === 'store') { S.storePhotoLoading = false; S.storePhotoError = e.message; }
      else { S.photoLoading = false; S.photoError = e.message; }
      lastPhotoSig_ = ''; // 讀失敗的話，同一張再選一次還可以再試
      render();
      toast(e.message, 5000);
    });
  }

  function extractProgressText() {
    var sec = S.extractStart ? Math.floor((Date.now() - S.extractStart) / 1000) : 0;
    return 'AI 辨識中，大約需要 10～30 秒（已經過 ' + sec + ' 秒）' + (sec >= 45 ? '，還在處理，請再等一下…' : '');
  }
  var extractTimer = null;
  function startExtractProgress() {
    S.extractStart = Date.now();
    clearInterval(extractTimer);
    extractTimer = setInterval(function () {
      var el = document.getElementById('extractProgress');
      if (!el || !S.extracting) { clearInterval(extractTimer); return; }
      el.textContent = extractProgressText();
    }, 1000);
  }
  function stopExtractProgress() { clearInterval(extractTimer); S.extracting = false; }

  function extract() {
    if (!S.photo || S.extracting) return;
    S.extracting = true; S.extractError = ''; startExtractProgress(); render();
    api('extractMenu', { imageBase64: S.photo.base64, mimeType: 'image/jpeg' }).then(function (r) {
      stopExtractProgress();
      var res = r.result || {};
      if (S.draft.items.length && !confirm('要用 AI 辨識的結果取代目前的 ' + S.draft.items.length + ' 個品項嗎？\n（按「取消」會加在後面）')) {
        S.draft.items = S.draft.items.concat(toDraftItems(res.items));
      } else {
        S.draft.items = toDraftItems(res.items);
      }
      if (!S.draft.store && res.store) S.draft.store = res.store;
      if (!S.draft.phone && res.phone) S.draft.phone = res.phone;
      saveAdminDraft(); render();
      toast('辨識到 ' + (res.items || []).length + ' 個品項，請核對價格');
    }).catch(function (e) { stopExtractProgress(); S.extractError = e.message; render(); toast('AI 辨識失敗，原因顯示在照片下方', 4000); });
  }
  function toDraftItems(items) {
    return (items || []).map(function (it) {
      return { name: it.name, price: it.price, category: it.category || '', optionsText: optionsToText_(it.options), isDrink: typeof it.isDrink === 'boolean' ? it.isDrink : undefined, isAddon: typeof it.isAddon === 'boolean' ? it.isAddon : undefined };
    });
  }

  function publish() {
    var d = S.draft;
    var items = d.items.map(function (it) {
      return { name: it.name, price: it.price === '' ? null : it.price, category: it.category, options: parseOptionsText_(it.optionsText), isDrink: typeof it.isDrink === 'boolean' ? it.isDrink : undefined, isAddon: typeof it.isAddon === 'boolean' ? it.isAddon : undefined };
    });
    var clean = normalizeItems_(items);
    if (!clean.length) return toast('請至少輸入一個品項');
    if (!cleanText_(d.store)) return toast('請填店名');
    if (!d.cutoff) return toast('請設定截止時間');
    if (parseCutoff_(d.cutoff) <= Date.now()) return toast('截止時間要晚於現在');
    var noPrice = clean.filter(function (i) { return i.price === null; }).length;
    var gname = d.pushGroupId ? (S.groups.filter(function (g) { return g.groupId === d.pushGroupId; })[0] || {}).name : '';
    if (!confirm('確定發布「' + d.store + '」？\n共 ' + clean.length + ' 個品項' + (noPrice ? '（' + noPrice + ' 個沒有價格）' : '') +
      '\n截止：' + formatTime_(parseCutoff_(d.cutoff)) + (gname ? '\n會推播到：' + gname : ''))) return;
    S.publishing = true; render();
    api('publishMenu', { store: d.store, phone: d.phone, note: d.note, cutoff: d.cutoff, items: clean, pushGroupId: d.pushGroupId }).then(function (r) {
      S.publishing = false;
      S.published = r.menu; S.publishedPush = r.push;
      S.publishedStore = { store: cleanText_(d.store, 40), phone: cleanText_(d.phone, 30), items: clean };
      S.savedStoreMsg = '';
      S.sumMenuId = r.menu.menuId;
      try { localStorage.setItem(LAST_MENU_KEY, r.menu.menuId); } catch (e) {}
      syncMenuEntry_(); setMenu(r.menu, null); reloadMenus_();
      S.draft = null; S.photo = null; persistPhoto_(); try { localStorage.removeItem('lunch_admin_draft'); } catch (e) {}
      loadDraft(); loadMenus(); render();
    }).catch(function (e) { S.publishing = false; render(); toast(e.message, 5000); });
  }

  function share() {
    var m = (S.adminView === 'summary' && S.sum && S.sum.menu) || S.published || S.menu;
    var text = '🍱 今日午餐：' + (m ? m.store : '') + '\n⏰ ' + (m ? m.cutoffText : '') + ' 截止\n👉 點這裡點餐：' + liffUrl(m && m.menuId);
    if (!MOCK && window.liff && liff.isApiAvailable && liff.isApiAvailable('shareTargetPicker')) {
      liff.shareTargetPicker([{ type: 'text', text: text }]).then(function (res) {
        if (res) toast('已分享');
      }).catch(function () { copyText(text); });
    } else {
      copyText(text);
      toast('已複製點餐訊息，貼到 LINE 群組就好');
    }
  }

  function closeMenu() {
    if (!confirm('確定現在結單？結單後大家就不能再點或修改。')) return;
    api('closeMenu', { menuId: S.sumMenuId }).then(function () { toast('已結單'); refreshAfterStatus(); }).catch(function (e) { toast(e.message, 4000); });
  }
  function reopen() {
    var def = toLocalInput_(Date.now() + 30 * 60000).replace('T', ' ');
    var v = prompt('新的截止時間（格式：' + def + '）', def);
    if (!v) return;
    api('reopenMenu', { menuId: S.sumMenuId, cutoff: v.trim() }).then(function () { toast('已重新開放'); refreshAfterStatus(); }).catch(function (e) { toast(e.message, 4000); });
  }
  function refreshAfterStatus() {
    loadMenus();
    reloadMenus_();
  }
  function pushAgain() {
    var g = S.groups[0];
    if (S.groups.length > 1) {
      var names = S.groups.map(function (x, i) { return (i + 1) + '. ' + x.name; }).join('\n');
      var n = parseInt(prompt('要推播到哪個群組？輸入數字：\n' + names, '1'), 10);
      g = S.groups[n - 1];
    }
    if (!g) return;
    if (!confirm('推播會用掉免費額度（群組有幾個人就算幾則），確定推播到「' + g.name + '」？')) return;
    api('pushMenu', { menuId: S.sumMenuId, groupId: g.groupId }).then(function (r) {
      toast(r.push && r.push.ok ? '已推播' : (r.push && r.push.error) || '推播失敗', 4000);
    }).catch(function (e) { toast(e.message, 4000); });
  }



  /* ---------------- 管理：確認收款、未付名單 ---------------- */
  function recomputePayTotals_(sm) {
    var conf = 0, claimed = 0, c1 = 0, c2 = 0, c3 = 0;
    sm.people.forEach(function (p) {
      if (p.payStatus === 'confirmed') { conf += p.amount; c1++; }
      else if (p.payStatus === 'claimed') { claimed += p.amount; c2++; }
      else c3++;
      p.paid = p.payStatus === 'confirmed';
    });
    sm.confirmedTotal = sm.paidTotal = conf; sm.claimedTotal = claimed; sm.noneTotal = sm.grandTotal - conf - claimed;
    sm.paidCount = c1; sm.claimedCount = c2; sm.noneCount = c3; sm.unpaidTotal = sm.grandTotal - conf;
  }
  function confirmPay(uid, paid) {
    var sm = S.sum && S.sum.summary;
    var p = sm && sm.people.filter(function (x) { return x.userId === uid; })[0];
    if (!p) return;
    var prev = { payStatus: p.payStatus, confirmedAt: p.confirmedAt };
    p.payStatus = paid ? 'confirmed' : (p.claimedAt ? 'claimed' : 'unpaid');
    p.confirmedAt = paid ? Date.now() : 0;
    recomputePayTotals_(sm); render();
    api('setPaid', { menuId: S.sumMenuId, userId: uid, paid: paid }).catch(function (e) {
      p.payStatus = prev.payStatus; p.confirmedAt = prev.confirmedAt; recomputePayTotals_(sm); render();
      toast('儲存失敗：' + e.message, 4000);
    });
  }
  function unpaidText() {
    var r = S.sum;
    return buildUnpaidText_(r.menu, r.summary) + (r.summary.noneCount || r.summary.claimedCount ? '\n👉 到點餐頁「我的訂單」看收款碼，付完按「我付了」：' + liffUrl(r.menu && r.menu.menuId) : '');
  }
  function shareUnpaid() {
    var text = unpaidText();
    if (!MOCK && window.liff && liff.isApiAvailable && liff.isApiAvailable('shareTargetPicker')) {
      liff.shareTargetPicker([{ type: 'text', text: text }]).then(function (res) { if (res) toast('已分享'); })
        .catch(function () { copyText(text); });
    } else { copyText(text); toast('已複製未付名單，貼到 LINE 群組就好'); }
  }

  /* ---------------- 管理：收款方式設定 ---------------- */
  function payAdminHtml() {
    var e = S.payEdit;
    if (e) {
      var img = e.removeImage ? '' : e.image;
      return '<div class="card"><div class="row between"><h2 style="margin:0">' + (e.payId ? '編輯收款方式' : '新增收款方式') + '</h2>' +
        '<button class="btn sm" data-act="payBack">← 回列表</button></div>' +
        '<div class="label">名稱 *（大家會看到）</div><input class="txt" data-pfield="label" maxlength="20" value="' + esc(e.label) + '" placeholder="例如：LINE Pay、街口、玉山銀行">' +
        '<div class="label">收款圖片（QR code）</div>' +
        '<label class="btn block" for="payImageInput">📷 選擇或拍攝圖片</label>' +
        (img ? '<img class="payqr" src="' + esc(img) + '" alt="預覽"><button class="btn danger sm" data-act="payRemoveImage">移除圖片</button>' : '<p class="muted small">建議直接用 App 裡「收款碼」的截圖，網頁會自動縮小。只剩 QR code 最清楚。</p>') +
        '<div class="label">備註（選填，例如銀行帳號、轉帳說明）</div>' +
        '<textarea class="txt" data-pfield="note" rows="3" maxlength="300" placeholder="例如：玉山銀行 808\n帳號 0123-456-789012">' + esc(e.note) + '</textarea>' +
        '<button class="btn primary block" style="margin-top:12px" data-act="paySave"' + (S.payBusy ? ' disabled' : '') + '>' + (S.payBusy ? '儲存中…' : '💾 儲存') + '</button>' +
        (e.payId ? '<button class="btn danger block" style="margin-top:8px" data-act="payDelete">🗑 刪除這個收款方式</button>' : '') + '</div>';
    }
    var h = '<div class="card"><div class="row between"><h2 style="margin:0">💳 收款方式（' + (S.payMethods ? S.payMethods.length : 0) + '）</h2>' +
      '<button class="btn primary sm" data-act="payNew">＋ 新增</button></div>' +
      '<p class="muted small">同事送出訂單後，會看到這裡設定的收款碼和「我付了」按鈕。圖片和備註會一直保留，每天不用重新設定。</p>';
    if (S.payMethods === null) h += '<div class="loading"><div class="spinner"></div>載入中…</div>';
    else if (!S.payMethods.length) h += '<div class="empty"><div class="big">💳</div>還沒有收款方式<br><span class="small">新增 LINE Pay、街口或銀行轉帳的 QR code。</span></div>';
    else S.payMethods.forEach(function (m) {
      h += '<div class="store-row">' + (m.image ? '<img class="paythumb" src="' + esc(m.image) + '" alt="">' : '<div class="paythumb none">🏦</div>') +
        '<div class="info"><div class="nm">' + esc(m.label) + '</div>' + (m.note ? '<div class="muted small" style="white-space:pre-line">' + esc(m.note) + '</div>' : '') + '</div>' +
        '<button class="btn sm" data-act="payEdit" data-id="' + esc(m.payId) + '">編輯</button></div>';
    });
    return h + '</div>';
  }
  function openPayEditor(id) {
    var m = id ? (S.payMethods || []).filter(function (x) { return x.payId === id; })[0] : null;
    if (id && !m) return toast('找不到這個收款方式');
    S.payEdit = { payId: m ? m.payId : '', label: m ? m.label : '', note: m ? m.note : '', image: m ? m.image : '', imageChanged: false, removeImage: false };
    render(); window.scrollTo(0, 0);
  }
  function savePayMethod() {
    var e = S.payEdit;
    if (!cleanText_(e.label)) return toast('請填名稱，例如 LINE Pay');
    var hasImg = !e.removeImage && !!e.image;
    if (!hasImg && !cleanText_(e.note)) return toast('請上傳圖片，或填寫備註（例如銀行帳號）');
    S.payBusy = true; render();
    api('savePayMethod', {
      payId: e.payId || undefined, label: e.label, note: e.note,
      imageData: e.imageChanged && e.image ? e.image : undefined, removeImage: e.removeImage || undefined
    }).then(function (r) {
      S.payBusy = false; S.payMethods = r.methods; S.payEdit = null; render(); toast('已儲存');
    }).catch(function (err) { S.payBusy = false; render(); toast(err.message, 5000); });
  }
  function deletePayMethod() {
    var e = S.payEdit;
    if (!e || !e.payId) return;
    if (!confirm('確定刪除「' + e.label + '」？')) return;
    api('deletePayMethod', { payId: e.payId }).then(function (r) {
      S.payMethods = r.methods; S.payEdit = null; render(); toast('已刪除');
    }).catch(function (err) { toast(err.message, 4000); });
  }
  /** 把收款圖縮小成 JPEG，確保大小在上傳限制內（約 110KB 以內） */
  function compressPayImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var max = 640, q = 0.85, out = '';
        for (var i = 0; i < 12; i++) {
          var scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
          var w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
          var c = document.createElement('canvas'); c.width = w; c.height = h;
          var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
          out = c.toDataURL('image/jpeg', q);
          if (out.length <= 110000) break;
          if (q > 0.55) q -= 0.1; else max = Math.round(max * 0.8);
        }
        URL.revokeObjectURL(url);
        if (out.length > 130000) reject(new Error('圖片太複雜，壓縮後還是太大，請裁切成只剩 QR code 再試一次'));
        else resolve(out);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('讀不到這張圖片，請改用 JPG 或 PNG')); };
      img.src = url;
    });
  }

  /* ---------------- 常用店家 ---------------- */
  function findStoreByName_(name) {
    var n = cleanText_(name).toLowerCase();
    return S.stores.filter(function (st) { return cleanText_(st.name).toLowerCase() === n; })[0] || null;
  }
  function loadStores() {
    return api('listStores').then(function (r) {
      S.stores = r.stores || [];
      if (S.tab === 'admin') render();
    }).catch(function (e) { toast(e.message, 4000); });
  }
  function saveStoreEdit() {
    try {
      if (S.storeEdit && S.storeEdit.dirty) localStorage.setItem('lunch_store_edit', JSON.stringify(S.storeEdit));
      else localStorage.removeItem('lunch_store_edit');
    } catch (e) {}
  }
  function storeToEdit_(st) {
    return {
      storeId: st ? st.storeId : '', name: st ? st.name : '', phone: st ? st.phone : '',
      items: st ? toDraftItems(st.items) : [], updatedText: st ? st.updatedText : '',
      dirty: false, photo: null, recognized: null
    };
  }
  function openStoreEditor(storeId, fromPublish) {
    var st = storeId ? S.stores.filter(function (x) { return x.storeId === storeId; })[0] : null;
    if (storeId && !st) return toast('找不到這個店家');
    S.storeEdit = storeToEdit_(st);
    S.storeEdit.fromPublish = !!fromPublish;
    if (fromPublish) {
      // 從發布頁帶入目前草稿的內容
      var d = S.draft;
      S.storeEdit.items = d.items.map(function (it) { return Object.assign({}, it); });
      if (!S.storeEdit.name) S.storeEdit.name = d.store;
      if (!S.storeEdit.phone) S.storeEdit.phone = d.phone;
    }
    S.storeEdit.dirty = true; saveStoreEdit();
    S.adminView = 'stores'; render(); window.scrollTo(0, 0);
  }

  function storesHtml() {
    var e = S.storeEdit;
    if (e) return storeEditorHtml(e);
    var h = '<div class="card"><div class="row between"><h2 style="margin:0">⭐ 常用店家（' + S.stores.length + '）</h2>' +
      '<button class="btn primary sm" data-act="newStore">＋ 新增店家</button></div>' +
      '<p class="muted small">存起來的店家，下次發布不用再拍照。</p>';
    if (!S.stores.length) h += '<div class="empty"><div class="big">🏪</div>還沒有常用店家<br><span class="small">發布菜單後可以一鍵存成常用店家，或在這裡新增。</span></div>';
    S.stores.forEach(function (st) {
      if (st.saving) {
        h += '<div class="store-row"><div class="info"><div class="nm"><span class="spinner inline"></span> ' + esc(st.name) + '</div><div class="muted small">儲存中…</div></div></div>';
        return;
      }
      h += '<div class="store-row"><div class="info"><div class="nm">' + esc(st.name) + '</div>' +
        '<div class="muted small">' + st.itemCount + ' 個品項' + (st.phone ? '・📞 ' + esc(st.phone) : '') + '・更新於 ' + esc(st.updatedText) + '</div></div>' +
        '<button class="btn primary sm" data-act="useStore" data-id="' + esc(st.storeId) + '">用這家發布</button>' +
        '<button class="btn sm" data-act="editStore" data-id="' + esc(st.storeId) + '">編輯</button></div>';
    });
    h += '</div>';
    return h;
  }

  function storeEditorHtml(e) {
    var h = '<div class="card"><div class="row between"><h2 style="margin:0">' + (e.storeId ? '編輯店家' : '新增店家') + '</h2>' +
      '<button class="btn sm" data-act="backStores">← 回列表</button></div>' +
      (e.updatedText ? '<div class="muted small">上次更新：' + esc(e.updatedText) + '</div>' : '') +
      '<div class="label">店名 *</div><input class="txt" data-sfield="name" maxlength="40" value="' + esc(e.name) + '">' +
      '<div class="label">店家電話（選填）</div><input class="txt" data-sfield="phone" inputmode="tel" maxlength="30" value="' + esc(e.phone) + '"></div>';
    h += '<div class="card"><h2>📷 用照片更新品項（選填）</h2>' +
      '<label class="btn block" for="storePhotoInput">拍新的菜單照片</label>' +
      photoStatusHtml_('store') +
      (e.photo && !S.storePhotoLoading ? '<img class="photo" src="' + e.photo.dataUrl + '" alt="菜單照片">' : '') +
      (e.extractError ? '<div class="banner err detail">' + esc(e.extractError) + '</div>' : '') +
      debugPanelHtml_() +
      (e.photo && !S.storePhotoLoading ? '<button class="btn block" data-act="storeExtract"' + (S.extracting ? ' disabled' : '') + '>' +
        (S.extracting ? '<span class="spinner inline"></span> <span id="extractProgress">' + extractProgressText() + '</span>' : '🤖 用 AI 辨識這張照片') + '</button>' : '');
    if (e.recognized) {
      h += '<div class="banner warn">AI 辨識到 ' + e.recognized.length + ' 個品項：' +
        esc(e.recognized.slice(0, 5).map(function (it) { return it.name + (it.price == null ? '' : ' $' + it.price); }).join('、')) +
        (e.recognized.length > 5 ? '…' : '') + '</div>' +
        '<button class="btn block" data-act="applyRecognized" data-mode="replace">取代目前的品項</button>' +
        '<button class="btn block" style="margin-top:8px" data-act="applyRecognized" data-mode="merge">合併（同名品項更新價格，新品項加在後面）</button>';
    }
    h += '</div>';
    h += itemsEditorHtml_(e.items, 'store');
    h += '<div class="card"><button class="btn primary block" data-act="saveStore">💾 儲存店家</button>' +
      (e.storeId ? '<button class="btn block" style="margin-top:8px" data-act="useStore" data-id="' + esc(e.storeId) + '">用這家發布今日菜單</button>' +
        '<button class="btn danger block" style="margin-top:8px" data-act="deleteStore">🗑 刪除這個店家</button>' : '') + '</div>';
    return h;
  }

  function useStore(storeId) {
    var st = S.stores.filter(function (x) { return x.storeId === storeId; })[0];
    if (!st) return toast('找不到這個店家');
    var d = S.draft;
    if ((d.items.length || cleanText_(d.store)) && !confirm('發布頁目前有還沒發布的內容，要用「' + st.name + '」取代嗎？')) return;
    d.store = st.name; d.phone = st.phone; d.items = toDraftItems(st.items);
    if (!d.cutoff || parseCutoff_(d.cutoff) <= Date.now()) d.cutoff = defaultCutoff();
    saveAdminDraft();
    S.published = null; S.storeEdit = null; S.adminView = 'publish';
    render(); window.scrollTo(0, 0);
    toast('已帶入「' + st.name + '」，設定截止時間後按發布');
  }

  function storeExtract() {
    var e = S.storeEdit;
    if (!e || !e.photo || S.extracting) return;
    S.extracting = true; e.extractError = ''; startExtractProgress(); render();
    api('extractMenu', { imageBase64: e.photo.base64, mimeType: 'image/jpeg' }).then(function (r) {
      stopExtractProgress();
      var res = r.result || {};
      e.recognized = toDraftItems(res.items);
      if (!e.name && res.store) e.name = res.store;
      if (!e.phone && res.phone) e.phone = res.phone;
      saveStoreEdit(); render();
    }).catch(function (err) { stopExtractProgress(); if (S.storeEdit) S.storeEdit.extractError = err.message; render(); toast('AI 辨識失敗，原因顯示在照片下方', 4000); });
  }

  function applyRecognized(mode) {
    var e = S.storeEdit;
    if (!e || !e.recognized) return;
    if (mode === 'merge') {
      var merged = e.items.slice();
      e.recognized.forEach(function (n) {
        var idx = -1;
        merged.forEach(function (o, i) { if (cleanText_(o.name).toLowerCase() === cleanText_(n.name).toLowerCase()) idx = i; });
        if (idx >= 0) merged[idx] = { name: n.name, price: n.price, category: n.category || merged[idx].category, optionsText: n.optionsText, isDrink: typeof n.isDrink === 'boolean' ? n.isDrink : merged[idx].isDrink, isAddon: typeof n.isAddon === 'boolean' ? n.isAddon : merged[idx].isAddon };
        else merged.push(n);
      });
      e.items = merged;
    } else {
      if (e.items.length && !confirm('用辨識結果取代目前的 ' + e.items.length + ' 個品項？')) return;
      e.items = e.recognized.slice();
    }
    e.recognized = null; e.dirty = true; saveStoreEdit(); render();
  }

  function saveStore() {
    var e = S.storeEdit;
    var items = itemsFromDraft_(e.items);
    if (!cleanText_(e.name)) return toast('請填店名');
    if (!items.length) return toast('請至少輸入一個品項');
    api('saveStore', { storeId: e.storeId || undefined, name: e.name, phone: e.phone, items: items }).then(function (r) {
      S.storeEdit = null; saveStoreEdit();
      toast(r.created ? '已新增常用店家「' + r.store.name + '」' : '已更新「' + r.store.name + '」');
      if (r.stores) { S.stores = r.stores; render(); } else loadStores();
    }).catch(function (err) { toast(err.message, 4000); });
  }

  function deleteStore() {
    var e = S.storeEdit;
    if (!e || !e.storeId) return;
    if (!confirm('確定刪除常用店家「' + e.name + '」？\n（已經發布過的菜單和訂單不受影響）')) return;
    api('deleteStore', { storeId: e.storeId }).then(function () {
      S.storeEdit = null; saveStoreEdit(); toast('已刪除'); loadStores();
    }).catch(function (err) { toast(err.message, 4000); });
  }

  /**
   * 存成常用店家：先樂觀地顯示成功（店家標籤上轉圈圈），背景再存；失敗就復原並顯示原因。
   */
  function savePublishedStore(mode) {
    var ps = S.publishedStore;
    if (!ps || S.storeSaving) return;
    var same = findStoreByName_(ps.store);
    var before = { stores: S.stores.slice(), msg: S.savedStoreMsg };
    var tmpId = same ? same.storeId : 'tmp' + Date.now();
    var optimistic = { storeId: tmpId, name: ps.store, phone: ps.phone, items: ps.items, itemCount: ps.items.length, updatedAt: Date.now(), updatedText: formatTime_(Date.now()), saving: true };
    S.stores = [optimistic].concat(S.stores.filter(function (x) { return x.storeId !== tmpId; }));
    S.savedStoreMsg = !same ? '已存成常用店家 ⭐' : (mode === 'merge' ? '已合併到常用店家 ⭐' : '已更新常用店家 ⭐');
    S.storeSaving = true;
    render();
    api('saveStore', { storeId: same ? same.storeId : undefined, name: ps.store, phone: ps.phone, items: ps.items, mode: mode, keepPhoneIfEmpty: true })
      .then(function (r) {
        S.storeSaving = false;
        if (r.stores) S.stores = r.stores; else loadStores();
        render();
      }).catch(function (err) {
        S.storeSaving = false;
        S.stores = before.stores; S.savedStoreMsg = before.msg;
        render();
        toast('存成常用店家失敗：' + err.message, 5000);
      });
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-act]');
    if (!el) {
      if (ev.target === $sheet) closeSheet();
      return;
    }
    var act = el.dataset.act;
    if (el.tagName === 'A') ev.preventDefault();
    switch (act) {
      case 'myid': copyText(S.user.userId); toast('已複製：' + S.user.userId, 4000); break;
      case 'tab':
        S.tab = el.dataset.tab;
        if (S.tab === 'admin') enterAdmin();
        closeSheet(); render(); window.scrollTo(0, 0); break;
      case 'pick': openPick(el.dataset.id); break;
      case 'opt': pick.option = el.dataset.v; pick.note = document.getElementById('pickNote').value; renderPick(); break;
      case 'sweet': pick.note = document.getElementById('pickNote').value; pick.sweet = pick.sweet === el.dataset.v ? '' : el.dataset.v; renderPick(); break;
      case 'addon':
        pick.note = document.getElementById('pickNote').value;
        var ai2 = pick.addons.indexOf(el.dataset.v);
        if (ai2 >= 0) pick.addons.splice(ai2, 1); else pick.addons.push(el.dataset.v);
        renderPick(); break;
      case 'switchMenu': switchMenu_(el.dataset.id); break;
      case 'ice': pick.note = document.getElementById('pickNote').value; pick.ice = pick.ice === el.dataset.v ? '' : el.dataset.v; renderPick(); break;
      case 'pq': pick.note = document.getElementById('pickNote').value; pick.qty = Math.max(1, Math.min(50, pick.qty + Number(el.dataset.d))); renderPick(); break;
      case 'addLine':
        if (pick.it.options && pick.it.options.length && !pick.option && !hasStandardOption_(pick.it)) { toast('請選一個規格'); break; }
        if (pick.drink && !(pick.sweet && pick.ice)) {
          pick.note = document.getElementById('pickNote').value; pick.warn = true; renderPick();
          toast('飲料請選甜度和冰塊'); break;
        }
        addLine(); break;
      case 'closeSheet': closeSheet(); break;
      case 'cart': openCart(); break;
      case 'lq':
        var l = S.cart[Number(el.dataset.i)];
        l.qty += Number(el.dataset.d);
        if (l.qty <= 0) S.cart.splice(Number(el.dataset.i), 1);
        if (l.qty > 50) l.qty = 50;
        S.dirty = true; saveDraft(); openCart(); render(); break;
      case 'revert':
        S.cart = S.myOrder ? S.myOrder.lines.map(cartLine) : []; S.dirty = false; saveDraft(); openCart(); render(); break;
      case 'submit': submit(); break;
      case 'cancelOrder': cancelOrder(); break;
      case 'aview':
        S.adminView = el.dataset.v;
        if (S.adminView === 'summary') loadSummary(); else render();
        break;
      case 'extract': extract(); break;
      case 'dbgCopy': copyText(DBG.join('\n')); break;
      case 'dbgClear': DBG = []; try { sessionStorage.removeItem(DBG_KEY); } catch (e) {} render(); break;
      case 'addItem': { var tg = editTarget_(el.dataset.scope); tg.items.push({ name: '', price: '', category: '', optionsText: '' }); tg.dirty = true; saveEditTarget_(el.dataset.scope); render(); break; }
      case 'delItem': { var tg2 = editTarget_(el.dataset.scope); tg2.items.splice(Number(el.dataset.i), 1); tg2.dirty = true; saveEditTarget_(el.dataset.scope); render(); break; }
      case 'clearItems': if (confirm('清空全部品項？')) { var tg3 = editTarget_(el.dataset.scope); tg3.items = []; tg3.dirty = true; saveEditTarget_(el.dataset.scope); render(); } break;
      case 'publish': publish(); break;
      case 'newDraft': S.published = null; S.publishedPush = null; S.publishedStore = null; render(); break;
      case 'useStore': useStore(el.dataset.id); break;
      case 'newStore': openStoreEditor(null); break;
      case 'editStore': openStoreEditor(el.dataset.id); break;
      case 'backStores':
        if (S.storeEdit && S.storeEdit.dirty && !confirm('還沒儲存，要離開嗎？')) break;
        S.storeEdit = null; saveStoreEdit(); render(); break;
      case 'storeExtract': storeExtract(); break;
      case 'applyRecognized': applyRecognized(el.dataset.mode); break;
      case 'saveStore': saveStore(); break;
      case 'deleteStore': deleteStore(); break;
      case 'savePublishedStore': savePublishedStore(el.dataset.mode); break;
      case 'claimPaid': claimPaid(el.dataset.v === '1'); break;
      case 'confirmPay': confirmPay(el.dataset.uid, el.dataset.v === '1'); break;
      case 'shareUnpaid': shareUnpaid(); break;
      case 'copyUnpaid': copyText(unpaidText()); break;
      case 'payNew': openPayEditor(null); break;
      case 'payEdit': openPayEditor(el.dataset.id); break;
      case 'payBack': S.payEdit = null; render(); break;
      case 'payRemoveImage': S.payEdit.removeImage = true; S.payEdit.imageChanged = false; render(); break;
      case 'paySave': savePayMethod(); break;
      case 'payDelete': deletePayMethod(); break;
      case 'copyNote': {
        var pm = (S.payMethods || []).filter(function (x) { return x.payId === el.dataset.id; })[0];
        if (pm) copyText(pm.note); break;
      }
      case 'zoom': {
        var zm = (S.payMethods || []).filter(function (x) { return x.payId === el.dataset.id; })[0];
        if (zm) showSheet('<div class="sheet"><button class="close" data-act="closeSheet">✕</button><h3>' + esc(zm.label) + '</h3>' +
          '<img class="payqr big" src="' + esc(zm.image) + '" alt=""><p class="muted small">在 LINE 裡長按圖片可以儲存或掃描。</p></div>');
        break;
      }
      case 'share': share(); break;
      case 'copyLink': copyText(liffUrl(S.published && S.published.menuId)); break;
      case 'copyCall': copyText(S.sum.callText); break;
      case 'refresh': loadMenus(); break;
      case 'closeMenu': closeMenu(); break;
      case 'reopen': reopen(); break;
      case 'pushAgain': pushAgain(); break;
    }
  });

  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t.dataset.pfield && S.payEdit) {
      S.payEdit[t.dataset.pfield] = t.value;
    } else if (t.dataset.sfield && S.storeEdit) {
      S.storeEdit[t.dataset.sfield] = t.value; S.storeEdit.dirty = true; saveStoreEdit();
    } else if (t.dataset.edit) {
      var tg = editTarget_(t.dataset.scope);
      var it = tg.items[Number(t.dataset.i)];
      if (t.dataset.edit === 'price') it.price = t.value.trim() === '' ? '' : toPrice_(t.value);
      else it[t.dataset.edit] = t.value;
      tg.dirty = true; saveEditTarget_(t.dataset.scope);
    } else if (t.dataset.field) {
      S.draft[t.dataset.field] = t.value; saveAdminDraft();
    }
  });

  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (t.dataset && t.dataset.drink) {
      var tgd = editTarget_(t.dataset.scope);
      tgd.items[Number(t.dataset.i)].isDrink = !!t.checked;
      tgd.dirty = true; saveEditTarget_(t.dataset.scope);
    } else if (t.dataset && t.dataset.addon) {
      var tga = editTarget_(t.dataset.scope);
      var ai = tga.items[Number(t.dataset.i)];
      ai.isAddon = !!t.checked;
      if (ai.isAddon) ai.isDrink = false;
      tga.dirty = true; saveEditTarget_(t.dataset.scope); render();
    } else if (t.id === 'payImageInput' && t.files && t.files[0] && S.payEdit) {
      compressPayImage(t.files[0]).then(function (d) { S.payEdit.image = d; S.payEdit.imageChanged = true; S.payEdit.removeImage = false; render(); })
        .catch(function (e) { toast(e.message, 5000); });
    } else if (t.id === 'storePhotoInput' || t.id === 'photoInput') {
      dbg_('change 事件：' + t.id + ' files=' + (t.files ? t.files.length : '?'));
      handlePhotoPicked_(t);
    } else if (t.id === 'sumMenu') {
      S.sumMenuId = t.value; S.sum = null; loadSummary();
    }
  });

  // 有些 iPhone／LINE 版本從相機回來時不會觸發 change，只觸發 input，或兩個都不觸發。
  // 所以 input 事件也處理，並在回到頁面（focus／pageshow／visibilitychange）時再檢查一次 input.files。
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t && (t.id === 'storePhotoInput' || t.id === 'photoInput')) { dbg_('input 事件：' + t.id + ' files=' + (t.files ? t.files.length : '?')); if (t.files && t.files[0]) handlePhotoPicked_(t); }
  });
  function checkPendingPhotoInputs_() {
    ['photoInput', 'storePhotoInput'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.files && el.files[0]) { if (!(lastPhotoSig_.indexOf(id + '|') === 0 && Date.now() - lastPhotoSigAt_ < 8000)) dbg_('回到頁面檢查：' + id + ' 有 ' + el.files.length + ' 個檔案'); handlePhotoPicked_(el); }
    });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') setTimeout(checkPendingPhotoInputs_, 300); });
  window.addEventListener('pageshow', function () { setTimeout(checkPendingPhotoInputs_, 300); });
  window.addEventListener('focus', function () { setTimeout(checkPendingPhotoInputs_, 300); });

  // 記住照片：iPhone 開相機時如果網頁被系統回收重載，照片不會消失
  function persistPhoto_() {
    try {
      if (S.photo && S.photo.dataUrl && S.photo.dataUrl.length < 3500000) sessionStorage.setItem('lunch_photo', JSON.stringify(S.photo));
      else sessionStorage.removeItem('lunch_photo');
    } catch (e) {}
  }
  function restorePhoto_() {
    try { var p = JSON.parse(sessionStorage.getItem('lunch_photo') || 'null'); if (p && p.dataUrl && !S.photo) S.photo = p; } catch (e) {}
  }
  try { restorePhoto_(); } catch (e) {}

  // 每分鐘更新倒數；截止時間到了就重新抓資料
  setInterval(function () {
    if (!S.menu || S.tab !== 'order' || !$sheet.classList.contains('hidden')) return;
    if (S.menu.open && Date.now() >= S.menu.cutoff) S.menu.open = false;
    render();
  }, 60000);

  init();
})();
