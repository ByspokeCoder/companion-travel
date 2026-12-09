// Home page journey search, like an airline site (Andrew, 9 Dec 2026): choose the departure and the
// destination, then the date calendar offers only the days (and times) the coach leaves that stop
// for that destination. Opens that coach's booking form on the booking server, or the in-browser
// booking demo (demo/) on the static GitHub Pages site. Without JavaScript the form submits to /book.
(function () {
  var form = document.getElementById('book-search');
  if (!form) return;
  var msg = document.getElementById('book-msg');
  var from = form.elements.from, to = form.elements.to;
  var isStatic = /\.github\.io$/.test(location.hostname) || location.protocol === 'file:';
  var picker = null, choice = null;

  function say(text) { msg.textContent = text; msg.hidden = !text; }

  function start(trips) {
    if (!window.CTJourney || !trips || !trips.length) return;
    picker = window.CTJourney.mount(form, {
      trips: trips, order: 'stops', texts: { from: 'Departure stop', to: 'Destination stop' },
      onChange: function (s) { choice = s; say(''); },
    });
  }
  // The static site's timetable (demo/timetable.js), when there's no booking server to ask.
  function startStatic() {
    var T = window.CTTimetable;
    isStatic = true;
    if (T) start(T.journeyData(T.openTrips(T.load())));
  }
  if (isStatic || !window.fetch) startStatic();
  else {
    fetch('/api/journeys').then(function (r) { if (!r.ok) throw new Error('no server'); return r.json(); })
      .then(start).catch(startStatic);
  }

  document.getElementById('swap-stops').addEventListener('click', function () {
    if (picker) { picker.swap(); return; }
    var f = from.value; from.value = to.value; to.value = f; say('');
  });

  form.addEventListener('submit', function (e) {
    if (picker) {
      e.preventDefault();
      if (!choice || !choice.complete) {
        say(!choice || !choice.from ? 'Please choose where you join the coach.' : !choice.to ? 'Please choose where you get off.' : 'Please choose a departure date.');
        return;
      }
      var q = '?from=' + encodeURIComponent(choice.from) + '&to=' + encodeURIComponent(choice.to);
      location.href = isStatic ? 'demo/#/trip/' + encodeURIComponent(choice.code) + q : '/trips/' + encodeURIComponent(choice.code) + q;
      return;
    }
    if (from.value && from.value === to.value) {
      e.preventDefault(); say('Please choose two different stops.'); return;
    }
    // The static site on GitHub Pages has no booking server behind it, so it opens
    // the booking demo, which runs the same steps in the browser.
    if (isStatic) {
      e.preventDefault();
      var q2 = 'from=' + encodeURIComponent(from.value) + '&to=' + encodeURIComponent(to.value) +
        '&date=' + encodeURIComponent((form.elements.date && form.elements.date.value) || '');
      location.href = 'demo/#/book?' + q2;
    }
  });
})();
