// ⚠️ 自動產生的檔案，請勿直接修改（do not edit, built from backend/src）
// 修改 backend/src/ 後執行 ./dev.sh build
/*
 * 韓購小幫手 — 後端核心邏輯（純 JS，不依賴 GAS 全域物件）
 * 可同時在 Google Apps Script、Node（測試）與瀏覽器（示範模式）執行。
 * 進入點：DaigouCore.createCore(adapter).handle(action, payload)
 */
/* eslint-disable no-var */
var DaigouCore = (function () {
  'use strict';

  var VERSION = '1.0.0';
  var MIN = 60 * 1000;
  var HOUR = 60 * MIN;
  var DAY = 24 * HOUR;
  var ENDING_MS = 15 * MIN;          // 剩 15 分鐘內 → 即將截止
  var MAX_IMAGE_CHARS = 35000;
  var MAX_CELL = 45000;
  var TZ_OFFSET = 8 * HOUR;          // 台灣時間 UTC+8（無日光節約）
  var WEEK = ['日', '一', '二', '三', '四', '五', '六'];

  var LINE_STATUS = ['待配貨', '已點貨', '缺貨退款', '已取消'];
  var CATEGORIES = ['Olive Young', '聖水洞', '東大門', '明洞', '弘大', '免稅店', '零食', '彩妝', '保養', '服飾', '其他'];

  // 試算表分頁與欄位（第 1 列為標題）
  var TABLES = {
    trips: { sheet: '趟次', cols: ['id', 'name', 'rate', 'markupMul', 'markupFixed', 'roundTo', 'status', 'createdAt', 'note'] },
    products: { sheet: '商品', cols: ['id', 'tripId', 'name', 'category', 'krw', 'twd', 'twdManual', 'variants', 'image', 'imgVer',
      'deadline', 'stockLimit', 'state', 'purchased', 'createdAt', 'updatedAt', 'sort', 'note'] },
    orders: { sheet: '訂單', cols: ['lineId', 'orderId', 'createdAt', 'tripId', 'buyer', 'contact', 'productId', 'productName',
      'variant', 'qty', 'unitTwd', 'status', 'note', 'buyerKey', 'source'] },
    buyers: { sheet: '買家', cols: ['tripId', 'buyer', 'contact', 'paid', 'shipped', 'shipFee', 'note', 'updatedAt'] },
    settings: { sheet: '設定', cols: ['key', 'value'] }
  };

  var DEFAULT_SETTINGS = { shopName: '韓購小幫手', activeTripId: '', remitInfo: '', lineFooter: '' };

  /* ---------------- 小工具 ---------------- */

  function UserError(msg, code) { this.message = msg; this.code = code || 'BAD'; }

  function fail(msg, code) { throw new UserError(msg, code); }

  function str(v, max) {
    var s = v == null ? '' : String(v);
    s = s.replace(/^\s+|\s+$/g, '');
    return max ? s.slice(0, max) : s;
  }

  function num(v, def) {
    if (v === '' || v == null) return def;
    var n = Number(v);
    return isFinite(n) ? n : def;
  }

  function optNum(v) { var n = num(v, ''); return n === '' ? '' : n; }

  function toBool(v) { return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1'; }

  function isInt(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; }

  function parseJson(v, def) {
    if (v && typeof v === 'object') return v;
    try { var o = JSON.parse(v); return o && typeof o === 'object' ? o : def; } catch (e) { return def; }
  }

  function fmtMoney(n) {
    n = Math.round(Number(n) || 0);
    var neg = n < 0; var s = String(Math.abs(n));
    s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // 台灣時間各欄位
  function taipeiParts(ms) {
    var d = new Date(Number(ms) + TZ_OFFSET);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), wd: d.getUTCDay() };
  }

  // 12/11（五）22:00
  function fmtTaipei(ms) {
    if (ms === '' || ms == null) return '';
    var p = taipeiParts(ms);
    return p.mo + '/' + p.d + '（' + WEEK[p.wd] + '）' + pad2(p.h) + ':' + pad2(p.mi);
  }

  // 2026/12/11 22:00
  function fmtTaipeiFull(ms) {
    if (ms === '' || ms == null) return '';
    var p = taipeiParts(ms);
    return p.y + '/' + pad2(p.mo) + '/' + pad2(p.d) + ' ' + pad2(p.h) + ':' + pad2(p.mi);
  }

  // 台灣時間的年月日時分 → epoch ms
  function taipeiToMs(y, mo, d, h, mi) { return Date.UTC(y, mo - 1, d, h || 0, mi || 0) - TZ_OFFSET; }

  /* ---------------- 公開純函式 ---------------- */

  // 台幣售價 = 四捨五入到 roundTo（krw × 匯率 × 倍率 + 固定加價）
  function calcTwd(krw, trip) {
    var k = Number(krw) || 0;
    var rate = num(trip && trip.rate, 0);
    var mul = num(trip && trip.markupMul, 1);
    var fixed = num(trip && trip.markupFixed, 0);
    var roundTo = num(trip && trip.roundTo, 1) || 1;
    var raw = k * rate * mul + fixed;
    // 先修正浮點誤差再四捨五入
    var v = Math.round(Math.round(raw / roundTo * 1e6) / 1e6) * roundTo;
    return Math.max(0, Math.round(v));
  }

  // 「01 裸粉, 02 玫瑰」「S、M，L」→ 陣列
  function parseVariants(s) {
    if (Array.isArray(s)) s = s.join(',');
    var out = [];
    String(s == null ? '' : s).split(/[,，、;；\n\/／]+/).forEach(function (v) {
      v = v.replace(/[\s　]+/g, ' ').replace(/^ | $/g, '');
      if (v && out.indexOf(v) < 0) out.push(v.slice(0, 40));
    });
    return out;
  }

  // 買家暱稱顯示用：去頭尾空白、全形空白轉半形、連續空白合併
  function cleanBuyerName(name) {
    return String(name == null ? '' : name).replace(/[\s　]+/g, ' ').replace(/^ | $/g, '');
  }

  // 買家識別鍵：同上再轉小寫（不分大小寫）
  function normalizeBuyer(name) { return cleanBuyerName(name).toLowerCase(); }

  // open | ending | closed | soldout（依伺服器時間計算）
  function effectiveStatus(product, soldQty, now) {
    if (product.state === 'soldout') return 'soldout';
    var limit = num(product.stockLimit, '');
    if (limit !== '' && limit - (Number(soldQty) || 0) <= 0) return 'soldout';
    if (product.state === 'closed') return 'closed';
    var dl = num(product.deadline, '');
    if (dl !== '') {
      if (dl <= now) return 'closed';
      if (dl - now <= ENDING_MS) return 'ending';
    }
    return 'open';
  }

  function isCounted(status) { return status !== '缺貨退款' && status !== '已取消'; }

  function sumSold(lines, productId) {
    var n = 0;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (l.productId === productId && l.status !== '已取消') n += Number(l.qty) || 0;
    }
    return n;
  }

  // 採買清單：每個商品 × 規格一列
  function aggregateByProduct(products, lines) {
    var rows = [];
    var index = {};
    products.forEach(function (p) {
      var purchased = parseJson(p.purchased, {});
      var vars = parseVariants(p.variants);
      if (!vars.length) vars = [''];
      vars.forEach(function (v) {
        var r = { productId: p.id, name: p.name, category: p.category || '其他', variant: v, krw: num(p.krw, 0), twd: num(p.twd, 0),
          demand: 0, amount: 0, refunded: 0, purchased: purchased[v] == null ? null : Number(purchased[v]) || 0,
          state: p.state, deadline: p.deadline, sort: num(p.sort, 0) };
        index[p.id + '\u0001' + v] = r;
        rows.push(r);
      });
    });
    lines.forEach(function (l) {
      var key = l.productId + '\u0001' + (l.variant || '');
      var r = index[key];
      if (!r) {
        // 規格後來被改名 → 仍然獨立列出
        var p = null;
        for (var i = 0; i < products.length; i++) if (products[i].id === l.productId) p = products[i];
        if (!p) return;
        var purchased = parseJson(p.purchased, {});
        r = index[key] = { productId: p.id, name: p.name, category: p.category || '其他', variant: l.variant || '', krw: num(p.krw, 0),
          twd: num(p.twd, 0), demand: 0, amount: 0, refunded: 0,
          purchased: purchased[l.variant || ''] == null ? null : Number(purchased[l.variant || '']) || 0,
          state: p.state, deadline: p.deadline, sort: num(p.sort, 0) };
        rows.push(r);
      }
      var q = Number(l.qty) || 0;
      if (isCounted(l.status)) { r.demand += q; r.amount += q * (Number(l.unitTwd) || 0); }
      else if (l.status === '缺貨退款') r.refunded += q;
    });
    return rows;
  }

  // 逐人點貨／對帳：每位買家一列
  function aggregateByBuyer(lines, buyers) {
    var map = {};
    var order = [];
    function get(name, tripId) {
      var k = normalizeBuyer(name);
      if (!map[k]) {
        map[k] = { buyer: cleanBuyerName(name), key: k, tripId: tripId || '', contact: '', qty: 0, checkedQty: 0, amount: 0,
          paid: '未匯款', shipped: '未寄出', shipFee: 0, note: '', lines: [], refunds: [], summary: '', grand: 0, lineCount: 0, checkedCount: 0 };
        order.push(k);
      }
      return map[k];
    }
    (buyers || []).forEach(function (b) {
      var r = get(b.buyer, b.tripId);
      r.contact = b.contact || '';
      r.paid = b.paid || '未匯款';
      r.shipped = b.shipped || '未寄出';
      r.shipFee = num(b.shipFee, 0);
      r.note = b.note || '';
    });
    var sorted = lines.slice().sort(function (a, b) { return num(a.createdAt, 0) - num(b.createdAt, 0); });
    sorted.forEach(function (l) {
      var r = get(l.buyer, l.tripId);
      if (!r.contact && l.contact) r.contact = l.contact;
      r.lines.push(l);
      var q = Number(l.qty) || 0;
      if (isCounted(l.status)) {
        r.qty += q;
        r.amount += q * (Number(l.unitTwd) || 0);
        r.lineCount += 1;
        if (l.status === '已點貨') { r.checkedQty += q; r.checkedCount += 1; }
      } else if (l.status === '缺貨退款') r.refunds.push(l);
    });
    return order.map(function (k) {
      var r = map[k];
      // 購買摘要：氣墊粉餅(21號)×2、蜂蜜奶油杏仁×3
      var parts = [];
      var agg = {};
      r.lines.forEach(function (l) {
        if (!isCounted(l.status)) return;
        var label = l.productName + (l.variant ? '(' + l.variant + ')' : '');
        if (agg[label] == null) { agg[label] = 0; parts.push(label); }
        agg[label] += Number(l.qty) || 0;
      });
      r.summary = parts.map(function (p) { return p + '×' + agg[p]; }).join('、');
      r.grand = r.amount + r.shipFee;
      return r;
    });
  }

  // LINE 連線公告
  function buildLineAnnouncement(product, storeUrl, now) {
    var vars = parseVariants(product.variants);
    var out = ['🇰🇷【限時連線】' + product.name, '💰 NT$' + fmtMoney(product.twd)];
    if (vars.length) out.push('🎨 規格：' + vars.join('／'));
    var dl = num(product.deadline, '');
    if (dl === '') out.push('⏰ 不限時，售完為止');
    else if (now != null && dl <= now) out.push('⏰ 已收單（' + fmtTaipei(dl) + '）');
    else out.push('⏰ 收單：' + fmtTaipei(dl) + '（台灣時間）');
    var limit = num(product.stockLimit, '');
    if (limit !== '') out.push('📦 限量 ' + limit + ' 件');
    out.push('👉 下單：' + storeUrl + '?trip=' + encodeURIComponent(product.tripId) + '&pid=' + encodeURIComponent(product.id));
    return out.join('\n');
  }

  // LINE 對帳單（buyerSummary = aggregateByBuyer 的一列）
  function buildBuyerBill(b, settings, tripName) {
    settings = settings || {};
    var out = [b.buyer + ' 您好～這是 ' + (tripName || '本次連線') + ' 的對帳單 🧾'];
    var i = 0;
    b.lines.forEach(function (l) {
      if (!isCounted(l.status)) return;
      i += 1;
      var q = Number(l.qty) || 0;
      out.push(i + '. ' + l.productName + (l.variant ? ' ' + l.variant : '') + ' × ' + q + '  NT$' + fmtMoney(q * (Number(l.unitTwd) || 0)));
    });
    b.refunds.forEach(function (l) {
      out.push('（缺貨退款：' + l.productName + (l.variant ? ' ' + l.variant : '') + ' × ' + l.qty + '，已扣除）');
    });
    out.push('商品小計 NT$' + fmtMoney(b.amount));
    if (b.shipFee > 0) out.push('運費 NT$' + fmtMoney(b.shipFee));
    out.push('應付合計 NT$' + fmtMoney(b.amount + (b.shipFee > 0 ? b.shipFee : 0)));
    if (settings.remitInfo) out.push(String(settings.remitInfo));
    if (settings.lineFooter) out.push(String(settings.lineFooter));
    return out.join('\n');
  }

  /* ---------------- 純 JS SHA-256 / HMAC（示範模式與測試用） ---------------- */

  function utf8(s) {
    var out = [];
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
        var c2 = s.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00); i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  var K256 = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
    0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70,
    0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

  function sha256Bytes(bytes) {
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var m = bytes.slice();
    var bitLen = bytes.length * 8;
    m.push(0x80);
    while (m.length % 64 !== 56) m.push(0);
    var hi = Math.floor(bitLen / 0x100000000);
    m.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
      (bitLen >>> 24) & 255, (bitLen >>> 16) & 255, (bitLen >>> 8) & 255, bitLen & 255);
    var w = new Array(64);
    for (var off = 0; off < m.length; off += 64) {
      for (var t = 0; t < 16; t++) w[t] = (m[off + t * 4] << 24) | (m[off + t * 4 + 1] << 16) | (m[off + t * 4 + 2] << 8) | m[off + t * 4 + 3];
      for (t = 16; t < 64; t++) {
        var x = w[t - 15], y = w[t - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (k + S1 + ch + K256[t] + w[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
    }
    var out = [];
    for (var i = 0; i < 8; i++) out.push((h[i] >>> 24) & 255, (h[i] >>> 16) & 255, (h[i] >>> 8) & 255, h[i] & 255);
    return out;
  }

  function toHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += ((bytes[i] + 256) % 256 + 0x100).toString(16).slice(1);
    return s;
  }

  function sha256Hex(s) { return toHex(sha256Bytes(utf8(s))); }

  function hmacSha256Hex(key, msg) {
    var k = utf8(key);
    if (k.length > 64) k = sha256Bytes(k);
    while (k.length < 64) k.push(0);
    var ipad = [], opad = [];
    for (var i = 0; i < 64; i++) { ipad.push(k[i] ^ 0x36); opad.push(k[i] ^ 0x5c); }
    return toHex(sha256Bytes(opad.concat(sha256Bytes(ipad.concat(utf8(msg))))));
  }

  // 近似常數時間比較
  function safeEqual(a, b) {
    a = String(a); b = String(b);
    var diff = a.length ^ b.length;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
    return diff === 0;
  }

  /* ---------------- 欄位轉換 ---------------- */

  var parseRow = {
    trips: function (r) {
      return { _r: r._r, id: str(r.id), name: str(r.name), rate: num(r.rate, 0), markupMul: num(r.markupMul, 1), markupFixed: num(r.markupFixed, 0),
        roundTo: num(r.roundTo, 1) || 1, status: str(r.status) || 'active', createdAt: num(r.createdAt, 0), note: str(r.note) };
    },
    products: function (r) {
      return { _r: r._r, id: str(r.id), tripId: str(r.tripId), name: str(r.name), category: str(r.category), krw: num(r.krw, 0), twd: num(r.twd, 0),
        twdManual: toBool(r.twdManual), variants: str(r.variants), image: str(r.image), imgVer: num(r.imgVer, 0), deadline: optNum(r.deadline),
        stockLimit: optNum(r.stockLimit), state: str(r.state) || 'open', purchased: parseJson(r.purchased, {}), createdAt: num(r.createdAt, 0),
        updatedAt: num(r.updatedAt, 0), sort: num(r.sort, 0), note: str(r.note) };
    },
    orders: function (r) {
      return { _r: r._r, lineId: str(r.lineId), orderId: str(r.orderId), createdAt: num(r.createdAt, 0), tripId: str(r.tripId), buyer: str(r.buyer),
        contact: str(r.contact), productId: str(r.productId), productName: str(r.productName), variant: str(r.variant), qty: num(r.qty, 0),
        unitTwd: num(r.unitTwd, 0), status: str(r.status) || '待配貨', note: str(r.note), buyerKey: str(r.buyerKey), source: str(r.source) || 'buyer' };
    },
    buyers: function (r) {
      return { _r: r._r, tripId: str(r.tripId), buyer: str(r.buyer), contact: str(r.contact), paid: str(r.paid) || '未匯款',
        shipped: str(r.shipped) || '未寄出', shipFee: num(r.shipFee, 0), note: str(r.note), updatedAt: num(r.updatedAt, 0) };
    },
    settings: function (r) { return { _r: r._r, key: str(r.key), value: r.value == null ? '' : String(r.value) }; }
  };

  function serialize(table, obj) {
    var out = {};
    TABLES[table].cols.forEach(function (c) {
      var v = obj[c];
      if (c === 'purchased') v = JSON.stringify(v || {});
      if (v == null) v = '';
      if (typeof v === 'string' && v.length > MAX_CELL) v = v.slice(0, MAX_CELL);
      out[c] = v;
    });
    if (obj._r != null) out._r = obj._r;
    return out;
  }

  /* ---------------- 單次請求的資料存取（每張表只讀一次） ---------------- */

  function Db(adapter) { this.a = adapter; this.cache = {}; }
  Db.prototype.all = function (t) {
    if (!this.cache[t]) this.cache[t] = (this.a.readTable(TABLES[t].sheet) || []).map(parseRow[t]);
    return this.cache[t];
  };
  Db.prototype.insert = function (t, objs) {
    if (!objs.length) return;
    var list = this.all(t);
    var rows = objs.map(function (o) { return serialize(t, o); });
    this.a.appendRows(TABLES[t].sheet, rows);
    objs.forEach(function (o, i) { o._r = rows[i]._r; list.push(o); });
  };
  Db.prototype.update = function (t, objs) {
    if (!objs.length) return;
    this.a.updateRows(TABLES[t].sheet, objs.map(function (o) { return serialize(t, o); }));
  };
  Db.prototype.remove = function (t, obj) {
    this.a.deleteRow(TABLES[t].sheet, obj._r);
    delete this.cache[t];
  };

  /* ---------------- 核心 ---------------- */

  function createCore(adapter) {
    var PUBLIC = { ping: 1, getStore: 1, getImages: 1, placeOrder: 1, myOrders: 1, cancelLine: 1, login: 1, changeAdminCode: 1 };
    var WRITES = { placeOrder: 1, cancelLine: 1, login: 1, changeAdminCode: 1, saveTrip: 1, setActiveTrip: 1, saveSettings: 1, saveProduct: 1,
      deleteProduct: 1, productAction: 1, adminAddOrder: 1, setLineStatus: 1, setLineQty: 1, setBuyer: 1, setPurchased: 1, allocate: 1 };

    function settingsOf(db) {
      var s = {};
      for (var k in DEFAULT_SETTINGS) s[k] = DEFAULT_SETTINGS[k];
      db.all('settings').forEach(function (r) { if (r.key) s[r.key] = r.value; });
      return s;
    }

    function putSettings(db, obj) {
      var rows = db.all('settings');
      var ups = [], ins = [];
      Object.keys(obj).forEach(function (k) {
        var row = null;
        rows.forEach(function (r) { if (r.key === k) row = r; });
        if (row) { row.value = String(obj[k]); ups.push(row); } else ins.push({ key: k, value: String(obj[k]) });
      });
      db.update('settings', ups);
      db.insert('settings', ins);
    }

    function findTrip(db, id) {
      var t = null;
      db.all('trips').forEach(function (r) { if (r.id === id) t = r; });
      return t;
    }

    function resolveTrip(db, tripId) {
      var id = str(tripId) || settingsOf(db).activeTripId;
      return id ? findTrip(db, id) : null;
    }

    function findProduct(db, id) {
      var p = null;
      db.all('products').forEach(function (r) { if (r.id === id) p = r; });
      return p;
    }

    function tripLines(db, tripId) { return db.all('orders').filter(function (l) { return l.tripId === tripId; }); }

    function sortProducts(list) {
      return list.slice().sort(function (a, b) { return b.sort - a.sort || b.createdAt - a.createdAt; });
    }

    function imageUrlOf(p) { return /^https:\/\//.test(p.image) ? p.image : ''; }

    /* ---- 管理員驗證 ---- */

    function tokenSecret() {
      var s = adapter.getProp('TOKEN_SECRET');
      if (!s || s.length < 32) {
        s = (adapter.uuid() + adapter.uuid()).replace(/-/g, '').toLowerCase().slice(0, 64);
        while (s.length < 64) s += adapter.sha256Hex(s + adapter.now()).slice(0, 64 - s.length);
        adapter.setProp('TOKEN_SECRET', s);
      }
      return s;
    }

    function sign(exp, nonce, code) {
      return adapter.hmacSha256Hex(tokenSecret(), 'r1.' + exp + '.' + nonce + '.' + adapter.sha256Hex(code));
    }

    function makeToken(remember) {
      var code = adapter.getProp('ADMIN_CODE');
      var exp = adapter.now() + (remember ? 30 * DAY : 12 * HOUR);
      var nonce = adapter.uuid().replace(/-/g, '').slice(0, 16);
      return { token: 'r1.' + exp + '.' + nonce + '.' + sign(exp, nonce, code), exp: exp };
    }

    function verifyToken(token) {
      var parts = String(token || '').split('.');
      var code = adapter.getProp('ADMIN_CODE');
      if (parts.length !== 4 || parts[0] !== 'r1' || !code) return false;
      var exp = Number(parts[1]);
      if (!isFinite(exp) || exp <= adapter.now()) return false;
      return safeEqual(sign(parts[1], parts[2], code), parts[3]);
    }

    function requireAdmin(p) { if (!verifyToken(p && p.token)) fail('登入已過期，請重新登入', 'AUTH'); }

    var FAIL_WINDOW = 10 * MIN, FAIL_MAX = 8;

    function login(p) {
      var code = adapter.getProp('ADMIN_CODE');
      if (!code) fail('尚未設定管理碼，請在試算表選單『韓國代購 → 設定／變更管理碼』設定', 'NO_CODE');
      var now = adapter.now();
      var st = parseJson(adapter.getProp('LOGIN_FAILS'), {});
      if (st.until && st.until > now) fail('嘗試次數過多，請 10 分鐘後再試', 'THROTTLE');
      if (!safeEqual(adapter.sha256Hex(String(p.code || '')), adapter.sha256Hex(code))) {
        if (!st.since || now - st.since > FAIL_WINDOW || (st.until && st.until <= now)) st = { n: 0, since: now };
        st.n += 1;
        if (st.n >= FAIL_MAX) st.until = now + FAIL_WINDOW;
        adapter.setProp('LOGIN_FAILS', JSON.stringify(st));
        fail('管理碼不正確', 'BAD_CODE');
      }
      if (st.n) adapter.setProp('LOGIN_FAILS', '');
      return makeToken(p.remember !== false);
    }

    function changeAdminCode(p) {
      requireAdmin(p);
      var code = adapter.getProp('ADMIN_CODE');
      if (!safeEqual(adapter.sha256Hex(String(p.oldCode || '')), adapter.sha256Hex(code))) fail('舊管理碼不正確', 'BAD_CODE');
      var nc = String(p.newCode || '');
      if (nc.length < 6) fail('新管理碼至少 6 個字');
      if (nc.length > 200) fail('新管理碼太長');
      adapter.setProp('ADMIN_CODE', nc);
      return makeToken(p.remember !== false);
    }

    /* ---- 公開 ---- */

    function ping(db) {
      return { version: 'v' + VERSION, serverNow: adapter.now(), shopName: settingsOf(db).shopName, hasAdminCode: !!adapter.getProp('ADMIN_CODE') };
    }

    function publicProduct(p, sold, now) {
      var vars = parseVariants(p.variants);
      var limit = p.stockLimit;
      return { id: p.id, name: p.name, category: p.category, twd: p.twd, variants: vars, hasImage: !!p.image, imgVer: p.imgVer,
        imageUrl: imageUrlOf(p), deadline: p.deadline, stockLimit: limit, remaining: limit === '' ? null : Math.max(0, limit - sold),
        state: p.state, effectiveStatus: effectiveStatus(p, sold, now), note: p.note };
    }

    function getStore(db, p) {
      var now = adapter.now();
      var s = settingsOf(db);
      var trip = resolveTrip(db, p.tripId);
      if (!trip || trip.status === 'archived') return { serverNow: now, shopName: s.shopName, trip: null, products: [] };
      var lines = tripLines(db, trip.id);
      var products = sortProducts(db.all('products').filter(function (x) { return x.tripId === trip.id; }));
      return {
        serverNow: now, shopName: s.shopName, trip: { id: trip.id, name: trip.name },
        products: products.map(function (x) { return publicProduct(x, sumSold(lines, x.id), now); })
      };
    }

    function getImages(db, p) {
      var ids = Array.isArray(p.ids) ? p.ids.slice(0, 12).map(String) : [];
      var out = {};
      db.all('products').forEach(function (x) {
        if (ids.indexOf(x.id) >= 0 && /^data:image\//.test(x.image)) out[x.id] = x.image;
      });
      return out;
    }

    // 驗證並建立訂單（買家下單與賣家代客下單共用）
    function createOrder(db, p, seller) {
      var now = adapter.now();
      var trip = resolveTrip(db, p.tripId);
      if (!trip) fail('找不到這次連線，請重新整理');
      if (trip.status === 'archived' && !seller) fail('這次連線已結束');
      var buyer = cleanBuyerName(p.buyer);
      if (!buyer) fail('請填寫買家暱稱／LINE 名稱');
      if (buyer.length > 30) fail('暱稱最多 30 個字');
      var contact = str(p.contact, 200);
      var items = Array.isArray(p.items) ? p.items : [];
      if (!items.length) fail('清單是空的');
      if (items.length > 50) fail('一次最多 50 項');
      var lines = tripLines(db, trip.id);
      var used = {};   // 同一張單內已佔用數量
      var plan = [];
      items.forEach(function (it) {
        var prod = findProduct(db, str(it && it.productId));
        if (!prod || prod.tripId !== trip.id) fail('有商品已下架，請重新整理後再試');
        var label = '『' + prod.name + '』';
        var qty = Number(it.qty);
        if (!isInt(qty) || qty < 1 || qty > (seller ? 999 : 20)) fail(label + '數量需為 1–' + (seller ? 999 : 20));
        var vars = parseVariants(prod.variants);
        var variant = cleanBuyerName(it.variant);
        if (vars.length) {
          if (!variant) fail(label + '請選擇規格');
          if (vars.indexOf(variant) < 0) fail(label + '沒有「' + variant + '」這個規格，請重新選擇');
        } else variant = '';
        var need = (used[prod.id] || 0) + qty;   // 同一張單內同商品合併計算
        var ignoreStock = seller && p.ignoreStock === true;
        if (!ignoreStock) {
          if (prod.state === 'soldout') fail(label + '已搶完');
          if (prod.stockLimit !== '') {
            var remaining = prod.stockLimit - sumSold(lines, prod.id);
            if (remaining <= 0) fail(label + '已搶完');
            if (remaining < need) fail(label + '只剩 ' + remaining + ' 件');
          }
        }
        if (!seller) {
          if (prod.state === 'closed' || (prod.deadline !== '' && prod.deadline <= now)) fail(label + '已收單・過了就沒了');
        }
        used[prod.id] = (used[prod.id] || 0) + qty;
        plan.push({ prod: prod, variant: variant, qty: qty });
      });
      var orderId = 'K' + now.toString(36).toUpperCase().slice(-6) + adapter.uuid().replace(/-/g, '').slice(0, 4).toUpperCase();
      var newLines = plan.map(function (x) {
        return { lineId: adapter.uuid(), orderId: orderId, createdAt: now, tripId: trip.id, buyer: buyer, contact: contact,
          productId: x.prod.id, productName: x.prod.name, variant: x.variant, qty: x.qty, unitTwd: x.prod.twd, status: '待配貨',
          note: seller ? str(p.note, 200) : '', buyerKey: seller ? '' : str(p.buyerKey, 80), source: seller ? 'seller' : 'buyer' };
      });
      db.insert('orders', newLines);
      upsertBuyer(db, trip.id, buyer, { contact: contact });
      var total = 0;
      newLines.forEach(function (l) { total += l.qty * l.unitTwd; });
      return {
        orderId: orderId, buyer: buyer, total: total, tripName: trip.name,
        lines: newLines.map(function (l) { return { lineId: l.lineId, productName: l.productName, variant: l.variant, qty: l.qty, unitTwd: l.unitTwd }; })
      };
    }

    function findBuyerRow(db, tripId, name) {
      var key = normalizeBuyer(name), row = null;
      db.all('buyers').forEach(function (b) { if (b.tripId === tripId && normalizeBuyer(b.buyer) === key) row = b; });
      return row;
    }

    function upsertBuyer(db, tripId, name, patch) {
      var row = findBuyerRow(db, tripId, name);
      var now = adapter.now();
      if (!row) {
        row = { tripId: tripId, buyer: cleanBuyerName(name), contact: '', paid: '未匯款', shipped: '未寄出', shipFee: 0, note: '', updatedAt: now };
        applyBuyerPatch(row, patch);
        db.insert('buyers', [row]);
      } else {
        applyBuyerPatch(row, patch);
        row.updatedAt = now;
        db.update('buyers', [row]);
      }
      return row;
    }

    function applyBuyerPatch(row, patch) {
      if (patch.contact != null && str(patch.contact)) row.contact = str(patch.contact, 200);
      if (patch.paid != null) {
        if (['未匯款', '已匯款'].indexOf(patch.paid) < 0) fail('付款狀態不正確');
        row.paid = patch.paid;
      }
      if (patch.shipped != null) {
        if (['未寄出', '已寄出'].indexOf(patch.shipped) < 0) fail('寄送狀態不正確');
        row.shipped = patch.shipped;
      }
      if (patch.shipFee != null) {
        var f = Number(patch.shipFee === '' ? 0 : patch.shipFee);
        if (!isInt(f) || f < 0 || f > 100000) fail('運費需為 0 以上的整數');
        row.shipFee = f;
      }
      if (patch.note != null) row.note = str(patch.note, 500);
    }

    function lineCancellable(db, l, now) {
      if (l.status !== '待配貨') return false;
      var prod = findProduct(db, l.productId);
      if (!prod) return false;
      if (prod.state === 'closed') return false;
      return prod.deadline === '' || prod.deadline > now;
    }

    function myOrders(db, p) {
      var trip = resolveTrip(db, p.tripId);
      var key = normalizeBuyer(p.buyer);
      if (!key) fail('請輸入暱稱');
      if (!trip) return { lines: [], total: 0, shipFee: 0, grand: 0, paid: '未匯款', shipped: '未寄出', tripName: '' };
      var now = adapter.now();
      var bk = str(p.buyerKey);
      var mine = tripLines(db, trip.id).filter(function (l) { return normalizeBuyer(l.buyer) === key; })
        .sort(function (a, b) { return a.createdAt - b.createdAt; });
      var brow = findBuyerRow(db, trip.id, p.buyer);
      var total = 0;
      var lines = mine.map(function (l) {
        if (isCounted(l.status)) total += l.qty * l.unitTwd;
        return { lineId: l.lineId, orderId: l.orderId, productName: l.productName, variant: l.variant, qty: l.qty, unitTwd: l.unitTwd,
          status: l.status, createdAt: l.createdAt, canCancel: !!bk && l.buyerKey === bk && lineCancellable(db, l, now) };
      });
      var shipFee = brow ? brow.shipFee : 0;
      return { tripName: trip.name, buyer: mine.length ? mine[0].buyer : cleanBuyerName(p.buyer), lines: lines, total: total,
        shipFee: shipFee, grand: total + shipFee, paid: brow ? brow.paid : '未匯款', shipped: brow ? brow.shipped : '未寄出' };
    }

    function cancelLine(db, p) {
      var line = null;
      db.all('orders').forEach(function (l) { if (l.lineId === str(p.lineId)) line = l; });
      if (!line) fail('找不到這筆訂單');
      if (!str(p.buyerKey) || !safeEqual(line.buyerKey, str(p.buyerKey))) fail('只能取消自己在這支手機下的訂單');
      if (line.status !== '待配貨') fail('這筆訂單目前是「' + line.status + '」，無法取消');
      if (!lineCancellable(db, line, adapter.now())) fail('已過收單時間，無法取消，請私訊賣家');
      line.status = '已取消';
      db.update('orders', [line]);
      return { lineId: line.lineId, status: line.status };
    }

    /* ---- 管理 ---- */

    function adminBootstrap(db, p) {
      var s = settingsOf(db);
      var trips = db.all('trips').slice().sort(function (a, b) { return b.createdAt - a.createdAt; });
      var trip = resolveTrip(db, p.tripId) || trips.filter(function (t) { return t.status !== 'archived'; })[0] || trips[0] || null;
      var data = { serverNow: adapter.now(), settings: s, trips: trips.map(stripR), activeTripId: s.activeTripId, trip: trip ? stripR(trip) : null,
        products: [], lines: [], buyers: [] };
      if (!trip) return data;
      data.products = sortProducts(db.all('products').filter(function (x) { return x.tripId === trip.id; })).map(function (x) {
        var o = stripR(x);
        o.hasImage = !!x.image;
        o.imageUrl = imageUrlOf(x);
        delete o.image;
        return o;
      });
      data.lines = tripLines(db, trip.id).map(stripR);
      data.buyers = db.all('buyers').filter(function (b) { return b.tripId === trip.id; }).map(stripR);
      return data;
    }

    function stripR(o) {
      var c = {};
      for (var k in o) if (k !== '_r') c[k] = o[k];
      return c;
    }

    function validTripFields(t, src) {
      if (src.name != null) t.name = str(src.name, 60);
      if (!t.name) fail('請填寫趟次名稱');
      ['rate', 'markupMul', 'markupFixed', 'roundTo'].forEach(function (k) {
        if (src[k] != null && src[k] !== '') t[k] = Number(src[k]);
      });
      if (!(t.rate > 0 && t.rate < 10)) fail('匯率需大於 0（例如 0.0235）');
      if (!(t.markupMul > 0 && t.markupMul < 10)) fail('加價倍率需大於 0（例如 1.15）');
      if (!(t.markupFixed >= 0 && t.markupFixed < 100000)) fail('固定加價需為 0 以上');
      if (!(isInt(t.roundTo) && t.roundTo >= 1 && t.roundTo <= 1000)) fail('進位單位需為 1 以上的整數');
      if (src.status != null) {
        if (['active', 'archived'].indexOf(src.status) < 0) fail('狀態不正確');
        t.status = src.status;
      }
      if (src.note != null) t.note = str(src.note, 500);
    }

    function saveTrip(db, p) {
      var src = p.trip || {};
      var now = adapter.now();
      var trip;
      if (src.id) {
        trip = findTrip(db, str(src.id));
        if (!trip) fail('找不到這個趟次');
        validTripFields(trip, src);
        db.update('trips', [trip]);
        // 匯率／加價變更 → 重新計算未手動定價的商品
        var ups = [];
        db.all('products').forEach(function (x) {
          if (x.tripId === trip.id && !x.twdManual) {
            var t = calcTwd(x.krw, trip);
            if (t !== x.twd) { x.twd = t; x.updatedAt = now; ups.push(x); }
          }
        });
        db.update('products', ups);
      } else {
        trip = { id: 'T' + adapter.uuid().replace(/-/g, '').slice(0, 10), name: '', rate: 0.0235, markupMul: 1.15, markupFixed: 50, roundTo: 10,
          status: 'active', createdAt: now, note: '' };
        validTripFields(trip, src);
        db.insert('trips', [trip]);
      }
      var s = settingsOf(db);
      if (p.setActive || !s.activeTripId || !findTrip(db, s.activeTripId)) putSettings(db, { activeTripId: trip.id });
      return { trip: stripR(trip), activeTripId: settingsOf(db).activeTripId };
    }

    function setActiveTrip(db, p) {
      var trip = findTrip(db, str(p.tripId));
      if (!trip) fail('找不到這個趟次');
      if (trip.status === 'archived') { trip.status = 'active'; db.update('trips', [trip]); }
      putSettings(db, { activeTripId: trip.id });
      return { activeTripId: trip.id };
    }

    function saveSettings(db, p) {
      var src = p.settings || {};
      var lim = { shopName: 40, remitInfo: 1000, lineFooter: 500 };
      var patch = {};
      Object.keys(lim).forEach(function (k) {
        if (src[k] != null) patch[k] = String(src[k]).replace(/\r\n/g, '\n').slice(0, lim[k]).replace(/^\s+|\s+$/g, '');
      });
      if (patch.shopName === '') patch.shopName = DEFAULT_SETTINGS.shopName;
      putSettings(db, patch);
      return { settings: settingsOf(db) };
    }

    function checkImage(img) {
      img = String(img == null ? '' : img);
      if (!img) return '';
      if (/^data:image\/(jpeg|png|webp|gif|svg\+xml);base64,[A-Za-z0-9+\/=]+$/.test(img) || /^data:image\/svg\+xml[;,]/.test(img)) {
        if (img.length > MAX_IMAGE_CHARS) fail('照片太大（' + img.length + ' 字元，上限 ' + MAX_IMAGE_CHARS + '），請重新選擇或縮小');
        return img;
      }
      if (/^https:\/\/[^\s"'<>]+$/.test(img) && img.length <= 2000) return img;
      fail('圖片格式不正確：請上傳照片或貼 https:// 開頭的網址');
    }

    function saveProduct(db, p) {
      var src = p.product || {};
      var now = adapter.now();
      var prod, isNew = !src.id;
      if (isNew) {
        var trip = resolveTrip(db, src.tripId);
        if (!trip) fail('請先在「設定」建立連線趟次');
        var maxSort = 0;
        db.all('products').forEach(function (x) { if (x.sort > maxSort) maxSort = x.sort; });
        prod = { id: 'P' + adapter.uuid().replace(/-/g, '').slice(0, 10), tripId: trip.id, name: '', category: '其他', krw: 0, twd: 0, twdManual: false,
          variants: '', image: '', imgVer: 0, deadline: '', stockLimit: '', state: 'open', purchased: {}, createdAt: now, updatedAt: now,
          sort: maxSort + 1, note: '' };
      } else {
        prod = findProduct(db, str(src.id));
        if (!prod) fail('找不到這個商品');
      }
      var trip2 = findTrip(db, prod.tripId);
      if (src.name != null) prod.name = str(src.name, 80);
      if (!prod.name) fail('請填寫商品名稱');
      if (src.category != null) prod.category = str(src.category, 30) || '其他';
      if (src.krw != null) {
        var krw = Number(src.krw === '' ? 0 : src.krw);
        if (!(krw >= 0 && krw < 1e9)) fail('韓幣價格不正確');
        prod.krw = Math.round(krw);
      }
      if (src.twdManual != null) prod.twdManual = toBool(src.twdManual);
      if (prod.twdManual) {
        if (src.twd != null) {
          var twd = Number(src.twd);
          if (!(isInt(twd) && twd >= 0 && twd < 1e7)) fail('台幣售價需為整數');
          prod.twd = twd;
        }
      } else prod.twd = calcTwd(prod.krw, trip2);
      if (!(prod.twd > 0)) fail('售價需大於 0，請填韓幣價或台幣售價');
      if (src.variants != null) prod.variants = parseVariants(src.variants).join(', ');
      if (Object.prototype.hasOwnProperty.call(src, 'image')) {
        var img = checkImage(src.image);
        if (img !== prod.image) { prod.image = img; prod.imgVer = (prod.imgVer || 0) + 1; }
      }
      if (src.deadline != null) {
        if (src.deadline === '') prod.deadline = '';
        else {
          var dl = Number(src.deadline);
          if (!isFinite(dl) || dl < 0) fail('截止時間不正確');
          prod.deadline = Math.round(dl);
          if (dl > now && prod.state === 'closed') prod.state = 'open';
        }
      }
      if (src.stockLimit != null) {
        if (src.stockLimit === '') prod.stockLimit = '';
        else {
          var lim = Number(src.stockLimit);
          if (!isInt(lim) || lim < 1 || lim > 100000) fail('限量件數需為 1 以上的整數');
          prod.stockLimit = lim;
        }
      }
      if (src.state != null) {
        if (['open', 'closed', 'soldout'].indexOf(src.state) < 0) fail('狀態不正確');
        prod.state = src.state;
      }
      if (src.note != null) prod.note = str(src.note, 300);
      prod.updatedAt = now;
      if (isNew) db.insert('products', [prod]); else db.update('products', [prod]);
      var o = stripR(prod);
      o.hasImage = !!prod.image;
      o.imageUrl = imageUrlOf(prod);
      delete o.image;
      return { product: o };
    }

    function deleteProduct(db, p) {
      var prod = findProduct(db, str(p.id));
      if (!prod) fail('找不到這個商品');
      var has = db.all('orders').some(function (l) { return l.productId === prod.id && l.status !== '已取消'; });
      if (has && p.force !== true) fail('這個商品已經有人下單，不能刪除；請改按「立即結單」', 'HAS_ORDERS');
      db.remove('products', prod);
      return { id: prod.id };
    }

    function productAction(db, p) {
      var prod = findProduct(db, str(p.id));
      if (!prod) fail('找不到這個商品');
      var now = adapter.now();
      switch (p.op) {
        case 'extend30':
          prod.deadline = (prod.deadline === '' ? now : Math.max(prod.deadline, now)) + 30 * MIN;
          if (prod.state === 'closed') prod.state = 'open';
          break;
        case 'close': prod.deadline = now; prod.state = 'closed'; break;
        case 'reopen':
          prod.state = 'open';
          if (prod.deadline !== '' && prod.deadline <= now) prod.deadline = now + 30 * MIN;
          break;
        case 'soldout': prod.state = 'soldout'; break;
        case 'unsoldout':
          prod.state = prod.deadline !== '' && prod.deadline <= now ? 'closed' : 'open';
          break;
        default: fail('不支援的操作');
      }
      prod.updatedAt = now;
      db.update('products', [prod]);
      return { product: { id: prod.id, deadline: prod.deadline, state: prod.state } };
    }

    function findLines(db, ids) {
      var want = {};
      (Array.isArray(ids) ? ids : []).forEach(function (id) { want[String(id)] = 1; });
      return db.all('orders').filter(function (l) { return want[l.lineId]; });
    }

    function setLineStatus(db, p) {
      if (LINE_STATUS.indexOf(p.status) < 0) fail('狀態不正確');
      var lines = findLines(db, p.lineIds);
      if (!lines.length) fail('找不到訂單明細');
      lines.forEach(function (l) { l.status = p.status; });
      db.update('orders', lines);
      return { count: lines.length, status: p.status };
    }

    function setLineQty(db, p) {
      var lines = findLines(db, [p.lineId]);
      if (!lines.length) fail('找不到訂單明細');
      var q = Number(p.qty);
      if (!isInt(q) || q < 1 || q > 999) fail('數量需為 1 以上的整數');
      lines[0].qty = q;
      db.update('orders', lines);
      return { lineId: lines[0].lineId, qty: q };
    }

    function setBuyer(db, p) {
      var trip = resolveTrip(db, p.tripId);
      if (!trip) fail('找不到這次連線');
      if (!cleanBuyerName(p.buyer)) fail('請填寫買家暱稱');
      var row = upsertBuyer(db, trip.id, p.buyer, p);
      return { buyer: stripR(row) };
    }

    function setPurchased(db, p) {
      var prod = findProduct(db, str(p.productId));
      if (!prod) fail('找不到這個商品');
      var q = Number(p.qty);
      if (!isInt(q) || q < 0 || q > 99999) fail('已買到數量需為 0 以上的整數');
      var v = cleanBuyerName(p.variant);
      var vars = parseVariants(prod.variants);
      if (vars.length && vars.indexOf(v) < 0) {
        var seen = db.all('orders').some(function (l) { return l.productId === prod.id && l.variant === v; });
        if (!seen) fail('規格不正確');
      }
      prod.purchased = parseJson(prod.purchased, {});
      prod.purchased[v] = q;
      prod.updatedAt = adapter.now();
      db.update('products', [prod]);
      return { productId: prod.id, purchased: prod.purchased };
    }

    // 依下單順序（先下先得）分配已買到的數量；不夠的變缺貨退款
    function allocate(db, p) {
      var prod = findProduct(db, str(p.productId));
      if (!prod) fail('找不到這個商品');
      var v = cleanBuyerName(p.variant);
      var purchased = parseJson(prod.purchased, {});
      if (purchased[v] == null) fail('請先填寫「已買到」數量');
      var budget = Number(purchased[v]) || 0;
      var lines = db.all('orders').filter(function (l) { return l.productId === prod.id && (l.variant || '') === v && l.status !== '已取消'; })
        .sort(function (a, b) { return a.createdAt - b.createdAt || a._r - b._r; });
      var ups = [], ins = [];
      var sum = { purchased: budget, demand: 0, kept: 0, refunded: 0, splitLines: 0, refundedLines: 0 };
      lines.forEach(function (l) {
        sum.demand += l.qty;
        var before = l.status;
        if (budget >= l.qty) {
          budget -= l.qty;
          sum.kept += l.qty;
          if (l.status === '缺貨退款') l.status = '待配貨';
        } else if (budget > 0) {
          var rest = l.qty - budget;
          sum.kept += budget;
          sum.refunded += rest;
          sum.splitLines += 1;
          l.qty = budget;
          if (l.status === '缺貨退款') l.status = '待配貨';
          budget = 0;
          ins.push({ lineId: adapter.uuid(), orderId: l.orderId, createdAt: l.createdAt, tripId: l.tripId, buyer: l.buyer, contact: l.contact,
            productId: l.productId, productName: l.productName, variant: l.variant, qty: rest, unitTwd: l.unitTwd, status: '缺貨退款',
            note: '分配不足拆出', buyerKey: l.buyerKey, source: l.source });
          ups.push(l);
          return;
        } else {
          l.status = '缺貨退款';
          sum.refunded += l.qty;
          sum.refundedLines += 1;
        }
        if (l.status !== before) ups.push(l);
      });
      db.update('orders', ups);
      db.insert('orders', ins);
      return sum;
    }

    var ACTIONS = {
      ping: function (db) { return ping(db); },
      getStore: getStore, getImages: getImages,
      placeOrder: function (db, p) { return createOrder(db, p, false); },
      myOrders: myOrders, cancelLine: cancelLine,
      login: function (db, p) { return login(p); },
      changeAdminCode: function (db, p) { return changeAdminCode(p); },
      adminBootstrap: adminBootstrap, saveTrip: saveTrip, setActiveTrip: setActiveTrip, saveSettings: saveSettings,
      saveProduct: saveProduct, deleteProduct: deleteProduct, productAction: productAction,
      adminAddOrder: function (db, p) { return createOrder(db, p, true); },
      setLineStatus: setLineStatus, setLineQty: setLineQty, setBuyer: setBuyer, setPurchased: setPurchased, allocate: allocate
    };

    function handle(action, payload) {
      var p = payload && typeof payload === 'object' ? payload : {};
      try {
        var fn = ACTIONS[action];
        if (!fn) fail('不支援的操作：' + String(action).slice(0, 40), 'NO_ACTION');
        var run = function () {
          if (!PUBLIC[action]) requireAdmin(p);
          var data = fn(new Db(adapter), p);
          if (WRITES[action] && action !== 'login' && adapter.onWrite) adapter.onWrite();
          return data;
        };
        var data = WRITES[action] ? adapter.withLock(run) : run();
        return { ok: true, data: data, serverNow: adapter.now() };
      } catch (e) {
        if (e instanceof UserError) return { ok: false, error: e.message, code: e.code, serverNow: adapter.now() };
        // adapter 可丟出 {userMessage, code}（例如鎖定逾時）
        if (e && e.userMessage) return { ok: false, error: e.userMessage, code: e.code || 'BUSY', serverNow: adapter.now() };
        return { ok: false, error: '系統錯誤：' + (e && e.message ? e.message : String(e)), code: 'ERR', serverNow: adapter.now() };
      }
    }

    return { handle: handle };
  }

  /* ---------------- 記憶體／localStorage adapter（測試與示範模式） ---------------- */

  // opts: { now(), load() → state|null, save(state), random() }
  function createMemoryAdapter(opts) {
    opts = opts || {};
    var state = (opts.load && opts.load()) || { tables: {}, props: {} };
    var rnd = opts.random || Math.random;
    function save() { if (opts.save) opts.save(state); }
    function table(name) { return state.tables[name] || (state.tables[name] = []); }
    return {
      state: state,
      now: opts.now || function () { return Date.now(); },
      uuid: function () {
        var h = '';
        for (var i = 0; i < 32; i++) h += Math.floor(rnd() * 16).toString(16);
        return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
      },
      sha256Hex: sha256Hex,
      hmacSha256Hex: hmacSha256Hex,
      getProp: function (k) { return state.props[k] == null ? null : state.props[k]; },
      setProp: function (k, v) { state.props[k] = String(v); save(); },
      readTable: function (name) {
        return table(name).map(function (r, i) { var o = {}; for (var k in r) o[k] = r[k]; o._r = i; return o; });
      },
      appendRows: function (name, rows) {
        var t = table(name);
        rows.forEach(function (r) { var o = {}; for (var k in r) if (k !== '_r') o[k] = r[k]; r._r = t.length; t.push(o); });
        save();
      },
      updateRows: function (name, rows) {
        var t = table(name);
        rows.forEach(function (r) { var o = {}; for (var k in r) if (k !== '_r') o[k] = r[k]; t[r._r] = o; });
        save();
      },
      deleteRow: function (name, r) { table(name).splice(r, 1); save(); },
      withLock: function (fn) { return fn(); }
    };
  }

  return {
    VERSION: VERSION, TABLES: TABLES, CATEGORIES: CATEGORIES, LINE_STATUS: LINE_STATUS, ENDING_MS: ENDING_MS, MAX_IMAGE_CHARS: MAX_IMAGE_CHARS,
    createCore: createCore, createMemoryAdapter: createMemoryAdapter,
    calcTwd: calcTwd, parseVariants: parseVariants, normalizeBuyer: normalizeBuyer, cleanBuyerName: cleanBuyerName,
    effectiveStatus: effectiveStatus, aggregateByProduct: aggregateByProduct, aggregateByBuyer: aggregateByBuyer,
    buildLineAnnouncement: buildLineAnnouncement, buildBuyerBill: buildBuyerBill,
    fmtMoney: fmtMoney, fmtTaipei: fmtTaipei, fmtTaipeiFull: fmtTaipeiFull, taipeiParts: taipeiParts, taipeiToMs: taipeiToMs,
    sha256Hex: sha256Hex, hmacSha256Hex: hmacSha256Hex, isCounted: isCounted
  };
})();

if (typeof module === 'object' && module.exports) module.exports = DaigouCore;

/*
 * 韓購小幫手 — Google Apps Script adapter
 * doGet / doPost、試算表儲存、ScriptProperties、LockService、Utilities HMAC、選單
 * （與 core.js 串接後輸出成 backend/Code.gs）
 */
/* global DaigouCore, SpreadsheetApp, PropertiesService, LockService, Utilities, ContentService, CacheService, Logger */

var SHEET_INFO_ = {};   // 單次執行內的分頁快取 {name: {sheet, headers}}
var STORE_CACHE_TTL_ = 20;

function bytesToHex_(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i++) s += ((bytes[i] + 256) % 256 + 0x100).toString(16).slice(1);
  return s;
}

function schemaBySheet_(name) {
  var T = DaigouCore.TABLES;
  for (var k in T) if (T[k].sheet === name) return T[k];
  return null;
}

// 確保分頁存在且標題列齊全（缺欄位就補在最後）
function sheetInfo_(name) {
  if (SHEET_INFO_[name]) return SHEET_INFO_[name];
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var schema = schemaBySheet_(name);
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, schema.cols.length).setValues([schema.cols]);
    // 全部存成純文字，避免「01 裸粉」之類被試算表自動轉型
    sheet.getRange(1, 1, Math.max(sheet.getMaxRows(), 2), schema.cols.length).setNumberFormat('@');
    sheet.setFrozenRows(1);
  }
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  var missing = schema.cols.filter(function (c) { return headers.indexOf(c) < 0; });
  if (missing.length) {
    var start = headers[0] === '' && headers.length === 1 ? 1 : headers.length + 1;
    sheet.getRange(1, start, 1, missing.length).setValues([missing]);
    headers = (start === 1 ? [] : headers).concat(missing);
  }
  SHEET_INFO_[name] = { sheet: sheet, headers: headers };
  return SHEET_INFO_[name];
}

function rowToValues_(headers, row) {
  return headers.map(function (h) { return row[h] == null ? '' : row[h]; });
}

function gasAdapter_() {
  var props = PropertiesService.getScriptProperties();
  return {
    now: function () { return Date.now(); },
    uuid: function () { return Utilities.getUuid(); },
    sha256Hex: function (s) {
      return bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8));
    },
    hmacSha256Hex: function (key, s) {
      return bytesToHex_(Utilities.computeHmacSha256Signature(String(s), String(key), Utilities.Charset.UTF_8));
    },
    getProp: function (k) { return props.getProperty(k); },
    setProp: function (k, v) { props.setProperty(k, String(v)); },
    readTable: function (name) {
      var info = sheetInfo_(name);
      var values = info.sheet.getDataRange().getValues();
      var out = [];
      for (var i = 1; i < values.length; i++) {
        var v = values[i];
        var empty = true;
        var o = { _r: i + 1 };
        for (var j = 0; j < info.headers.length; j++) {
          var cell = j < v.length ? v[j] : '';
          if (cell instanceof Date) cell = cell.getTime();
          if (cell !== '' && cell != null) empty = false;
          o[info.headers[j]] = cell;
        }
        if (!empty) out.push(o);
      }
      return out;
    },
    appendRows: function (name, rows) {
      var info = sheetInfo_(name);
      var start = info.sheet.getLastRow() + 1;
      var values = rows.map(function (r, i) { r._r = start + i; return rowToValues_(info.headers, r); });
      var rg = info.sheet.getRange(start, 1, values.length, info.headers.length);
      rg.setNumberFormat('@'); // 新增的列也維持純文字，避免「01」被當成數字
      rg.setValues(values);
    },
    updateRows: function (name, rows) {
      var info = sheetInfo_(name);
      rows.forEach(function (r) {
        var rg = info.sheet.getRange(r._r, 1, 1, info.headers.length);
        rg.setNumberFormat('@');
        rg.setValues([rowToValues_(info.headers, r)]);
      });
    },
    deleteRow: function (name, r) { sheetInfo_(name).sheet.deleteRow(r); },
    withLock: function (fn) {
      var lock = LockService.getScriptLock();
      try { lock.waitLock(20000); } catch (e) { throw { userMessage: '系統忙碌中，請再按一次送出', code: 'BUSY' }; }
      try { return fn(); } finally { lock.releaseLock(); }
    },
    // 任何寫入 → 換一個快取世代，公開商店快取即失效
    onWrite: function () {
      try { CacheService.getScriptCache().put('store-gen', Utilities.getUuid(), 21600); } catch (e) { /* 快取失敗不影響資料 */ }
    }
  };
}

