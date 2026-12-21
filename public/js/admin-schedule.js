// Admin schedule editor: "+ Add a stop" adds an empty line, copying the date of the last filled
// line; "Remove" takes a line out (nothing changes until the form is saved).
(function () {
  var add = document.getElementById('add-stop'), body = document.getElementById('sched-rows');
  if (!add || !body) return;
  add.addEventListener('click', function () {
    var rows = body.querySelectorAll('tr'), row = rows[rows.length - 1].cloneNode(true);
    row.querySelectorAll('input').forEach(function (i) { i.value = ''; });
    var filled = Array.prototype.filter.call(rows, function (r) { return r.querySelector('[name="date"]').value; });
    if (filled.length) row.querySelector('[name="date"]').value = filled[filled.length - 1].querySelector('[name="date"]').value;
    body.appendChild(row);
    row.querySelector('[name="time"]').focus();
  });
  body.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('.sched-rm');
    if (!btn) return;
    var row = btn.closest('tr');
    if (body.querySelectorAll('tr').length > 1) row.parentNode.removeChild(row);
    else row.querySelectorAll('input').forEach(function (i) { i.value = ''; });
  });
})();
