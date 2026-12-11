// 端對端測試：playwright-core + Chrome，對 tests/mock-server.js（載入 backend/Code.gs）
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { chromium } = require('playwright-core');
const XLSX = require('xlsx');
const C = require('../backend/src/core.js');

const APP = 'http://127.0.0.1:8861/';
const API = 'http://127.0.0.1:8862/';
const URL0 = APP + '?api=' + encodeURIComponent(API);
const CODE = 'test-code-2468';
const OUT = path.join(__dirname, 'out');
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const checks = {};
const fails = [];
const errors = [];
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESKTOP = { viewport: { width: 1280, height: 800 } };

function check(name, ok, info) {
  checks[name] = !!ok;
  if (!ok) fails.push(name + (info !== undefined ? '：' + JSON.stringify(info) : ''));
}

async function step(name, fn) {
  try { await fn(); } catch (e) {
    checks[name] = false;
    fails.push(name + '（例外）：' + (e && e.message ? e.message.split('\n')[0] : e));
  }
}

async function api(action, payload) {
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, payload }) });
  return r.json();
}
async function apiOk(action, payload) {
  const r = await api(action, payload);
  if (!r.ok) throw new Error(action + '：' + r.error);
  return r.data;
}
const advance = (ms) => fetch(API + '__clock', { method: 'POST', body: JSON.stringify({ advanceMs: ms }) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 產生一張大 PNG（漸層 + 紋理），測試照片壓縮
function makePng(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    raw[o] = 0;
    for (let x = 0; x < w; x++) {
      const i = o + 1 + x * 3;
      raw[i] = (x * 255 / w) | 0;
      raw[i + 1] = (y * 255 / h) | 0;
      raw[i + 2] = ((x ^ y) & 0xff);
    }
  }
  const crcTable = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => {
    const l = Buffer.alloc(4); l.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([l, td, c]);
  };
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function newPage(browser, opts, label) {
  const ctx = await browser.newContext(Object.assign({ acceptDownloads: true }, opts));
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP.replace(/\/$/, '') });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(label + ' pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(label + ' console: ' + m.text()); });
  page.on('requestfailed', (r) => {
    // 頁面跳轉時被中止的請求不算錯誤
    if (!/ERR_ABORTED/.test(r.failure() && r.failure().errorText)) errors.push(label + ' requestfailed: ' + r.url().slice(0, 120));
  });
  return { ctx, page };
}

const clip = (page) => page.evaluate(() => navigator.clipboard.readText());
async function waitToast(page, re) {
  await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('toast').textContent) && document.getElementById('toast').classList.contains('show'), re.source, { timeout: 10000 });
}
async function sellerLogin(page) {
  await page.goto(URL0 + '#/seller');
  await page.fill('#lg-pass', CODE);
  await page.click('#lg-submit');
  await page.waitForSelector('.tabs');
}
async function adminToken(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('daigou-admin') || sessionStorage.getItem('daigou-admin')).token);
}
async function boot(token) { return apiOk('adminBootstrap', { token }); }
async function goTab(page, tab) {
  await page.click('[data-tab=' + tab + ']');
  await page.waitForFunction((t) => document.querySelector('.tab.on') && document.querySelector('.tab.on').getAttribute('data-tab') === t, tab);
}
async function closeSheets(page) {
  while (await page.locator('.sheet-wrap').count()) {
    await page.locator('.sheet-wrap .sheet-close').last().click();
    await sleep(80);
  }
}

