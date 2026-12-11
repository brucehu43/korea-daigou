// 核心邏輯單元測試
'use strict';
const { assert, C, test, run, makeBackend, seed } = require('./lib');

const MIN = 60000;
const order = (b, tripId, buyer, items, key) => b.call('placeOrder', { tripId, buyer, buyerKey: key || 'key-' + buyer, items });

test('calcTwd 範例', () => {
  assert.strictEqual(C.calcTwd(10000, { rate: 0.0235, markupMul: 1.15, markupFixed: 50, roundTo: 10 }), 320);
  assert.strictEqual(C.calcTwd(10000, { rate: 0.0235, markupMul: 1, markupFixed: 0, roundTo: 1 }), 235);
  assert.strictEqual(C.calcTwd(0, { rate: 0.0235, markupMul: 1.15, markupFixed: 0, roundTo: 10 }), 0);
  assert.strictEqual(C.calcTwd(23000, { rate: 0.0235, markupMul: 1.2, markupFixed: 30, roundTo: 5 }), 680);
});

test('parseVariants', () => {
  assert.deepStrictEqual(C.parseVariants('01 裸粉, 02 玫瑰'), ['01 裸粉', '02 玫瑰']);
  assert.deepStrictEqual(C.parseVariants('S、M，L'), ['S', 'M', 'L']);
  assert.deepStrictEqual(C.parseVariants(''), []);
  assert.deepStrictEqual(C.parseVariants(' A ,A,, B　 '), ['A', 'B']);
});

test('normalizeBuyer', () => {
  assert.strictEqual(C.normalizeBuyer('  Jenny　林 '), 'jenny 林');
  assert.strictEqual(C.normalizeBuyer('JENNY  林'), 'jenny 林');
  assert.strictEqual(C.cleanBuyerName('　小美　'), '小美');
});

test('effectiveStatus 含 15 分鐘內即將截止', () => {
  const now = 1e12;
  assert.strictEqual(C.effectiveStatus({ state: 'open', deadline: '', stockLimit: '' }, 0, now), 'open');
  assert.strictEqual(C.effectiveStatus({ state: 'open', deadline: now + 16 * MIN, stockLimit: '' }, 0, now), 'open');
  assert.strictEqual(C.effectiveStatus({ state: 'open', deadline: now + 15 * MIN, stockLimit: '' }, 0, now), 'ending');
  assert.strictEqual(C.effectiveStatus({ state: 'open', deadline: now + 1000, stockLimit: '' }, 0, now), 'ending');
  assert.strictEqual(C.effectiveStatus({ state: 'open', deadline: now, stockLimit: '' }, 0, now), 'closed');
  assert.strictEqual(C.effectiveStatus({ state: 'closed', deadline: '', stockLimit: '' }, 0, now), 'closed');
  assert.strictEqual(C.effectiveStatus({ state: 'soldout', deadline: '', stockLimit: '' }, 0, now), 'soldout');
  assert.strictEqual(C.effectiveStatus({ state: 'open', deadline: '', stockLimit: 3 }, 3, now), 'soldout');
  assert.strictEqual(C.effectiveStatus({ state: 'open', deadline: now - 1, stockLimit: 3 }, 3, now), 'soldout');
});

test('fmtTaipei 台灣時間格式', () => {
  assert.strictEqual(C.fmtTaipei(Date.UTC(2026, 11, 11, 14, 0)), '12/11（五）22:00');
  assert.strictEqual(C.fmtTaipeiFull(Date.UTC(2026, 11, 11, 14, 5)), '2026/12/11 22:05');
  assert.strictEqual(C.taipeiToMs(2026, 12, 11, 22, 0), Date.UTC(2026, 11, 11, 14, 0));
});

