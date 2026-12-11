// 迷你測試工具（純 node assert）
'use strict';
const assert = require('assert');
const C = require('../backend/src/core.js');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

async function run(file) {
  let pass = 0;
  const fails = [];
  for (const t of tests) {
    try { await t.fn(); pass++; } catch (e) { fails.push(t.name); console.error('✗ ' + t.name + '\n  ' + (e && e.stack || e)); }
  }
  console.log(`${file}: ${pass}/${tests.length} passed`);
  if (fails.length) process.exit(1);
}

// 建立一個記憶體後端（可調整時鐘）
function makeBackend(opts = {}) {
  const clock = { t: opts.start || Date.UTC(2026, 11, 11, 4, 0) };
  let seed = 1;
  const adapter = C.createMemoryAdapter({
    now: () => clock.t,
    random: () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
  });
  if (opts.code !== null) adapter.setProp('ADMIN_CODE', opts.code || 'test-code-2468');
  const core = C.createCore(adapter);
  const call = (a, p) => core.handle(a, p || {});
  const ok = (a, p) => {
    const r = call(a, p);
    if (!r.ok) throw new Error(`${a} 失敗：${r.error}`);
    return r.data;
  };
  let token = null;
  const admin = (a, p) => ok(a, Object.assign({ token: token || (token = ok('login', { code: opts.code || 'test-code-2468', remember: true }).token) }, p));
  return { clock, adapter, core, call, ok, admin, advance: (ms) => { clock.t += ms; } };
}

// 建立標準趟次 + 商品
function seed(b) {
  const trip = b.admin('saveTrip', { trip: { name: '2026/12 首爾冬季連線', rate: 0.0235, markupMul: 1.15, markupFixed: 50, roundTo: 10 }, setActive: true }).trip;
  const now = b.clock.t;
  const P = (product) => b.admin('saveProduct', { product: Object.assign({ tripId: trip.id }, product) }).product;
  return {
    trip,
    cushion: P({ name: '氣墊粉餅', category: '彩妝', krw: 10000, variants: '01 裸粉, 02 玫瑰', deadline: now + 60 * 60000 }),
    almond: P({ name: '蜂蜜奶油杏仁', category: '零食', krw: 5000, deadline: now + 30 * 60000 }),
    limited: P({ name: '限量托特包', category: '聖水洞', krw: 30000, stockLimit: 2 }),
    plain: P({ name: '面膜 10 入', category: '保養', krw: 8000 })
  };
}

module.exports = { assert, C, test, run, makeBackend, seed };