(async () => {
  await fetch(API + '__reset', { method: 'POST' });
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: true });
  const seller = await newPage(browser, MOBILE, 'seller-mobile');
  const S = seller.page;
  let token = null;
  const ids = {};
  let trip = null;

  // 1. 賣家登入（表單、記住、重新整理仍登入、錯誤管理碼）
  await step('1.登入', async () => {
    await S.goto(URL0 + '#/seller');
    const form = await S.$('form#login-form');
    check('1.登入表單是 <form>', !!form);
    check('1.帳號欄 autocomplete=username', (await S.getAttribute('#lg-user', 'autocomplete')) === 'username' && (await S.inputValue('#lg-user')) === '韓國代購・賣家後台');
    check('1.密碼欄 autocomplete=current-password', (await S.getAttribute('#lg-pass', 'autocomplete')) === 'current-password');
    check('1.記住預設勾選', await S.isChecked('#lg-remember'));
    check('1.正式模式不顯示 demo 管理碼', !(await S.locator('.demo-hint').count()));
    await S.fill('#lg-pass', 'wrong-code');
    await S.click('#lg-submit');
    await S.waitForFunction(() => document.getElementById('lg-err').textContent.length > 0);
    check('1.錯誤管理碼顯示錯誤', (await S.textContent('#lg-err')) === '管理碼不正確');
    await S.fill('#lg-pass', CODE);
    await S.click('#lg-submit');
    await S.waitForSelector('.tabs');
    token = await S.evaluate(() => JSON.parse(localStorage.getItem('daigou-admin')).token);
    check('1.token 存在 localStorage', /^r1\.\d+\.[0-9a-f]+\.[0-9a-f]{64}$/.test(token));
    await S.reload();
    await S.waitForSelector('.tabs');
    check('1.重新整理仍登入', true);
  });
  // 桌機登入（記住取消 → sessionStorage）
  const desk = await newPage(browser, DESKTOP, 'seller-desktop');
  const D = desk.page;
  await step('1.桌機登入', async () => {
    await D.goto(URL0 + '#/seller');
    await D.fill('#lg-pass', CODE);
    await D.uncheck('#lg-remember');
    await D.click('#lg-submit');
    await D.waitForSelector('.tabs');
    const ss = await D.evaluate(() => [localStorage.getItem('daigou-admin'), sessionStorage.getItem('daigou-admin')]);
    check('1.桌機登入（不記住→sessionStorage）', ss[0] === null && !!ss[1]);
  });

  // 2. 建立趟次並上架第一個商品
  await step('2.建立趟次', async () => {
    await goTab(S, 'settings');
    const f = S.locator('.new-trip form');
    await f.locator('[name=name]').fill('2026/12 首爾冬季連線');
    await f.locator('[name=rate]').fill('0.0235');
    await f.locator('[name=markupMul]').fill('1.15');
    await f.locator('[name=markupFixed]').fill('50');
    await f.locator('[name=roundTo]').fill('10');
    await f.locator('[type=submit]').click();
    await S.waitForSelector('#trip-sel');
    const store = await apiOk('getStore', {});
    check('2.趟次建立且為商店中', store.trip && store.trip.name === '2026/12 首爾冬季連線', store.trip);
    trip = (await boot(token)).trip;
  });

  const bigPng = makePng(1600, 1200);
  await step('2.上架商品＋照片＋LINE 公告', async () => {
    await goTab(S, 'add');
    await S.fill('#f-name', '氣墊粉餅 SPF50+');
    await S.click('[data-cat="Olive Young"]');
    await S.fill('#f-krw', '10000');
    check('2.台幣自動 320', (await S.inputValue('#f-twd')) === '320', await S.inputValue('#f-twd'));
    check('2.匯率提示', /≈ NT\$320（匯率 0\.0235 × 1\.15 \+ 50）/.test(await S.textContent('#f-price-hint')));
    await S.fill('#f-vars', '01 裸粉, 02 玫瑰');
    check('2.規格預覽 chips', (await S.locator('#f-vars-preview .vchip').count()) === 2);
    await S.click('[data-preset="1h"]');
    check('2.截止預覽顯示台灣時間', /收單：\d+\/\d+（.）\d\d:\d\d（台灣時間）/.test(await S.textContent('#f-dl-preview')));
    await S.setInputFiles('#f-photo-lib', { name: 'big.png', mimeType: 'image/png', buffer: bigPng });
    await S.waitForSelector('#f-photo-img', { timeout: 15000 });
    await S.screenshot({ path: path.join(SHOTS, 'seller-mobile-add.png'), fullPage: true });
    await S.click('#f-save-copy');
    await waitToast(S, /已複製/);
    const text = await clip(S);
    check('2.公告含 NT$320 / 規格 / ⏰ / trip / pid', /NT\$320/.test(text) && /🎨 規格：01 裸粉／02 玫瑰/.test(text) && /⏰ 收單：.*（台灣時間）/.test(text) &&
      /\?trip=/.test(text) && /&pid=/.test(text), text);
    check('2.公告網址不含 api 參數', text.includes('👉 下單：' + APP + '?trip=') && !/api=/.test(text), text);
    const b = await boot(token);
    const p = b.products.find((x) => x.name === '氣墊粉餅 SPF50+');
    ids.cushion = p.id;
    check('2.後端 twd=320、規格、分類', p.twd === 320 && p.variants === '01 裸粉, 02 玫瑰' && p.category === 'Olive Young', p);
    check('2.截止約 1 小時後', Math.abs(p.deadline - (b.serverNow + 3600000)) < 120000);
    const imgs = await apiOk('getImages', { ids: [p.id] });
    const img = imgs[p.id];
    check('2.照片 dataURL ≤ 35000', img && img.length <= 35000 && /^data:image\/jpeg;base64,/.test(img), img && img.length);
    const dim = await S.evaluate((src) => new Promise((res) => { const i = new Image(); i.onload = () => res([i.naturalWidth, i.naturalHeight]); i.src = src; }), img);
    check('2.照片長邊 ≤ 480', Math.max(dim[0], dim[1]) <= 480 && dim[0] === 480, dim);
    check('2.表單重設但保留分類與截止預設', (await S.inputValue('#f-name')) === '' && (await S.getAttribute('[data-cat="Olive Young"]', 'class')).includes('on') &&
      (await S.getAttribute('[data-preset="1h"]', 'class')).includes('on'));
  });

  // 3. 第 2〜4 個商品
  await step('3.其他商品', async () => {
    const smallPng = makePng(800, 800);
    await S.fill('#f-name', '蜂蜜奶油杏仁');
    await S.click('[data-cat="零食"]');
    await S.fill('#f-krw', '5000');
    await S.click('[data-preset="30m"]');
    await S.setInputFiles('#f-photo-lib', { name: 'a.png', mimeType: 'image/png', buffer: smallPng });
    await S.waitForSelector('#f-photo-img');
    await S.click('#f-save');
    await waitToast(S, /已上架：蜂蜜奶油杏仁/);
    await S.waitForFunction(() => document.getElementById('f-name').value === '');
    await S.fill('#f-name', '限量托特包');
    await S.click('[data-cat="聖水洞"]');
    await S.fill('#f-krw', '30000');
    await S.click('[data-preset="none"]');
    await S.fill('#f-stock', '2');
    await S.setInputFiles('#f-photo-cam', { name: 'b.png', mimeType: 'image/png', buffer: smallPng });
    await S.waitForSelector('#f-photo-img');
    await S.click('#f-save');
    await waitToast(S, /已上架：限量托特包/);
    await S.waitForFunction(() => document.getElementById('f-name').value === '');
    await S.fill('#f-name', '面膜 10 入');
    await S.click('[data-cat="保養"]');
    await S.fill('#f-krw', '8000');
    await S.click('#f-save');
    await waitToast(S, /已上架：面膜/);
    const b = await boot(token);
    const by = (n) => b.products.find((x) => x.name === n);
    ids.almond = by('蜂蜜奶油杏仁').id;
    ids.tote = by('限量托特包').id;
    ids.mask = by('面膜 10 入').id;
    check('3.四個商品', b.products.length === 4);
    check('3.30 分鐘商品截止', Math.abs(by('蜂蜜奶油杏仁').deadline - (b.serverNow + 1800000)) < 120000);
    check('3.限量 2 不限時', by('限量托特包').stockLimit === 2 && by('限量托特包').deadline === '');
    check('3.第 4 個沒照片', by('面膜 10 入').hasImage === false && by('蜂蜜奶油杏仁').hasImage === true);
  });

  // 4. 買家：倒數、加入清單、結帳
  const buyer = await newPage(browser, MOBILE, 'buyer-mobile');
  const B = buyer.page;
  const twd = (krw) => C.calcTwd(krw, trip);
  await step('4.買家商店', async () => {
    await B.goto(URL0);
    await B.waitForSelector('.card.product');
    check('4.商品數 4', (await B.locator('.card.product').count()) === 4);
    const cd = B.locator(`.card[data-id="${ids.cushion}"] .badge.cd`);
    const t1 = await cd.textContent();
    await sleep(2100);
    const t2 = await cd.textContent();
    check('4.倒數每秒更新', t1 !== t2 && /^剩 \d+:\d\d(:\d\d)?$/.test(t2), [t1, t2]);
    await B.waitForFunction(() => Array.from(document.querySelectorAll('.card.product img[data-pid]')).every((i) => i.getAttribute('src')), null, { timeout: 10000 });
    check('4.照片載入', true);
    await B.screenshot({ path: path.join(SHOTS, 'buyer-mobile-store.png') });
    // 加入有規格的商品
    await B.click(`.card[data-id="${ids.cushion}"] .add-btn`);
    await B.click('#pd-add');
    check('4.未選規格會提示', (await B.textContent('#pd-err')) === '請先選擇規格');
    await B.click('[data-v="02 玫瑰"]');
    await B.click('#pd-add');
    await B.waitForSelector('.sheet-wrap', { state: 'detached' });
    await B.click(`.card[data-id="${ids.almond}"] .card-hit`);
    await B.click('#pd-add');
    await B.waitForSelector('.sheet-wrap', { state: 'detached' });
    const total = 320 + twd(5000);
    check('4.底部清單件數與金額', (await B.textContent('#cart-count')) === '2' && (await B.textContent('#cart-total')) === 'NT$' + C.fmtMoney(total),
      [await B.textContent('#cart-count'), await B.textContent('#cart-total')]);
    await B.click('.cart-btn');
    await B.fill('#co-name', '小美');
    await B.fill('#co-contact', '7-11 取貨');
    await B.click('#co-submit');
    await B.waitForSelector('.success');
    check('4.下單成功畫面', /訂單已送出/.test(await B.textContent('.success')) && (await B.textContent('.success .co-total b')) === 'NT$' + C.fmtMoney(total));
    await B.click('#ok-copy');
    await waitToast(B, /已複製/);
    check('4.複製訂單給賣家', /小美/.test(await clip(B)) && /氣墊粉餅 SPF50\+ 02 玫瑰 × 1/.test(await clip(B)));
    await B.click('#ok-more');
    check('4.清單清空', await B.locator('#cart-bar').isHidden());
    // 再次結帳 → 暱稱已記住
    await B.click(`.card[data-id="${ids.mask}"] .add-btn`);
    await B.click('#pd-add');
    await B.waitForSelector('.sheet-wrap', { state: 'detached' });
    await B.click('.cart-btn');
    check('4.暱稱記住', (await B.inputValue('#co-name')) === '小美');
    await B.click('.co-rm');
    await B.waitForSelector('.sheet-wrap', { state: 'detached' });
  });

  await step('4.阿花搶限量', async () => {
    const hua = await newPage(browser, MOBILE, 'buyer2-mobile');
    const H = hua.page;
    await H.goto(URL0);
    await H.waitForSelector(`.card[data-id="${ids.tote}"]`);
    check('4.限量顯示剩餘', /限量 2・剩 2/.test(await H.textContent(`.card[data-id="${ids.tote}"]`)));
    await H.click(`.card[data-id="${ids.tote}"] .add-btn`);
    await H.click('#pd-qty .plus');
    check('4.數量上限為剩餘數', await H.isDisabled('#pd-qty .plus'));
    await H.click('#pd-add');
    await H.waitForSelector('.sheet-wrap', { state: 'detached' });
    await H.click('.cart-btn');
    await H.fill('#co-name', '阿花');
    await H.click('#co-submit');
    await H.waitForSelector('.success');
    await H.click('#ok-more');
    await H.waitForSelector(`.card[data-id="${ids.tote}"][data-status="soldout"]`);
    await hua.ctx.close();
    await B.reload();
    await B.waitForSelector(`.card[data-id="${ids.tote}"]`);
    const card = B.locator(`.card[data-id="${ids.tote}"]`);
    check('4.其他人看到已搶完', (await card.getAttribute('data-status')) === 'soldout' && /已搶完/.test(await card.textContent()) && !(await card.locator('.add-btn').count()));
    const r = await api('placeOrder', { tripId: trip.id, buyer: '王小明', buyerKey: 'x', items: [{ productId: ids.tote, qty: 1 }] });
    check('4.後端拒絕已搶完', !r.ok && /已搶完/.test(r.error), r.error);
  });

  // 5. 收單時間與緊急倒數（假時鐘）
  await step('5.截止與緊急倒數', async () => {
    const cdCls = async () => B.getAttribute(`.card[data-id="${ids.cushion}"] .badge`, 'class');
    await advance(10 * 60000);           // 1 小時商品剩約 50 分
    await B.reload();
    await B.waitForSelector(`.card[data-id="${ids.cushion}"] .badge.cd`);
    check('5.剩 50 分不緊急', !/urgent/.test(await cdCls()), await cdCls());
    await advance(21 * 60000);           // 共 31 分：30 分鐘商品已截止
    await B.reload();
    await B.waitForSelector(`.card[data-id="${ids.almond}"]`);
    const card = B.locator(`.card[data-id="${ids.almond}"]`);
    check('5.已收單・過了就沒了', (await card.getAttribute('data-status')) === 'closed' && /已收單・過了就沒了/.test(await card.textContent()), await card.textContent());
    check('5.卡片沒有加入按鈕', !(await card.locator('.add-btn').count()));
    await card.locator('.card-hit').click();
    check('5.面板加入按鈕停用', await B.isDisabled('#pd-add'));
    await closeSheets(B);
    const r = await api('placeOrder', { tripId: trip.id, buyer: '王小明', buyerKey: 'x', items: [{ productId: ids.almond, qty: 1 }] });
    check('5.後端拒絕已收單', !r.ok && /已收單/.test(r.error), r.error);
    await advance(19 * 60000);           // 1 小時商品剩約 10 分
    await B.reload();
    await B.waitForSelector(`.card[data-id="${ids.cushion}"] .badge.cd`);
    check('5.剩 10 分變緊急', /urgent/.test(await cdCls()), await cdCls());
    check('5.即將截止篩選', await (async () => { await B.click('[data-filter="ending"]'); return (await B.locator('.card.product').count()) === 1; })());
    await B.click('[data-filter="all"]');
  });

  // 6. 我的訂單
  await step('6.我的訂單', async () => {
    await B.goto(URL0 + '#/my');
    await B.waitForSelector('.my-line');
    check('6.暱稱預填', (await B.inputValue('#my-name')) === '小美');
    check('6.列出 2 筆', (await B.locator('.my-line').count()) === 2);
    check('6.合計', (await B.textContent('#my-total')) === 'NT$' + C.fmtMoney(320 + twd(5000)));
    // 杏仁已過收單不能取消；氣墊還沒截止可以取消
    check('6.取消按鈕只出現在可取消的', (await B.locator('[data-cancel]').count()) === 1);
  });

  // 7. 代客下單
  await step('7.代客下單', async () => {
    await S.reload();
    await S.waitForSelector('.tabs');
    await goTab(S, 'products');
    await S.click('#proxy-order');
    await S.fill('#po-buyer', 'Jenny 林');
    await S.fill('#po-contact', 'LINE: jenny');
    await S.selectOption('#po-prod', ids.cushion);
    await S.selectOption('#po-var', '01 裸粉');
    await S.click('#po-submit');
    await waitToast(S, /已幫 Jenny 林 建立訂單/);
    const b = await boot(token);
    const l = b.lines.filter((x) => x.buyer === 'Jenny 林');
    check('7.代客訂單', l.length === 1 && l[0].source === 'seller' && l[0].variant === '01 裸粉' && l[0].qty === 1, l);
  });

  // 8. 採買清單
  await step('8.採買清單', async () => {
    await goTab(S, 'shop');
    const row = (pid, v) => S.locator(`.shop-row[data-pid="${pid}"][data-variant="${v}"]`);
    const demand = async (pid, v) => (await row(pid, v).locator('.demand').textContent()).trim();
    check('8.需求數', (await demand(ids.cushion, '01 裸粉')) === '1' && (await demand(ids.cushion, '02 玫瑰')) === '1' &&
      (await demand(ids.almond, '')) === '1' && (await demand(ids.tote, '')) === '2');
    check('8.總件數', (await S.textContent('#shop-demand')) === '5');
    await row(ids.cushion, '02 玫瑰').locator('.plus').click();
    await sleep(900);
    let b = await boot(token);
    check('8.已買到存檔', b.products.find((p) => p.id === ids.cushion).purchased['02 玫瑰'] === 1, b.products.find((p) => p.id === ids.cushion).purchased);
    await row(ids.tote, '').locator('[data-out]').click();
    await waitToast(S, /已標記缺貨/);
    await row(ids.tote, '').locator('[data-alloc]').click();
    check('8.分配確認說明', /缺貨退款/.test(await S.textContent('.confirm-msg')));
    await S.click('[data-yes]');
    await waitToast(S, /分配完成/);
    b = await boot(token);
    const toteLines = b.lines.filter((l) => l.productId === ids.tote);
    check('8.超出的變缺貨退款', toteLines.length === 1 && toteLines[0].status === '缺貨退款', toteLines);
    await D.reload();
    await D.waitForSelector('.tabs');
    await goTab(D, 'shop');
    await D.waitForSelector('.shop-row');
    await D.screenshot({ path: path.join(SHOTS, 'seller-shopping-list.png'), fullPage: true });
  });

  // 9. 逐人點貨
  await step('9.逐人點貨', async () => {
    await goTab(S, 'buyers');
    const rows = S.locator('.buyer-row');
    check('9.買家數', (await rows.count()) === 3, await rows.count());
    const mei = S.locator('.buyer-row', { hasText: '小美' });
    check('9.0/2 已點', (await mei.locator('.br-checked').textContent()) === '0/2 已點');
    await mei.click();
    await S.waitForSelector('.check-line');
    const cb = S.locator('.check-line .cb').first();
    const box = await cb.boundingBox();
    check('9.勾選框 ≥ 44px', box.width >= 44 && box.height >= 44, box);
    await cb.click();
    await S.waitForFunction(() => document.getElementById('bd-checked').textContent === '1/2 已點');
    await sleep(600);
    await S.reload();
    await S.waitForSelector('#bd-checked');
    check('9.重新整理後 1/2 已點', (await S.textContent('#bd-checked')) === '1/2 已點');
    await S.click('#bd-paid');
    await waitToast(S, /已儲存/);
    check('9.已匯款', (await S.textContent('#bd-paid')) === '已匯款');
    await S.fill('#bd-fee', '60');
    await S.press('#bd-fee', 'Tab');
    await waitToast(S, /已儲存/);
    await S.screenshot({ path: path.join(SHOTS, 'seller-buyer-checklist.png'), fullPage: true });
    await S.click('#bd-bill');
    await waitToast(S, /已複製/);
    const bill = await clip(S);
    const sub = 320 + twd(5000);
    check('9.對帳單內容', /小美 您好～這是 2026\/12 首爾冬季連線 的對帳單/.test(bill) && /氣墊粉餅 SPF50\+ 02 玫瑰 × 1  NT\$320/.test(bill) &&
      /蜂蜜奶油杏仁 × 1/.test(bill) && /運費 NT\$60/.test(bill) && bill.includes('應付合計 NT$' + C.fmtMoney(sub + 60)), bill);
    const b = await boot(token);
    const brow = b.buyers.find((x) => x.buyer === '小美');
    check('9.後端付款與運費', brow.paid === '已匯款' && brow.shipFee === 60, brow);
  });

  // 10. 匯出 Excel
  await step('10.匯出 Excel', async () => {
    await D.reload();
    await D.waitForSelector('.tabs');
    await goTab(D, 'shop');
    const [dl] = await Promise.all([D.waitForEvent('download'), D.click('[data-export]')]);
    const name = dl.suggestedFilename();
    check('10.檔名', /^韓國代購_2026_12_首爾冬季連線_\d{8}-\d{4}\.xlsx$/.test(name), name);
    const file = path.join(OUT, 'export.xlsx');
    await dl.saveAs(file);
    const wb = XLSX.readFile(file, { cellStyles: true });
    check('10.三個分頁', JSON.stringify(wb.SheetNames) === JSON.stringify(['買家對帳總表', '逐筆訂單明細', '商品採買彙總']), wb.SheetNames);
    const rows = (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null });
    const s1 = rows('買家對帳總表'), s2 = rows('逐筆訂單明細'), s3 = rows('商品採買彙總');
    check('10.標題列', JSON.stringify(s1[0]) === JSON.stringify(['買家暱稱', '聯絡備註', '總件數', '已點件數', '總金額TWD', '付款狀態', '寄送狀態', '購買摘要', '運費TWD', '應收合計TWD']) &&
      JSON.stringify(s2[0]) === JSON.stringify(['訂單編號', '下單時間', '買家暱稱', '商品名稱', '規格', '數量', '單價TWD', '小計TWD', '狀態', '備註']) &&
      JSON.stringify(s3[0]) === JSON.stringify(['商品名稱', '規格', '分類', '韓幣價', '台幣單價', '總需求數', '已買到數', '總金額TWD', '狀態', '截止時間']));
    const b = await boot(token);
    const expectSum = b.lines.filter((l) => C.isCounted(l.status)).reduce((s, l) => s + l.qty * l.unitTwd, 0);
    const sumSub = s2.slice(1).reduce((s, r) => s + r[7], 0);
    check('10.明細小計總和（不含缺貨退款/已取消）', sumSub === expectSum && typeof s2[1][7] === 'number', [sumSub, expectSum]);
    check('10.明細列數', s2.length - 1 === b.lines.length);
    check('10.時間格式', /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(s2[1][1]), s2[1][1]);
    const agg = C.aggregateByBuyer(b.lines, b.buyers);
    const okBuyers = agg.every((x) => {
      const r = s1.find((row) => row[0] === x.buyer);
      return r && r[2] === x.qty && r[4] === x.amount && r[9] === x.amount + x.shipFee;
    });
    check('10.每位買家金額', okBuyers);
    const last1 = s1[s1.length - 1];
    check('10.總表合計列', last1[0] === '合計' && last1[4] === expectSum && last1[9] === expectSum + 60, last1);
    const mei = s1.find((r) => r[0] === '小美');
    check('10.購買摘要', mei[7] === '氣墊粉餅 SPF50+(02 玫瑰)×1、蜂蜜奶油杏仁×1', mei[7]);
    const prodAgg = C.aggregateByProduct(b.products, b.lines);
    const okProducts = prodAgg.every((x) => s3.some((r) => r[0] === x.name && (r[1] || '') === x.variant && r[5] === x.demand));
    const last3 = s3[s3.length - 1];
    check('10.每個商品總需求數', okProducts);
    check('10.彙總合計列', last3[0] === '合計' && last3[5] === prodAgg.reduce((s, x) => s + x.demand, 0) && last3[7] === expectSum, last3);
    check('10.欄寬設定', Array.isArray(wb.Sheets['買家對帳總表']['!cols']) && wb.Sheets['買家對帳總表']['!cols'].length === 10);
  });

  // 桌機商店
  await step('桌機商店', async () => {
    const dd = await newPage(browser, DESKTOP, 'buyer-desktop');
    await dd.page.goto(URL0);
    await dd.page.waitForSelector('.card.product');
    const cols = await dd.page.evaluate(() => getComputedStyle(document.querySelector('.grid.products')).gridTemplateColumns.split(' ').length);
    check('桌機商店多欄', cols >= 3, cols);
    await dd.page.waitForFunction(() => Array.from(document.querySelectorAll('img[data-pid]')).every((i) => i.getAttribute('src')));
    await dd.page.screenshot({ path: path.join(SHOTS, 'buyer-desktop-store.png') });
    await dd.ctx.close();
  });

  // 11. 示範模式
  await step('11.示範模式', async () => {
    const demo = await newPage(browser, MOBILE, 'demo-mobile');
    const P = demo.page;
    await P.goto(APP + '?demo=1');
    await P.waitForSelector('.card.product');
    check('11.示範商品 ≥ 8', (await P.locator('.card.product').count()) >= 8);
    check('11.示範橫幅', (await P.isVisible('#demo-banner')) && /示範模式・資料只存在這支手機/.test(await P.textContent('#demo-banner')));
    check('11.示範有緊急/已收單/已搶完', (await P.locator('.badge.urgent').count()) >= 1 && (await P.locator('[data-status="closed"]').count()) >= 1 &&
      (await P.locator('[data-status="soldout"]').count()) >= 1);
    await P.waitForFunction(() => Array.from(document.querySelectorAll('.card.product img[data-pid]')).slice(0, 4).every((i) => i.getAttribute('src')));
    await P.screenshot({ path: path.join(SHOTS, 'demo-mobile-store.png') });
    await P.goto(APP + '?demo=1#/seller');
    check('11.示範登入提示 demo', /demo/.test(await P.textContent('.demo-hint')));
    await P.fill('#lg-pass', 'demo');
    await P.click('#lg-submit');
    await P.waitForSelector('.tabs');
    check('11.示範登入成功', true);
    await P.goto(APP + '?demo=1#/seller/buyers');
    await P.waitForSelector('.buyer-row');
    check('11.示範 6 位買家', (await P.locator('.buyer-row').count()) === 6);
    await demo.ctx.close();
  });

  await browser.close();
  // 12. 全部頁面沒有錯誤
  check('12.沒有 pageerror / console error', errors.length === 0, errors);
  const result = { checks, fails, errors };
  console.log(JSON.stringify(result, null, 2));
  const n = Object.keys(checks).length;
  console.log(`e2e: ${n - fails.length}/${n} checks passed`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => {
  console.log(JSON.stringify({ checks, fails: fails.concat('fatal: ' + e.message), errors }, null, 2));
  process.exit(1);
});