test('saveProduct 依趟次計算台幣、手動覆寫', () => {
  const b = makeBackend();
  const s = seed(b);
  assert.strictEqual(s.cushion.twd, 320);
  const m = b.admin('saveProduct', { product: { id: s.cushion.id, twdManual: true, twd: 299 } }).product;
  assert.strictEqual(m.twd, 299);
  assert.strictEqual(m.twdManual, true);
  const r = b.call('saveProduct', { token: 'bad', product: { name: 'x' } });
  assert.strictEqual(r.code, 'AUTH');
  // 圖片太大會被拒
  const big = 'data:image/jpeg;base64,' + 'A'.repeat(36000);
  const r2 = b.call('saveProduct', { token: b.ok('login', { code: 'test-code-2468' }).token, product: { id: s.plain.id, image: big } });
  assert.ok(!r2.ok && /照片太大/.test(r2.error));
  const img = 'data:image/jpeg;base64,' + 'A'.repeat(100);
  const p2 = b.admin('saveProduct', { product: { id: s.plain.id, image: img } }).product;
  assert.strictEqual(p2.imgVer, 1);
  assert.strictEqual(p2.hasImage, true);
  assert.strictEqual(b.admin('saveProduct', { product: { id: s.plain.id, name: '面膜 10 入' } }).product.imgVer, 1);
  assert.deepStrictEqual(b.ok('getImages', { ids: [s.plain.id] }), { [s.plain.id]: img });
  // 改匯率 → 未手動的商品重算
  b.admin('saveTrip', { trip: { id: s.trip.id, rate: 0.025 } });
  const boot = b.admin('adminBootstrap', {});
  assert.strictEqual(boot.products.find((p) => p.id === s.almond.id).twd, C.calcTwd(5000, { rate: 0.025, markupMul: 1.15, markupFixed: 50, roundTo: 10 }));
  assert.strictEqual(boot.products.find((p) => p.id === s.cushion.id).twd, 299);
});

test('placeOrder 成功並回傳總額', () => {
  const b = makeBackend();
  const s = seed(b);
  const r = order(b, s.trip.id, '小美', [{ productId: s.cushion.id, variant: '01 裸粉', qty: 2 }, { productId: s.almond.id, qty: 1 }]);
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.data.total, 320 * 2 + C.calcTwd(5000, s.trip));
  assert.strictEqual(r.data.lines.length, 2);
});

test('placeOrder 拒絕：過期 / 超賣 / 規格錯 / 已搶完 / 已結單，且全有或全無', () => {
  const b = makeBackend();
  const s = seed(b);
  const t = s.trip.id;
  const count = () => b.admin('adminBootstrap', {}).lines.length;
  // 規格錯
  let r = order(b, t, '阿花', [{ productId: s.plain.id, qty: 1 }, { productId: s.cushion.id, variant: '03 不存在', qty: 1 }]);
  assert.ok(!r.ok && /氣墊粉餅/.test(r.error) && /規格/.test(r.error));
  r = order(b, t, '阿花', [{ productId: s.cushion.id, qty: 1 }]);
  assert.ok(!r.ok && /請選擇規格/.test(r.error));
  // 數量
  r = order(b, t, '阿花', [{ productId: s.plain.id, qty: 21 }]);
  assert.ok(!r.ok && /1–20/.test(r.error));
  r = order(b, t, '阿花', [{ productId: s.plain.id, qty: 1.5 }]);
  assert.ok(!r.ok);
  // 暱稱
  r = order(b, t, '  ', [{ productId: s.plain.id, qty: 1 }]);
  assert.ok(!r.ok && /暱稱/.test(r.error));
  r = order(b, t, 'x'.repeat(31), [{ productId: s.plain.id, qty: 1 }]);
  assert.ok(!r.ok);
  // 超賣（同一張單內合併計算）
  r = order(b, t, '阿花', [{ productId: s.plain.id, qty: 1 }, { productId: s.limited.id, qty: 3 }]);
  assert.strictEqual(r.error, '『限量托特包』只剩 2 件');
  r = order(b, t, '阿花', [{ productId: s.limited.id, qty: 1 }, { productId: s.limited.id, qty: 2 }]);
  assert.strictEqual(r.error, '『限量托特包』只剩 2 件');
  assert.strictEqual(count(), 0, '全有或全無：不應寫入任何明細');
  // 已搶完（手動）
  b.admin('productAction', { id: s.plain.id, op: 'soldout' });
  r = order(b, t, '阿花', [{ productId: s.almond.id, qty: 1 }, { productId: s.plain.id, qty: 1 }]);
  assert.strictEqual(r.error, '『面膜 10 入』已搶完');
  b.admin('productAction', { id: s.plain.id, op: 'unsoldout' });
  // 立即結單
  b.admin('productAction', { id: s.plain.id, op: 'close' });
  r = order(b, t, '阿花', [{ productId: s.almond.id, qty: 1 }, { productId: s.plain.id, qty: 1 }]);
  assert.strictEqual(r.error, '『面膜 10 入』已收單・過了就沒了');
  // 過期
  b.advance(31 * MIN);
  r = order(b, t, '阿花', [{ productId: s.cushion.id, variant: '02 玫瑰', qty: 1 }, { productId: s.almond.id, qty: 1 }]);
  assert.strictEqual(r.error, '『蜂蜜奶油杏仁』已收單・過了就沒了');
  assert.strictEqual(count(), 0);
  // 不存在
  r = order(b, t, '阿花', [{ productId: 'nope', qty: 1 }]);
  assert.ok(!r.ok);
  r = order(b, t, '阿花', []);
  assert.ok(!r.ok && /空/.test(r.error));
  // 重新開放 → 可以下單
  b.admin('productAction', { id: s.plain.id, op: 'reopen' });
  assert.ok(order(b, t, '阿花', [{ productId: s.plain.id, qty: 1 }]).ok);
});

