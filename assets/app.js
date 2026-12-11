/*
 * 韓購小幫手 — 共用：設定、API、工具、路由、圖片載入
 */
(function () {
  'use strict';
  var C = window.DaigouCore;
  var CFG = window.DAIGOU_CONFIG || {};
  var App = window.App = { views: {}, C: C, VERSION: CFG.VERSION || C.VERSION };

  /* ---------------- 安全的 localStorage ---------------- */

  function storeGet(key, def, area) {
    try {
      var v = (area || localStorage).getItem(key);
      return v == null ? def : JSON.parse(v);
    } catch (e) { return def; }
  }
  function storeSet(key, val, area) {
    try {
      if (val == null) (area || localStorage).removeItem(key);
      else (area || localStorage).setItem(key, JSON.stringify(val));
    } catch (e) { /* 私密瀏覽或空間不足：略過 */ }
  }
  App.storeGet = storeGet;
  App.storeSet = storeSet;

  /* ---------------- 設定解析：?api= > localStorage > config.js ---------------- */

  var params = new URLSearchParams(location.search);
  var apiParam = params.get('api');
  if (apiParam === 'clear') storeSet('daigou-api', null);
  else if (apiParam && /^https?:\/\//.test(apiParam)) storeSet('daigou-api', apiParam);
  var backend = storeGet('daigou-api', '') || CFG.BACKEND_URL || '';
  App.params = params;
  App.demo = params.get('demo') === '1' || !backend;
  App.backendUrl = App.demo ? '' : backend;
  // 分享用網址：目前頁面 origin + path（不帶 hash、api、demo 參數）
  App.storeUrl = location.origin + location.pathname;

  /* ---------------- 時間（以伺服器時間校正） ---------------- */

  var clockOffset = 0;
  App.now = function () { return Date.now() + clockOffset; };
  App.syncClock = function (serverNow, sentAt) {
    if (typeof serverNow !== 'number') return;
    var mid = sentAt ? (sentAt + Date.now()) / 2 : Date.now();
    clockOffset = serverNow - mid;
  };

  /* ---------------- API ---------------- */

  function ApiError(msg, code) { var e = new Error(msg); e.code = code; return e; }

  App.api = function (action, payload) {
    if (App.demo) return App.demoCall(action, payload || {});
    var sentAt = Date.now();
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 20000);
    return fetch(App.backendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: action, payload: payload || {} }),
      signal: ctrl ? ctrl.signal : undefined,
      redirect: 'follow'
    }).then(function (res) {
      if (!res.ok) throw ApiError('伺服器暫時沒有回應（' + res.status + '），請稍後再試', 'NET');
      return res.json().catch(function () { throw ApiError('伺服器回應格式不正確，請確認後端網址', 'NET'); });
    }, function (err) {
      if (err && err.name === 'AbortError') throw ApiError('連線逾時（20 秒），請檢查網路後重試', 'NET');
      throw ApiError('網路連線失敗，請檢查網路後重試', 'NET');
    }).then(function (res) {
      clearTimeout(timer);
      App.syncClock(res.serverNow, sentAt);
      if (!res.ok) throw ApiError(res.error || '發生錯誤', res.code);
      return res.data;
    }, function (e) { clearTimeout(timer); throw e; });
  };

  /* ---------------- 小工具 ---------------- */

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  App.esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); };
  App.money = function (n) { return 'NT$' + C.fmtMoney(n); };
  App.$ = function (sel, root) { return (root || document).querySelector(sel); };
  App.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  // 剩 1:23:45 ／ 剩 12:05
  App.countdown = function (ms) {
    if (ms <= 0) return '已截止';
    var s = Math.floor(ms / 1000);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h >= 48) return '剩 ' + Math.floor(h / 24) + ' 天';
    return '剩 ' + (h ? h + ':' + pad2(m) : m) + ':' + pad2(sec);
  };

  // 以目前（伺服器校正）時間重算狀態；soldout/closed 是伺服器決定的固定狀態
  App.liveStatus = function (p) {
    if (p.effectiveStatus === 'soldout' || p.state === 'soldout') return 'soldout';
    if (p.remaining === 0) return 'soldout';
    if (p.effectiveStatus === 'closed' || p.state === 'closed') return 'closed';
    if (p.deadline !== '' && p.deadline != null) {
      var left = p.deadline - App.now();
      if (left <= 0) return 'closed';
      if (left <= C.ENDING_MS) return 'ending';
    }
    return 'open';
  };

  App.debounce = function (fn, ms) {
    var t;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  };

  /* ---------------- 提示、對話框、底部面板 ---------------- */

  var toastTimer;
  App.toast = function (msg, kind) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, kind === 'error' ? 4500 : 2600);
  };

  // 底部面板；回傳 {el, close}
  App.sheet = function (html, opts) {
    opts = opts || {};
    var wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = '<div class="sheet-backdrop"></div><div class="sheet' + (opts.cls ? ' ' + opts.cls : '') + '" role="dialog" aria-modal="true"' +
      (opts.label ? ' aria-label="' + App.esc(opts.label) + '"' : '') + '><button type="button" class="sheet-close" aria-label="關閉">✕</button>' +
      '<div class="sheet-body">' + html + '</div></div>';
    document.body.appendChild(wrap);
    document.body.classList.add('noscroll');
    var closed = false;
    function close() {
      if (closed) return;
      closed = true;
      wrap.remove();
      if (!document.querySelector('.sheet-wrap')) document.body.classList.remove('noscroll');
      document.removeEventListener('keydown', onKey);
      if (opts.onClose) opts.onClose();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    wrap.querySelector('.sheet-backdrop').addEventListener('click', close);
    wrap.querySelector('.sheet-close').addEventListener('click', close);
    requestAnimationFrame(function () { wrap.classList.add('open'); });
    return { el: wrap.querySelector('.sheet-body'), root: wrap, close: close };
  };

  App.confirm = function (msg, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var done = false;
      var s = App.sheet('<div class="confirm"><p class="confirm-msg">' + App.esc(msg).replace(/\n/g, '<br>') + '</p>' +
        '<div class="row gap"><button type="button" class="btn ghost" data-no>取消</button>' +
        '<button type="button" class="btn ' + (opts.danger ? 'danger' : 'primary') + '" data-yes>' + App.esc(opts.ok || '確定') + '</button></div></div>',
        { cls: 'small', label: '確認', onClose: function () { if (!done) resolve(false); } });
      s.el.querySelector('[data-no]').onclick = function () { s.close(); };
      s.el.querySelector('[data-yes]').onclick = function () { done = true; s.close(); resolve(true); };
      s.el.querySelector('[data-yes]').focus();
    });
  };

  // 複製文字：Clipboard API，失敗改用 textarea + execCommand
  App.copy = function (text) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      return ok;
    }
    var p = navigator.clipboard && window.isSecureContext ? navigator.clipboard.writeText(text).then(function () { return true; }, fallback)
      : Promise.resolve(fallback());
    return p.then(function (ok) {
      if (ok) App.toast('已複製，可直接貼到 LINE');
      else App.toast('無法自動複製，請長按文字手動複製', 'error');
      return ok;
    });
  };

  // 讓按鈕在處理中停用，避免重複送出
  App.busy = function (btn, promise, label) {
    if (!btn) return promise;
    var old = btn.innerHTML;
    btn.disabled = true;
    btn.classList.add('loading');
    if (label) btn.textContent = label;
    function done() { btn.disabled = false; btn.classList.remove('loading'); if (label) btn.innerHTML = old; }
    return promise.then(function (v) { done(); return v; }, function (e) { done(); throw e; });
  };

  App.errorBox = function (container, msg, retry) {
    container.innerHTML = '<div class="error-box" role="alert"><p>' + App.esc(msg) + '</p><button type="button" class="btn primary">重試</button></div>';
    container.querySelector('button').onclick = retry;
  };

  /* ---------------- 商品圖片（分批載入，每批最多 12 張） ---------------- */

  var imgCache = {};     // id → {ver, src}
  var imgQueue = {};
  var imgFlushTimer = null;
  var imgObserver = null;

  function fillImages(id) {
    var c = imgCache[id];
    if (!c) return;
    App.$$('img[data-pid="' + id + '"]').forEach(function (img) {
      if (String(img.getAttribute('data-ver')) === String(c.ver) && img.getAttribute('src') !== c.src) img.src = c.src;
    });
  }

  function flushImages() {
    imgFlushTimer = null;
    var ids = Object.keys(imgQueue);
    imgQueue = {};
    for (var i = 0; i < ids.length; i += 12) {
      (function (batch) {
        App.api('getImages', { ids: batch }).then(function (map) {
          batch.forEach(function (id) {
            if (map[id] && imgCache[id]) { imgCache[id].src = map[id]; fillImages(id); }
          });
        }, function () {
          // 失敗就清掉，下次進入畫面再試
          batch.forEach(function (id) { if (imgCache[id] && !imgCache[id].src) delete imgCache[id]; });
        });
      })(ids.slice(i, i + 12));
    }
  }

  function requestImage(id, ver) {
    var c = imgCache[id];
    if (c && String(c.ver) === String(ver)) { if (c.src) fillImages(id); return; }
    imgCache[id] = { ver: ver, src: '' };
    imgQueue[id] = 1;
    if (!imgFlushTimer) imgFlushTimer = setTimeout(flushImages, 30);
  }

  // 商品圖 <img>：https 網址直接用；上傳的圖片進入可視範圍才載入
  App.imgTag = function (p, cls) {
    var alt = App.esc(p.name);
    if (p.imageUrl) return '<img class="' + cls + '" src="' + App.esc(p.imageUrl) + '" alt="' + alt + '" loading="lazy" referrerpolicy="no-referrer">';
    if (!p.hasImage) return '<div class="' + cls + ' noimg" aria-hidden="true">🛍️</div>';
    var c = imgCache[p.id];
    var src = c && String(c.ver) === String(p.imgVer) && c.src ? ' src="' + App.esc(c.src) + '"' : '';
    return '<img class="' + cls + '" data-pid="' + App.esc(p.id) + '" data-ver="' + App.esc(p.imgVer) + '"' + src + ' alt="' + alt + '">';
  };

  App.watchImages = function (root) {
    var imgs = App.$$('img[data-pid]:not([src])', root);
    if (!('IntersectionObserver' in window)) {
      imgs.forEach(function (img) { requestImage(img.getAttribute('data-pid'), img.getAttribute('data-ver')); });
      return;
    }
    if (!imgObserver) {
      imgObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          imgObserver.unobserve(en.target);
          requestImage(en.target.getAttribute('data-pid'), en.target.getAttribute('data-ver'));
        });
      }, { rootMargin: '300px' });
    }
    imgs.forEach(function (img) { imgObserver.observe(img); });
  };

  // 上傳新圖後直接放進快取（不用再下載）
  App.cacheImage = function (id, ver, src) { imgCache[id] = { ver: ver, src: src }; };

  /* ---------------- 路由 ---------------- */

  var current = null;
  function route() {
    var hash = location.hash.replace(/^#\/?/, '');
    var parts = hash.split('/').map(function (x) { try { return decodeURIComponent(x); } catch (e) { return x; } });
    var name = parts[0] === 'seller' ? 'seller' : parts[0] === 'my' ? 'my' : 'store';
    var view = App.views[name];
    var main = document.getElementById('main');
    if (current && current !== view && current.leave) current.leave();
    var entering = current !== view;
    current = view;
    App.currentView = name;
    document.body.setAttribute('data-view', name);
    view.show(main, parts.slice(1), entering);
  }
  App.go = function (hash) { if (location.hash === hash) route(); else location.hash = hash; };

  App.start = function () {
    if (App.demo) {
      var bar = document.getElementById('demo-banner');
      bar.hidden = false;
      bar.querySelector('button').onclick = function () {
        App.confirm('要清除這支手機上的示範資料並重新產生嗎？', { ok: '重設示範資料' }).then(function (yes) {
          if (!yes) return;
          App.demoReset();
          location.reload();
        });
      };
    }
    document.getElementById('ver').textContent = 'v' + App.VERSION;
    window.addEventListener('hashchange', route);
    route();
    // 每秒更新倒數
    setInterval(function () { if (current && current.tick) current.tick(); }, 1000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && current && current.focus) current.focus();
    });
  };

  document.addEventListener('DOMContentLoaded', function () { App.start(); });
})();
