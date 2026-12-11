/*
 * 賣家後台（#/seller）：登入、上架、商品、採買清單、逐人點貨、設定、匯出 Excel
 */
(function () {
  'use strict';
  var App = window.App, C = window.DaigouCore;
  var esc = App.esc, money = App.money, $ = App.$, $$ = App.$$;
  var MIN = 60000;

  var TABS = [['add', '上架', '➕'], ['products', '商品', '🛍️'], ['shop', '採買清單', '🧺'], ['buyers', '逐人點貨', '✅'], ['settings', '設定', '⚙️']];
  var PRESETS = [['30m', '30 分鐘'], ['1h', '1 小時'], ['2h', '2 小時'], ['tonight', '今晚 22:00'], ['custom', '自訂時間'], ['none', '不限時']];
  var STATUS_TEXT = { open: '搶購中', ending: '即將截止', closed: '已收單', soldout: '已搶完' };

  var S = {
    root: null, boot: null, tripId: App.storeGet('daigou-seller-trip', ''), tab: 'add', sub: '',
    form: { preset: '1h', category: '', manual: false, image: null, editId: '', origImage: false },
    prodFilter: 'all', buyerFilter: 'all', buyerQ: ''
  };

  /* ---------------- 登入狀態 ---------------- */

  function getAuth() {
    var a = App.storeGet('daigou-admin', null) || App.storeGet('daigou-admin', null, sessionStorage);
    return a && a.token && a.exp > Date.now() ? a : null;
  }
  function setAuth(a, remember) {
    App.storeSet('daigou-admin', null);
    App.storeSet('daigou-admin', null, sessionStorage);
    if (a) App.storeSet('daigou-admin', a, remember ? localStorage : sessionStorage);
  }
  function token() { var a = getAuth(); return a ? a.token : ''; }

  // 管理 API：自動帶 token；過期就回登入頁
  function admin(action, payload) {
    payload = payload || {};
    payload.token = token();
    return App.api(action, payload).catch(function (e) {
      if (e.code === 'AUTH') {
        setAuth(null);
        S.boot = null;
        renderLogin(e.message);
      }
      throw e;
    });
  }
  function fail(e) { if (e.code !== 'AUTH') App.toast(e.message, 'error'); }

  function logout() {
    setAuth(null);
    S.boot = null;
    App.toast('已登出');
    renderLogin();
  }

  /* ---------------- 登入頁 ---------------- */

  function renderLogin(msg) {
    var main = S.root;
    main.className = 'main seller login-page';
    main.innerHTML = '<form id="login-form" class="card pad login" method="post" action="#" autocomplete="on">' +
      '<div class="login-logo" aria-hidden="true">🇰🇷🛍️</div><h1>賣家後台</h1>' +
      '<div class="field"><label for="lg-user">帳號</label><input id="lg-user" name="username" autocomplete="username" readonly value="韓國代購・賣家後台"></div>' +
      '<div class="field"><label for="lg-pass">管理碼</label><input id="lg-pass" type="password" name="password" autocomplete="current-password" required></div>' +
      '<label class="check"><input type="checkbox" id="lg-remember" name="remember" checked> 記住這台裝置（30 天）</label>' +
      '<p class="form-error" id="lg-err" role="alert">' + esc(msg || '') + '</p>' +
      '<button type="submit" class="btn primary block xl" id="lg-submit">登入</button>' +
      '<p class="hint">忘記管理碼？請看你的私人文件『韓國代購系統 管理碼（請勿分享）』。</p>' +
      (App.demo ? '<p class="hint demo-hint">示範模式管理碼：<code>demo</code></p>' : '') +
      '<a href="#/" class="btn link block">← 回商店</a></form>';
    $('#login-form', main).onsubmit = function (e) {
      e.preventDefault();
      var code = $('#lg-pass', main).value;
      var remember = $('#lg-remember', main).checked;
      var err = $('#lg-err', main);
      if (!code) { err.textContent = '請輸入管理碼'; return; }
      err.textContent = '';
      App.busy($('#lg-submit', main), App.api('login', { code: code, remember: remember }), '登入中…').then(function (r) {
        setAuth({ token: r.token, exp: r.exp }, remember);
        App.toast('登入成功');
        enter();
      }, function (e2) { err.textContent = e2.message; });
    };
  }

  /* ---------------- 資料 ---------------- */

  function refresh() {
    return admin('adminBootstrap', { tripId: S.tripId }).then(function (d) {
      S.boot = d;
      S.tripId = d.trip ? d.trip.id : '';
      App.storeSet('daigou-seller-trip', S.tripId);
      return d;
    });
  }

  function trip() { return S.boot && S.boot.trip; }

  function soldMap() {
    var m = {};
    S.boot.lines.forEach(function (l) {
      if (l.status === '已取消') return;
      m[l.productId] = (m[l.productId] || 0) + l.qty;
    });
    return m;
  }

  // 後台商品加上 remaining / effectiveStatus（與商店相同算法）
  function viewProducts() {
    var sold = soldMap();
    return S.boot.products.map(function (p) {
      var s = sold[p.id] || 0;
      var o = {};
      for (var k in p) o[k] = p[k];
      o.sold = s;
      o.remaining = p.stockLimit === '' ? null : Math.max(0, p.stockLimit - s);
      o.effectiveStatus = C.effectiveStatus(p, s, App.now());
      o.variantList = C.parseVariants(p.variants);
      return o;
    });
  }

  /* ---------------- 外框 ---------------- */

  function enter() {
    var main = S.root;
    main.className = 'main seller';
    main.innerHTML = '<div class="loading-block"><div class="spinner"></div><p>載入後台資料…</p></div>';
    refresh().then(renderShell, function (e) {
      if (e.code !== 'AUTH') App.errorBox(main, e.message, enter);
    });
  }

  function renderShell() {
    var main = S.root, d = S.boot;
    main.className = 'main seller';
    main.innerHTML = '<header class="seller-head"><div class="sh-title"><span class="sh-shop">' + esc(d.settings.shopName) + '・賣家後台</span>' +
      (d.trips.length ? '<label class="trip-switch"><span class="sr-only">切換趟次</span><select id="trip-sel">' + d.trips.map(function (t) {
        return '<option value="' + esc(t.id) + '"' + (d.trip && t.id === d.trip.id ? ' selected' : '') + '>' + esc(t.name) +
          (t.id === d.activeTripId ? '（商店中）' : t.status === 'archived' ? '（已封存）' : '') + '</option>';
      }).join('') + '</select></label>' : '<span class="muted">尚未建立趟次</span>') +
      '</div><a class="btn ghost small" href="#/" target="_blank" rel="noopener">看商店</a></header>' +
      '<nav class="tabs" aria-label="賣家功能">' + TABS.map(function (t) {
        return '<a href="#/seller/' + t[0] + '" class="tab' + (S.tab === t[0] ? ' on' : '') + '" data-tab="' + t[0] + '"' + (S.tab === t[0] ? ' aria-current="page"' : '') +
          '><span class="ti" aria-hidden="true">' + t[2] + '</span><span>' + t[1] + '</span></a>';
      }).join('') + '</nav><section id="tab" class="tab-body"></section>';
    var sel = $('#trip-sel', main);
    if (sel) sel.onchange = function () {
      S.tripId = sel.value;
      refresh().then(renderShell, fail);
    };
    renderTab();
  }

  function renderTab() {
    var box = $('#tab', S.root);
    if (!box) return;
    $$('.tabs .tab', S.root).forEach(function (a) {
      var on = a.getAttribute('data-tab') === S.tab;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (S.tab !== 'settings' && !trip()) {
      box.innerHTML = '<div class="empty-state"><div class="big-emoji">🧳</div><p>還沒有連線趟次</p><p class="muted">先建立一個趟次（設定匯率與加價）才能上架商品。</p>' +
        '<a class="btn primary" href="#/seller/settings">建立趟次</a></div>';
      return;
    }
    ({ add: renderAdd, products: renderProducts, shop: renderShop, buyers: renderBuyers, settings: renderSettings })[S.tab](box);
  }

  /* ---------------- 上架 ---------------- */

  function priceHint(krw) {
    var t = trip();
    return '≈ ' + money(C.calcTwd(krw, t)) + '（匯率 ' + t.rate + ' × ' + t.markupMul + ' + ' + t.markupFixed + '）';
  }

  // 依預設計算截止時間（台灣時間）
  function deadlineFor(preset, custom) {
    var now = App.now();
    switch (preset) {
      case '30m': return now + 30 * MIN;
      case '1h': return now + 60 * MIN;
      case '2h': return now + 120 * MIN;
      case 'tonight': {
        var p = C.taipeiParts(now);
        var t = C.taipeiToMs(p.y, p.mo, p.d, 22, 0);
        return t <= now ? t + 24 * 60 * MIN : t;
      }
      case 'custom': {
        var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(custom || '');
        return m ? C.taipeiToMs(+m[1], +m[2], +m[3], +m[4], +m[5]) : null;
      }
      case 'keep': return S.form.keepDeadline;
      default: return '';
    }
  }

  function presetLabel(preset) {
    if (preset === 'tonight') {
      var dl = deadlineFor('tonight');
      var p = C.taipeiParts(App.now()), q = C.taipeiParts(dl);
      return p.d === q.d ? '今晚 22:00' : '明晚 22:00（' + q.mo + '/' + q.d + '）';
    }
    for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i][0] === preset) return PRESETS[i][1];
    return '維持原本';
  }

  function dlPreview() {
    var el = $('#f-dl-preview', S.root);
    if (!el) return;
    var dl = deadlineFor(S.form.preset, ($('#f-dl-custom', S.root) || {}).value);
    el.textContent = dl === '' ? '不限時，售完為止' : dl == null ? '請選擇日期與時間' : '收單：' + C.fmtTaipei(dl) + '（台灣時間）';
    var t = $('[data-preset="tonight"]', S.root);
    if (t) t.textContent = presetLabel('tonight');
  }

  function renderAdd(box) {
    var f = S.form;
    var editing = f.editId ? S.boot.products.filter(function (p) { return p.id === f.editId; })[0] : null;
    if (f.editId && !editing) f.editId = '';
    var presets = editing ? [['keep', '維持原本']].concat(PRESETS) : PRESETS;
    box.innerHTML = '<form id="add-form" class="form card pad add-form" novalidate>' +
      '<h2>' + (editing ? '編輯商品' : '快速上架') + '<span class="muted small">' + esc(trip().name) + '</span></h2>' +
      '<div class="field"><label for="f-name">商品名稱 <span class="req">必填</span></label><input id="f-name" class="xl" maxlength="80" required placeholder="例如：氣墊粉餅 SPF50+"></div>' +
      '<div class="field"><span class="label">分類</span><div class="chips scroll" id="f-cats">' + C.CATEGORIES.map(function (c) {
        return '<button type="button" class="chip" data-cat="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('') + '</div><input id="f-cat" maxlength="30" placeholder="或自己輸入分類" aria-label="自訂分類"></div>' +
      '<div class="row gap two">' +
        '<div class="field"><label for="f-krw">韓幣價 KRW</label><input id="f-krw" class="xl" type="text" inputmode="numeric" pattern="[0-9]*" placeholder="10000"></div>' +
        '<div class="field"><label for="f-twd">台幣售價 <span id="f-manual" class="tag" hidden>已手動</span></label>' +
          '<input id="f-twd" class="xl" type="text" inputmode="numeric" pattern="[0-9]*" placeholder="自動計算">' +
          '<button type="button" class="btn link small" id="f-auto" hidden>恢復自動</button></div>' +
      '</div><p class="hint" id="f-price-hint">' + esc(priceHint(0)) + '</p>' +
      '<div class="field"><label for="f-vars">規格選項 <span class="muted">（用逗號或、分隔，選填）</span></label><input id="f-vars" placeholder="01 裸粉, 02 玫瑰"><div class="vchips" id="f-vars-preview"></div></div>' +
      '<div class="field"><span class="label">照片</span><div class="photo-pick">' +
        '<div class="photo-preview" id="f-photo-preview"></div>' +
        '<div class="photo-btns">' +
          '<label class="btn ghost file-btn">📷 拍照<input type="file" id="f-photo-cam" accept="image/*" capture="environment" class="sr-only"></label>' +
          '<label class="btn ghost file-btn">🖼️ 選照片<input type="file" id="f-photo-lib" accept="image/*" class="sr-only"></label>' +
          '<button type="button" class="btn ghost" id="f-url-btn">🔗 貼圖片網址</button>' +
          '<button type="button" class="btn link danger" id="f-photo-rm" hidden>移除照片</button>' +
        '</div></div><input id="f-imgurl" type="url" placeholder="https://…" hidden aria-label="圖片網址">' +
        '<p class="hint" id="f-photo-info"></p></div>' +
      '<div class="field"><span class="label">收單時間（台灣時間）</span><div class="chips wrap" id="f-presets">' + presets.map(function (p) {
        return '<button type="button" class="chip" data-preset="' + p[0] + '">' + esc(p[0] === 'tonight' ? presetLabel('tonight') : p[1]) + '</button>';
      }).join('') + '</div><input id="f-dl-custom" type="datetime-local" hidden aria-label="自訂收單時間（台灣時間）">' +
        '<p class="dl-preview" id="f-dl-preview" aria-live="polite"></p></div>' +
      '<div class="row gap two"><div class="field"><label for="f-stock">限量件數 <span class="muted">（選填）</span></label><input id="f-stock" type="text" inputmode="numeric" pattern="[0-9]*" placeholder="不限"></div>' +
        '<div class="field"><label for="f-note">備註 <span class="muted">（選填）</span></label><input id="f-note" maxlength="300" placeholder="例如：限定色、每人限 2"></div></div>' +
      '<p class="form-error" id="f-err" role="alert"></p>' +
      '<div class="row gap two form-actions"><button type="submit" class="btn primary xl" id="f-save">' + (editing ? '儲存修改' : '上架') + '</button>' +
        '<button type="button" class="btn secondary xl" id="f-save-copy">' + (editing ? '儲存並複製 LINE 公告' : '上架並複製 LINE 公告') + '</button></div>' +
      (editing ? '<button type="button" class="btn link block" id="f-cancel">取消編輯</button>' : '') +
      '</form>';

    var form = $('#add-form', box);
    var krw = $('#f-krw', form), twd = $('#f-twd', form), vars = $('#f-vars', form), cat = $('#f-cat', form), url = $('#f-imgurl', form);

    function markCat(c) {
      f.category = c;
      $$('[data-cat]', form).forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-cat') === c); });
    }
    function setCat(c) { cat.value = c; markCat(c); }
    function setManual(on) {
      f.manual = on;
      $('#f-manual', form).hidden = !on;
      $('#f-auto', form).hidden = !on;
      if (!on) twd.value = krw.value ? C.calcTwd(num(krw.value), trip()) : '';
    }
    function num(v) { return Number(String(v).replace(/[^\d.]/g, '')) || 0; }
    function updatePrice() {
      $('#f-price-hint', form).textContent = priceHint(num(krw.value));
      if (!f.manual) twd.value = krw.value ? C.calcTwd(num(krw.value), trip()) : '';
    }
    function setPreset(p) {
      f.preset = p;
      $$('[data-preset]', form).forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-preset') === p); b.setAttribute('aria-pressed', b.getAttribute('data-preset') === p); });
      $('#f-dl-custom', form).hidden = p !== 'custom';
      dlPreview();
    }
    function showPhoto() {
      var pv = $('#f-photo-preview', form);
      var src = f.image;
      if (src == null && editing && editing.hasImage) {
        pv.innerHTML = App.imgTag(editing, 'preview-img');
        App.watchImages(pv);
      } else pv.innerHTML = src ? '<img class="preview-img" id="f-photo-img" src="' + esc(src) + '" alt="商品照片預覽">' : '<div class="preview-img noimg">尚無照片</div>';
      $('#f-photo-rm', form).hidden = !(src || (src == null && editing && editing.hasImage));
    }

    // 帶入資料（編輯或保留上一筆的分類／截止預設）
    if (editing) {
      $('#f-name', form).value = editing.name;
      krw.value = editing.krw || '';
      vars.value = editing.variants;
      $('#f-stock', form).value = editing.stockLimit;
      $('#f-note', form).value = editing.note;
      f.keepDeadline = editing.deadline;
      setCat(editing.category);
      if (editing.twdManual) { setManual(true); twd.value = editing.twd; } else setManual(false);
      setPreset('keep');
    } else {
      setCat(f.category);
      setManual(false);
      setPreset(f.preset === 'keep' ? '1h' : f.preset);
    }
    updatePrice();
    showPhoto();
    renderVarPreview();

    $$('[data-cat]', form).forEach(function (b) { b.onclick = function () { setCat(b.getAttribute('data-cat')); }; });
    cat.oninput = function () { markCat(cat.value.trim()); };
    krw.oninput = updatePrice;
    twd.oninput = function () { setManual(twd.value !== ''); if (!f.manual) updatePrice(); };
    $('#f-auto', form).onclick = function () { setManual(false); updatePrice(); };
    vars.oninput = renderVarPreview;
    function renderVarPreview() {
      $('#f-vars-preview', form).innerHTML = C.parseVariants(vars.value).map(function (v) { return '<span class="vchip">' + esc(v) + '</span>'; }).join('');
    }
    $$('[data-preset]', form).forEach(function (b) { b.onclick = function () { setPreset(b.getAttribute('data-preset')); }; });
    $('#f-dl-custom', form).oninput = dlPreview;

    function onFile(input) {
      var file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      var info = $('#f-photo-info', form);
      info.textContent = '照片處理中…';
      resizeImage(file).then(function (r) {
        f.image = r.dataUrl;
        url.hidden = true;
        info.textContent = '已壓縮為 ' + r.width + '×' + r.height + '（' + Math.round(r.dataUrl.length / 1000) + 'k 字元）';
        showPhoto();
      }, function (e) { info.textContent = ''; App.toast(e.message, 'error'); });
    }
    $('#f-photo-cam', form).onchange = function () { onFile(this); };
    $('#f-photo-lib', form).onchange = function () { onFile(this); };
    $('#f-url-btn', form).onclick = function () { url.hidden = false; url.focus(); };
    url.onchange = function () {
      var v = url.value.trim();
      if (v && !/^https:\/\/\S+$/.test(v)) { App.toast('圖片網址需為 https:// 開頭', 'error'); return; }
      f.image = v;
      showPhoto();
    };
    $('#f-photo-rm', form).onclick = function () { f.image = ''; url.value = ''; $('#f-photo-info', form).textContent = ''; showPhoto(); };
    if ($('#f-cancel', form)) $('#f-cancel', form).onclick = function () { resetForm(); renderAdd(box); };

    form.onsubmit = function (e) { e.preventDefault(); save(false, $('#f-save', form)); };
    $('#f-save-copy', form).onclick = function () { save(true, this); };

    function save(copy, btn) {
      var err = $('#f-err', form);
      err.textContent = '';
      var name = $('#f-name', form).value.trim();
      if (!name) { err.textContent = '請填寫商品名稱'; $('#f-name', form).focus(); return; }
      if (!num(krw.value) && !num(twd.value)) { err.textContent = '請填韓幣價或台幣售價'; krw.focus(); return; }
      var dl = deadlineFor(f.preset, $('#f-dl-custom', form).value);
      if (dl == null) { err.textContent = '請選擇自訂收單時間'; return; }
      var stock = $('#f-stock', form).value.trim();
      var product = {
        tripId: trip().id, name: name, category: f.category || '其他', krw: num(krw.value), twdManual: f.manual,
        twd: f.manual ? Math.round(num(twd.value)) : undefined, variants: vars.value, deadline: dl,
        stockLimit: stock === '' ? '' : Math.round(num(stock)), note: $('#f-note', form).value.trim()
      };
      if (editing) product.id = editing.id;
      if (f.image != null) product.image = f.image;
      // 剪貼簿需在使用者點擊當下取得權限：先送出，成功後複製
      App.busy(btn, admin('saveProduct', { product: product }), '儲存中…').then(function (r) {
        var p = r.product;
        if (f.image && /^data:/.test(f.image)) App.cacheImage(p.id, p.imgVer, f.image);
        App.toast((editing ? '已儲存：' : '已上架：') + p.name);
        var done = copy ? App.copy(C.buildLineAnnouncement(p, App.storeUrl, App.now())) : Promise.resolve();
        resetForm();
        return done.then(refresh).then(function () { if (S.tab === 'add') renderAdd(box); });
      }).catch(function (e2) { err.textContent = e2.message; fail(e2); });
    }
  }

  // 清空表單但保留分類與截止預設，方便連續上架
  function resetForm() {
    S.form = { preset: S.form.preset === 'keep' ? '1h' : S.form.preset, category: S.form.category, manual: false, image: null, editId: '' };
  }

  // 照片縮小：最長邊 ≤ 480px，JPEG 品質 0.8→0.4，仍太大就再縮小
  function resizeImage(file) {
    return new Promise(function (resolve, reject) {
      if (!/^image\//.test(file.type || 'image/')) { reject(new Error('請選擇圖片檔')); return; }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var w0 = img.naturalWidth, h0 = img.naturalHeight;
        var side = 480;
        var canvas = document.createElement('canvas');
        var ctx = canvas.getContext('2d');
        while (side >= 120) {
          var scale = Math.min(1, side / Math.max(w0, h0));
          canvas.width = Math.max(1, Math.round(w0 * scale));
          canvas.height = Math.max(1, Math.round(h0 * scale));
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          for (var q = 8; q >= 4; q--) {
            var d = canvas.toDataURL('image/jpeg', q / 10);
            if (d.length <= C.MAX_IMAGE_CHARS) { resolve({ dataUrl: d, width: canvas.width, height: canvas.height }); return; }
          }
          side = Math.round(side * 0.8);
        }
        reject(new Error('照片無法壓縮到上限內，請換一張'));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('無法讀取這張照片（格式不支援）')); };
      img.src = url;
    });
  }

  /* ---------------- 商品列表 ---------------- */

  function soldByVariant(pid) {
    var m = {}, order = [];
    S.boot.lines.forEach(function (l) {
      if (l.productId !== pid || !C.isCounted(l.status)) return;
      var k = l.variant || '';
      if (m[k] == null) { m[k] = 0; order.push(k); }
      m[k] += l.qty;
    });
    return order.map(function (k) { return (k || '已售') + ' ×' + m[k]; }).join('、');
  }

  function statusBadge(p) {
    var s = App.liveStatus(p);
    if (s === 'soldout' || s === 'closed') return '<span class="badge gone">' + STATUS_TEXT[s] + '</span>';
    if (p.deadline === '') return '<span class="badge calm">不限時</span>';
    return '<span class="badge cd' + (s === 'ending' ? ' urgent' : '') + '" data-dl="' + p.deadline + '">' + App.countdown(p.deadline - App.now()) + '</span>';
  }

  function renderProducts(box) {
    var list = viewProducts();
    var filters = [['all', '全部'], ['live', '搶購中'], ['ending', '即將截止'], ['ended', '已結束']];
    var shown = list.filter(function (p) {
      var s = App.liveStatus(p);
      if (S.prodFilter === 'live') return s === 'open' || s === 'ending';
      if (S.prodFilter === 'ending') return s === 'ending';
      if (S.prodFilter === 'ended') return s === 'closed' || s === 'soldout';
      return true;
    });
    box.innerHTML = '<div class="toolbar"><div class="chips">' + filters.map(function (f) {
      return '<button type="button" class="chip' + (S.prodFilter === f[0] ? ' on' : '') + '" data-pf="' + f[0] + '">' + f[1] + '</button>';
    }).join('') + '</div><div class="row gap wrap"><button type="button" class="btn secondary" id="copy-all">複製全部搶購中商品公告</button>' +
      '<button type="button" class="btn primary" id="proxy-order">代客下單</button></div></div>' +
      '<div class="grid admin-products">' + (shown.length ? shown.map(function (p) {
        var s = App.liveStatus(p);
        var dead = s === 'closed' || s === 'soldout';
        return '<article class="card aprod' + (dead ? ' locked' : '') + '" data-id="' + esc(p.id) + '">' +
          '<div class="ap-top">' + App.imgTag(p, 'thumb lg') + '<div class="ap-info"><h3>' + esc(p.name) + '</h3>' +
          '<div class="muted small">' + esc(p.category) + '・' + money(p.twd) + (p.twdManual ? '（手動）' : '') + ' / ₩' + C.fmtMoney(p.krw) + '</div>' +
          '<div class="ap-status">' + statusBadge(p) + (p.deadline !== '' ? '<span class="muted small">' + esc(C.fmtTaipei(p.deadline)) + '</span>' : '') + '</div>' +
          '<div class="small">已售 <b>' + p.sold + '</b>' + (p.remaining != null ? '・剩 <b>' + p.remaining + '</b> / ' + p.stockLimit : '') + '</div>' +
          (soldByVariant(p.id) ? '<div class="small muted">' + esc(soldByVariant(p.id)) + '</div>' : '') + '</div></div>' +
          '<div class="ap-actions">' +
            '<button type="button" class="btn small" data-op="extend30">延長 30 分鐘</button>' +
            (dead ? '<button type="button" class="btn small" data-op="reopen">重新開放</button>' : '<button type="button" class="btn small" data-op="close">立即結單</button>') +
            (p.state === 'soldout' ? '<button type="button" class="btn small" data-op="unsoldout">取消缺貨</button>' : '<button type="button" class="btn small" data-op="soldout">標記缺貨</button>') +
            '<button type="button" class="btn small" data-act="edit">編輯</button>' +
            '<button type="button" class="btn small secondary" data-act="copy">複製 LINE 公告</button>' +
            '<button type="button" class="btn small danger-ghost" data-act="del">刪除</button>' +
          '</div></article>';
      }).join('') : '<div class="empty-state"><p>沒有商品</p><a class="btn primary" href="#/seller/add">去上架</a></div>') + '</div>';
    App.watchImages(box);
    $$('[data-pf]', box).forEach(function (b) { b.onclick = function () { S.prodFilter = b.getAttribute('data-pf'); renderProducts(box); }; });
    $('#copy-all', box).onclick = function () {
      var live = list.filter(function (p) { var s = App.liveStatus(p); return s === 'open' || s === 'ending'; });
      if (!live.length) { App.toast('目前沒有搶購中的商品', 'error'); return; }
      App.copy(live.map(function (p) { return C.buildLineAnnouncement(p, App.storeUrl, App.now()); }).join('\n\n'));
    };
    $('#proxy-order', box).onclick = openProxyOrder;
    $$('.aprod', box).forEach(function (card) {
      var p = list.filter(function (x) { return x.id === card.getAttribute('data-id'); })[0];
      $$('[data-op]', card).forEach(function (b) {
        b.onclick = function () {
          App.busy(b, admin('productAction', { id: p.id, op: b.getAttribute('data-op') })).then(function () {
            App.toast(b.textContent + '：' + p.name);
            return refresh().then(function () { renderProducts(box); });
          }).catch(fail);
        };
      });
      $('[data-act="edit"]', card).onclick = function () {
        S.form = { preset: 'keep', category: p.category, manual: p.twdManual, image: null, editId: p.id };
        App.go('#/seller/add');
      };
      $('[data-act="copy"]', card).onclick = function () { App.copy(C.buildLineAnnouncement(p, App.storeUrl, App.now())); };
      $('[data-act="del"]', card).onclick = function () {
        var b = this;
        App.confirm('確定刪除「' + p.name + '」？', { ok: '刪除', danger: true }).then(function (yes) {
          if (!yes) return;
          App.busy(b, admin('deleteProduct', { id: p.id })).then(function () {
            App.toast('已刪除');
            return refresh().then(function () { renderProducts(box); });
          }).catch(fail);
        });
      };
    });
  }

  // 代客下單（LINE 群組 +1）
  function openProxyOrder() {
    var prods = viewProducts();
    var buyers = C.aggregateByBuyer(S.boot.lines, S.boot.buyers);
    var sh = App.sheet('<form id="po-form" class="form" novalidate><h2 class="sheet-title">代客下單</h2>' +
      '<p class="muted small">LINE 群組 +1 的訂單在這裡幫買家建立；收單後也可以下單。</p>' +
      '<div class="field"><label for="po-buyer">買家暱稱 <span class="req">必填</span></label><input id="po-buyer" list="po-buyers" maxlength="30" required>' +
      '<datalist id="po-buyers">' + buyers.map(function (b) { return '<option value="' + esc(b.buyer) + '">'; }).join('') + '</datalist></div>' +
      '<div class="field"><label for="po-contact">聯絡備註</label><input id="po-contact" maxlength="200"></div>' +
      '<div class="field"><label for="po-prod">商品</label><select id="po-prod">' + prods.map(function (p) {
        return '<option value="' + esc(p.id) + '">' + esc(p.name) + '（' + money(p.twd) + '）' + (p.remaining != null ? '剩 ' + p.remaining : '') + '</option>';
      }).join('') + '</select></div>' +
      '<div class="field" id="po-var-f"><label for="po-var">規格</label><select id="po-var"></select></div>' +
      '<div class="field"><span class="label">數量</span>' + App.stepperHtml(1, 'po-qty') + '</div>' +
      '<label class="check"><input type="checkbox" id="po-ignore"> 不檢查限量（已確定買得到）</label>' +
      '<p class="form-error" id="po-err" role="alert"></p>' +
      '<button type="submit" class="btn primary block xl" id="po-submit">建立訂單</button></form>', { label: '代客下單' });
    var qty = 1;
    App.bindStepper($('#po-qty', sh.el), 1, 999, function (q) { qty = q; });
    var sel = $('#po-prod', sh.el);
    function fillVars() {
      var p = prods.filter(function (x) { return x.id === sel.value; })[0];
      var vs = p ? p.variantList : [];
      $('#po-var-f', sh.el).hidden = !vs.length;
      $('#po-var', sh.el).innerHTML = vs.map(function (v) { return '<option>' + esc(v) + '</option>'; }).join('');
    }
    sel.onchange = fillVars;
    fillVars();
    $('#po-form', sh.el).onsubmit = function (e) {
      e.preventDefault();
      var err = $('#po-err', sh.el);
      var buyer = $('#po-buyer', sh.el).value.trim();
      if (!buyer) { err.textContent = '請填寫買家暱稱'; return; }
      var item = { productId: sel.value, variant: $('#po-var-f', sh.el).hidden ? '' : $('#po-var', sh.el).value, qty: qty };
      App.busy($('#po-submit', sh.el), admin('adminAddOrder', {
        tripId: trip().id, buyer: buyer, contact: $('#po-contact', sh.el).value.trim(), items: [item], ignoreStock: $('#po-ignore', sh.el).checked
      }), '建立中…').then(function (r) {
        sh.close();
        App.toast('已幫 ' + r.buyer + ' 建立訂單：' + money(r.total));
        return refresh().then(renderTab);
      }).catch(function (e2) { err.textContent = e2.message; fail(e2); });
    };
  }

  /* ---------------- 採買清單 ---------------- */

  var pendingPurchase = {};   // 'pid\u0001variant' → timer

  function renderShop(box) {
    var rows = C.aggregateByProduct(S.boot.products, S.boot.lines).filter(function (r) { return r.demand > 0 || r.purchased != null || r.refunded > 0; });
    var tot = { demand: 0, bought: 0, amount: 0 };
    rows.forEach(function (r) { tot.demand += r.demand; tot.bought += r.purchased || 0; tot.amount += r.amount; });
    // 依分類分組（逛街路線），未買齊的排前面
    var groups = {}, order = [];
    rows.forEach(function (r) {
      if (!groups[r.category]) { groups[r.category] = []; order.push(r.category); }
      groups[r.category].push(r);
    });
    order.sort(function (a, b) {
      var ia = C.CATEGORIES.indexOf(a), ib = C.CATEGORIES.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    function done(r) { return r.purchased != null && r.purchased >= r.demand; }
    box.innerHTML = '<div class="toolbar"><h2>採買清單</h2><button type="button" class="btn secondary" data-export>匯出 Excel</button></div>' +
      '<div class="stats"><div class="stat"><span>總件數</span><b id="shop-demand">' + tot.demand + '</b></div><div class="stat"><span>已買到</span><b id="shop-bought">' +
      tot.bought + '</b></div><div class="stat"><span>總金額</span><b>' + money(tot.amount) + '</b></div></div>' +
      (rows.length ? order.map(function (cat) {
        var g = groups[cat].slice().sort(function (a, b) { return (done(a) ? 1 : 0) - (done(b) ? 1 : 0) || b.sort - a.sort; });
        return '<section class="shop-group"><h3 class="group-title">' + esc(cat) + '</h3>' + g.map(function (r) {
          var pct = r.demand ? Math.min(100, Math.round((r.purchased || 0) / r.demand * 100)) : 0;
          return '<div class="card shop-row' + (done(r) ? ' done' : '') + '" data-pid="' + esc(r.productId) + '" data-variant="' + esc(r.variant) + '">' +
            '<div class="sr-head"><div><b class="sr-name">' + esc(r.name) + '</b>' + (r.variant ? ' <span class="vchip">' + esc(r.variant) + '</span>' : '') +
            '<div class="muted small">₩' + C.fmtMoney(r.krw) + '・' + money(r.twd) + (r.refunded ? '・缺貨退款 ' + r.refunded : '') + '</div></div>' +
            '<div class="sr-demand">需求 <b class="demand">' + r.demand + '</b></div></div>' +
            '<div class="sr-ctrl"><span class="label">已買到</span><div class="stepper" data-max="99999"><button type="button" class="step minus" aria-label="減少">−</button>' +
            '<input type="number" inputmode="numeric" class="bought" min="0" value="' + (r.purchased == null ? '' : r.purchased) + '" placeholder="0" aria-label="已買到數量">' +
            '<button type="button" class="step plus" aria-label="增加">＋</button></div>' +
            '<button type="button" class="btn small danger-ghost" data-out>缺貨</button></div>' +
            '<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><span style="width:' + pct + '%"></span></div>' +
            '<button type="button" class="btn small block" data-alloc>依下單順序分配</button></div>';
        }).join('') + '</section>';
      }).join('') : '<div class="empty-state"><p>還沒有訂單</p></div>');
    $('[data-export]', box).onclick = function () { exportExcel(this); };
    $$('.shop-row', box).forEach(function (row) {
      var pid = row.getAttribute('data-pid'), variant = row.getAttribute('data-variant');
      var key = pid + '\u0001' + variant;
      var input = $('.bought', row);
      var r = rows.filter(function (x) { return x.productId === pid && x.variant === variant; })[0];
      function local(q) {
        var p = S.boot.products.filter(function (x) { return x.id === pid; })[0];
        p.purchased = p.purchased || {};
        p.purchased[variant] = q;
        var pct = r.demand ? Math.min(100, Math.round(q / r.demand * 100)) : 0;
        $('.progress span', row).style.width = pct + '%';
        row.classList.toggle('done', q >= r.demand);
        var sum = 0;
        $$('.bought', box).forEach(function (i) { sum += Number(i.value) || 0; });
        $('#shop-bought', box).textContent = sum;
      }
      function save(q, now) {
        clearTimeout(pendingPurchase[key]);
        var send = function () {
          delete pendingPurchase[key];
          return admin('setPurchased', { productId: pid, variant: variant, qty: q }).catch(fail);
        };
        if (now) return send();
        pendingPurchase[key] = setTimeout(send, 500);
        return Promise.resolve();
      }
      function set(q, now) {
        q = Math.max(0, parseInt(q, 10) || 0);
        input.value = q;
        local(q);
        return save(q, now);
      }
      $('.minus', row).onclick = function () { set((Number(input.value) || 0) - 1); };
      $('.plus', row).onclick = function () { set((Number(input.value) || 0) + 1); };
      input.onchange = function () { set(input.value); };
      $('[data-out]', row).onclick = function () { set(0, true).then(function () { App.toast('已標記缺貨（已買到 0）'); }); };
      $('[data-alloc]', row).onclick = function () {
        var b = this;
        var q = input.value === '' ? null : Number(input.value);
        if (q == null) { App.toast('請先填「已買到」數量', 'error'); return; }
        App.confirm('依下單順序（先下先得）分配「' + r.name + (variant ? ' ' + variant : '') + '」：\n已買到 ' + q + ' 件 / 需求 ' + r.demand + ' 件。\n' +
          '前面的訂單保留，買不到的部分會改成「缺貨退款」並從對帳單扣除。', { ok: '開始分配' }).then(function (yes) {
          if (!yes) return;
          App.busy(b, set(q, true).then(function () { return admin('allocate', { productId: pid, variant: variant }); })).then(function (sum) {
            App.toast('分配完成：保留 ' + sum.kept + ' 件，缺貨退款 ' + sum.refunded + ' 件');
            return refresh().then(function () { renderShop(box); });
          }).catch(fail);
        });
      };
    });
  }

  /* ---------------- 逐人點貨 ---------------- */

  function buyerList() { return C.aggregateByBuyer(S.boot.lines, S.boot.buyers).filter(function (b) { return b.lines.length || b.shipFee; }); }

  function renderBuyers(box) {
    if (S.sub) { renderBuyerDetail(box, S.sub); return; }
    var all = buyerList();
    var filters = [['all', '全部'], ['unchecked', '未點完'], ['unpaid', '未匯款'], ['unshipped', '未寄出']];
    box.innerHTML = '<div class="toolbar"><h2>逐人點貨</h2><button type="button" class="btn secondary" data-export>匯出 Excel</button></div>' +
      '<label class="search"><span class="sr-only">搜尋買家</span><input id="b-q" type="search" placeholder="搜尋暱稱" value="' + esc(S.buyerQ) + '"></label>' +
      '<div class="chips">' + filters.map(function (f) {
        return '<button type="button" class="chip' + (S.buyerFilter === f[0] ? ' on' : '') + '" data-bf="' + f[0] + '">' + f[1] + '</button>';
      }).join('') + '</div><ul class="buyer-list" id="b-list"></ul>';
    function draw() {
      var q = S.buyerQ.toLowerCase();
      var list = all.filter(function (b) {
        if (q && b.key.indexOf(q) < 0) return false;
        if (S.buyerFilter === 'unchecked') return b.checkedCount < b.lineCount;
        if (S.buyerFilter === 'unpaid') return b.paid !== '已匯款';
        if (S.buyerFilter === 'unshipped') return b.shipped !== '已寄出';
        return true;
      });
      $('#b-list', box).innerHTML = list.length ? list.map(function (b) {
        return '<li><a class="card buyer-row" href="#/seller/buyers/' + encodeURIComponent(b.buyer) + '">' +
          '<div class="br-main"><b class="br-name">' + esc(b.buyer) + '</b><span class="muted small">' + b.qty + ' 件・<span class="br-checked">' + b.checkedCount + '/' + b.lineCount + ' 已點</span></span></div>' +
          '<div class="br-side"><b>' + money(b.amount) + '</b><div class="pills"><span class="pill ' + (b.paid === '已匯款' ? 'ok' : 'warn') + '">' + esc(b.paid) + '</span>' +
          '<span class="pill ' + (b.shipped === '已寄出' ? 'ok' : 'idle') + '">' + esc(b.shipped) + '</span></div></div></a></li>';
      }).join('') : '<li class="empty-state"><p>沒有符合的買家</p></li>';
    }
    draw();
    $('[data-export]', box).onclick = function () { exportExcel(this); };
    $('#b-q', box).oninput = App.debounce(function () { S.buyerQ = $('#b-q', box).value.trim(); draw(); }, 150);
    $$('[data-bf]', box).forEach(function (b) { b.onclick = function () { S.buyerFilter = b.getAttribute('data-bf'); renderBuyers(box); }; });
  }

  var LINE_CLS = { '待配貨': 'wait', '已點貨': 'done', '缺貨退款': 'refund', '已取消': 'cancel' };

  function renderBuyerDetail(box, name) {
    var key = C.normalizeBuyer(name);
    var b = buyerList().filter(function (x) { return x.key === key; })[0];
    if (!b) { box.innerHTML = '<div class="empty-state"><p>找不到買家「' + esc(name) + '」</p><a class="btn" href="#/seller/buyers">← 回列表</a></div>'; return; }
    box.innerHTML = '<div class="toolbar"><a class="btn ghost small" href="#/seller/buyers">← 全部買家</a><h2 class="bd-name">' + esc(b.buyer) + '</h2></div>' +
      '<div class="card pad bd-summary"><div class="bd-sum-row"><span>點貨進度 <b id="bd-checked">' + b.checkedCount + '/' + b.lineCount + ' 已點</b></span>' +
      '<span>商品 <b>' + money(b.amount) + '</b></span></div>' + (b.contact ? '<div class="muted small">聯絡：' + esc(b.contact) + '</div>' : '') + '</div>' +
      '<ul class="check-list">' + b.lines.map(function (l) {
        var dead = !C.isCounted(l.status);
        return '<li class="card check-line' + (dead ? ' dead' : '') + (l.status === '已點貨' ? ' checked' : '') + '" data-line="' + esc(l.lineId) + '">' +
          '<label class="check-big"><input type="checkbox" class="cb"' + (l.status === '已點貨' ? ' checked' : '') + (dead ? ' disabled' : '') +
          ' aria-label="' + esc(l.productName + (l.variant ? ' ' + l.variant : '')) + ' 已點貨"></label>' +
          '<div class="cl-main"><div class="cl-name">' + esc(l.productName) + (l.variant ? ' <span class="vchip">' + esc(l.variant) + '</span>' : '') + '</div>' +
          '<div class="muted small">× <b>' + l.qty + '</b>・' + money(l.qty * l.unitTwd) + '・<span class="pill ' + LINE_CLS[l.status] + '">' + esc(l.status) + '</span>' +
          (l.source === 'seller' ? '・代客' : '') + '</div></div>' +
          '<button type="button" class="btn ghost small cl-menu" aria-label="更多操作">⋯</button></li>';
      }).join('') + '</ul>' +
      '<button type="button" class="btn secondary block" id="bd-all">全部點好</button>' +
      '<div class="card pad form bd-form">' +
        '<div class="row gap two"><div class="field"><span class="label">付款</span><button type="button" class="btn toggle block ' + (b.paid === '已匯款' ? 'on' : '') + '" id="bd-paid" aria-pressed="' + (b.paid === '已匯款') + '">' + esc(b.paid) + '</button></div>' +
        '<div class="field"><span class="label">寄送</span><button type="button" class="btn toggle block ' + (b.shipped === '已寄出' ? 'on' : '') + '" id="bd-ship" aria-pressed="' + (b.shipped === '已寄出') + '">' + esc(b.shipped) + '</button></div></div>' +
        '<div class="row gap two"><div class="field"><label for="bd-fee">運費 TWD</label><input id="bd-fee" type="number" inputmode="numeric" min="0" value="' + b.shipFee + '"></div>' +
        '<div class="field"><label for="bd-note">備註</label><input id="bd-note" maxlength="500" value="' + esc(b.note) + '"></div></div>' +
        '<dl class="totals"><div><dt>商品小計</dt><dd>' + money(b.amount) + '</dd></div><div><dt>運費</dt><dd id="bd-fee-v">' + money(b.shipFee) + '</dd></div>' +
        '<div class="grand"><dt>應付合計</dt><dd id="bd-grand">' + money(b.amount + b.shipFee) + '</dd></div></dl>' +
        '<button type="button" class="btn primary block xl" id="bd-bill">一鍵複製 LINE 對帳單</button></div>';

    function lineById(id) { return S.boot.lines.filter(function (l) { return l.lineId === id; })[0]; }
    function again() { renderBuyerDetail(box, name); }
    function setStatus(ids, status) {
      var prev = ids.map(function (id) { var l = lineById(id); var s = l.status; l.status = status; return [l, s]; });
      again();
      return admin('setLineStatus', { lineIds: ids, status: status }).catch(function (e) {
        prev.forEach(function (x) { x[0].status = x[1]; });
        again();
        fail(e);
      });
    }
    function patchBuyer(patch, btn) {
      var row = S.boot.buyers.filter(function (x) { return C.normalizeBuyer(x.buyer) === key; })[0];
      if (!row) { row = { tripId: trip().id, buyer: b.buyer, contact: '', paid: '未匯款', shipped: '未寄出', shipFee: 0, note: '' }; S.boot.buyers.push(row); }
      var old = {};
      Object.keys(patch).forEach(function (k) { old[k] = row[k]; row[k] = patch[k]; });
      var p = { tripId: trip().id, buyer: b.buyer };
      Object.keys(patch).forEach(function (k) { p[k] = patch[k]; });
      return App.busy(btn, admin('setBuyer', p)).then(function () { App.toast('已儲存'); }, function (e) {
        Object.keys(old).forEach(function (k) { row[k] = old[k]; });
        again();
        fail(e);
      });
    }
    $$('.check-line', box).forEach(function (li) {
      var id = li.getAttribute('data-line');
      $('.cb', li).onchange = function () { setStatus([id], this.checked ? '已點貨' : '待配貨'); };
      $('.cl-menu', li).onclick = function () { lineMenu(lineById(id), setStatus, again); };
    });
    $('#bd-all', box).onclick = function () {
      var ids = b.lines.filter(function (l) { return l.status === '待配貨'; }).map(function (l) { return l.lineId; });
      if (!ids.length) { App.toast('都點好了 👍'); return; }
      setStatus(ids, '已點貨').then(function () { App.toast('全部點好'); });
    };
    $('#bd-paid', box).onclick = function () {
      var v = b.paid === '已匯款' ? '未匯款' : '已匯款';
      patchBuyer({ paid: v }, this).then(again);
    };
    $('#bd-ship', box).onclick = function () {
      var v = b.shipped === '已寄出' ? '未寄出' : '已寄出';
      patchBuyer({ shipped: v }, this).then(again);
    };
    $('#bd-fee', box).onchange = function () {
      var v = Math.max(0, Math.round(Number(this.value) || 0));
      this.value = v;
      $('#bd-fee-v', box).textContent = money(v);
      $('#bd-grand', box).textContent = money(b.amount + v);
      b.shipFee = v;
      patchBuyer({ shipFee: v });
    };
    $('#bd-note', box).onchange = function () { patchBuyer({ note: this.value.trim() }); };
    $('#bd-bill', box).onclick = function () {
      var fresh = buyerList().filter(function (x) { return x.key === key; })[0];
      App.copy(C.buildBuyerBill(fresh, S.boot.settings, trip().name));
    };
  }

  function lineMenu(l, setStatus, again) {
    var sh = App.sheet('<h2 class="sheet-title">' + esc(l.productName) + (l.variant ? ' ' + esc(l.variant) : '') + '</h2>' +
      '<div class="field"><label for="lm-qty">數量</label><div class="row gap"><input id="lm-qty" type="number" inputmode="numeric" min="1" value="' + l.qty + '">' +
      '<button type="button" class="btn primary" id="lm-save">改數量</button></div></div>' +
      '<div class="menu-list">' +
        '<button type="button" class="btn block" data-st="待配貨">恢復待配貨</button>' +
        '<button type="button" class="btn block" data-st="缺貨退款">標記缺貨退款</button>' +
        '<button type="button" class="btn block danger-ghost" data-st="已取消">標記已取消</button></div>', { cls: 'small', label: '訂單明細操作' });
    $$('[data-st]', sh.el).forEach(function (b) {
      b.onclick = function () { sh.close(); setStatus([l.lineId], b.getAttribute('data-st')); };
    });
    $('#lm-save', sh.el).onclick = function () {
      var q = parseInt($('#lm-qty', sh.el).value, 10);
      if (!(q >= 1)) { App.toast('數量需為 1 以上', 'error'); return; }
      App.busy(this, admin('setLineQty', { lineId: l.lineId, qty: q })).then(function () {
        l.qty = q;
        sh.close();
        again();
        App.toast('已改數量');
      }).catch(fail);
    };
  }

  /* ---------------- 匯出 Excel ---------------- */

  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'vendor/xlsx.full.min.js';
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Excel 元件載入失敗，請重新整理後再試')); };
      document.head.appendChild(s);
    });
  }

  function stamp(ms) {
    var p = C.taipeiParts(ms);
    var z = function (n) { return (n < 10 ? '0' : '') + n; };
    return p.y + z(p.mo) + z(p.d) + '-' + z(p.h) + z(p.mi);
  }

  App.buildWorkbook = function (XLSX, boot, now) {
    var buyers = C.aggregateByBuyer(boot.lines, boot.buyers).filter(function (b) { return b.lines.length; });
    var h1 = ['買家暱稱', '聯絡備註', '總件數', '已點件數', '總金額TWD', '付款狀態', '寄送狀態', '購買摘要', '運費TWD', '應收合計TWD'];
    var r1 = [h1];
    var t1 = [0, 0, 0, 0, 0];
    buyers.forEach(function (b) {
      r1.push([b.buyer, b.contact, b.qty, b.checkedQty, b.amount, b.paid, b.shipped, b.summary, b.shipFee, b.amount + b.shipFee]);
      t1[0] += b.qty; t1[1] += b.checkedQty; t1[2] += b.amount; t1[3] += b.shipFee; t1[4] += b.amount + b.shipFee;
    });
    r1.push(['合計', '', t1[0], t1[1], t1[2], '', '', '', t1[3], t1[4]]);

    var h2 = ['訂單編號', '下單時間', '買家暱稱', '商品名稱', '規格', '數量', '單價TWD', '小計TWD', '狀態', '備註'];
    var r2 = [h2];
    boot.lines.slice().sort(function (a, b) { return a.createdAt - b.createdAt; }).forEach(function (l) {
      r2.push([l.orderId, C.fmtTaipeiFull(l.createdAt), l.buyer, l.productName, l.variant, l.qty, l.unitTwd,
        C.isCounted(l.status) ? l.qty * l.unitTwd : 0, l.status, l.note]);
    });

    var h3 = ['商品名稱', '規格', '分類', '韓幣價', '台幣單價', '總需求數', '已買到數', '總金額TWD', '狀態', '截止時間'];
    var r3 = [h3];
    var t3 = [0, 0, 0];
    var sold = {};
    boot.lines.forEach(function (l) { if (l.status !== '已取消') sold[l.productId] = (sold[l.productId] || 0) + l.qty; });
    var pmap = {};
    boot.products.forEach(function (p) { pmap[p.id] = p; });
    C.aggregateByProduct(boot.products, boot.lines).forEach(function (r) {
      var p = pmap[r.productId];
      var s = C.effectiveStatus(p, sold[p.id] || 0, now);
      r3.push([r.name, r.variant, r.category, r.krw, r.twd, r.demand, r.purchased, r.amount, STATUS_TEXT[s], p.deadline === '' ? '不限時' : C.fmtTaipeiFull(p.deadline)]);
      t3[0] += r.demand; t3[1] += r.purchased || 0; t3[2] += r.amount;
    });
    r3.push(['合計', '', '', null, null, t3[0], t3[1], t3[2], '', '']);

    function sheet(rows, widths) {
      var ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = widths.map(function (w) { return { wch: w }; });
      return ws;
    }
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet(r1, [14, 18, 8, 9, 12, 10, 10, 48, 9, 13]), '買家對帳總表');
    XLSX.utils.book_append_sheet(wb, sheet(r2, [16, 17, 14, 26, 14, 6, 9, 10, 10, 16]), '逐筆訂單明細');
    XLSX.utils.book_append_sheet(wb, sheet(r3, [26, 14, 12, 10, 10, 9, 9, 12, 9, 17]), '商品採買彙總');
    return wb;
  };

  function exportExcel(btn) {
    App.busy(btn, loadXlsx().then(function () {
      var name = String(trip().name).replace(/[\\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || '連線';
      var wb = App.buildWorkbook(window.XLSX, S.boot, App.now());
      window.XLSX.writeFile(wb, '韓國代購_' + name + '_' + stamp(App.now()) + '.xlsx');
      App.toast('已匯出 Excel');
    }), '匯出中…').catch(fail);
  }

  /* ---------------- 設定 ---------------- */

  function tripForm(t) {
    t = t || { name: '', rate: 0.0235, markupMul: 1.15, markupFixed: 50, roundTo: 10 };
    return '<form class="form trip-form" data-id="' + esc(t.id || '') + '" novalidate>' +
      '<div class="field"><label>趟次名稱<input name="name" maxlength="60" required value="' + esc(t.name) + '" placeholder="例如：2026/12 首爾冬季連線"></label></div>' +
      '<div class="row gap four">' +
        '<div class="field"><label>匯率 KRW→TWD<input name="rate" type="text" inputmode="decimal" value="' + esc(t.rate) + '"></label></div>' +
        '<div class="field"><label>加價倍率 ×<input name="markupMul" type="text" inputmode="decimal" value="' + esc(t.markupMul) + '"></label></div>' +
        '<div class="field"><label>固定加價 +<input name="markupFixed" type="text" inputmode="numeric" value="' + esc(t.markupFixed) + '"></label></div>' +
        '<div class="field"><label>進位到<input name="roundTo" type="text" inputmode="numeric" value="' + esc(t.roundTo) + '"></label></div>' +
      '</div><p class="hint calc-preview"></p>' +
      (t.id ? '' : '<label class="check"><input type="checkbox" name="setActive" checked> 設為目前商店顯示的連線</label>') +
      '<p class="form-error" role="alert"></p>' +
      '<button type="submit" class="btn primary">' + (t.id ? '儲存趟次' : '建立趟次') + '</button></form>';
  }

  function bindTripForm(form, after) {
    function vals() {
      var o = {};
      ['name', 'rate', 'markupMul', 'markupFixed', 'roundTo'].forEach(function (k) { o[k] = form.elements[k].value.trim(); });
      return o;
    }
    function preview() {
      var v = vals();
      var t = { rate: Number(v.rate), markupMul: Number(v.markupMul), markupFixed: Number(v.markupFixed), roundTo: Number(v.roundTo) || 1 };
      $('.calc-preview', form).textContent = '匯率試算：₩10,000 → ' + money(C.calcTwd(10000, t)) + '・₩30,000 → ' + money(C.calcTwd(30000, t)) + '・₩50,000 → ' + money(C.calcTwd(50000, t));
    }
    form.oninput = preview;
    preview();
    form.onsubmit = function (e) {
      e.preventDefault();
      var v = vals();
      var id = form.getAttribute('data-id');
      if (id) v.id = id;
      ['rate', 'markupMul', 'markupFixed', 'roundTo'].forEach(function (k) { v[k] = Number(v[k]); });
      $('.form-error', form).textContent = '';
      App.busy($('[type=submit]', form), admin('saveTrip', { trip: v, setActive: form.elements.setActive ? form.elements.setActive.checked : false }), '儲存中…')
        .then(function (r) {
          App.toast(id ? '趟次已儲存' : '已建立趟次：' + r.trip.name);
          if (!id) S.tripId = r.trip.id;
          return refresh().then(after);
        }).catch(function (e2) { $('.form-error', form).textContent = e2.message; fail(e2); });
    };
  }

  function renderSettings(box) {
    var d = S.boot, s = d.settings;
    box.innerHTML =
      '<section class="card pad"><h2>連線趟次</h2><ul class="trip-list">' + (d.trips.length ? d.trips.map(function (t) {
        var active = t.id === d.activeTripId;
        return '<li class="trip-item' + (active ? ' active' : '') + '" data-id="' + esc(t.id) + '"><div><b>' + esc(t.name) + '</b>' +
          (active ? ' <span class="pill ok">商店中</span>' : t.status === 'archived' ? ' <span class="pill cancel">已封存</span>' : '') +
          '<div class="muted small">匯率 ' + t.rate + ' × ' + t.markupMul + ' + ' + t.markupFixed + '・進位 ' + t.roundTo + '</div></div>' +
          '<div class="row gap wrap">' + (active ? '' : '<button type="button" class="btn small" data-t="active">設為進行中</button>') +
          '<button type="button" class="btn small" data-t="edit">編輯</button>' +
          (t.status === 'archived' ? '' : '<button type="button" class="btn small danger-ghost" data-t="archive">封存</button>') + '</div>' +
          '<div class="trip-edit" hidden></div></li>';
      }).join('') : '<li class="muted">還沒有趟次，先建立一個吧！</li>') + '</ul>' +
      '<details class="new-trip"' + (d.trips.length ? '' : ' open') + '><summary class="btn secondary">＋ 建立新趟次</summary>' + tripForm(null) + '</details></section>' +
      '<section class="card pad"><h2>商店設定</h2><form id="set-form" class="form" novalidate>' +
        '<div class="field"><label for="s-shop">商店名稱</label><input id="s-shop" maxlength="40" value="' + esc(s.shopName) + '"></div>' +
        '<div class="field"><label for="s-remit">匯款資訊</label><textarea id="s-remit" rows="3" maxlength="1000" placeholder="銀行代碼、帳號、戶名">' + esc(s.remitInfo) + '</textarea>' +
        '<p class="hint">只會出現在對帳單，不會公開在商店</p></div>' +
        '<div class="field"><label for="s-footer">對帳單結尾</label><input id="s-footer" maxlength="500" value="' + esc(s.lineFooter) + '" placeholder="例如：謝謝支持～"></div>' +
        '<button type="submit" class="btn primary">儲存設定</button></form></section>' +
      '<section class="card pad"><h2>變更管理碼</h2><form id="code-form" class="form" novalidate>' +
        '<input type="text" name="username" autocomplete="username" value="韓國代購・賣家後台" hidden readonly>' +
        '<div class="field"><label for="c-old">目前管理碼</label><input id="c-old" type="password" autocomplete="current-password"></div>' +
        '<div class="field"><label for="c-new">新管理碼（至少 6 個字）</label><input id="c-new" type="password" autocomplete="new-password" minlength="6"></div>' +
        '<div class="field"><label for="c-new2">再輸入一次新管理碼</label><input id="c-new2" type="password" autocomplete="new-password"></div>' +
        '<p class="hint">變更後，所有裝置（包含其他手機、電腦）的登入都會失效，需要用新管理碼重新登入。</p>' +
        '<p class="form-error" role="alert" id="c-err"></p><button type="submit" class="btn primary">變更管理碼</button></form></section>' +
      '<section class="card pad"><h2>系統</h2><dl class="kv"><div><dt>後端</dt><dd class="break">' + (App.demo ? '示範模式（瀏覽器內）' : esc(App.backendUrl)) + '</dd></div>' +
        '<div><dt>前端版本</dt><dd>v' + esc(App.VERSION) + '</dd></div><div><dt>後端版本</dt><dd id="ping-out">—</dd></div></dl>' +
        '<div class="row gap wrap"><button type="button" class="btn" id="ping-btn">連線測試</button><button type="button" class="btn danger-ghost" id="logout-btn">登出</button></div></section>';

    bindTripForm($('.new-trip form', box), renderShell);
    $$('.trip-item', box).forEach(function (li) {
      var id = li.getAttribute('data-id');
      var t = d.trips.filter(function (x) { return x.id === id; })[0];
      $$('[data-t]', li).forEach(function (b) {
        b.onclick = function () {
          var op = b.getAttribute('data-t');
          if (op === 'edit') {
            var ed = $('.trip-edit', li);
            ed.hidden = !ed.hidden;
            if (!ed.hidden) { ed.innerHTML = tripForm(t); bindTripForm($('form', ed), renderShell); }
            return;
          }
          var run = op === 'active' ? admin('setActiveTrip', { tripId: id }) : App.confirm('封存「' + t.name + '」？商店將不再顯示這次連線（資料保留）。', { ok: '封存', danger: true })
            .then(function (yes) { return yes ? admin('saveTrip', { trip: { id: id, status: 'archived' } }) : null; });
          App.busy(b, run).then(function (r) {
            if (!r) return;
            App.toast(op === 'active' ? '已設為進行中：' + t.name : '已封存');
            if (op === 'active') S.tripId = id;
            return refresh().then(renderShell);
          }).catch(fail);
        };
      });
    });
    $('#set-form', box).onsubmit = function (e) {
      e.preventDefault();
      App.busy($('[type=submit]', this), admin('saveSettings', { settings: { shopName: $('#s-shop', box).value, remitInfo: $('#s-remit', box).value, lineFooter: $('#s-footer', box).value } }))
        .then(function (r) { S.boot.settings = r.settings; App.toast('設定已儲存'); }).catch(fail);
    };
    $('#code-form', box).onsubmit = function (e) {
      e.preventDefault();
      var err = $('#c-err', box);
      var o = $('#c-old', box).value, n = $('#c-new', box).value, n2 = $('#c-new2', box).value;
      err.textContent = '';
      if (n.length < 6) { err.textContent = '新管理碼至少 6 個字'; return; }
      if (n !== n2) { err.textContent = '兩次輸入的新管理碼不一樣'; return; }
      var remember = !!App.storeGet('daigou-admin', null);
      App.busy($('[type=submit]', this), admin('changeAdminCode', { oldCode: o, newCode: n, remember: remember }), '變更中…').then(function (r) {
        setAuth({ token: r.token, exp: r.exp }, remember);
        this.reset();
        App.toast('管理碼已變更，其他裝置需重新登入');
      }.bind(this)).catch(function (e2) { err.textContent = e2.message; fail(e2); });
    };
    $('#ping-btn', box).onclick = function () {
      App.busy(this, App.api('ping', {})).then(function (r) {
        $('#ping-out', box).textContent = r.version + '・連線正常';
        App.toast('連線正常：' + r.version);
      }, function (e) { $('#ping-out', box).textContent = '連線失敗'; App.toast(e.message, 'error'); });
    };
    $('#logout-btn', box).onclick = logout;
  }

  /* ---------------- view ---------------- */

  App.views.seller = {
    show: function (main, parts, entering) {
      S.root = main;
      var tab = parts[0] && TABS.some(function (t) { return t[0] === parts[0]; }) ? parts[0] : 'add';
      S.tab = tab;
      S.sub = tab === 'buyers' && parts[1] ? parts.slice(1).join('/') : '';
      if (!getAuth()) { renderLogin(); return; }
      if (!S.boot || entering) { enter(); return; }
      if (!$('#tab', main)) { renderShell(); return; }
      renderTab();
      window.scrollTo(0, 0);
    },
    tick: function () {
      $$('.badge.cd[data-dl]', S.root).forEach(function (el) {
        var left = Number(el.getAttribute('data-dl')) - App.now();
        el.textContent = App.countdown(left);
        el.classList.toggle('urgent', left <= C.ENDING_MS);
      });
      if (S.tab === 'add') dlPreview();
    },
    focus: function () {
      if (!S.boot || !getAuth() || S.tab === 'add' || S.tab === 'settings') return;
      refresh().then(renderTab, function () {});
    }
  };
})();