test('庫存跨買家計算，已取消不佔庫存', () => {
  const b = makeBackend();
  const s = seed(b);
  const t = s.trip.id;
  const r1 = order(b, t, '小美', [{ productId: s.limited.id, qty: 1 }]);
  assert.ok(r1.ok);
  let r = order(b, t, '阿花', [{ productId: s.limited.id, qty: 2 }]);
  assert.strictEqual(r.error, '『限量托特包』只剩 1 件');
  assert.ok(order(b, t, '阿花', [{ productId: s.limited.id, qty: 1 }]).ok);
  r = order(b, t, 'Jenny 林', [{ productId: s.limited.id, qty: 1 }]);
  assert.strictEqual(r.error, '『限量托特包』已搶完');
  let store = b.ok('getStore', {});
  assert.strictEqual(store.products.find((p) => p.id === s.limited.id).effectiveStatus, 'soldout');
  assert.strictEqual(store.products.find((p) => p.id === s.limited.id).remaining, 0);
  // 小美取消 → 釋出 1 件
  assert.ok(b.call('cancelLine', { lineId: r1.data.lines[0].lineId, buyerKey: 'key-小美' }).ok);
  store = b.ok('getStore', {});
  assert.strictEqual(store.products.find((p) => p.id === s.limited.id).remaining, 1);
  assert.ok(order(b, t, 'Jenny 林', [{ productId: s.limited.id, qty: 1 }]).ok);
});

test('cancelLine 規則', () => {
  const b = makeBackend();
  const s = seed(b);
  const r = order(b, s.trip.id, '小美', [{ productId: s.almond.id, qty: 1 }, { productId: s.plain.id, qty: 1 }, { productId: s.cushion.id, variant: '02 玫瑰', qty: 1 }]);
  const [l1, l2, l3] = r.data.lines.map((l) => l.lineId);
  // buyerKey 不符
  let c = b.call('cancelLine', { lineId: l1, buyerKey: 'someone-else' });
  assert.ok(!c.ok && /自己/.test(c.error));
  c = b.call('cancelLine', { lineId: l1, buyerKey: '' });
  assert.ok(!c.ok);
  // 已點貨不能取消
  b.admin('setLineStatus', { lineIds: [l3], status: '已點貨' });
  c = b.call('cancelLine', { lineId: l3, buyerKey: 'key-小美' });
  assert.ok(!c.ok && /已點貨/.test(c.error));
  // myOrders canCancel
  let my = b.ok('myOrders', { tripId: s.trip.id, buyer: ' 小美 ', buyerKey: 'key-小美' });
  assert.deepStrictEqual(my.lines.map((l) => l.canCancel), [true, true, false]);
  assert.strictEqual(b.ok('myOrders', { tripId: s.trip.id, buyer: '小美' }).lines[0].canCancel, false);
  // 過了截止時間不能取消；不限時商品仍可
  b.advance(31 * MIN);
  c = b.call('cancelLine', { lineId: l1, buyerKey: 'key-小美' });
  assert.ok(!c.ok && /收單/.test(c.error));
  c = b.call('cancelLine', { lineId: l2, buyerKey: 'key-小美' });
  assert.ok(c.ok);
  my = b.ok('myOrders', { tripId: s.trip.id, buyer: '小美', buyerKey: 'key-小美' });
  assert.strictEqual(my.lines[1].status, '已取消');
  assert.strictEqual(my.total, C.calcTwd(5000, s.trip) + 320);
  // 不回傳 buyerKey
  assert.ok(!JSON.stringify(my).includes('key-小美'));
});

