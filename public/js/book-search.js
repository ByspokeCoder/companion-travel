// Home page journey search: hands off to the booking server at /book?from=&to=&date=.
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
    // The static preview on GitHub Pages has no booking server behind it.
    if (/\.github\.io$/.test(location.hostname)) {
      e.preventDefault();
      say('Online booking opens soon. Journeys run from 1 June 2027.');
    }
  });
  from.addEventListener('change', function () { say(''); });
  to.addEventListener('change', function () { say(''); });
})();
