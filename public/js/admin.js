// Admin console helpers (every staff page loads this).
(function () {
  // Mark the current section in the admin navigation (lib/adminNav.js).
  var p = location.pathname.replace(/\/+$/, '') || '/admin';
  var section = p === '/admin' ? 'dashboard'
    : /^\/admin\/(trips|schedule|checkin)/.test(p) ? 'schedule'
    : (p.match(/^\/admin\/(bookings|outstanding|documents|enquiries|refunds|data)/) || [])[1] || '';
  var link = document.querySelector('.adm-nav a[data-section="' + section + '"]');
  if (link) {
    link.setAttribute('aria-current', 'page');
    if (link.scrollIntoView && window.innerWidth < 600) link.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  // Labels each cell of a .tbl-cards table with its column heading, so the
  // table can show as stacked cards on phones (see booking.css).
  document.querySelectorAll('table.tbl-cards').forEach(function (table) {
    var heads = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
    table.querySelectorAll('tbody tr').forEach(function (tr) {
      Array.prototype.forEach.call(tr.children, function (td, i) { if (!td.hasAttribute('data-label')) td.setAttribute('data-label', heads[i] || ''); });
    });
  });

  // Requirements checklist: a tick box or a note saves as soon as it changes.
  document.querySelectorAll('.req-tick').forEach(function (box) { box.addEventListener('change', function () { box.form.submit(); }); });
  document.querySelectorAll('.req-note input[name="note"]').forEach(function (inp) { inp.addEventListener('change', function () { inp.form.submit(); }); });

  // Ask before cancelling a booking or similar.
  document.querySelectorAll('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!window.confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
})();
