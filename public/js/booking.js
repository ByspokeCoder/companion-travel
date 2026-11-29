// Seat picker: click a seat to give it to the highlighted passenger; keeps the
// seat lists, seat map and running total in sync. The form works without this.
(function () {
  var form = document.getElementById('book-form');
  if (!form) return;
  var perPerson = Number(form.dataset.person);
  var kennel = { small: Number(form.dataset.small), medium: Number(form.dataset.medium), large: Number(form.dataset.large) };
  var sets = Array.prototype.slice.call(form.querySelectorAll('fieldset.passenger'));
  var active = 0;

  function q(fs, n) { return fs.querySelector('[name="p' + fs.dataset.index + '_' + n + '"]'); }
  function setActive(i) {
    active = i;
    sets.forEach(function (fs, j) { fs.classList.toggle('active', j === i); });
  }
  function refresh() {
    var chosen = {}, people = 0, dogFares = 0;
    sets.forEach(function (fs) {
      var seat = q(fs, 'seat').value, name = q(fs, 'name').value.trim();
      if (seat) chosen[seat] = true;
      if (name || seat) {
        people++;
        for (var j = 0; j < 2; j++) {
          var dn = q(fs, 'd' + j + '_name'), ds = q(fs, 'd' + j + '_size');
          if (dn && dn.value.trim() && ds && kennel[ds.value]) dogFares += kennel[ds.value];
        }
      }
    });
    form.querySelectorAll('.seat[data-seat]').forEach(function (b) { b.classList.toggle('mine', !!chosen[b.dataset.seat]); });
    var total = people * perPerson + dogFares;
    document.getElementById('total').textContent = '£' + (total / 100).toFixed(2).replace(/\.00$/, '');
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