var CORE_ = null;
function core_() { return CORE_ || (CORE_ = DaigouCore.createCore(gasAdapter_())); }

// 公開商店資料（20 秒快取；倒數狀態每次依現在時間重算）
function getStoreCached_(payload) {
  var cache = CacheService.getScriptCache();
  var gen = cache.get('store-gen') || '0';
  var key = 'store:' + gen + ':' + String(payload.tripId || '');
  var hit = cache.get(key);
  var now = Date.now();
  if (hit) {
    var data = JSON.parse(hit);
    data.serverNow = now;
    data.products.forEach(function (p) {
      var sold = p.stockLimit === '' ? 0 : p.stockLimit - p.remaining;
      p.effectiveStatus = DaigouCore.effectiveStatus(p, sold, now);
    });
    return { ok: true, data: data, serverNow: now };
  }
  var res = core_().handle('getStore', payload);
  if (res.ok) {
    try {
      var json = JSON.stringify(res.data);
      if (json.length < 90000) cache.put(key, json, STORE_CACHE_TTL_);
    } catch (e) { /* 太大就不快取 */ }
  }
  return res;
}

// 第一次執行（或改版後）一次建好所有分頁；之後缺分頁時仍會在讀取時自動補建
function ensureSchema_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('SCHEMA_VER') === DaigouCore.VERSION) return;
  var T = DaigouCore.TABLES;
  for (var k in T) sheetInfo_(T[k].sheet);
  props.setProperty('SCHEMA_VER', DaigouCore.VERSION);
}

