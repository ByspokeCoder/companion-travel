// Home page journey search: hands off to the booking server at /book?from=&to=&date=,
// or to the in-browser booking demo (demo/) on the static GitHub Pages site.
(function () {
  var form = document.getElementById('book-search');
  if (!form) return;
  var msg = document.getElementById('book-msg');
  var from = form.elements.from, to = form.elements.to;

  function say(text) { msg.textContent = text; msg.hidden = !text; }

  document.getElementById('swap-stops').addEventListener('click', function () {
    var f = from.value; from.value = to.value; to.value = f; say('');
  });

  form.addEventListener('submit', function (e) {
    if (from.value && from.value === to.value) {
      e.preventDefault(); say('Please choose two different stops.'); return;
    }
    // The static site on GitHub Pages has no booking server behind it, so it opens
    // the booking demo, which runs the same steps in the browser.
    if (/\.github\.io$/.test(location.hostname) || location.protocol === 'file:') {
      e.preventDefault();
      var q = 'from=' + encodeURIComponent(from.value) + '&to=' + encodeURIComponent(to.value) +
        '&date=' + encodeURIComponent((form.elements.date && form.elements.date.value) || '');
      location.href = 'demo/#/book?' + q;
    }
  });
  from.addEventListener('change', function () { say(''); });
  to.addEventListener('change', function () { say(''); });
})();