test('myOrders 只回傳本人、含運費與付款狀態', () => {
  const b = makeBackend();
  const s = seed(b);
  order(b, s.trip.id, 'Jenny 林', [{ productId: s.plain.id, qty: 2 }]);
  order(b, s.trip.id, '阿花', [{ productId: s.plain.id, qty: 1 }]);
  b.admin('setBuyer', { tripId: s.trip.id, buyer: 'jenny  林', shipFee: 60, paid: '已匯款' });
  const my = b.ok('myOrders', { tripId: s.trip.id, buyer: 'JENNY 林' });
  assert.strictEqual(my.lines.length, 1);
  assert.strictEqual(my.total, 2 * s.plain.twd);
  assert.strictEqual(my.shipFee, 60);
  assert.strictEqual(my.grand, 2 * s.plain.twd + 60);
  assert.strictEqual(my.paid, '已匯款');
  assert.ok(!JSON.stringify(my).includes('阿花'));
});

test('allocate 先下先得，含部分拆單', () => {
  const b = makeBackend();
  const s = seed(b);
  const t = s.trip.id;
  const v = '01 裸粉';
  order(b, t, '小美', [{ productId: s.cushion.id, variant: v, qty: 2 }]);
  b.advance(1000);
  order(b, t, '阿花', [{ productId: s.cushion.id, variant: v, qty: 3 }]);
  b.advance(1000);
  order(b, t, '王小明', [{ productId: s.cushion.id, variant: v, qty: 1 }]);
  b.advance(1000);
  order(b, t, '陳大文', [{ productId: s.cushion.id, variant: '02 玫瑰', qty: 1 }]);
  let r = b.call('allocate', { token: b.ok('login', { code: 'test-code-2468' }).token, productId: s.cushion.id, variant: v });
  assert.ok(!r.ok && /已買到/.test(r.error));
  b.admin('setPurchased', { productId: s.cushion.id, variant: v, qty: 3 });
  const sum = b.admin('allocate', { productId: s.cushion.id, variant: v });
  assert.deepStrictEqual([sum.demand, sum.kept, sum.refunded, sum.splitLines], [6, 3, 3, 1]);
  const lines = b.admin('adminBootstrap', {}).lines;
  const of = (n) => lines.filter((l) => l.buyer === n && l.variant === v).map((l) => [l.qty, l.status]);
  assert.deepStrictEqual(of('小美'), [[2, '待配貨']]);
  assert.deepStrictEqual(of('阿花'), [[1, '待配貨'], [2, '缺貨退款']]);
  assert.deepStrictEqual(of('王小明'), [[1, '缺貨退款']]);
  assert.strictEqual(lines.find((l) => l.buyer === '陳大文').status, '待配貨', '其他規格不受影響');
  // 買到更多 → 重新分配會恢復
  b.admin('setPurchased', { productId: s.cushion.id, variant: v, qty: 6 });
  const sum2 = b.admin('allocate', { productId: s.cushion.id, variant: v });
  assert.strictEqual(sum2.refunded, 0);
  // 缺貨（0）→ 全部缺貨退款，已點貨也一併
  b.admin('setPurchased', { productId: s.cushion.id, variant: v, qty: 0 });
  b.admin('allocate', { productId: s.cushion.id, variant: v });
  assert.ok(b.admin('adminBootstrap', {}).lines.filter((l) => l.variant === v).every((l) => l.status === '缺貨退款'));
});

