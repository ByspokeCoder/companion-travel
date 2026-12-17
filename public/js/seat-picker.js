// Seat picker (Andrew, 17 Dec 2026): each passenger's Seat field is a button that opens the upper
// deck seat layout in a panel. Tap a free seat and it lights up as that passenger's seat, then the
// panel closes. "Random seat" clears it. The seat map's own click rules (public/js/booking.js and
// the demo) do the choosing; this only shows the map where the passenger is and labels the button.
// The plain seat list stays in the page for forms without JavaScript.
(function () {
  function arr(x) { return Array.prototype.slice.call(x); }

  function mount(form) {
    if (!form || form.dataset.seatPicker === 'on') return;
    var map = form.querySelector('.seatmap');
    var selects = arr(form.querySelectorAll('select.seat-select'));
    if (!map || !selects.length) return;
    form.dataset.seatPicker = 'on';

    // The panel the seat map moves into while it's open.
    var sheet = document.createElement('div');
    sheet.className = 'seat-sheet';
    sheet.hidden = true;
    sheet.innerHTML = '<div class="seat-sheet-backdrop"></div>' +
      '<div class="seat-sheet-panel" role="dialog" aria-modal="true" aria-labelledby="seat-sheet-title">' +
      '<div class="seat-sheet-head"><div><h3 id="seat-sheet-title">Choose a seat</h3><p class="hint">Tap a free seat. Owners sit on the upper deck.</p></div>' +
      '<button type="button" class="seat-sheet-close" aria-label="Close">×</button></div>' +
      '<div class="seat-sheet-body"></div>' +
      '<div class="seat-sheet-foot"><button type="button" class="btn btn-outline seat-random">Random seat</button><button type="button" class="btn seat-done">Done</button></div></div>';
    // Inside the form, so the seat map scripts still find the seats while it is open.
    form.appendChild(sheet);
    var body = sheet.querySelector('.seat-sheet-body'), home = document.createComment('seatmap');
    var current = null, closeTimer = null;

    function nameOf(fs) {
      var f = fs.querySelector('[name$="_first"]'), l = fs.querySelector('[name$="_last"]');
      var n = [f && f.value.trim(), l && l.value.trim()].filter(Boolean).join(' ');
      var leg = fs.querySelector('legend');
      return n || (leg ? leg.textContent.replace(/\s*\(you\)\s*/, '') : 'this passenger');
    }
    function label(sel) {
      var b = sel.parentNode.querySelector('.seat-open');
      if (!b) return;
      b.innerHTML = sel.value ? 'Seat <strong></strong><span>Change</span>' : 'Random seat <span>Choose on the seat map</span>';
      if (sel.value) b.querySelector('strong').textContent = sel.value;
    }
    function labelAll() { selects.forEach(label); }

    function open(sel) {
      clearTimeout(closeTimer);
      current = sel;
      var fs = sel.closest('fieldset');
      sheet.querySelector('#seat-sheet-title').textContent = 'Choose a seat for ' + nameOf(fs);
      map.parentNode.insertBefore(home, map);
      body.appendChild(map);
      sheet.hidden = false;
      document.documentElement.classList.add('seat-sheet-open');
      var mine = map.querySelector('.seat[data-seat="' + sel.value + '"]') || map.querySelector('.seat:not([disabled])');
      if (mine) mine.scrollIntoView({ block: 'center' });
      sheet.querySelector('.seat-sheet-close').focus();
    }
    function close() {
      clearTimeout(closeTimer);
      if (sheet.hidden) return;
      sheet.hidden = true;
      document.documentElement.classList.remove('seat-sheet-open');
      if (home.parentNode) { home.parentNode.insertBefore(map, home); home.parentNode.removeChild(home); }
      var b = current && current.parentNode.querySelector('.seat-open');
      current = null;
      labelAll();
      if (b) b.focus();
    }

    selects.forEach(function (sel) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'seat-open';
      sel.classList.add('seat-select-js');
      sel.parentNode.insertBefore(b, sel);
      // Focusing the button makes its passenger the highlighted one, so the seat map gives the seat to them.
      b.addEventListener('click', function () { b.focus(); open(sel); });
      label(sel);
    });

    // A seat tapped in the panel: let the map's own click handler give it out, then show it lit up and close.
    body.addEventListener('click', function (e) {
      var s = e.target.closest && e.target.closest('.seat[data-seat]');
      if (!s || s.disabled) return;
      setTimeout(function () {
        labelAll();
        if (current && current.value) {
          sheet.querySelector('#seat-sheet-title').textContent = 'Seat ' + current.value + ' for ' + nameOf(current.closest('fieldset'));
          closeTimer = setTimeout(close, 700);
        }
      }, 0);
    });
    sheet.querySelector('.seat-random').addEventListener('click', function () {
      if (current) { current.value = ''; current.dispatchEvent(new Event('change', { bubbles: true })); }
      close();
    });
    sheet.querySelector('.seat-done').addEventListener('click', close);
    sheet.querySelector('.seat-sheet-close').addEventListener('click', close);
    sheet.querySelector('.seat-sheet-backdrop').addEventListener('click', close);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !sheet.hidden) close(); });
    form.addEventListener('change', function () { setTimeout(labelAll, 0); });
    form.addEventListener('click', function () { setTimeout(labelAll, 0); });
  }

  window.CTSeatPicker = { mount: mount };
  var f = document.getElementById('book-form');
  if (f) mount(f);
})();
