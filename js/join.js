/* Hold an order, then drop it on another one from the same table to put both on one bill.
   Used by the Orders page and the dashboard. Each order keeps its own dishes and kitchen status. */
(function () {
  'use strict';
  var S = Store, HOLD = 400, SLIP = 10;
  var opt = null, press = null, drag = null, eatClick = false, asked = null;

  function find(id) { return S.orders.find(function (o) { return o.id === id; }); }
  function setup(options) {
    opt = options;
    // Registered up front: iPadOS only lets a page stop scrolling if the listener was already there.
    opt.root.addEventListener('touchmove', function (e) { if (drag && e.cancelable) e.preventDefault(); }, { passive: false });
  }
  function forget() { if (press) clearTimeout(press.timer); press = null; }

  document.addEventListener('pointerdown', function (e) {
    eatClick = false;
    if (!opt || drag || !e.isPrimary || e.button > 0 || e.target.closest('button, a, dialog')) return;
    var card = e.target.closest('.ocard[data-drag], .ticket[data-drag]'), o = card && find(card.dataset.drag);
    if (!o || !S.canMove(o)) return;
    forget();
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, card: card, timer: setTimeout(lift, HOLD) };
  });
  function lift() {
    var p = press, b = S.bill(find(p.card.dataset.drag)); press = null;
    drag = { id: p.id, from: p.card, x: p.x, y: p.y, sx: p.x, sy: p.y, over: null, answer: null, moved: false, chip: document.createElement('div') };
    drag.chip.className = 'dragchip';
    drag.chip.innerHTML = '<b>' + S.billLabel(b) + ', ' + S.money(b.total) + '</b><span></span>';
    document.body.appendChild(drag.chip);
    drag.from.classList.add('lifted');
    document.querySelectorAll('[data-drag]').forEach(function (c) {
      if (c !== drag.from) c.classList.add(S.canJoin(drag.from.dataset.drag, c.dataset.drag).deny ? 'cannot' : 'can');
    });
    follow(); requestAnimationFrame(edge);
  }
  function follow() {
    var c = drag.chip, w = c.offsetWidth, h = c.offsetHeight;
    var under = document.elementFromPoint(drag.x, drag.y), over = under && under.closest('[data-drag]');
    if (over === drag.from) over = null;
    if (over !== drag.over) {
      if (drag.over) drag.over.classList.remove('over');
      if (over) over.classList.add('over');
      drag.over = over; drag.answer = over ? S.canJoin(drag.from.dataset.drag, over.dataset.drag) : null;
    }
    var a = drag.answer;
    c.className = 'dragchip' + (a ? a.deny ? ' bad' : ' good' : '');
    c.lastChild.textContent = !a ? 'Drop it on an order from the same table' : a.deny || (a.ask ? 'No table number yet, so we will ask first' : 'Let go to put both on one bill');
    c.style.left = Math.max(8, Math.min(innerWidth - w - 8, drag.x - w / 2)) + 'px';
    c.style.top = (drag.y - h - 28 < 8 ? drag.y + 36 : drag.y - h - 28) + 'px';
  }
  // Holding near the top or bottom of the screen scrolls the list.
  function edge() {
    if (!drag) return;
    var up = 100 - drag.y, down = drag.y - (innerHeight - 130), by = drag.moved ? up > 0 ? -up / 7 : down > 0 ? down / 7 : 0 : 0;
    if (by) { window.scrollBy({ top: Math.max(-16, Math.min(16, by)), behavior: 'instant' }); follow(); }
    requestAnimationFrame(edge);
  }
  document.addEventListener('pointermove', function (e) {
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLIP) forget(); // scrolling, not holding
    if (!drag || e.pointerId !== drag.id) return;
    drag.x = e.clientX; drag.y = e.clientY;
    if (Math.hypot(drag.x - drag.sx, drag.y - drag.sy) > SLIP) drag.moved = true;
    follow();
  });
  function end(drop) {
    forget(); if (!drag) return;
    var d = drag; drag = null;
    d.chip.remove(); eatClick = d.moved; // letting go must not also tick a dish
    setTimeout(function () { eatClick = false; }, 400);
    opt.render();
    if (drop && d.over) {
      if (d.answer.deny) opt.toast('Not added. ' + d.answer.deny);
      else if (d.answer.ask) ask(d.from.dataset.drag, d.over.dataset.drag, d.answer.ask);
      else join(d.from.dataset.drag, d.over.dataset.drag);
    }
  }
  document.addEventListener('pointerup', function (e) { if (press && e.pointerId === press.id) forget(); if (drag && e.pointerId === drag.id) { if (drag.moved) follow(); end(drag.moved); } });
  document.addEventListener('pointercancel', function (e) { if ((press && e.pointerId === press.id) || (drag && e.pointerId === drag.id)) end(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drag) end(false); });
  document.addEventListener('contextmenu', function (e) { if (drag || press) e.preventDefault(); });
  document.addEventListener('click', function (e) { if (eatClick) { eatClick = false; e.preventDefault(); e.stopPropagation(); } }, true);

  function join(a, b) {
    var x = find(a), y = find(b), msg = 'Now on one bill';
    if (x && y) { x = S.bill(x); y = S.bill(y); msg = S.where(y.table ? y : x) + ', now one bill: ' + S.money(x.total + y.total); }
    S.joinBills(a, b).then(function () { opt.toast(msg); }, function (e) { opt.toast('Not added. ' + S.explain(e)); });
  }
  function ask(a, b, text) {
    asked = [a, b]; if (opt.before) opt.before();
    opt.dialog.innerHTML = '<div class="scroll payflow"><h2>' + text + '</h2><p>One of these orders has no table number, so please check with the guest before adding it.</p></div>' +
      '<div class="bar"><button type="button" class="btn" data-join="no">No, keep separate</button><button type="button" class="btn solid" data-join="yes">Yes, one bill</button></div>';
    opt.dialog.showModal();
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-join]'); if (!b) return;
    if (b.dataset.join === 'split') return S.splitBill(b.dataset.id).then(function () { opt.toast('Back on its own bill'); }, function (x) { opt.toast(S.explain(x)); });
    opt.dialog.close();
    if (b.dataset.join === 'yes' && asked) join(asked[0], asked[1]);
    asked = null;
  });
  window.Join = { setup: setup, busy: function () { return !!drag; } };
})();
