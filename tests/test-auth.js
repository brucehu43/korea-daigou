// 管理員登入／token 測試
'use strict';
const { assert, test, run, makeBackend } = require('./lib');

const DAY = 86400000, HOUR = 3600000, MIN = 60000;
const CODE = 'test-code-2468';

test('token 格式 r1.<exp>.<nonce>.<sig>', () => {
  const b = makeBackend();
  const r = b.ok('login', { code: CODE, remember: true });
  assert.match(r.token, /^r1\.\d+\.[0-9a-f]{16}\.[0-9a-f]{64}$/);
  assert.strictEqual(String(r.exp), r.token.split('.')[1]);
  assert.ok(b.call('adminBootstrap', { token: r.token }).ok);
});

test('記住 30 天 vs 12 小時', () => {
  const b = makeBackend();
  const long = b.ok('login', { code: CODE, remember: true });
  const short = b.ok('login', { code: CODE, remember: false });
  assert.strictEqual(long.exp, b.clock.t + 30 * DAY);
  assert.strictEqual(short.exp, b.clock.t + 12 * HOUR);
  b.advance(12 * HOUR + 1);
  assert.strictEqual(b.call('adminBootstrap', { token: short.token }).code, 'AUTH');
  assert.ok(b.call('adminBootstrap', { token: long.token }).ok);
});

test('過期 token 被拒', () => {
  const b = makeBackend();
  const t = b.ok('login', { code: CODE, remember: true }).token;
  b.advance(30 * DAY + 1);
  const r = b.call('adminBootstrap', { token: t });
  assert.strictEqual(r.code, 'AUTH');
  assert.strictEqual(r.error, '登入已過期，請重新登入');
});

test('竄改簽章或 exp 被拒', () => {
  const b = makeBackend();
  const t = b.ok('login', { code: CODE }).token;
  const [v, exp, nonce, sig] = t.split('.');
  const flip = sig.slice(0, -1) + (sig.slice(-1) === '0' ? '1' : '0');
  for (const bad of [[v, exp, nonce, flip], [v, String(Number(exp) + 1000), nonce, sig], [v, exp, 'ffffffffffffffff', sig], ['r2', exp, nonce, sig], [v, exp, nonce]]) {
    assert.strictEqual(b.call('adminBootstrap', { token: bad.join('.') }).code, 'AUTH');
  }
  assert.strictEqual(b.call('adminBootstrap', { token: '' }).code, 'AUTH');
  assert.strictEqual(b.call('adminBootstrap', {}).code, 'AUTH');
});

test('變更 ADMIN_CODE 讓舊 token 全部失效', () => {
  const b = makeBackend();
  const t1 = b.ok('login', { code: CODE }).token;
  const t2 = b.ok('login', { code: CODE }).token;
  // 直接改屬性（試算表選單方式）
  b.adapter.setProp('ADMIN_CODE', 'another-code-1357');
  assert.strictEqual(b.call('adminBootstrap', { token: t1 }).code, 'AUTH');
  assert.strictEqual(b.call('adminBootstrap', { token: t2 }).code, 'AUTH');
  // changeAdminCode
  const t3 = b.ok('login', { code: 'another-code-1357' }).token;
  assert.ok(!b.call('changeAdminCode', { token: t3, oldCode: 'wrong', newCode: 'brand-new-99' }).ok);
  assert.ok(!b.call('changeAdminCode', { token: t3, oldCode: 'another-code-1357', newCode: '12345' }).ok);
  const r = b.ok('changeAdminCode', { token: t3, oldCode: 'another-code-1357', newCode: 'brand-new-99' });
  assert.strictEqual(b.call('adminBootstrap', { token: t3 }).code, 'AUTH');
  assert.ok(b.call('adminBootstrap', { token: r.token }).ok);
  assert.strictEqual(b.call('changeAdminCode', { token: t3, oldCode: 'brand-new-99', newCode: 'x'.repeat(8) }).code, 'AUTH');
});

test('錯誤管理碼：一般訊息 + 節流', () => {
  const b = makeBackend();
  for (let i = 0; i < 7; i++) assert.strictEqual(b.call('login', { code: 'nope' + i }).error, '管理碼不正確');
  assert.ok(b.call('login', { code: CODE }).ok, '7 次失敗後仍可登入，並重設計數');
  for (let i = 0; i < 8; i++) assert.strictEqual(b.call('login', { code: 'nope' }).error, '管理碼不正確');
  const r = b.call('login', { code: CODE });
  assert.strictEqual(r.error, '嘗試次數過多，請 10 分鐘後再試');
  b.advance(9 * MIN);
  assert.ok(!b.call('login', { code: CODE }).ok);
  b.advance(1 * MIN + 1);
  assert.ok(b.call('login', { code: CODE }).ok);
});

test('失敗計數超過 10 分鐘視窗會重新計算', () => {
  const b = makeBackend();
  for (let i = 0; i < 7; i++) b.call('login', { code: 'x' });
  b.advance(11 * MIN);
  for (let i = 0; i < 7; i++) b.call('login', { code: 'x' });
  assert.ok(b.call('login', { code: CODE }).ok);
});

test('尚未設定 ADMIN_CODE', () => {
  const b = makeBackend({ code: null });
  const r = b.call('login', { code: 'anything' });
  assert.strictEqual(r.error, '尚未設定管理碼，請在試算表選單『韓國代購 → 設定／變更管理碼』設定');
  assert.strictEqual(b.ok('ping').hasAdminCode, false);
  assert.strictEqual(b.call('adminBootstrap', { token: 'r1.1.2.3' }).code, 'AUTH');
});

test('所有管理 action 都需要 token', () => {
  const b = makeBackend();
  const adminActions = ['adminBootstrap', 'saveTrip', 'setActiveTrip', 'saveSettings', 'saveProduct', 'deleteProduct', 'productAction',
    'adminAddOrder', 'setLineStatus', 'setLineQty', 'setBuyer', 'setPurchased', 'allocate'];
  for (const a of adminActions) {
    const r = b.call(a, { trip: { name: 'x', rate: 1 }, product: { name: 'x' }, settings: { shopName: 'hack' } });
    assert.strictEqual(r.code, 'AUTH', a);
  }
  assert.strictEqual(b.ok('ping').shopName, '韓購小幫手');
  assert.strictEqual(b.call('changeAdminCode', { oldCode: CODE, newCode: 'hacked-123' }).code, 'AUTH');
  assert.ok(b.call('login', { code: CODE }).ok);
});

test('TOKEN_SECRET 自動產生 64 hex 且不外洩', () => {
  const b = makeBackend();
  const r = b.call('login', { code: CODE });
  const secret = b.adapter.getProp('TOKEN_SECRET');
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(r).includes(secret));
  assert.ok(!JSON.stringify(r).includes(CODE));
});

run('test-auth');
