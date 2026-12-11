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
