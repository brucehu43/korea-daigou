// 以假 GAS 環境載入產生出來的 backend/Code.gs，端對端跑 doPost / doGet
'use strict';
const { assert, C, test, run } = require('./lib');
const { loadGas } = require('./fake-gas');

const CODE = 'test-code-2468';
const START = Date.UTC(2026, 11, 11, 4, 0);

function setup() {
  const clock = { t: START, now() { return this.t; } };
  const g = loadGas({ clock, props: { ADMIN_CODE: CODE } });
  const ok = (a, p) => { const r = g.post(a, p); if (!r.ok) throw new Error(a + '：' + r.error); return r.data; };
  return { g, clock, ok };
}

test('Code.gs 是產生的檔案，且不使用 ?c= 參數', () => {
  const { g } = setup();
  assert.ok(/do not edit, built from backend\/src/.test(g.code.split('\n')[0]));
  assert.ok(!/e\.parameter\.c\b/.test(g.code));
  assert.ok(!/parameter\[['"]c['"]\]/.test(g.code));
  assert.ok(!/[?&]c=/.test(g.code));
});

test('doGet ping / 說明 / getStore', () => {
  const { g } = setup();
  const p = g.get({ action: 'ping' });
  assert.strictEqual(p.data.version, 'v1.0.0');
  assert.strictEqual(p.data.hasAdminCode, true);
  assert.strictEqual(g.get({}).data.message, '韓購小幫手後台 v1.0.0 運作中');
  assert.strictEqual(g.get({ action: 'getStore', trip: '' }).data.trip, null);
});

test('完整流程：login → saveTrip → saveProduct → placeOrder → myOrders → adminBootstrap', () => {
  const { g, clock, ok } = setup();
  assert.strictEqual(g.post('login', { code: 'wrong' }).error, '管理碼不正確');
  const { token } = ok('login', { code: CODE, remember: true });
  const trip = ok('saveTrip', { token, trip: { name: '2026/12 首爾冬季連線', rate: 0.0235, markupMul: 1.15, markupFixed: 50, roundTo: 10 }, setActive: true }).trip;
  // 分頁與標題列自動建立
  for (const k of Object.keys(C.TABLES)) {
    const sh = g.ss.getSheetByName(C.TABLES[k].sheet);
    if (k === 'products' || k === 'orders' || k === 'buyers' || k === 'trips' || k === 'settings') {
      assert.ok(sh, '缺分頁 ' + C.TABLES[k].sheet);
      assert.deepStrictEqual(sh.data[0], C.TABLES[k].cols);
    }
  }
  const img = 'data:image/jpeg;base64,' + 'QUJD'.repeat(50);
  const prod = ok('saveProduct', { token, product: { name: '氣墊粉餅', category: '彩妝', krw: 10000, variants: '01 裸粉, 02 玫瑰', image: img, deadline: clock.t + 3600000 } }).product;
  assert.strictEqual(prod.twd, 320);
  const lim = ok('saveProduct', { token, product: { name: '限量托特包', category: '聖水洞', krw: 30000, stockLimit: 1 } }).product;
  const store = g.get({ action: 'getStore', trip: trip.id }).data;
  assert.strictEqual(store.products.length, 2);
  assert.strictEqual(store.products.find((p) => p.id === prod.id).hasImage, true);
  assert.ok(!JSON.stringify(store).includes('krw'));
  assert.deepStrictEqual(ok('getImages', { ids: [prod.id] }), { [prod.id]: img });
  const o = ok('placeOrder', { tripId: trip.id, buyer: '小美', buyerKey: 'k1', items: [{ productId: prod.id, variant: '02 玫瑰', qty: 2 }, { productId: lim.id, qty: 1 }] });
  assert.strictEqual(o.total, 640 + C.calcTwd(30000, trip));
  // 快取需在寫入後失效
  const s2 = g.post('getStore', { tripId: trip.id }).data;
  assert.strictEqual(s2.products.find((p) => p.id === lim.id).effectiveStatus, 'soldout');
  assert.strictEqual(g.post('placeOrder', { tripId: trip.id, buyer: '阿花', buyerKey: 'k2', items: [{ productId: lim.id, qty: 1 }] }).error, '『限量托特包』已搶完');
  // 快取命中時仍依時間重算倒數狀態
  g.post('getStore', { tripId: trip.id });
  clock.t += 50 * 60000;
  const s3 = g.post('getStore', { tripId: trip.id });
  assert.strictEqual(s3.serverNow, clock.t);
  assert.strictEqual(s3.data.products.find((p) => p.id === prod.id).effectiveStatus, 'ending');
  clock.t += 11 * 60000;
  assert.strictEqual(g.post('getStore', { tripId: trip.id }).data.products.find((p) => p.id === prod.id).effectiveStatus, 'closed');
  const my = ok('myOrders', { tripId: trip.id, buyer: '小美', buyerKey: 'k1' });
  assert.strictEqual(my.lines.length, 2);
  assert.strictEqual(my.total, o.total);
  const boot = ok('adminBootstrap', { token });
  assert.strictEqual(boot.lines.length, 2);
  assert.strictEqual(boot.buyers.length, 1);
  assert.strictEqual(boot.products.length, 2);
  assert.strictEqual(boot.activeTripId, trip.id);
  // 寫入試算表的資料
  const sheetLines = g.ss.getSheetByName('訂單').rows();
  assert.strictEqual(sheetLines.length, 2);
  assert.strictEqual(sheetLines[0].buyer, '小美');
  assert.strictEqual(g.ss.getSheetByName('商品').rows()[0].image, img);
  // 更新只改動該列
  ok('setLineStatus', { token, lineIds: [boot.lines[0].lineId], status: '已點貨' });
  assert.strictEqual(g.ss.getSheetByName('訂單').rows().filter((r) => r.status === '已點貨').length, 1);
  ok('setPurchased', { token, productId: prod.id, variant: '02 玫瑰', qty: 1 });
  assert.deepStrictEqual(JSON.parse(g.ss.getSheetByName('商品').rows().find((r) => r.id === prod.id).purchased), { '02 玫瑰': 1 });
  ok('allocate', { token, productId: prod.id, variant: '02 玫瑰' });
  assert.strictEqual(g.ss.getSheetByName('訂單').rows().length, 3);
  // 刪除商品（強制）
  ok('deleteProduct', { token, id: lim.id, force: true });
  assert.strictEqual(g.ss.getSheetByName('商品').rows().length, 1);
});

test('試算表日期儲存格轉 epoch、壞 JSON、鎖逾時', () => {
  const { g, ok } = setup();
  const { token } = ok('login', { code: CODE });
  ok('saveTrip', { token, trip: { name: '測試', rate: 0.0235, markupMul: 1, markupFixed: 0, roundTo: 1 }, setActive: true });
  const p = ok('saveProduct', { token, product: { name: '杏仁', krw: 5000 } }).product;
  // 賣家手動在試算表把截止時間改成日期格式
  const sh = g.ss.getSheetByName('商品');
  const col = sh.data[0].indexOf('deadline');
  sh.data[1][col] = new Date(START + 7200000);
  assert.strictEqual(ok('getStore', {}).products[0].deadline, START + 7200000);
  const bad = JSON.parse(g.ctx.doPost({ postData: { contents: '{not json' } }).getContent());
  assert.strictEqual(bad.ok, false);
  g.locks.failNext = true;
  const busy = g.post('placeOrder', { buyer: '小美', items: [{ productId: p.id, qty: 1 }] });
  assert.strictEqual(busy.error, '系統忙碌中，請再按一次送出');
  assert.ok(g.post('placeOrder', { buyer: '小美', items: [{ productId: p.id, qty: 1 }] }).ok);
});

test('onOpen 選單、setupAdminCode、selfTest', () => {
  const { g } = setup();
  g.ctx.onOpen();
  const menu = g.uiLog[0];
  assert.strictEqual(menu.name, '韓國代購');
  assert.deepStrictEqual(menu.items.map((i) => i[0]), ['設定／變更管理碼', '顯示版本']);
  g.props.ADMIN_CODE_NEW = 'fresh-code-777';
  g.ctx.setupAdminCode();
  assert.strictEqual(g.props.ADMIN_CODE, 'fresh-code-777');
  assert.ok(!('ADMIN_CODE_NEW' in g.props));
  assert.ok(g.logs.includes('已設定'));
  assert.ok(!g.logs.join('\n').includes('fresh-code-777'), '不可把管理碼寫進 log');
  g.ctx.selfTest();
  assert.ok(g.logs.some((l) => l.includes('v1.0.0')));
  assert.strictEqual(g.ss.getSheets().length, 5);
});

run('test-gas');