test('aggregateByBuyer / aggregateByProduct 不計缺貨退款與已取消', () => {
  const products = [
    { id: 'a', name: '氣墊粉餅', category: '彩妝', krw: 10000, twd: 320, variants: '21號, 23號', purchased: { '21號': 2 } },
    { id: 'b', name: '蜂蜜奶油杏仁', category: '零食', krw: 5000, twd: 170, variants: '', purchased: {} }
  ];
  const L = (buyer, productId, productName, variant, qty, unitTwd, status, createdAt) => ({ buyer, productId, productName, variant, qty, unitTwd, status, createdAt, tripId: 't' });
  const lines = [
    L('小美', 'a', '氣墊粉餅', '21號', 2, 320, '待配貨', 1),
    L('小美', 'b', '蜂蜜奶油杏仁', '', 3, 170, '已點貨', 2),
    L('小美', 'b', '蜂蜜奶油杏仁', '', 1, 170, '缺貨退款', 3),
    L('阿花', 'a', '氣墊粉餅', '23號', 1, 320, '已取消', 4),
    L('阿花', 'b', '蜂蜜奶油杏仁', '', 1, 170, '待配貨', 5)
  ];
  const buyers = [{ tripId: 't', buyer: '小美', contact: '0912', paid: '已匯款', shipped: '未寄出', shipFee: 60 }];
  const bb = C.aggregateByBuyer(lines, buyers);
  const mei = bb.find((x) => x.buyer === '小美');
  assert.strictEqual(mei.qty, 5);
  assert.strictEqual(mei.checkedQty, 3);
  assert.strictEqual(mei.amount, 640 + 510);
  assert.strictEqual(mei.grand, 640 + 510 + 60);
  assert.strictEqual(mei.summary, '氣墊粉餅(21號)×2、蜂蜜奶油杏仁×3');
  assert.strictEqual(mei.refunds.length, 1);
  const hua = bb.find((x) => x.buyer === '阿花');
  assert.strictEqual(hua.qty, 1);
  assert.strictEqual(hua.amount, 170);
  const bp = C.aggregateByProduct(products, lines);
  const row = (id, v) => bp.find((r) => r.productId === id && r.variant === v);
  assert.strictEqual(row('a', '21號').demand, 2);
  assert.strictEqual(row('a', '21號').purchased, 2);
  assert.strictEqual(row('a', '23號').demand, 0);
  assert.strictEqual(row('a', '23號').purchased, null);
  assert.strictEqual(row('b', '').demand, 4);
  assert.strictEqual(row('b', '').amount, 680);
  assert.strictEqual(row('b', '').refunded, 1);
});

test('LINE 公告與對帳單文字', () => {
  const now = Date.UTC(2026, 11, 11, 12, 0);
  const p = { id: 'P1', tripId: 'T1', name: '氣墊粉餅', twd: 1280, variants: '01 裸粉, 02 玫瑰', deadline: Date.UTC(2026, 11, 11, 14, 0), stockLimit: 10 };
  assert.strictEqual(C.buildLineAnnouncement(p, 'https://brucehu43.github.io/korea-daigou/', now), [
    '🇰🇷【限時連線】氣墊粉餅', '💰 NT$1,280', '🎨 規格：01 裸粉／02 玫瑰', '⏰ 收單：12/11（五）22:00（台灣時間）', '📦 限量 10 件',
    '👉 下單：https://brucehu43.github.io/korea-daigou/?trip=T1&pid=P1'].join('\n'));
  const p2 = { id: 'P2', tripId: 'T1', name: '杏仁', twd: 170, variants: '', deadline: '', stockLimit: '' };
  assert.strictEqual(C.buildLineAnnouncement(p2, 'http://x/', now), '🇰🇷【限時連線】杏仁\n💰 NT$170\n⏰ 不限時，售完為止\n👉 下單：http://x/?trip=T1&pid=P2');
  const lines = [
    { buyer: '小美', productName: '氣墊粉餅', variant: '01 裸粉', qty: 2, unitTwd: 320, status: '已點貨', createdAt: 1 },
    { buyer: '小美', productName: '杏仁', variant: '', qty: 1, unitTwd: 170, status: '缺貨退款', createdAt: 2 },
    { buyer: '小美', productName: '面膜', variant: '', qty: 1, unitTwd: 200, status: '已取消', createdAt: 3 }
  ];
  const sum = C.aggregateByBuyer(lines, [{ buyer: '小美', shipFee: 60 }])[0];
  const bill = C.buildBuyerBill(sum, { remitInfo: '匯款：測試銀行 000-0000', lineFooter: '謝謝支持 💕' }, '2026/12 首爾冬季連線');
  assert.strictEqual(bill, ['小美 您好～這是 2026/12 首爾冬季連線 的對帳單 🧾', '1. 氣墊粉餅 01 裸粉 × 2  NT$640', '（缺貨退款：杏仁 × 1，已扣除）',
    '商品小計 NT$640', '運費 NT$60', '應付合計 NT$700', '匯款：測試銀行 000-0000', '謝謝支持 💕'].join('\n'));
  const noShip = C.buildBuyerBill(C.aggregateByBuyer(lines.slice(0, 1), [])[0], {}, 'X');
  assert.ok(!/運費/.test(noShip) && /應付合計 NT\$640$/.test(noShip));
});

