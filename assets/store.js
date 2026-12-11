/*
 * 買家商店（#/）與查詢我的訂單（#/my）
 */
(function () {
  'use strict';
  var App = window.App, C = window.DaigouCore;
  var esc = App.esc, money = App.money;

  var STATUS_LABEL = { open: '搶購中', ending: '即將截止', closed: '已收單・過了就沒了', soldout: '已搶完' };
  var FILTERS = [['all', '全部'], ['open', '搶購中'], ['ending', '即將截止'], ['ended', '已結束']];

  var st = {
    data: null, loading: false, filter: 'all', cat: '', q: '',
    tripId: App.params.get('trip') || '', deepPid: App.params.get('pid') || '',
    statuses: {}, lastLoad: 0, root: null, sheet: null
  };

  function cartKey() { return 'daigou-cart-' + (st.data && st.data.trip ? st.data.trip.id : 'none'); }
  function getCart() { return App.storeGet(cartKey(), []); }
  function setCart(c) { App.storeSet(cartKey(), c); renderBar(); }
  function buyerKey() {
    var k = App.storeGet('daigou-buyer-key', '');
    if (!k) {
      k = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      App.storeSet('daigou-buyer-key', k);
    }
    return k;
  }
  function productById(id) {
    var list = st.data ? st.data.products : [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function locked(s) { return s === 'closed' || s === 'soldout'; }

  /* ---------------- 載入 ---------------- */

  function load(silent) {
    if (st.loading) return Promise.resolve();
    st.loading = true;
    return App.api('getStore', { tripId: st.tripId }).then(function (d) {
      st.loading = false;
      st.data = d;
      st.lastLoad = Date.now();
      document.title = (d.trip ? d.trip.name + '｜' : '') + d.shopName;
      cleanCart();
      render();
      if (st.deepPid) {
        var p = productById(st.deepPid);
        st.deepPid = '';
        if (p) openProduct(p);
      }
    }, function (e) {
      st.loading = false;
      if (silent && st.data) return;
      App.errorBox(st.root, e.message, function () { st.root.innerHTML = loadingHtml(); load(); });
    });
  }

  // 商品被刪除就移出清單；數量超過剩餘就調低
  function cleanCart() {
    var cart = getCart().filter(function (it) {
      var p = productById(it.productId);
      if (!p) return false;
      if (p.remaining != null && p.remaining > 0 && it.qty > p.remaining) it.qty = p.remaining;
      return true;
    });
    App.storeSet(cartKey(), cart);
  }

  function loadingHtml() { return '<div class="loading-block" aria-busy="true"><div class="spinner"></div><p>載入商品中…</p></div>'; }

  /* ---------------- 畫面 ---------------- */

  function render() {
    var d = st.data;
    if (!d.trip) {
      st.root.innerHTML = '<header class="store-head"><h1 class="shop-name">' + esc(d.shopName) + '</h1></header>' +
        '<div class="empty-state"><div class="big-emoji">🧳</div><p>目前沒有進行中的連線</p><p class="muted">賣家開團後會在 LINE 群組通知，敬請期待！</p></div>';
      return;
    }
    var cats = [];
    d.products.forEach(function (p) { if (p.category && cats.indexOf(p.category) < 0) cats.push(p.category); });
    cats.sort(function (a, b) {
      var ia = C.CATEGORIES.indexOf(a), ib = C.CATEGORIES.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    st.root.innerHTML =
      '<header class="store-head">' +
        '<div class="brand"><span class="logo" aria-hidden="true">🇰🇷</span><div><h1 class="shop-name">' + esc(d.shopName) + '</h1>' +
        '<p class="trip-name">' + esc(d.trip.name) + '</p></div><a class="btn ghost small my-link" href="#/my">我的訂單</a></div>' +
        '<label class="search"><span class="sr-only">搜尋商品</span><input id="store-q" type="search" placeholder="搜尋商品，例如：氣墊、杏仁" value="' + esc(st.q) + '"></label>' +
        '<div class="chips" role="group" aria-label="狀態篩選">' + FILTERS.map(function (f) {
          return '<button type="button" class="chip' + (st.filter === f[0] ? ' on' : '') + '" data-filter="' + f[0] + '">' + f[1] + '</button>';
        }).join('') + '</div>' +
        (cats.length > 1 ? '<div class="chips scroll" role="group" aria-label="分類篩選"><button type="button" class="chip cat' + (!st.cat ? ' on' : '') + '" data-cat="">全部分類</button>' +
          cats.map(function (c) { return '<button type="button" class="chip cat' + (st.cat === c ? ' on' : '') + '" data-cat="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>' : '') +
      '</header>' +
      '<section class="grid products" id="plist" aria-live="off"></section>' +
      '<div class="cart-bar" id="cart-bar" hidden></div>';
    var q = App.$('#store-q', st.root);
    q.addEventListener('input', App.debounce(function () { st.q = q.value.trim(); renderList(); }, 200));
    App.$$('[data-filter]', st.root).forEach(function (b) {
      b.onclick = function () { st.filter = b.getAttribute('data-filter'); render(); };
    });
    App.$$('[data-cat]', st.root).forEach(function (b) {
      b.onclick = function () { st.cat = b.getAttribute('data-cat'); render(); };
    });
    renderList();
    renderBar();
  }

  function visible(p, s) {
    if (st.cat && p.category !== st.cat) return false;
    if (st.q && (p.name + ' ' + p.category + ' ' + p.variants.join(' ')).toLowerCase().indexOf(st.q.toLowerCase()) < 0) return false;
    if (st.filter === 'open') return s === 'open' || s === 'ending';
    if (st.filter === 'ending') return s === 'ending';
    if (st.filter === 'ended') return locked(s);
    return true;
  }

  function badgeHtml(p, s) {
    if (s === 'soldout') return '<span class="badge gone">已搶完</span>';
    if (s === 'closed') return '<span class="badge gone">已收單</span>';
    if (p.deadline === '' || p.deadline == null) return '<span class="badge calm">不限時</span>';
    return '<span class="badge cd' + (s === 'ending' ? ' urgent' : '') + '" data-dl="' + p.deadline + '">' + App.countdown(p.deadline - App.now()) + '</span>';
  }

  function stockHtml(p) {
    if (p.stockLimit === '' || p.stockLimit == null) return '';
    return '<span class="stock' + (p.remaining <= 3 ? ' low' : '') + '">限量 ' + p.stockLimit + '・剩 ' + p.remaining + '</span>';
  }

  function cardHtml(p, s) {
    var lock = locked(s);
    return '<article class="card product' + (lock ? ' locked' : '') + (s === 'ending' ? ' ending' : '') + '" data-id="' + esc(p.id) + '" data-status="' + s + '">' +
      '<button type="button" class="card-hit" aria-label="' + esc(p.name) + ' 查看與加入清單"></button>' +
      '<div class="photo">' + App.imgTag(p, 'pimg') + badgeHtml(p, s) + '</div>' +
      '<div class="card-body">' +
        '<div class="meta"><span class="cat-chip">' + esc(p.category || '其他') + '</span>' + stockHtml(p) + '</div>' +
        '<h3 class="pname">' + esc(p.name) + '</h3>' +
        (p.variants.length ? '<div class="vchips">' + p.variants.slice(0, 4).map(function (v) { return '<span class="vchip">' + esc(v) + '</span>'; }).join('') +
          (p.variants.length > 4 ? '<span class="vchip more">+' + (p.variants.length - 4) + '</span>' : '') + '</div>' : '') +
        '<div class="price-row"><span class="price">' + money(p.twd) + '</span>' +
        (lock ? '<span class="lock-label">' + (s === 'soldout' ? '已搶完' : '已收單・過了就沒了') + '</span>'
          : '<button type="button" class="btn primary add-btn">加入</button>') + '</div>' +
      '</div></article>';
  }

  function renderList() {
    var list = App.$('#plist', st.root);
    if (!list) return;
    var shown = [];
    st.statuses = {};
    st.data.products.forEach(function (p) {
      var s = App.liveStatus(p);
      st.statuses[p.id] = s;
      if (visible(p, s)) shown.push([p, s]);
    });
    // 搶購中排前面，已結束放最後
    var rank = { ending: 0, open: 1, closed: 2, soldout: 3 };
    shown.sort(function (a, b) { return rank[a[1]] - rank[b[1]]; });
    list.innerHTML = shown.length ? shown.map(function (x) { return cardHtml(x[0], x[1]); }).join('')
      : '<div class="empty-state"><p>沒有符合的商品</p></div>';
    App.$$('.card.product', list).forEach(function (card) {
      var p = productById(card.getAttribute('data-id'));
      card.querySelector('.card-hit').onclick = function () { openProduct(p); };
      var add = card.querySelector('.add-btn');
      if (add) add.onclick = function () { openProduct(p); };
    });
    App.watchImages(list);
  }

  function cartTotals() {
    var n = 0, sum = 0, blocked = false;
    getCart().forEach(function (it) {
      var p = productById(it.productId);
      if (!p) return;
      n += it.qty;
      sum += it.qty * p.twd;
      if (locked(App.liveStatus(p))) blocked = true;
    });
    return { n: n, sum: sum, blocked: blocked };
  }

  function renderBar() {
    var bar = App.$('#cart-bar', st.root);
    if (!bar) return;
    var t = cartTotals();
    bar.hidden = t.n === 0;
    document.body.classList.toggle('has-cart', t.n > 0);
    bar.innerHTML = '<button type="button" class="cart-btn' + (t.blocked ? ' warn' : '') + '"><span class="cart-sum">清單 <b id="cart-count">' + t.n + '</b> 件・<b id="cart-total">' +
      money(t.sum) + '</b></span><span class="go">｜ 去結帳</span></button>';
    bar.querySelector('button').onclick = openCheckout;
  }

  /* ---------------- 商品面板 ---------------- */

  function openProduct(p) {
    var s = App.liveStatus(p);
    var max = Math.min(20, p.remaining == null ? 20 : p.remaining);
    var state = { variant: p.variants.length === 1 ? p.variants[0] : '', qty: 1 };
    var sh = App.sheet(
      '<div class="pd">' +
        '<div class="pd-photo">' + App.imgTag(p, 'pimg') + '</div>' +
        '<div class="pd-info"><div class="meta"><span class="cat-chip">' + esc(p.category || '其他') + '</span>' + stockHtml(p) + '</div>' +
        '<h2 class="pd-name">' + esc(p.name) + '</h2>' +
        '<div class="pd-price-row"><span class="price big">' + money(p.twd) + '</span><span class="pd-badge">' + badgeHtml(p, s) + '</span></div>' +
        (p.deadline !== '' && p.deadline != null ? '<p class="muted small">收單時間：' + esc(C.fmtTaipei(p.deadline)) + '（台灣時間）</p>' : '') +
        (p.note ? '<p class="pd-note">' + esc(p.note) + '</p>' : '') +
        (p.variants.length ? '<fieldset class="field"><legend>選擇規格 <span class="req">必選</span></legend><div class="chips wrap" id="pd-vars">' +
          p.variants.map(function (v) {
            return '<button type="button" class="chip big' + (state.variant === v ? ' on' : '') + '" data-v="' + esc(v) + '" aria-pressed="' + (state.variant === v) + '">' + esc(v) + '</button>';
          }).join('') + '</div></fieldset>' : '') +
        '<div class="field"><span class="label" id="qty-l">數量</span>' + stepperHtml(1, 'pd-qty') + '</div>' +
        '<p class="form-error" id="pd-err" role="alert"></p>' +
        '<button type="button" class="btn primary block xl" id="pd-add"' + (locked(s) ? ' disabled' : '') + '>' +
          (locked(s) ? (s === 'soldout' ? '已搶完' : '已收單・過了就沒了') : '加入清單') + '</button></div>' +
      '</div>', { label: p.name, onClose: function () { st.sheet = null; } });
    st.sheet = { el: sh.el, product: p, close: sh.close };
    App.watchImages(sh.el);
    App.$$('[data-v]', sh.el).forEach(function (b) {
      b.onclick = function () {
        state.variant = b.getAttribute('data-v');
        App.$$('[data-v]', sh.el).forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
        App.$('#pd-err', sh.el).textContent = '';
      };
    });
    bindStepper(App.$('#pd-qty', sh.el), 1, max, function (q) { state.qty = q; });
    App.$('#pd-add', sh.el).onclick = function () {
      if (locked(App.liveStatus(p))) return;
      if (p.variants.length && !state.variant) { App.$('#pd-err', sh.el).textContent = '請先選擇規格'; return; }
      var cart = getCart();
      var exist = cart.filter(function (it) { return it.productId === p.id && it.variant === state.variant; })[0];
      var inCart = cart.reduce(function (n, it) { return n + (it.productId === p.id ? it.qty : 0); }, 0);
      if (p.remaining != null && inCart + state.qty > p.remaining) {
        App.$('#pd-err', sh.el).textContent = '只剩 ' + p.remaining + ' 件（清單裡已有 ' + inCart + ' 件）';
        return;
      }
      if (exist) exist.qty = Math.min(20, exist.qty + state.qty);
      else cart.push({ productId: p.id, variant: state.variant, qty: state.qty });
      setCart(cart);
      sh.close();
      App.toast('已加入清單：' + p.name + (state.variant ? '（' + state.variant + '）' : '') + ' × ' + state.qty);
    };
  }

  function stepperHtml(v, id) {
    return '<div class="stepper" id="' + id + '"><button type="button" class="step minus" aria-label="減少">−</button>' +
      '<input type="number" inputmode="numeric" min="1" value="' + v + '" aria-label="數量"><button type="button" class="step plus" aria-label="增加">＋</button></div>';
  }

  function bindStepper(el, min, max, onChange) {
    var input = el.querySelector('input');
    input.max = max;
    function set(v) {
      v = Math.max(min, Math.min(max, parseInt(v, 10) || min));
      input.value = v;
      el.querySelector('.minus').disabled = v <= min;
      el.querySelector('.plus').disabled = v >= max;
      onChange(v);
    }
    el.querySelector('.minus').onclick = function () { set(Number(input.value) - 1); };
    el.querySelector('.plus').onclick = function () { set(Number(input.value) + 1); };
    input.onchange = function () { set(input.value); };
    set(input.value);
  }
  App.stepperHtml = stepperHtml;
  App.bindStepper = bindStepper;

  /* ---------------- 結帳 ---------------- */

  function openCheckout() {
    var sh = App.sheet('<div id="co"></div>', { label: '結帳', onClose: function () { st.sheet = null; } });
    st.sheet = { el: sh.el, checkout: true, close: sh.close, redraw: draw };
    function draw() {
      var cart = getCart();
      var t = cartTotals();
      var co = App.$('#co', sh.el);
      if (!cart.length) { sh.close(); return; }
      var name = App.$('#co-name', sh.el), contact = App.$('#co-contact', sh.el);
      var nameVal = name ? name.value : App.storeGet('daigou-buyer', '');
      var contactVal = contact ? contact.value : App.storeGet('daigou-buyer-contact', '');
      co.innerHTML = '<h2 class="sheet-title">我的清單</h2><ul class="co-lines">' + cart.map(function (it, i) {
        var p = productById(it.productId);
        var s = App.liveStatus(p);
        var max = Math.min(20, p.remaining == null ? 20 : Math.max(1, p.remaining));
        return '<li class="co-line' + (locked(s) ? ' locked' : '') + '" data-i="' + i + '">' + App.imgTag(p, 'thumb') +
          '<div class="co-info"><div class="co-name">' + esc(p.name) + (it.variant ? '<span class="muted">（' + esc(it.variant) + '）</span>' : '') + '</div>' +
          (locked(s) ? '<div class="co-warn">' + (s === 'soldout' ? '已搶完' : '已收單・過了就沒了') + '，請移除</div>'
            : '<div class="muted small">' + money(p.twd) + ' × ' + it.qty + ' = <b>' + money(p.twd * it.qty) + '</b></div>') +
          '</div><div class="co-ctrl">' + (locked(s) ? '' : stepperHtml(it.qty, 'co-q' + i).replace('class="stepper"', 'class="stepper sm" data-max="' + max + '"')) +
          '<button type="button" class="btn link danger co-rm">移除</button></div></li>';
      }).join('') + '</ul>' +
        '<div class="co-total">合計 <b>' + money(t.sum) + '</b><span class="muted small">（' + t.n + ' 件，不含運費）</span></div>' +
        '<form id="co-form" class="form" novalidate>' +
          '<div class="field"><label for="co-name">買家暱稱／LINE 名稱 <span class="req">必填</span></label>' +
          '<input id="co-name" name="nickname" maxlength="30" autocomplete="nickname" required placeholder="例如：小美" value="' + esc(nameVal) + '"></div>' +
          '<div class="field"><label for="co-contact">聯絡備註 <span class="muted">（選填）</span></label>' +
          '<input id="co-contact" name="contact" maxlength="200" placeholder="例如：7-11 取貨、手機末三碼" value="' + esc(contactVal) + '"></div>' +
          '<p class="form-error" id="co-err" role="alert"></p>' +
          '<button type="submit" class="btn primary block xl" id="co-submit"' + (t.blocked ? ' disabled' : '') + '>' + (t.blocked ? '請先移除已結束的商品' : '送出訂單') + '</button>' +
          '<p class="muted small center">送出後賣家會依下單順序幫你搶貨，缺貨會退款 🙏</p>' +
        '</form>';
      App.watchImages(co);
      App.$$('.co-line', co).forEach(function (li) {
        var i = Number(li.getAttribute('data-i'));
        li.querySelector('.co-rm').onclick = function () {
          var c = getCart(); c.splice(i, 1); setCart(c); draw();
        };
        var stp = li.querySelector('.stepper');
        if (stp) {
          bindStepper(stp, 1, Number(stp.getAttribute('data-max')), function (q) {
            var c = getCart();
            if (c[i] && c[i].qty !== q) { c[i].qty = q; setCart(c); draw(); }
          });
        }
      });
      App.$('#co-form', co).onsubmit = function (e) { e.preventDefault(); submit(); };
    }
    function submit() {
      var err = App.$('#co-err', sh.el);
      var name = App.$('#co-name', sh.el).value.trim();
      var contact = App.$('#co-contact', sh.el).value.trim();
      if (!name) { err.textContent = '請填寫暱稱，賣家才知道是誰下的單'; App.$('#co-name', sh.el).focus(); return; }
      if (cartTotals().blocked) { err.textContent = '清單內有已結束的商品，請先移除'; return; }
      App.storeSet('daigou-buyer', name);
      App.storeSet('daigou-buyer-contact', contact);
      err.textContent = '';
      var cart = getCart();
      var btn = App.$('#co-submit', sh.el);
      App.busy(btn, App.api('placeOrder', { tripId: st.data.trip.id, buyer: name, contact: contact, buyerKey: buyerKey(), items: cart }), '送出中…')
        .then(function (res) {
          setCart([]);
          sh.close();
          showSuccess(res);
          load(true);
        }, function (e) {
          err.textContent = e.message;
          App.toast(e.message, 'error');
          if (e.code !== 'NET') load(true).then(function () { if (st.sheet && st.sheet.redraw) { draw(); App.$('#co-err', sh.el).textContent = e.message; } });
        });
    }
    draw();
  }

  function orderText(res) {
    var out = ['【' + st.data.shopName + '・訂單】' + res.tripName, '訂單編號：' + res.orderId, '暱稱：' + res.buyer];
    res.lines.forEach(function (l, i) {
      out.push((i + 1) + '. ' + l.productName + (l.variant ? ' ' + l.variant : '') + ' × ' + l.qty + '  NT$' + C.fmtMoney(l.qty * l.unitTwd));
    });
    out.push('合計 NT$' + C.fmtMoney(res.total) + '（不含運費）');
    return out.join('\n');
  }

  function showSuccess(res) {
    var sh = App.sheet('<div class="success"><div class="big-emoji">🎉</div><h2>訂單已送出！</h2>' +
      '<p class="muted">訂單編號 ' + esc(res.orderId) + '・' + esc(res.buyer) + '</p>' +
      '<ul class="sum-lines">' + res.lines.map(function (l) {
        return '<li><span>' + esc(l.productName) + (l.variant ? '（' + esc(l.variant) + '）' : '') + ' × ' + l.qty + '</span><b>' + money(l.qty * l.unitTwd) + '</b></li>';
      }).join('') + '</ul><div class="co-total">合計 <b>' + money(res.total) + '</b></div>' +
      '<button type="button" class="btn primary block xl" id="ok-copy">複製訂單給賣家</button>' +
      '<button type="button" class="btn ghost block" id="ok-my">查看我的訂單</button>' +
      '<button type="button" class="btn link block" id="ok-more">繼續逛逛</button></div>', { label: '訂單已送出', cls: 'success-sheet' });
    App.$('#ok-copy', sh.el).onclick = function () { App.copy(orderText(res)); };
    App.$('#ok-my', sh.el).onclick = function () { sh.close(); App.go('#/my'); };
    App.$('#ok-more', sh.el).onclick = sh.close;
  }

  /* ---------------- 每秒更新 ---------------- */

  function tick() {
    if (!st.data || !st.data.trip) return;
    var changed = false;
    st.data.products.forEach(function (p) { if (st.statuses[p.id] && App.liveStatus(p) !== st.statuses[p.id]) changed = true; });
    if (changed) {
      renderList();
      renderBar();
      if (st.sheet && st.sheet.checkout) st.sheet.redraw();
      else if (st.sheet && st.sheet.product) {
        var p = st.sheet.product, s = App.liveStatus(p), btn = App.$('#pd-add', st.sheet.el);
        if (locked(s) && btn) { btn.disabled = true; btn.textContent = s === 'soldout' ? '已搶完' : '已收單・過了就沒了'; }
      }
    }
    App.$$('.badge.cd[data-dl]').forEach(function (el) {
      var left = Number(el.getAttribute('data-dl')) - App.now();
      el.textContent = App.countdown(left);
      el.classList.toggle('urgent', left <= C.ENDING_MS);
    });
    if (Date.now() - st.lastLoad > 60000 && !st.sheet) load(true);
  }

  App.views.store = {
    show: function (main, parts, entering) {
      if (!entering && st.root === main && st.data) return;
      st.root = main;
      main.className = 'main store';
      if (st.data) { render(); load(true); } else { main.innerHTML = loadingHtml(); load(); }
    },
    leave: function () { document.body.classList.remove('has-cart'); },
    tick: tick,
    focus: function () { load(true); }
  };

  /* ---------------- 查詢我的訂單 ---------------- */

  var LINE_CLS = { '待配貨': 'wait', '已點貨': 'done', '缺貨退款': 'refund', '已取消': 'cancel' };

  function myView(main) {
    main.className = 'main my';
    var name = App.storeGet('daigou-buyer', '');
    main.innerHTML = '<header class="page-head"><a href="#/" class="btn ghost small">← 回商店</a><h1>查詢我的訂單</h1></header>' +
      '<form id="my-form" class="form card pad"><div class="field"><label for="my-name">買家暱稱／LINE 名稱</label>' +
      '<div class="row gap"><input id="my-name" maxlength="30" required value="' + esc(name) + '" placeholder="下單時填的暱稱">' +
      '<button type="submit" class="btn primary">查詢</button></div></div></form><div id="my-result"></div>';
    var form = App.$('#my-form', main);
    form.onsubmit = function (e) { e.preventDefault(); query(); };
    function query() {
      var n = App.$('#my-name', main).value.trim();
      var box = App.$('#my-result', main);
      if (!n) { box.innerHTML = '<p class="form-error">請輸入暱稱</p>'; return; }
      box.innerHTML = '<div class="loading-block"><div class="spinner"></div></div>';
      App.api('myOrders', { tripId: st.tripId || (st.data && st.data.trip ? st.data.trip.id : ''), buyer: n, buyerKey: App.storeGet('daigou-buyer-key', '') })
        .then(function (d) { renderMy(box, d, query); }, function (e) { App.errorBox(box, e.message, query); });
    }
    if (name) query();
  }

  function renderMy(box, d, again) {
    if (!d.lines.length) {
      box.innerHTML = '<div class="empty-state"><p>找不到「' + esc(d.buyer) + '」的訂單</p><p class="muted">請確認暱稱與下單時相同（不分大小寫）</p></div>';
      return;
    }
    box.innerHTML = '<section class="card pad my-orders"><h2>' + esc(d.buyer) + ' 的訂單 <span class="muted small">' + esc(d.tripName) + '</span></h2>' +
      '<div class="pills"><span class="pill ' + (d.paid === '已匯款' ? 'ok' : 'warn') + '">' + esc(d.paid) + '</span>' +
      '<span class="pill ' + (d.shipped === '已寄出' ? 'ok' : 'idle') + '">' + esc(d.shipped) + '</span></div>' +
      '<ul class="my-lines">' + d.lines.map(function (l) {
        var dead = l.status === '缺貨退款' || l.status === '已取消';
        return '<li class="my-line' + (dead ? ' dead' : '') + '"><div class="ml-main"><div class="ml-name">' + esc(l.productName) +
          (l.variant ? '<span class="muted">（' + esc(l.variant) + '）</span>' : '') + '</div>' +
          '<div class="muted small">' + money(l.unitTwd) + ' × ' + l.qty + '・' + esc(C.fmtTaipei(l.createdAt)) + '</div></div>' +
          '<div class="ml-side"><span class="pill ' + LINE_CLS[l.status] + '">' + esc(l.status) + '</span><b>' + (dead ? '—' : money(l.qty * l.unitTwd)) + '</b>' +
          (l.canCancel ? '<button type="button" class="btn link danger" data-cancel="' + esc(l.lineId) + '">取消</button>' : '') + '</div></li>';
      }).join('') + '</ul>' +
      '<dl class="totals"><div><dt>商品合計</dt><dd id="my-total">' + money(d.total) + '</dd></div>' +
      '<div><dt>運費</dt><dd>' + money(d.shipFee) + '</dd></div>' +
      '<div class="grand"><dt>應付合計</dt><dd id="my-grand">' + money(d.grand) + '</dd></div></dl>' +
      '<p class="muted small">缺貨退款與已取消不計入金額。收單前可以自己取消「待配貨」的商品。</p></section>';
    App.$$('[data-cancel]', box).forEach(function (b) {
      b.onclick = function () {
        App.confirm('確定要取消這個商品嗎？取消後名額會釋出給其他人。', { ok: '取消商品', danger: true }).then(function (yes) {
          if (!yes) return;
          App.busy(b, App.api('cancelLine', { lineId: b.getAttribute('data-cancel'), buyerKey: App.storeGet('daigou-buyer-key', '') }))
            .then(function () { App.toast('已取消'); again(); }, function (e) { App.toast(e.message, 'error'); });
        });
      };
    });
  }

  App.views.my = { show: function (main) { myView(main); } };
})();
