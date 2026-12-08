// Seat picker: click a seat to give it to the highlighted passenger; keeps the
// seat lists, seat map and running total in sync. The form works without this.
(function () {
  var form = document.getElementById('book-form');
  if (!form) return;
  var fares = JSON.parse(form.dataset.fares || '{}'), lastStop = Number(form.dataset.stops) - 1;
  var fromSel = document.getElementById('from_stop'), toSel = document.getElementById('to_stop');
  var fmt = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' });
  function journey() {
    var f = Number(fromSel.selectedOptions[0].dataset.i), t = Number(toSel.selectedOptions[0].dataset.i);
    return { kind: f === 0 && t === lastStop ? 'full' : 'half', ok: t > f, stops: t - f };
  }
  var sets = Array.prototype.slice.call(form.querySelectorAll('fieldset.passenger'));
  var active = 0;

  function q(fs, n) { return fs.querySelector('[name="p' + fs.dataset.index + '_' + n + '"]'); }
  function setActive(i) {
    active = i;
    sets.forEach(function (fs, j) { fs.classList.toggle('active', j === i); });
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function refresh() {
    var chosen = {}, total = 0, j0 = journey(), f = fares[Math.max(0, Math.min(fares.length, j0.stops) - 1)] || fares[fares.length - 1];
    var n = { single: 0, large: 0, small: 0, extra: 0 };
    sets.forEach(function (fs) {
      var seat = q(fs, 'seat').value, name = q(fs, 'name').value.trim();
      if (seat) chosen[seat] = true;
      if (name || seat) {
        var dogs = 0, large = false;
        for (var j = 0; j < 2; j++) {
          var dn = q(fs, 'd' + j + '_name'), ds = q(fs, 'd' + j + '_size');
          if (dn && dn.value.trim()) { dogs++; if (ds && ds.value === 'large') large = true; }
        }
        total += dogs === 0 ? f.single : (large ? f.petLarge : f.petSmall) + (dogs - 1) * f.extra;
        if (!dogs) n.single++;
        else { n[large ? 'large' : 'small']++; n.extra += dogs - 1; }
      }
    });
    // Itemised price, one line per ticket as named on the Fares page.
    var band = j0.stops <= 6 ? 'Band 1 (1–6 stops)' : j0.stops <= 8 ? 'Band 2 (7–8 stops)' : 'Band 3 (9–12 stops)';
    if (j0.stops >= lastStop) band = 'Band 3 (9–12 stops)';
    var items = [['large', 'Passenger with a large animal', f.petLarge], ['small', 'Passenger with a small animal', f.petSmall],
      ['single', 'Passenger without an animal', f.single], ['extra', 'Extra animal', f.extra]];
    var lines = document.getElementById('fare-lines');
    if (lines) {
      var rows = items.filter(function (it) { return n[it[0]]; }).map(function (it) {
        var m = function (c) { return fmt.format(c / 100).replace(/\.00$/, ''); };
        return '<tr><td>' + n[it[0]] + 'x ' + esc(it[1]) + ', ' + band + (n[it[0]] > 1 ? ' (' + m(it[2]) + ' each)' : '') + '</td><td class="num">' + m(n[it[0]] * it[2]) + '</td></tr>';
      });
      lines.innerHTML = rows.length ? rows.join('') : '<tr><td class="hint">Add a passenger to see the price.</td><td></td></tr>';
    }
    var notices = document.getElementById('docs-notices');
    if (notices) {
      var dir = (JSON.parse(notices.dataset.legs || '{}'))[fromSel.value + '|' + toSel.value];
      notices.querySelectorAll('[data-for]').forEach(function (n) { n.hidden = n.dataset.for !== dir; });
    }
    document.getElementById('journey-kind').textContent = !j0.ok
      ? 'Please choose a leaving stop after your joining stop.'
      : j0.kind === 'full' ? 'Full journey, the whole way' : fromSel.value + ' to ' + toSel.value + ': ' + j0.stops + (j0.stops === 1 ? ' stop' : ' stops');
    form.querySelectorAll('.seat[data-seat]').forEach(function (b) { b.classList.toggle('mine', !!chosen[b.dataset.seat]); });
    // Deposit option: only when the balance date (5 days before the joining stop) is still ahead.
    var dep = JSON.parse(form.dataset.deposit || 'null'), depBox = form.querySelector('input[name="payment_mode"][value="deposit"]');
    if (dep && depBox) {
      var due = dep.due[fromSel.value], note = document.getElementById('deposit-note');
      depBox.disabled = !due;
      if (!due && depBox.checked) { depBox.checked = false; form.querySelector('input[name="payment_mode"][value="pay_now"]').checked = true; }
      if (note) note.textContent = due ? 'Full payment due by ' + due + '. The deposit is refundable if you cancel up to ' + dep.refundDays + ' days before your journey.'
        : 'Not available when your journey starts within ' + dep.balanceDays + ' days.';
      var row = document.getElementById('deposit-row');
      if (row) {
        row.hidden = !(depBox.checked && total > 0);
        document.getElementById('deposit-amount').textContent = fmt.format(Math.round(total * dep.percent / 100 / 100)).replace(/\.00$/, '');
      }
    }
    var txt = fmt.format(total / 100).replace(/\.00$/, '');
    document.getElementById('total').textContent = txt;
    var m = document.getElementById('total-m'); if (m) m.textContent = txt;
  }
  sets.forEach(function (fs, i) {
    fs.addEventListener('focusin', function () { setActive(i); });
    fs.addEventListener('click', function () { setActive(i); });
  });
  // "Other" animal: the breed box becomes "What animal?".
  form.addEventListener('change', function (e) {
    var m = /^p(\d+)_d(\d+)_species$/.exec(e.target.name || '');
    if (!m) return;
    var slot = e.target.closest('.pet-slot'), other = e.target.value === 'other';
    slot.querySelector('.breed-label').textContent = other ? 'What animal?' : 'Breed';
    var box = slot.querySelector('[name$="_breed"]');
    box.placeholder = other ? 'e.g. rabbit' : 'optional';
    if (other) box.focus();
  });
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.querySelectorAll('.seat[data-seat]:not([disabled])').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var label = btn.dataset.seat;
      // Clicking a seat someone in this booking already has frees it.
      var owner = sets.filter(function (fs) { return q(fs, 'seat').value === label; })[0];
      if (owner) { q(owner, 'seat').value = ''; setActive(sets.indexOf(owner)); }
      else {
        q(sets[active], 'seat').value = label;
        var next = sets.findIndex(function (fs, j) { return j > active && !q(fs, 'seat').value; });
        if (next > -1 && q(sets[active], 'name').value.trim()) setActive(next);
      }
      refresh();
    });
  });
  // "+" buttons: show the next passenger or pet; "Remove" clears and hides it again.
  function clear(el) { el.querySelectorAll('input, select').forEach(function (x) { if (x.tagName === 'SELECT') x.selectedIndex = 0; else x.value = ''; }); }
  function syncButtons() {
    var shown = sets.filter(function (fs) { return !fs.hidden; }).length;
    var addPax = document.getElementById('add-pax');
    if (addPax) addPax.hidden = shown >= sets.length;
    sets.forEach(function (fs) {
      var slots = Array.prototype.slice.call(fs.querySelectorAll('.pet-slot'));
      var open = slots.filter(function (s) { return !s.hidden; }).length;
      var add = fs.querySelector('.add-pet');
      add.hidden = open >= slots.length;
      add.textContent = open ? '+ Add another pet' : '+ Add a pet';
    });
  }
  var addPaxBtn = document.getElementById('add-pax');
  if (addPaxBtn) addPaxBtn.addEventListener('click', function () {
    var next = sets.filter(function (fs) { return fs.hidden; })[0];
    if (!next) return;
    next.hidden = false; setActive(sets.indexOf(next)); q(next, 'name').focus(); syncButtons();
  });
  form.addEventListener('click', function (e) {
    var t = e.target;
    if (t.classList.contains('add-pet')) {
      var slot = t.closest('fieldset').querySelector('.pet-slot[hidden]');
      if (slot) { slot.hidden = false; slot.querySelector('input').focus(); }
    } else if (t.classList.contains('remove-pet')) {
      var ps = t.closest('.pet-slot'); clear(ps); ps.hidden = true;
    } else if (t.classList.contains('remove-pax')) {
      var fs = t.closest('fieldset'); clear(fs); fs.querySelectorAll('.pet-slot').forEach(function (x) { x.hidden = true; }); fs.hidden = true; setActive(0);
    } else return;
    syncButtons(); refresh();
  });
  // Choosing another coach (e.g. the return trip) opens its booking page.
  var pick = document.getElementById('trip_pick');
  if (pick) pick.addEventListener('change', function () { location.href = '/trips/' + encodeURIComponent(pick.value); });
  setActive(0);
  syncButtons();
  refresh();
})();