function route_(action, payload) {
  ensureSchema_();
  if (action === 'getStore') return getStoreCached_(payload || {});
  return core_().handle(action, payload || {});
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  var q = (e && e.parameter) || {};
  if (q.action === 'ping') return json_(route_('ping', {}));
  if (q.action === 'getStore') return json_(route_('getStore', { tripId: q.trip || '' }));
  return json_({ ok: true, data: { message: '韓購小幫手後台 v' + DaigouCore.VERSION + ' 運作中' } });
}

function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) {
    return json_({ ok: false, error: '請求格式不正確', code: 'BAD_JSON' });
  }
  return json_(route_(String(body.action || ''), body.payload));
}

/* ---------------- 試算表選單與編輯器工具 ---------------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('韓國代購')
    .addItem('設定／變更管理碼', 'menuSetAdminCode')
    .addItem('顯示版本', 'menuShowVersion')
    .addToUi();
}

// 用對話框設定管理碼；成功回傳 true
function promptAdminCode_() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt('設定／變更管理碼', '請輸入新的管理碼（至少 6 個字）。設定後所有裝置的舊登入都會失效。', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return false;
  var code = String(res.getResponseText() || '').trim();
  if (code.length < 6) { ui.alert('管理碼至少 6 個字，未變更。'); return false; }
  PropertiesService.getScriptProperties().setProperty('ADMIN_CODE', code);
  ui.alert('已設定，舊的登入已全部失效');
  return true;
}

function menuSetAdminCode() { promptAdminCode_(); }

function menuShowVersion() {
  SpreadsheetApp.getUi().alert('韓購小幫手後台 v' + DaigouCore.VERSION);
}

// 可在 Apps Script 編輯器直接執行：先看 ADMIN_CODE_NEW，否則跳出對話框
function setupAdminCode() {
  var props = PropertiesService.getScriptProperties();
  var pending = props.getProperty('ADMIN_CODE_NEW');
  if (pending) {
    if (String(pending).length < 6) { Logger.log('ADMIN_CODE_NEW 至少 6 個字，未設定'); return; }
    props.setProperty('ADMIN_CODE', String(pending));
    props.deleteProperty('ADMIN_CODE_NEW');
    Logger.log('已設定');
    return;
  }
  try {
    if (promptAdminCode_()) Logger.log('已設定');
  } catch (e) {
    Logger.log('無法開啟對話框：請在「專案設定 → 指令碼屬性」新增 ADMIN_CODE，或新增 ADMIN_CODE_NEW 後再執行一次');
  }
}

// 編輯器測試：建立分頁並記錄版本
function selfTest() {
  PropertiesService.getScriptProperties().deleteProperty('SCHEMA_VER');
  ensureSchema_();
  Logger.log('韓購小幫手後台 v' + DaigouCore.VERSION + '：分頁檢查完成');
}
