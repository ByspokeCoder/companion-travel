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
  function refresh() {
    var chosen = {}, total = 0, j0 = journey(), f = fares[Math.max(0, Math.min(fares.length, j0.stops) - 1)] || fares[fares.length - 1];
    sets.forEach(function (fs) {
      var seat = q(fs, 'seat').value, name = q(fs, 'name').value.trim();
      if (seat) chosen[seat] = true;
      if (name || seat) {
        var dogs = 0, heaviest = 0;
        for (var j = 0; j < 2; j++) {
          var dn = q(fs, 'd' + j + '_name'), dw = q(fs, 'd' + j + '_weight_kg');
          if (dn && dn.value.trim()) { dogs++; heaviest = Math.max(heaviest, parseFloat(dw && dw.value) || 0); }
        }
        total += dogs === 0 ? f.single : (heaviest > 20 ? f.petLarge : f.petSmall) + (dogs - 1) * f.extra;
      }
    });
    var notices = document.getElementById('docs-notices');
    if (notices) {
      var dir = (JSON.parse(notices.dataset.legs || '{}'))[fromSel.value + '|' + toSel.value];
      notices.querySelectorAll('[data-for]').forEach(function (n) { n.hidden = n.dataset.for !== dir; });
    }
    document.getElementById('journey-kind').textContent = !j0.ok
      ? 'Please choose a leaving stop after your joining stop.'
      : j0.kind === 'full' ? 'Full journey, the whole way' : fromSel.value + ' to ' + toSel.value + ': ' + j0.stops + (j0.stops === 1 ? ' stop' : ' stops');
    form.querySelectorAll('.seat[data-seat]').forEach(function (b) { b.classList.toggle('mine', !!chosen[b.dataset.seat]); });
    var txt = fmt.format(total / 100).replace(/\.00$/, '');
    document.getElementById('total').textContent = txt;
    var m = document.getElementById('total-m'); if (m) m.textContent = txt;
  }
  sets.forEach(function (fs, i) {
    fs.addEventListener('focusin', function () { setActive(i); });
    fs.addEventListener('click', function () { setActive(i); });
  });
  // Suggest a kennel size from the dog's weight (small < 10 kg, medium 10-25 kg, large > 25 kg).
  form.addEventListener('input', function (e) {
    var m = /^p(\d+)_d(\d+)_weight_kg$/.exec(e.target.name || '');
    if (!m) return;
    var w = parseFloat(e.target.value), size = form.querySelector('[name="p' + m[1] + '_d' + m[2] + '_size"]');
    if (size && w > 0) size.value = w < 10 ? 'small' : w <= 25 ? 'medium' : 'large';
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
  setActive(0);
  refresh();
})();
