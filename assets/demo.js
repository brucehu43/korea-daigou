/*
 * 示範模式：在瀏覽器內執行 assets/core.js，資料只存在這支手機的 localStorage（daigou-demo-*）
 */
(function () {
  'use strict';
  var App = window.App, C = window.DaigouCore;
  var DB_KEY = 'daigou-demo-db';
  var core = null;

  // 產生簡單的 SVG 商品圖（不使用任何外部圖片）
  function svgImage(emoji, c1, c2, label) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient></defs>' +
      '<rect width="400" height="400" fill="url(#g)"/><circle cx="320" cy="80" r="60" fill="#fff" opacity=".25"/>' +
      '<text x="200" y="230" font-size="150" text-anchor="middle">' + emoji + '</text>' +
      '<text x="200" y="340" font-size="34" text-anchor="middle" fill="#5b3a3a" font-family="sans-serif">' + label + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function getCore() {
    if (core) return core;
    var adapter = C.createMemoryAdapter({
      load: function () { return App.storeGet(DB_KEY, null); },
      save: function (state) { App.storeSet(DB_KEY, state); }
    });
    core = C.createCore(adapter);
    if (!adapter.getProp('ADMIN_CODE')) seed(adapter);
    return core;
  }

  function seed(adapter) {
    adapter.setProp('ADMIN_CODE', 'demo');
    var now = Date.now();
    var MIN = 60000;
    function ok(action, payload) {
      var r = core.handle(action, payload);
      if (!r.ok) throw new Error('示範資料建立失敗：' + action + ' ' + r.error);
      return r.data;
    }
    var token = ok('login', { code: 'demo', remember: true }).token;
    function A(action, payload) { payload.token = token; return ok(action, payload); }
    A('saveSettings', { settings: { shopName: '韓購小幫手', remitInfo: '匯款：示範銀行（000）帳號 0000-0000-0000\n匯款後請告訴我末五碼 🙏', lineFooter: '謝謝支持～預計 12/20 前寄出 💕' } });
    var trip = A('saveTrip', { trip: { name: '2026/12 首爾冬季連線', rate: 0.0235, markupMul: 1.15, markupFixed: 50, roundTo: 10 }, setActive: true }).trip;
    var p = C.taipeiParts(now);
    var tonight = C.taipeiToMs(p.y, p.mo, p.d, 22, 0);
    if (tonight <= now + 60 * MIN) tonight += 24 * 60 * MIN;
    function P(o) { o.tripId = trip.id; return A('saveProduct', { product: o }).product; }
    var items = {
      cushion: P({ name: '氣墊粉餅 SPF50+', category: 'Olive Young', krw: 28000, variants: '21號 象牙白, 23號 自然米', deadline: now + 120 * MIN, image: svgImage('🪞', '#ffd9e1', '#ffeccf', 'CUSHION') }),
      almond: P({ name: '蜂蜜奶油杏仁 大包', category: '零食', krw: 6900, deadline: now + 30 * MIN, image: svgImage('🥜', '#fff0c9', '#ffd7a8', 'HONEY') }),
      serum: P({ name: '積雪草修護精華 50ml', category: '保養', krw: 32000, deadline: now + 10 * MIN, image: svgImage('🌿', '#d9f2e3', '#fff6e0', 'SERUM') }),
      candle: P({ name: '手工香氛蠟燭', category: '聖水洞', krw: 25000, variants: '無花果, 白茶', deadline: tonight, stockLimit: 3, image: svgImage('🕯️', '#f4e4d8', '#e9d5ff', 'CANDLE') }),
      tote: P({ name: '限定帆布托特包', category: '弘大', krw: 19000, stockLimit: 2, image: svgImage('👜', '#e0ecff', '#ffe0ef', 'TOTE') }),
      scarf: P({ name: '羊毛混紡圍巾', category: '東大門', krw: 15000, variants: '燕麥, 灰藍, 酒紅', deadline: now + 90 * MIN, image: svgImage('🧣', '#ffe1d6', '#f3e8dc', 'SCARF') }),
      tint: P({ name: '水光唇釉組', category: '明洞', krw: 18000, variants: '01 裸粉, 02 玫瑰, 03 楓葉', image: svgImage('💄', '#ffd6e0', '#ffc2d1', 'TINT') }),
      essence: P({ name: '潤燥精華 60ml', category: '免稅店', krw: 150000, deadline: now + 26 * 60 * MIN, image: svgImage('✨', '#fff4d6', '#ffe3ec', 'ESSENCE') }),
      seaweed: P({ name: '韓國海苔 12 入', category: '零食', krw: 9900, image: svgImage('🍙', '#e3f1e4', '#fffbe6', 'NORI') }),
      hoodie: P({ name: '刷毛大學 T', category: '服飾', krw: 35000, variants: 'S, M, L', deadline: now + 180 * MIN })
    };
    function order(buyer, contact, list) {
      return ok('placeOrder', { tripId: trip.id, buyer: buyer, contact: contact, buyerKey: 'demo-' + buyer, items: list.map(function (x) {
        return { productId: items[x[0]].id, variant: x[1] || '', qty: x[2] || 1 };
      }) });
    }
    order('小美', 'LINE：mei_0520', [['cushion', '21號 象牙白', 2], ['almond', '', 3], ['candle', '無花果', 1]]);
    order('阿花', '7-11 取貨', [['tote', '', 2], ['tint', '02 玫瑰', 1], ['serum', '', 1]]);
    order('Jenny 林', '', [['scarf', '灰藍', 1], ['seaweed', '', 4], ['essence', '', 1]]);
    order('王小明', '', [['candle', '白茶', 1], ['almond', '', 2], ['hoodie', 'L', 1]]);
    order('陳大文', '全家取貨', [['cushion', '23號 自然米', 1], ['seaweed', '', 2]]);
    order('草莓妹', 'IG：strawberry', [['tint', '01 裸粉', 2], ['scarf', '酒紅', 1], ['serum', '', 2]]);
    // 圍巾已收單示範
    A('productAction', { id: items.scarf.id, op: 'close' });
    // 點貨／付款示範
    var lines = A('adminBootstrap', {}).lines;
    A('setLineStatus', { lineIds: lines.filter(function (l) { return l.buyer === '小美' && l.productId === items.almond.id; }).map(function (l) { return l.lineId; }), status: '已點貨' });
    A('setBuyer', { tripId: trip.id, buyer: '小美', paid: '已匯款', shipFee: 60 });
    A('setBuyer', { tripId: trip.id, buyer: '阿花', paid: '已匯款', shipped: '已寄出' });
    A('setPurchased', { productId: items.seaweed.id, variant: '', qty: 6 });
  }

  App.demoCall = function (action, payload) {
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        var res;
        try { res = getCore().handle(action, payload); } catch (e) { res = { ok: false, error: '示範模式錯誤：' + e.message, code: 'ERR' }; }
        App.syncClock(res.serverNow);
        if (res.ok) resolve(res.data);
        else { var err = new Error(res.error); err.code = res.code; reject(err); }
      }, 120);
    });
  };

  App.demoReset = function () {
    App.storeSet(DB_KEY, null);
    core = null;
  };
})();
