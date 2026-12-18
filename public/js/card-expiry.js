// Card expiry (MM/YY): the slash goes in by itself once the month is typed, and the cursor moves on
// to the year, so customers only type digits (Andrew, 18 Dec 2026). Works on any input[data-card-expiry].
(function () {
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || !el.matches || !el.matches('input[data-card-expiry]')) return;
    var deleting = /^delete/.test(e.inputType || '');
    var d = el.value.replace(/\D/g, '').slice(0, 4);
    // A first digit of 2 to 9 can only be a single-digit month: 4 becomes 04.
    if (!deleting && /^[2-9]$/.test(d)) d = '0' + d;
    var v = d.length > 2 || (d.length === 2 && !deleting) ? d.slice(0, 2) + '/' + d.slice(2) : d;
    if (v !== el.value) {
      el.value = v;
      try { el.setSelectionRange(v.length, v.length); } catch (_) { /* some input types don't allow it */ }
    }
  });
})();
