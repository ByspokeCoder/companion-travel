// Labels each cell of a .tbl-cards table with its column heading, so the
// table can show as stacked cards on phones (see booking.css).
document.querySelectorAll('table.tbl-cards').forEach(function (table) {
  var heads = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
  table.querySelectorAll('tbody tr').forEach(function (tr) {
    Array.prototype.forEach.call(tr.children, function (td, i) { if (!td.hasAttribute('data-label')) td.setAttribute('data-label', heads[i] || ''); });
  });
});