test('公開 getStore 不洩漏 krw / purchased / buyerKey / 訂單', () => {
  const b = makeBackend();
  const s = seed(b);
  order(b, s.trip.id, '小美', [{ productId: s.cushion.id, variant: '01 裸粉', qty: 1 }], 'secret-buyer-key');
  b.admin('setPurchased', { productId: s.cushion.id, variant: '01 裸粉', qty: 1 });
  b.admin('saveSettings', { settings: { remitInfo: '私人匯款帳號 999' } });
  const store = b.ok('getStore', {});
  const json = JSON.stringify(store);
  for (const bad of ['krw', 'purchased', 'buyerKey', 'secret-buyer-key', '小美', 'markup', 'rate', '私人匯款', '"lines"', '"buyers"']) {
    assert.ok(!json.includes(bad), 'getStore 洩漏 ' + bad);
  }
  assert.strictEqual(store.trip.name, '2026/12 首爾冬季連線');
  assert.deepStrictEqual(Object.keys(store.trip).sort(), ['id', 'name']);
  const c = store.products.find((p) => p.id === s.cushion.id);
  assert.deepStrictEqual(c.variants, ['01 裸粉', '02 玫瑰']);
  assert.strictEqual(c.twd, 320);
  assert.strictEqual(c.remaining, null);
  assert.strictEqual(store.products.find((p) => p.id === s.limited.id).remaining, 2);
});

test('deleteProduct 有訂單時拒絕，force 可刪', () => {
  const b = makeBackend();
  const s = seed(b);
  order(b, s.trip.id, '小美', [{ productId: s.plain.id, qty: 1 }]);
  const r = b.call('deleteProduct', { token: b.ok('login', { code: 'test-code-2468' }).token, id: s.plain.id });
  assert.ok(!r.ok && /立即結單/.test(r.error));
  b.admin('deleteProduct', { id: s.almond.id });
  b.admin('deleteProduct', { id: s.plain.id, force: true });
  const ids = b.ok('getStore', {}).products.map((p) => p.id);
  assert.ok(!ids.includes(s.plain.id) && !ids.includes(s.almond.id) && ids.includes(s.cushion.id));
});

test('productAction 延長／結單／重開', () => {
  const b = makeBackend();
  const s = seed(b);
  const now = b.clock.t;
  let p = b.admin('productAction', { id: s.almond.id, op: 'extend30' }).product;
  assert.strictEqual(p.deadline, now + 60 * MIN);
  p = b.admin('productAction', { id: s.plain.id, op: 'extend30' }).product;
  assert.strictEqual(p.deadline, now + 30 * MIN);
  p = b.admin('productAction', { id: s.plain.id, op: 'close' }).product;
  assert.deepStrictEqual([p.deadline, p.state], [now, 'closed']);
  b.advance(5 * MIN);
  p = b.admin('productAction', { id: s.plain.id, op: 'reopen' }).product;
  assert.deepStrictEqual([p.deadline, p.state], [b.clock.t + 30 * MIN, 'open']);
  b.advance(40 * MIN);
  p = b.admin('productAction', { id: s.plain.id, op: 'extend30' }).product;
  assert.deepStrictEqual([p.deadline, p.state], [b.clock.t + 30 * MIN, 'open']);
});

test('adminAddOrder 代客下單：截止後仍可、尊重庫存（可忽略）', () => {
  const b = makeBackend();
  const s = seed(b);
  b.advance(61 * MIN);
  const r = b.admin('adminAddOrder', { tripId: s.trip.id, buyer: 'Jenny 林', contact: 'LINE: jenny', items: [{ productId: s.cushion.id, variant: '02 玫瑰', qty: 1 }] });
  assert.strictEqual(r.total, 320);
  const tok = b.ok('login', { code: 'test-code-2468' }).token;
  const bad = b.call('adminAddOrder', { token: tok, tripId: s.trip.id, buyer: 'Jenny 林', items: [{ productId: s.limited.id, qty: 3 }] });
  assert.strictEqual(bad.error, '『限量托特包』只剩 2 件');
  assert.ok(b.call('adminAddOrder', { token: tok, tripId: s.trip.id, buyer: 'Jenny 林', ignoreStock: true, items: [{ productId: s.limited.id, qty: 3 }] }).ok);
  const boot = b.admin('adminBootstrap', {});
  assert.ok(boot.lines.every((l) => l.source === 'seller' && l.buyerKey === ''));
  assert.strictEqual(boot.buyers.find((x) => x.buyer === 'Jenny 林').contact, 'LINE: jenny');
});

