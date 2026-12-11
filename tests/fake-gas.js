// 測試用：在 Node vm 中模擬 Google Apps Script 環境並載入產生出來的 backend/Code.gs
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

class FakeRange {
  constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nr; r++) {
      const src = this.sheet.data[this.row - 1 + r] || [];
      const line = [];
      for (let c = 0; c < this.nc; c++) { const v = src[this.col - 1 + c]; line.push(v === undefined ? '' : v); }
      out.push(line);
    }
    return out;
  }
  setValues(vals) {
    if (vals.length !== this.nr || vals.some((r) => r.length !== this.nc)) throw new Error('setValues 維度不符');
    for (let r = 0; r < this.nr; r++) {
      const idx = this.row - 1 + r;
      while (this.sheet.data.length <= idx) this.sheet.data.push([]);
      for (let c = 0; c < this.nc; c++) {
        let v = vals[r][c];
        if (typeof v === 'string' && v.length > 50000) throw new Error('儲存格超過 50000 字元');
        this.sheet.data[idx][this.col - 1 + c] = v;
      }
    }
    this.sheet.writes += 1;
    return this;
  }
  setNumberFormat() { return this; }
}

class FakeSheet {
  constructor(name) { this.name = name; this.data = []; this.writes = 0; this.frozen = 0; }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some((v) => v !== '' && v != null)) return i + 1;
    return 0;
  }
  getLastColumn() { return this.data.reduce((m, r) => Math.max(m, r.length), 0); }
  getMaxRows() { return Math.max(1000, this.data.length); }
  getRange(row, col, nr, nc) { return new FakeRange(this, row, col, nr || 1, nc || 1); }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  appendRow(vals) { this.data.splice(this.getLastRow(), 0, vals.slice()); this.writes += 1; return this; }
  deleteRow(r) { this.data.splice(r - 1, 1); this.writes += 1; }
  setFrozenRows(n) { this.frozen = n; }
  // 測試輔助：標題 + 物件陣列
  rows() {
    const [h, ...rest] = this.data;
    return rest.filter((r) => r.some((v) => v !== '')).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] === undefined ? '' : r[i]])));
  }
}

class FakeSpreadsheet {
  constructor() { this.sheets = {}; }
  getSheetByName(n) { return this.sheets[n] || null; }
  insertSheet(n) { if (this.sheets[n]) throw new Error('分頁已存在'); return (this.sheets[n] = new FakeSheet(n)); }
  getSheets() { return Object.values(this.sheets); }
}

function toSignedBytes(buf) { return Array.from(buf, (b) => (b > 127 ? b - 256 : b)); }

/**
 * 建立假 GAS 環境並載入 Code.gs。
 * opts.clock: { now() } 用來驅動 vm 內的 Date（預設真實時間）
 * opts.props: 初始 ScriptProperties
 */
function loadGas(opts = {}) {
  const clock = opts.clock || { now: () => Date.now() };
  const ss = new FakeSpreadsheet();
  const props = Object.assign({}, opts.props || {});
  const cache = {};
  const logs = [];
  const uiLog = [];
  const locks = { held: false, failNext: false };

  // vm 內的 Date：Date.now() 與 new Date() 走假時鐘
  const RealDate = Date;
  function FakeDate(...args) {
    if (!(this instanceof FakeDate)) return new RealDate(clock.now()).toString();
    return args.length ? new RealDate(...args) : new RealDate(clock.now());
  }
  FakeDate.now = () => clock.now();
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.prototype = RealDate.prototype;
  Object.defineProperty(FakeDate, Symbol.hasInstance, { value: (x) => x instanceof RealDate });

  const ctx = {
    Date: FakeDate,
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      getUi: () => ({
        createMenu: (name) => {
          const m = { name, items: [], addItem(t, f) { this.items.push([t, f]); return this; }, addToUi() { uiLog.push(m); } };
          return m;
        },
        prompt: () => { throw new Error('no ui in tests'); },
        alert: (m) => uiLog.push(m),
        ButtonSet: { OK_CANCEL: 'OK_CANCEL' },
        Button: { OK: 'OK' }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: (k) => { delete props[k]; }
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {
          if (locks.failNext) { locks.failNext = false; throw new Error('Lock timeout'); }
          locks.held = true;
        },
        releaseLock: () => { locks.held = false; }
      })
    },
    Utilities: {
      Charset: { UTF_8: 'UTF_8' },
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      getUuid: () => crypto.randomUUID(),
      computeDigest: (alg, s) => toSignedBytes(crypto.createHash('sha256').update(String(s), 'utf8').digest()),
      computeHmacSha256Signature: (value, key) => toSignedBytes(crypto.createHmac('sha256', String(key)).update(String(value), 'utf8').digest())
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({ text, mime: 'text/plain', setMimeType(m) { this.mime = m; return this; }, getContent() { return this.text; } })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (cache[k] && cache[k].exp > clock.now() ? cache[k].v : null),
        put: (k, v, ttl) => { cache[k] = { v: String(v), exp: clock.now() + (ttl || 600) * 1000 }; },
        remove: (k) => { delete cache[k]; }
      })
    },
    Logger: { log: (m) => logs.push(String(m)) }
  };
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(__dirname, '..', 'backend', 'Code.gs'), 'utf8');
  vm.runInContext(code, ctx, { filename: 'Code.gs' });

  function post(action, payload) {
    const out = ctx.doPost({ postData: { contents: JSON.stringify({ action, payload }), type: 'text/plain' } });
    return JSON.parse(out.getContent());
  }
  function get(parameter) { return JSON.parse(ctx.doGet({ parameter }).getContent()); }

  return { ctx, ss, props, cache, logs, uiLog, locks, post, get, code };
}

module.exports = { loadGas, FakeSpreadsheet, FakeSheet };
