/* 模擬模式：網址加上 ?mock=1 就不需要 LINE 和後端，可以先看畫面。資料只存在這個分頁裡。 */
(function () {
  if (!/[?&]mock(=|&|$)/.test(location.search)) return;
  var now = Date.now();
  var sampleItems = normalizeItems_([
    { name: '招牌雞腿飯', price: 110, category: '便當', options: [{ name: '大', add: 10 }] },
    { name: '排骨飯', price: 100, category: '便當' },
    { name: '控肉飯', price: 95, category: '便當' },
    { name: '鯖魚飯', price: 105, category: '便當' },
    { name: '素食便當', price: 90, category: '便當' },
    { name: '紅燒牛肉麵', price: 150, category: '麵類', options: [{ name: '大碗', add: 20 }] },
    { name: '麻醬乾麵', price: 50, category: '麵類' },
    { name: '貢丸湯', price: 30, category: '湯品' },
    { name: '味噌湯', price: 25, category: '湯品' },
    { name: '古早味紅茶', price: 25, category: '飲料', options: [{ name: '無糖', add: 0 }, { name: '微糖', add: 0 }] },
    { name: '特選牛雙寶', price: 178, category: '主廚推薦', options: [{ name: '麵', add: 0 }, { name: '粄條', add: 0 }, { name: '手工麵疙瘩', add: 10 }] }
  ]);
  var me = { userId: 'Umock000000000000000000000000me', name: '柏全', picture: '' };
  var state = {
    menus: [{
      menuId: 'mdemo', createdAt: now - 3600e3, store: '好味便當', phone: '02-2345-6789',
      cutoff: now + 95 * 60000, status: 'open', items: sampleItems, note: '12:00 送到 3 樓'
    }],
    orders: [],
    groups: [{ groupId: 'Cmockgroup1', name: '資訊部午餐群', lastSeen: now }],
    stores: [
      { storeId: 's1', name: '好味便當', phone: '02-2345-6789', items: sampleItems, createdAt: now - 86400e3 * 3, updatedAt: now - 86400e3 * 2 },
      { storeId: 's2', name: '阿嬤的家常麵館', phone: '02-2567-8901', items: normalizeItems_([{ name: '炸醬麵', price: 70, category: '麵類', options: [{ name: '大', add: 15 }] }, { name: '酸辣湯餃', price: 85, category: '水餃' }]), createdAt: now - 86400e3 * 9, updatedAt: now - 86400e3 * 9 }
    ]
  };
  function addOrder(uid, name, lines, paid, t) {
    var r = sanitizeLines_(lines, sampleItems);
    state.orders.push({ menuId: 'mdemo', userId: uid, name: name, lines: r.lines, amount: r.amount, paid: paid, updatedAt: now - t });
  }
  addOrder('U1', '小美', [{ itemId: 'i1', qty: 1, note: '不要香菜' }, { itemId: 'i10', option: '微糖', qty: 1 }], false, 3000e3);
  addOrder('U2', '阿明', [{ itemId: 'i2', qty: 1, note: '少飯' }, { itemId: 'i2', qty: 1 }, { itemId: 'i8', qty: 1 }], false, 2500e3);
  addOrder('U3', '王經理', [{ itemId: 'i6', option: '大碗', qty: 1, note: '不要辣' }], true, 2000e3);
  addOrder('U4', '佳玲', [{ itemId: 'i1', qty: 2, note: '不要香菜' }, { itemId: 'i5', qty: 1 }], false, 1000e3);
  addOrder('U5', '志豪', [{ itemId: 'i1', option: '大', qty: 1 }, { itemId: 'i9', qty: 1 }], true, 500e3);
  addOrder('U6', '雅婷', [{ itemId: 'i11', option: '粄條', qty: 1, note: '不要辣' }], false, 100e3);

  function pubStore(s) {
    return { storeId: s.storeId, name: s.name, phone: s.phone, items: s.items, itemCount: s.items.length, updatedAt: s.updatedAt, updatedText: formatTime_(s.updatedAt) };
  }
  function cur() { return state.menus.slice().sort(function (a, b) { return b.createdAt - a.createdAt; })[0] || null; }
  function byId(id) { return id ? state.menus.filter(function (m) { return m.menuId === id; })[0] : cur(); }
  function pub(m) {
    return m && { menuId: m.menuId, store: m.store, phone: m.phone, cutoff: m.cutoff, cutoffText: formatTime_(m.cutoff), status: m.status, open: menuIsOpen_(m, Date.now()), items: m.items, note: m.note };
  }
  function mine(m) {
    var o = m && state.orders.filter(function (o) { return o.menuId === m.menuId && o.userId === me.userId; })[0];
    return o ? { lines: o.lines, amount: o.amount, updatedAt: o.updatedAt, paid: o.paid } : null;
  }
  var handlers = {
    me: function () { return { user: me, isAdmin: true }; },
    getMenu: function () { var m = cur(); return { user: me, isAdmin: true, now: Date.now(), menu: pub(m), myOrder: mine(m) }; },
    saveOrder: function (d) {
      var m = byId(d.menuId);
      if (!menuIsOpen_(m, Date.now())) throw new Error('已經截止囉，不能再修改。');
      var r = sanitizeLines_(d.lines, m.items);
      state.orders = state.orders.filter(function (o) { return !(o.menuId === m.menuId && o.userId === me.userId); });
      if (r.lines.length) state.orders.push({ menuId: m.menuId, userId: me.userId, name: me.name, lines: r.lines, amount: r.amount, paid: false, updatedAt: Date.now() });
      return { myOrder: mine(m) };
    },
    cancelOrder: function (d) { return handlers.saveOrder({ menuId: d.menuId, lines: [] }); },
    extractMenu: function () {
      return { result: { store: '阿嬤的家常麵館', phone: '02-2567-8901', items: normalizeItems_([
        { name: '炸醬麵', price: 70, category: '麵類', options: [{ name: '大', add: 15 }] },
        { name: '酸辣湯餃', price: 85, category: '水餃' },
        { name: '韭菜水餃（10顆）', price: 70, category: '水餃' },
        { name: '燙青菜', price: 35, category: '小菜' },
        { name: '滷蛋', price: null, category: '小菜' }
      ]) } };
    },
    publishMenu: function (d) {
      var items = normalizeItems_(d.items);
      if (!items.length) throw new Error('菜單至少要有一個品項');
      if (!cleanText_(d.store)) throw new Error('請填店名');
      var cutoff = parseCutoff_(d.cutoff);
      if (cutoff <= Date.now()) throw new Error('截止時間要晚於現在');
      var m = { menuId: 'm' + Date.now().toString(36), createdAt: Date.now(), store: cleanText_(d.store, 40), phone: cleanText_(d.phone, 30), cutoff: cutoff, status: 'open', items: items, note: cleanText_(d.note, 100) };
      state.menus.push(m);
      return { menu: pub(m), push: d.pushGroupId ? { ok: true } : null, liffUrl: 'https://liff.line.me/MOCK' };
    },
    pushMenu: function () { return { push: { ok: true } }; },
    closeMenu: function (d) { var m = byId(d.menuId); m.status = 'closed'; return { menu: pub(m) }; },
    reopenMenu: function (d) {
      var m = byId(d.menuId); var c = d.cutoff ? parseCutoff_(d.cutoff) : m.cutoff;
      if (c <= Date.now()) throw new Error('重新開放時，請設定一個晚於現在的截止時間');
      m.cutoff = c; m.status = 'open'; return { menu: pub(m) };
    },
    getSummary: function (d) {
      var m = byId(d.menuId); if (!m) return { menu: null };
      var s = computeSummary_(m.items, state.orders.filter(function (o) { return o.menuId === m.menuId; }));
      return { menu: pub(m), summary: s, callText: buildCallText_(m, s) };
    },
    setPaid: function (d) {
      state.orders.forEach(function (o) { if (o.menuId === d.menuId && o.userId === d.userId) o.paid = !!d.paid; });
      return {};
    },
    listMenus: function () {
      return { menus: state.menus.slice().sort(function (a, b) { return b.createdAt - a.createdAt; }).map(function (m) {
        return { menuId: m.menuId, store: m.store, cutoff: m.cutoff, cutoffText: formatTime_(m.cutoff), open: menuIsOpen_(m, Date.now()) };
      }) };
    },
    listGroups: function () { return { groups: state.groups }; },
    listStores: function () {
      return { stores: state.stores.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; }).map(pubStore) };
    },
    saveStore: function (d) {
      var name = cleanText_(d.name, 40);
      if (!name) throw new Error('請填店名');
      var items = normalizeItems_(d.items);
      if (!items.length) throw new Error('店家至少要有一個品項');
      var eq = function (a, b) { return cleanText_(a).toLowerCase() === cleanText_(b).toLowerCase(); };
      var target = d.storeId ? state.stores.filter(function (x) { return x.storeId === d.storeId; })[0] : state.stores.filter(function (x) { return eq(x.name, name); })[0];
      if (d.storeId && !target) throw new Error('找不到這個店家，可能已被刪除');
      if (target && d.mode === 'merge') {
        var merged = target.items.slice();
        items.forEach(function (n) {
          var idx = -1; merged.forEach(function (o, i) { if (eq(o.name, n.name)) idx = i; });
          if (idx >= 0) merged[idx] = { name: n.name, price: n.price, category: n.category || merged[idx].category, options: n.options }; else merged.push(n);
        });
        items = normalizeItems_(merged);
      }
      if (target) {
        target.name = name; if (d.phone || !d.keepPhoneIfEmpty) target.phone = cleanText_(d.phone, 30);
        target.items = items; target.updatedAt = Date.now();
        return { store: pubStore(target), created: false };
      }
      var st = { storeId: 's' + Date.now().toString(36), name: name, phone: cleanText_(d.phone, 30), items: items, createdAt: Date.now(), updatedAt: Date.now() };
      state.stores.push(st);
      return { store: pubStore(st), created: true };
    },
    deleteStore: function (d) {
      state.stores = state.stores.filter(function (x) { return x.storeId !== d.storeId; });
      return {};
    }
  };
  window.MockApi = {
    me: me,
    call: function (action, data) {
      return new Promise(function (resolve, reject) {
        setTimeout(function () {
          try {
            var h = handlers[action];
            if (!h) throw new Error('未知的動作：' + action);
            var r = h(JSON.parse(JSON.stringify(data || {})));
            r.ok = true;
            resolve(JSON.parse(JSON.stringify(r)));
          } catch (e) { reject(e); }
        }, action === 'extractMenu' ? (window.__mockExtractDelay || 900) : 60);
      });
    }
  };
})();
