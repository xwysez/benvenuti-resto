/* Taking payment, used by the Orders page and the dashboard:
   1. how they paid, 2. any senior citizen or PWD discount, 3. who, and which part of the bill is theirs. */
(function () {
  'use strict';
  var S = Store, esc = S.esc, money = S.money, box = null, say = null, st = null;
  var KIND = { senior: 'Senior citizen', pwd: 'PWD' };

  // The whole bill, which can be several orders from one table.
  function order() { var o = S.orders.find(function (x) { return x.id === st.id; }); return o && S.bill(o); }
  function same() { var b = order(); return b ? b.orders.map(function (o) { return o.id; }).join() + '|' + b.total : ''; }
  function person() { return { kind: 'senior', name: '', idno: '' }; }
  function result() { return S.discount(order(), { mode: st.mode, diners: +st.diners, count: st.people.length, own: st.own }); }

  function open(id, dialog, toast) {
    st = { id: id, step: 'how', pay: '', people: [person()], mode: 'own', diners: '', own: {}, receipt: '' };
    if (!order()) return;
    st.was = same();
    box = dialog; say = toast; paint(); box.showModal();
  }
  function big(act, val, text) { return '<button type="button" class="btn" data-pay="' + act + '" data-v="' + val + '">' + text + '</button>'; }
  function paint() {
    var o = order(), back = '<button type="button" class="btn" data-pay="back">Back</button>';
    var head = function (title) { return '<div><h2>' + title + '</h2><p class="muted">' + S.billLabel(o) + ', ' + money(o.total) + (st.pay ? ', ' + LABELS.pay[st.pay] : '') + '</p></div>'; };
    if (st.step === 'how') {
      box.innerHTML = '<div class="scroll payflow">' + head('How did they pay?') + '<div class="pays">' + Object.keys(LABELS.pay).map(function (p) { return big('how', p, LABELS.pay[p]); }).join('') + '</div></div><div class="bar"><button type="button" class="btn" data-pay="close">Cancel</button></div>';
    } else if (st.step === 'ask') {
      box.innerHTML = '<div class="scroll payflow">' + head('Any senior or PWD discount?') + '<div class="pays">' + big('none', '', 'No discount') + big('some', '', 'Senior or PWD') + '</div></div><div class="bar">' + back + '</div>';
    } else {
      box.innerHTML = '<div class="scroll payflow">' + head('Senior or PWD discount') +
        st.people.map(function (p, n) {
          return '<fieldset class="holder"><legend>ID holder' + (st.people.length > 1 ? ' ' + (n + 1) : '') + '</legend><div class="seg2">' + Object.keys(KIND).map(function (k) { return '<button type="button" class="toggle" data-pay="kind" data-n="' + n + '" data-v="' + k + '" aria-pressed="' + (p.kind === k) + '">' + KIND[k] + '</button>'; }).join('') +
            (st.people.length > 1 ? '<button type="button" class="link" data-pay="less" data-n="' + n + '">Remove</button>' : '') + '</div>' +
            '<div class="pair"><label>Name on the ID<input data-who="name" data-n="' + n + '" maxlength="80" autocomplete="off" value="' + esc(p.name) + '"></label><label>ID number<input data-who="idno" data-n="' + n + '" maxlength="40" autocomplete="off" value="' + esc(p.idno) + '"></label></div></fieldset>';
        }).join('') + '<div><button type="button" class="btn small" data-pay="more">Add another ID holder</button></div>' +
        '<div><h3>What is theirs?</h3><div class="seg2">' + [['own', 'Their own dishes'], ['share', 'An equal share']].map(function (m) { return '<button type="button" class="toggle" data-pay="mode" data-v="' + m[0] + '" aria-pressed="' + (st.mode === m[0]) + '">' + m[1] + '</button>'; }).join('') + '</div>' +
        '<p class="note">' + (st.mode === 'own' ? 'Everything they ate and drank themselves. Use this whenever you can tell.' : 'For shared food, when you cannot tell who ate what.' + (st.people.some(function (p) { return p.kind === 'pwd'; }) ? ' This split is the BIR rule for seniors. The PWD rules only cover the person’s own food, so choose their own dishes if you can.' : '')) + '</p></div>' +
        (st.mode === 'own' ? '<div class="owns">' + o.lines.map(function (l, n) {
          return '<div class="ownrow"><span><b>' + esc(l.name) + '</b><small>' + (l.choices ? esc(l.choices) + ', ' : '') + money(l.unit) + ', ordered ' + l.qty + (o.orders.length > 1 ? ', order ' + S.pad(l.order) : '') + '</small></span><span class="step"><button type="button" data-pay="own-" data-n="' + n + '" aria-label="One less ' + esc(l.name) + '">−</button><b class="num" data-own="' + n + '">' + (st.own[n] || 0) + '</b><button type="button" data-pay="own+" data-n="' + n + '" aria-label="One more ' + esc(l.name) + '">+</button></span></div>';
        }).join('') + '</div>' : '<label>How many guests shared this bill, everyone included?<input id="diners" type="number" inputmode="numeric" min="1" max="200" value="' + esc(st.diners) + '"></label>') +
        '<label>Official receipt number (optional)<input id="receipt" maxlength="40" autocomplete="off" value="' + esc(st.receipt) + '"></label>' +
        '<div id="paysum"></div><p class="err" id="payerr" role="alert"></p></div><div class="bar">' + back + '<button type="button" class="btn solid" data-pay="save" id="paysave"></button></div>';
      sums();
    }
  }
  function sums() {
    var r = result(), row = function (a, b, c) { return '<div class="' + (c || '') + '"><span>' + a + '</span><b class="num">' + b + '</b></div>'; };
    box.querySelector('#paysave').textContent = 'Mark paid, ' + money(r ? r.total : order().total);
    box.querySelector('#paysum').innerHTML = !r ? '' : '<div class="sums">' + row('Other guests', money(r.rest)) + row('ID holder’s part' + (st.people.length > 1 ? ' (all ' + st.people.length + ')' : ''), money(r.share)) +
      (r.vat ? row('Less 12% VAT', '−' + money(r.vat)) : '') + row('Less 20% discount', '−' + money(r.less)) + row('Total to pay', money(r.total), 'big') + '</div>';
  }
  function save(disc) {
    var o = order(), how = st.pay;
    box.close();
    S.payBill(o, how, disc).then(function () { say('Paid by ' + LABELS.pay[how] + ', ' + money(disc ? disc.total : o.total)); }, function (e) { say('Payment was not saved. ' + S.explain(e)); });
  }
  function check() {
    var err = function (m, el) { box.querySelector('#payerr').textContent = m; if (el) el.focus(); };
    for (var n = 0; n < st.people.length; n++) {
      if (!st.people[n].name.trim()) return err('Please enter the name on the ID.', box.querySelector('[data-who=name][data-n="' + n + '"]'));
      if (!st.people[n].idno.trim()) return err('Please enter the ID number.', box.querySelector('[data-who=idno][data-n="' + n + '"]'));
    }
    var d = +st.diners;
    if (st.mode === 'share' && !(d % 1 === 0 && d >= st.people.length && d <= 200)) return err(d && d < st.people.length ? 'There are more ID holders than guests.' : 'Please enter how many guests shared the bill.', box.querySelector('#diners'));
    var r = result();
    if (!r) return err('Please add the dishes that are theirs.');
    save({
      people: st.people.map(function (p) { return { kind: p.kind, name: p.name.trim(), idno: p.idno.trim() }; }), mode: st.mode, diners: st.mode === 'share' ? d : 0,
      receipt: st.receipt.trim(), share: r.share, vat: r.vat, less: r.less, total: r.total, at: Date.now()
    });
  }
  var acts = {
    close: function () { box.close(); },
    back: function () { if (st.step === 'who') st.step = 'ask'; else { st.step = 'how'; st.pay = ''; } paint(); },
    how: function (d) { st.pay = d.v; st.step = 'ask'; paint(); },
    none: function () { save(null); },
    some: function () { st.step = 'who'; paint(); box.querySelector('.scroll').scrollTop = 0; },
    kind: function (d) { st.people[d.n].kind = d.v; repaint(); },
    more: function () { st.people.push(person()); repaint(); },
    less: function (d) { st.people.splice(d.n, 1); repaint(); },
    mode: function (d) { st.mode = d.v; repaint(); },
    'own+': function (d) { own(d.n, 1); }, 'own-': function (d) { own(d.n, -1); },
    save: check
  };
  function own(n, by) {
    st.own[n] = Math.max(0, Math.min(order().lines[n].qty, (st.own[n] || 0) + by));
    box.querySelector('[data-own="' + n + '"]').textContent = st.own[n]; sums();
  }
  function repaint() { var y = box.querySelector('.scroll').scrollTop; paint(); box.querySelector('.scroll').scrollTop = y; }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-pay]'); if (!b || !st || !box.open) return;
    if (b.dataset.pay !== 'close' && same() !== st.was) { box.close(); say('This bill just changed. Please check it and try again.'); return; }
    acts[b.dataset.pay](b.dataset);
  });
  document.addEventListener('input', function (e) {
    var t = e.target; if (!st || !t.closest('.payflow')) return;
    if (t.dataset.who) st.people[t.dataset.n][t.dataset.who] = t.value;
    else if (t.id === 'diners') { st.diners = t.value; sums(); }
    else if (t.id === 'receipt') st.receipt = t.value;
  });
  window.Pay = { open: open, KIND: KIND };
})();
