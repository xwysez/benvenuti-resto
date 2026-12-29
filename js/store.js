/* All saved data goes through this file.
   Orders, the menu and added photos live in Firestore, so every signed-in tablet sees the same thing.
   The cart stays on each tablet (localStorage). */
(function () {
  'use strict';

  var listeners = [];
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function load(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function persist(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function emit(what) { listeners.forEach(function (fn) { fn(what); }); }
  function uid() {
    var a = new Uint32Array(3); crypto.getRandomValues(a);
    return a[0].toString(36) + a[1].toString(36) + a[2].toString(36);
  }
  function dayKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function explain(e) {
    var code = (e && e.code || '').replace(/^.*\//, '');
    return {
      'bill-changed': 'One of these orders just changed. Please try again.',
      'permission-denied': 'This account is not allowed to do that. Check the Firestore rules.',
      'unavailable': 'No connection. Please check the internet and try again.',
      'network-request-failed': 'No connection. Please check the internet and try again.',
      'resource-exhausted': 'The free daily Firebase limit has been reached.',
      'invalid-credential': 'Wrong email or password.', 'wrong-password': 'Wrong email or password.',
      'user-not-found': 'Wrong email or password.', 'invalid-email': 'Please enter a valid email.',
      'missing-password': 'Please enter the password.', 'user-disabled': 'This account has been turned off.',
      'too-many-requests': 'Too many tries. Please wait a few minutes.'
    }[code] || 'Something went wrong. Please try again.' + (code ? ' (' + code + ')' : '');
  }

  /* ---------- state, kept up to date by Firestore ---------- */
  // December 2026 dishes. A menu saved online before then gets them once; the owner's own changes are kept.
  function addDishes(m) {
    var file = window.BENVENUTI_MENU.items, at = function (id) { return m.items.findIndex(function (i) { return i.id === id; }); };
    file.forEach(function (d, n) {
      var old = m.items[at(d.id)];
      if (['catalana-di-gamberi', 'pasta-con-le-sardine', 'pasta-con-tuyo', 'zuppa-di-pesce', 'ossobuco-con-risotto', 'uova-con-asparagi'].indexOf(d.id) >= 0 && !old && m.categories.some(function (c) { return c.id === d.cat; })) {
        var before = n - 1;
        while (before >= 0 && at(file[before].id) < 0) before--;
        m.items.splice(before < 0 ? 0 : at(file[before].id) + 1, 0, clone(d));
      } else if (old && d.id === 'panate-di-merluzzo' && old.price === 380) old.price = d.price;
      else if (old && d.id === 'gnocchi-con-ragu' && old.name === 'Gnocchi con Ragù' && !(old.options || []).length) {
        old.name = d.name; old.desc = d.desc; old.ingredients = clone(d.ingredients); old.options = clone(d.options);
      }
    });
  }
  // Cleans up menus saved by the test version.
  function upgrade(m) {
    m.promos = (m.promos || []).filter(function (p) { return !(p.id === 'welcome' && /test version|Order from your table/.test(p.text)); });
    if (!m.settings.pin || m.settings.pin === '1234') m.settings.pin = '2222'; // the old starting PIN
    if (!(m.version >= 6)) { addDishes(m); m.version = 6; }
    if (m.version < 7) { m.settings.vat = false; m.version = 7; } // the restaurant pays Percentage Tax, not VAT
    if (m.version < 8) { m.items.forEach(function (i) { i.available = true; }); m.version = 8; } // everything was back on the menu, December 30, 2026
    return m;
  }
  var published = upgrade(window.BENVENUTI_MENU), menu = clone(published), cloudMenu = false;
  var orders = [], photos = {}, stops = [], got = {};
  var fb = window.firebase, auth = null, db = null;

  // Turns a stored order into what the pages expect. An order is served once every dish is ticked.
  function normalize(raw) {
    var o = Object.assign({}, raw), ticks = o.served || {};
    o.history = (o.history || []).slice();
    o.lines = (o.lines || []).map(function (l, n) { return Object.assign({}, l, { served: !!ticks[n] }); });
    if (o.status !== 'cancelled') {
      if (o.lines.length && o.lines.every(function (l) { return l.served; })) {
        o.status = 'served'; o.history.push({ status: 'served', at: o.servedAt || o.created });
      } else if (o.status === 'served') o.status = 'ready';
    }
    return o;
  }

  /* ---------- sign-in screen ---------- */
  var gate = document.createElement('dialog'); gate.className = 'gate';
  gate.addEventListener('cancel', function (e) { e.preventDefault(); });
  function showGate(html) {
    gate.innerHTML = '<div class="gatebox"><h1>' + esc(published.settings.name) + '</h1>' + html + '</div>';
    if (!gate.isConnected) document.body.appendChild(gate);
    if (!gate.open) gate.showModal();
  }
  // Staff only type the password. Firebase still needs the account email, so it comes from
  // firebase-config.js or from the last sign-in on this device. With neither, it is asked once.
  function showSignIn(other) {
    var email = other === true ? '' : window.BENVENUTI_STAFF_EMAIL || load('bv.email') || '';
    showGate('<p>Staff sign-in for this tablet</p><form id="signin" novalidate>' +
      (email ? '<input name="email" type="email" autocomplete="username" value="' + esc(email) + '" hidden>' : '<label>Email<input name="email" type="email" autocomplete="username"></label>') +
      '<label>Password<input name="password" type="password" autocomplete="current-password"></label><p class="err" role="alert"></p><button class="btn solid wide">Sign in</button></form>' + (email ? '<button class="link" data-gate="other">Use a different account</button>' : ''));
    var f = gate.querySelector('form');
    f.addEventListener('submit', function (e) {
      e.preventDefault(); e.stopPropagation();
      var b = f.querySelector('button'), err = f.querySelector('.err');
      b.disabled = true; b.textContent = 'Signing in…'; err.textContent = '';
      auth.signInWithEmailAndPassword(f.elements.email.value.trim(), f.elements.password.value).catch(function (x) {
        b.disabled = false; b.textContent = 'Sign in'; err.textContent = email ? explain(x).replace('email or password', 'password') : explain(x);
      });
    });
  }
  function showProblem(text, out) {
    showGate('<p class="err">' + esc(text) + '</p><button class="btn solid wide" data-gate="retry">Try again</button>' + (out ? '<button class="btn wide" data-gate="out">Sign out</button>' : ''));
  }
  gate.addEventListener('click', function (e) {
    var b = e.target.closest('[data-gate]'); if (!b) return;
    if (b.dataset.gate === 'retry') location.reload(); else if (b.dataset.gate === 'other') showSignIn(true); else signOut();
  });
  function signOut() { stopAll(); return auth.signOut(); }
  function stopAll() { stops.forEach(function (fn) { fn(); }); stops = []; got = {}; }
  function ready(part) {
    got[part] = true;
    if (got.orders && got.menu && gate.open) { gate.close(); gate.innerHTML = ''; }
  }
  function broken(e) { stopAll(); showProblem(explain(e), true); }

  function listen() {
    stopAll();
    showGate('<p>Connecting…</p>');
    stops.push(db.collection('orders').where('closed', '==', false).onSnapshot(function (s) {
      orders = s.docs.map(function (d) { return normalize(d.data()); }).sort(function (a, b) { return a.created - b.created; });
      ready('orders'); emit('orders');
    }, broken));
    stops.push(db.doc('config/menu').onSnapshot(function (s) {
      cloudMenu = s.exists;
      menu = s.exists ? upgrade(JSON.parse(s.data().json)) : clone(published);
      ready('menu'); emit('menu');
    }, broken));
    stops.push(db.collection('photos').onSnapshot(function (s) {
      photos = {}; s.docs.forEach(function (d) { photos[d.id] = d.data().data; });
      emit('menu');
    }, function () {}));
  }
  function start() {
    // A small bar warns staff when the tablet is offline.
    var bar = document.createElement('div'); bar.className = 'offline'; bar.setAttribute('role', 'status');
    bar.textContent = 'No internet. New orders cannot be sent until the connection is back.';
    document.body.appendChild(bar);
    function net() { bar.hidden = navigator.onLine; }
    window.addEventListener('online', net); window.addEventListener('offline', net); net();

    if (!fb) return showProblem('Could not connect. Please check the internet.');
    fb.initializeApp(window.BENVENUTI_FIREBASE);
    auth = fb.auth(); db = fb.firestore();
    showGate('<p>Connecting…</p>');
    auth.onAuthStateChanged(function (user) { if (user) { if (user.email) persist('bv.email', user.email); listen(); } else { stopAll(); orders = []; showSignIn(); } });
  }

  /* ---------- menu ---------- */
  // Applies a change to the newest saved menu, so two devices never overwrite each other.
  function changeMenu(fn) {
    var ref = db.doc('config/menu');
    return db.runTransaction(function (tx) {
      return tx.get(ref).then(function (s) {
        var m = s.exists ? upgrade(JSON.parse(s.data().json)) : clone(published);
        fn(m);
        tx.set(ref, { json: JSON.stringify(m), updated: Date.now() });
        return m;
      });
    }).then(function (m) { menu = m; cloudMenu = true; emit('menu'); });
  }
  function savePhoto(id, data) { return db.collection('photos').doc(id).set({ data: data }); }
  function useMenuFile() { return db.doc('config/menu').delete(); }
  function exportMenu() {
    return '/* Benvenuti menu, saved from the dashboard. */\nwindow.BENVENUTI_MENU = ' + JSON.stringify(menu, null, 1) + ';\n';
  }

  /* ---------- orders ---------- */
  // id is chosen by the caller, so trying the same order again never creates it twice.
  function addOrder(order, id) {
    var ref = db.collection('orders').doc(id), counter = db.doc('meta/counter');
    return db.runTransaction(function (tx) {
      return tx.get(ref).then(function (before) {
        if (before.exists) return before.data();
        return tx.get(counter).then(function (c) {
          var now = Date.now(), today = dayKey(now), d = c.exists ? c.data() : {};
          var n = (d.day === today ? d.n : 0) + 1;
          var o = Object.assign(clone(order), { id: id, number: n, created: now, status: 'received', closed: false, served: {}, history: [{ status: 'received', at: now }] });
          tx.set(counter, { day: today, n: n });
          tx.set(ref, o);
          return o;
        });
      });
    }).then(normalize);
  }
  function updateOrder(id, patch) {
    var o = orders.find(function (x) { return x.id === id; }), now = Date.now();
    if (!o) return Promise.reject({});
    var p = Object.assign({}, patch);
    if (p.status && p.status !== o.status) p.history = fb.firestore.FieldValue.arrayUnion({ status: p.status, at: now });
    if (p.status === 'served') { p.servedAt = now; p.served = {}; o.lines.forEach(function (l, n) { p.served[n] = true; }); }
    return db.collection('orders').doc(id).update(p);
  }
  /* One bill can hold several orders from the same table. Later orders carry the id of the first one in 'bill';
     every order keeps its own dishes, kitchen status and place in the reports. */
  function billKey(o) { return o.bill || o.id; }
  function bill(o) {
    var key = billKey(o), all = orders.filter(function (x) { return billKey(x) === key; });
    var live = all.filter(function (x) { return x.status !== 'cancelled'; }), list = live.length ? live : all, first = list[0] || o;
    var pick = function (k) { return (list.find(function (x) { return x[k]; }) || {})[k] || ''; };
    var sum = function (fn) { return cents(list.reduce(function (n, x) { return n + fn(x); }, 0)); };
    return {
      id: first.id, all: all, orders: list, type: list.some(function (x) { return x.type !== 'takeout'; }) ? 'dine-in' : 'takeout', table: pick('table'), name: pick('name'),
      lines: list.reduce(function (a, x) { return a.concat(x.lines.map(function (l) { return Object.assign({ order: x.number }, l); })); }, []),
      total: sum(function (x) { return x.total; }), due: sum(due), cancelled: !live.length,
      payStatus: list.some(function (x) { return x.payStatus === 'unpaid'; }) ? 'unpaid' : first.payStatus, pay: first.pay,
      discount: first.payStatus === 'paid' && first.discount || null
    };
  }
  function where(o) { var t = o.table ? 'Table ' + esc(o.table) : ''; return o.type === 'takeout' ? 'Takeout' + (t && ', ' + t) : t; }
  function numbers(b) { return b.all.map(function (x) { return pad(x.number); }).join(', ').replace(/, (\d+)$/, ' and $1'); }
  function billLabel(b) { return where(b) + (b.all.length > 1 ? ', orders ' : ', order ') + numbers(b); }
  function canMove(o) { var b = bill(o); return !b.cancelled && b.payStatus === 'unpaid'; }
  // Only orders from the same table go together. Takeouts without a table are matched by name.
  function canJoin(a, b) {
    a = orders.find(function (o) { return o.id === a; }); b = orders.find(function (o) { return o.id === b; });
    if (!a || !b) return { deny: 'That order is no longer here.' };
    if (billKey(a) === billKey(b)) return { deny: 'These are already on one bill.' };
    a = bill(a); b = bill(b);
    if (a.cancelled || b.cancelled) return { deny: 'A cancelled order cannot be added.' };
    if (b.payStatus !== 'unpaid' || a.payStatus !== 'unpaid') return { deny: 'One of these is already paid.' };
    if (a.table && b.table) return a.table === b.table ? {} : { deny: 'Table ' + a.table + ' and Table ' + b.table + ' do not match.' };
    if (!a.table && !b.table) return a.name && a.name.trim().toLowerCase() === b.name.trim().toLowerCase() ? {} : { deny: 'These takeouts have different names.' };
    return { ask: 'Is the takeout' + ((a.table ? b : a).name ? ' for ' + esc((a.table ? b : a).name) : '') + ' from Table ' + esc(a.table || b.table) + '?' };
  }
  // Whichever way they are dropped, the earlier order keeps the bill.
  function joinBills(a, b) {
    var c = canJoin(a, b); if (c.deny) return Promise.reject({ code: 'bill-changed' });
    var two = [a, b].map(function (id) { return bill(orders.find(function (o) { return o.id === id; })); }).sort(function (x, y) { return x.orders[0].created - y.orders[0].created; });
    var key = billKey(two[0].orders[0]), was = two[0].all.concat(two[1].all), ref = function (o) { return db.collection('orders').doc(o.id); };
    return db.runTransaction(function (tx) {
      return Promise.all(was.map(function (o) { return tx.get(ref(o)); })).then(function (docs) {
        docs.forEach(function (d, n) {
          var o = d.exists && d.data();
          if (!o || o.closed || billKey(o) !== billKey(was[n]) || (o.status !== 'cancelled' && o.payStatus !== 'unpaid')) throw { code: 'bill-changed' };
        });
        two[1].all.forEach(function (o) { tx.update(ref(o), { bill: key }); });
      });
    });
  }
  function splitBill(id) {
    var o = orders.find(function (x) { return x.id === id; }), b = o && bill(o);
    if (!b || b.payStatus !== 'unpaid') return Promise.reject({ code: 'bill-changed' });
    var rest = b.all.filter(function (x) { return x.id !== id; }), job = db.batch(), ref = function (x) { return db.collection('orders').doc(x.id); };
    job.update(ref(o), { bill: '' });
    if (!o.bill) rest.forEach(function (x, n) { job.update(ref(x), { bill: n ? rest[0].id : '' }); }); // the first order left, so the next one takes over
    return job.commit();
  }
  // Marks every order on the bill paid. A discount is shared out by price, so each order still adds up in the reports.
  function payBill(b, how, disc) {
    var job = db.batch(), left = disc ? disc.total : 0, many = b.orders.length > 1;
    if (disc && many) disc.orders = b.orders.map(function (o) { return o.number; });
    b.orders.slice().reverse().forEach(function (o, n) {
      var first = n === b.orders.length - 1, p = { payStatus: 'paid', pay: how }, part = first ? cents(left) : cents(o.total * (disc ? disc.total / b.total : 1));
      left -= part;
      if (disc && first) p.discount = disc; else if (o.discount) p.discount = null;
      if (disc && many) p.paidTotal = part; else if (o.paidTotal != null) p.paidTotal = null;
      job.update(db.collection('orders').doc(o.id), p);
    });
    return job.commit();
  }
  // Tick one dish on the serving checklist. Only that dish is written, so two tablets can tick at once.
  function setServed(id, n, on) {
    var p = {}; p['served.' + n] = on;
    if (on) p.servedAt = Date.now();
    return db.collection('orders').doc(id).update(p);
  }
  function inBatches(refs, fn) {
    var jobs = [];
    for (var i = 0; i < refs.length; i += 400) (function (part) {
      var b = db.batch(); part.forEach(function (r) { fn(b, r); }); jobs.push(b.commit());
    })(refs.slice(i, i + 400));
    return Promise.all(jobs);
  }
  // End of day: clears the order lists and restarts numbering. Closed orders stay in the sales reports.
  function closeDay() {
    var refs = orders.map(function (o) { return db.collection('orders').doc(o.id); });
    return inBatches(refs, function (b, r) { b.update(r, { closed: true }); })
      .then(function () { return db.doc('meta/counter').set({ day: dayKey(Date.now()), n: 0 }); });
  }
  function history(from) {
    return db.collection('orders').where('created', '>=', from).get().then(function (s) { return s.docs.map(function (d) { return normalize(d.data()); }); });
  }
  function deleteOrders() {
    return db.collection('orders').get().then(function (s) {
      return inBatches(s.docs.map(function (d) { return d.ref; }), function (b, r) { b.delete(r); });
    }).then(function () { return db.doc('meta/counter').set({ day: dayKey(Date.now()), n: 0 }); });
  }

  /* ---------- pricing ---------- */
  function onPromo(item) { return !!item.special && item.promoPrice > 0 && item.promoPrice < item.price; }
  function basePrice(item) { return onPromo(item) ? item.promoPrice : item.price; }
  function chosen(item, sel) {
    var out = [];
    (item.options || []).forEach(function (g) {
      var ids = (sel && sel[g.id]) || [];
      g.choices.forEach(function (c) { if (ids.indexOf(c.id) >= 0) out.push(c); });
    });
    return out;
  }
  // Dishes sold by weight: price is for perGrams grams, and the guest says how many grams they want.
  var MIN_GRAMS = 100, MAX_GRAMS = 5000;
  function perGrams(item) { return item.perGrams > 0 ? item.perGrams : 100; }
  function gramsOk(item, grams) { return !item.byWeight || (grams >= MIN_GRAMS && grams <= MAX_GRAMS && grams % 1 === 0); }
  function unitPrice(item, sel, grams, regular) {
    var base = regular ? item.price : basePrice(item);
    if (item.byWeight) base = Math.round(base * (grams || 0) / perGrams(item) * 100) / 100;
    return chosen(item, sel).reduce(function (n, c) { return n + (Number(c.price) || 0); }, base);
  }
  function missing(item, sel) {
    return (item.options || []).filter(function (g) {
      if (g.type !== 'single') return false;
      var ids = (sel && sel[g.id]) || [];
      return !g.choices.some(function (c) { return ids.indexOf(c.id) >= 0; });
    });
  }
  function canOrder(item) { return !!item && item.available !== false; }

  /* ---------- senior citizen and PWD discount ----------
     BIR RMC 38-2012 (RA 9994) and RR 5-2017 (RA 10754): 20% off. A VAT-registered seller takes off the 12% VAT first.
     It covers everything the ID holder personally eats and drinks, never the companions' part. When that cannot
     be told apart, their part is the bill divided by the number of guests. A dish on promo gets the promo price
     or the 20%, whichever is better for the guest, not both. */
  function cents(n) { return Math.round((n + 1e-7) * 100) / 100; }
  function discount(o, d) {
    var vat = menu.settings.vat ? 1.12 : 1, theirs = 0, share = 0, net = 0, less = 0;
    if (d.mode === 'share' && !(d.diners >= d.count && d.diners >= 1)) return null;
    o.lines.forEach(function (l, n) {
      var k = d.mode === 'share' ? l.qty * d.count / d.diners : (d.own[n] || 0), reg = l.reg > l.unit ? l.reg : l.unit;
      var promo = l.unit < reg * 0.8, base = promo ? l.unit : reg;
      theirs += l.unit * k; share += base * k; net += base / vat * k; less += promo ? 0 : reg / vat * 0.2 * k;
    });
    if (!theirs) return null;
    share = cents(share); net = cents(net); less = cents(less);
    var rest = cents(o.total - theirs);
    return { rest: rest, share: share, vat: cents(share - net), less: less, total: cents(rest + net - less) };
  }
  // What this order brought in. For a discounted bill with several orders, that is its part of the bill.
  function due(o) { return o.payStatus !== 'paid' ? o.total : o.paidTotal != null ? o.paidTotal : o.discount ? o.discount.total : o.total; }

  /* ---------- formatting ---------- */
  function money(n) {
    n = Number(n) || 0;
    return '₱' + n.toLocaleString('en-PH', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function time(ms) { return new Date(ms).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }); }
  function pad(n) { return ('00' + n).slice(-3); }
  function photo(item) {
    if (item.img && item.img.indexOf('cloud:') === 0) return photos[item.img.slice(6)] || '';
    return item.img || 'img/' + item.id + '.jpg';
  }

  window.Store = {
    get menu() { return menu; },
    get orders() { return orders; },
    get cloudMenu() { return cloudMenu; },
    item: function (id) { return menu.items.find(function (i) { return i.id === id; }); },
    category: function (id) { return menu.categories.find(function (c) { return c.id === id; }); },
    onChange: function (fn) { listeners.push(fn); },
    clone: clone, uid: uid, load: load, persist: persist,
    changeMenu: changeMenu, savePhoto: savePhoto, useMenuFile: useMenuFile, exportMenu: exportMenu, explain: explain, signOut: signOut, start: start,
    addOrder: addOrder, updateOrder: updateOrder, bill: bill, billLabel: billLabel, numbers: numbers, where: where, canMove: canMove, canJoin: canJoin, joinBills: joinBills, splitBill: splitBill, payBill: payBill, setServed: setServed, closeDay: closeDay, history: history, deleteOrders: deleteOrders,
    onPromo: onPromo, basePrice: basePrice, unitPrice: unitPrice, perGrams: perGrams, gramsOk: gramsOk, MIN_GRAMS: MIN_GRAMS, MAX_GRAMS: MAX_GRAMS, chosen: chosen, missing: missing, canOrder: canOrder, discount: discount, due: due,
    money: money, esc: esc, time: time, pad: pad, photo: photo, dayKey: dayKey
  };

  window.LABELS = {
    tags: { vegetarian: 'Vegetarian', vegan: 'Vegan', halal: 'Halal', 'gluten-free': 'Gluten-free', spicy: 'Spicy', pork: 'Contains pork', alcohol: 'Contains alcohol' },
    allergens: { gluten: 'Gluten', dairy: 'Dairy', egg: 'Egg', fish: 'Fish', shellfish: 'Shellfish', nuts: 'Nuts', soy: 'Soy', sulphites: 'Sulphites' },
    status: { received: 'Received', preparing: 'Preparing', ready: 'Ready', served: 'Served', cancelled: 'Cancelled' },
    pay: { counter: 'Cash', gcash: 'GCash', maya: 'Maya', card: 'Card' }
  };

  // Photos that fail to load fall back to a plain panel.
  document.addEventListener('error', function (e) {
    if (e.target && e.target.tagName === 'IMG' && e.target.closest('.photo')) {
      e.target.closest('.photo').classList.add('nophoto'); e.target.remove();
    }
  }, true);
})();
