// Admin schedule editor: "+ Add a stop" adds an empty line, copying the date of the last filled line.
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
})();