test('setLineStatus / setLineQty / setBuyer 驗證', () => {
  const b = makeBackend();
  const s = seed(b);
  const r = order(b, s.trip.id, '小美', [{ productId: s.plain.id, qty: 1 }]);
  const id = r.data.lines[0].lineId;
  const tok = b.ok('login', { code: 'test-code-2468' }).token;
  assert.ok(!b.call('setLineStatus', { token: tok, lineIds: [id], status: '亂寫' }).ok);
  assert.ok(!b.call('setLineQty', { token: tok, lineId: id, qty: 0 }).ok);
  assert.ok(!b.call('setBuyer', { token: tok, tripId: s.trip.id, buyer: '小美', shipFee: -1 }).ok);
  assert.ok(!b.call('setBuyer', { token: tok, tripId: s.trip.id, buyer: '小美', paid: '亂寫' }).ok);
  b.admin('setLineQty', { lineId: id, qty: 4 });
  b.admin('setBuyer', { tripId: s.trip.id, buyer: '小美', shipped: '已寄出', note: '7-11 取貨' });
  const boot = b.admin('adminBootstrap', {});
  assert.strictEqual(boot.lines[0].qty, 4);
  assert.strictEqual(boot.buyers[0].shipped, '已寄出');
  assert.strictEqual(boot.buyers[0].note, '7-11 取貨');
});

test('趟次、設定與 adminBootstrap', () => {
  const b = makeBackend();
  assert.strictEqual(b.ok('getStore', {}).trip, null);
  const r = b.call('saveProduct', { token: b.ok('login', { code: 'test-code-2468' }).token, product: { name: 'x', krw: 1000 } });
  assert.ok(!r.ok && /趟次/.test(r.error));
  const s = seed(b);
  const t2 = b.admin('saveTrip', { trip: { name: '2027/01 釜山連線', rate: 0.024, markupMul: 1.1, markupFixed: 30, roundTo: 5 } });
  assert.strictEqual(t2.activeTripId, s.trip.id, '未指定 setActive 時不切換');
  b.admin('setActiveTrip', { tripId: t2.trip.id });
  assert.strictEqual(b.ok('getStore', {}).trip.name, '2027/01 釜山連線');
  assert.strictEqual(b.ok('getStore', { tripId: s.trip.id }).products.length, 4);
  b.admin('saveTrip', { trip: { id: s.trip.id, status: 'archived' } });
  assert.strictEqual(b.ok('getStore', { tripId: s.trip.id }).trip, null);
  const bad = b.call('saveTrip', { token: b.ok('login', { code: 'test-code-2468' }).token, trip: { name: 'x', rate: -1 } });
  assert.ok(!bad.ok && /匯率/.test(bad.error));
  b.admin('saveSettings', { settings: { shopName: '首爾小舖', remitInfo: '測試銀行', lineFooter: '謝謝' } });
  assert.strictEqual(b.ok('ping').shopName, '首爾小舖');
  const boot = b.admin('adminBootstrap', { tripId: s.trip.id });
  assert.strictEqual(boot.trip.id, s.trip.id);
  assert.strictEqual(boot.trips.length, 2);
  assert.strictEqual(boot.settings.remitInfo, '測試銀行');
  assert.strictEqual(boot.products.length, 4);
  assert.ok(boot.products.every((p) => !('image' in p) && 'krw' in p));
});

test('未知 action 與 ping', () => {
  const b = makeBackend();
  const r = b.call('hack', {});
  assert.ok(!r.ok && r.code === 'NO_ACTION');
  const p = b.ok('ping');
  assert.strictEqual(p.version, 'v1.0.0');
  assert.strictEqual(p.hasAdminCode, true);
  assert.strictEqual(typeof r.serverNow, 'number');
});

run('test-core');
