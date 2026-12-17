// Journey search bar, like an airline or coach booking site (Andrew, 9 and 17 Dec 2026): choose the
// departure and the destination, then the date calendar offers only the days (and times) the coach
// leaves that stop for that destination. Searching opens the results list (/book?from=&to=&date=)
// on the booking server, or in the in-browser booking demo (demo/) on the static GitHub Pages site.
// Without JavaScript the form submits to /book.
//
// Used by the home page (#book-search, mounted automatically) and by the booking pages:
// CTBookSearch.mount(form, { trips, from, to, date, base })
//   trips: journey picker data (fetched from /api/journeys, or the static timetable, when left out)
//   base: where results open, e.g. '#/book' inside the demo
(function () {
  var isStaticSite = /\.github\.io$/.test(location.hostname) || location.protocol === 'file:';

  function mount(form, opts) {
    opts = opts || {};
    var msg = form.querySelector('.book-msg');
    var from = form.elements.from, to = form.elements.to;
    var isStatic = isStaticSite;
    var picker = null, choice = null;

    function say(text) { if (!msg) return; msg.textContent = text; msg.hidden = !text; }

    function start(trips) {
      if (!window.CTJourney || !trips || !trips.length) return;
      picker = window.CTJourney.mount(form, {
        trips: trips, order: 'stops', texts: { from: 'Departure stop', to: 'Destination stop' },
        from: opts.from, to: opts.to, date: opts.date,
        onChange: function (s) { choice = s; say(''); },
      });
    }
    // The static site's timetable (demo/timetable.js), when there's no booking server to ask.
    function startStatic() {
      var T = window.CTTimetable;
      isStatic = true;
      if (T) start(T.journeyData(T.openTrips(T.load())));
    }
    if (opts.trips) start(opts.trips);
    else if (isStatic || !window.fetch) startStatic();
    else {
      fetch('/api/journeys').then(function (r) { if (!r.ok) throw new Error('no server'); return r.json(); })
        .then(start).catch(startStatic);
    }
    function base() { return opts.base || (isStatic ? 'demo/#/book' : '/book'); }

    var swap = form.querySelector('.swap');
    if (swap) swap.addEventListener('click', function () {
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
        // Search results first (Andrew, 17 Dec 2026): every coach for that journey from the chosen
        // date on, then Book opens that coach's booking form.
        location.href = base() + '?from=' + encodeURIComponent(choice.from) + '&to=' + encodeURIComponent(choice.to) + '&date=' + encodeURIComponent(choice.date || '');
        return;
      }
      if (from.value && from.value === to.value) {
        e.preventDefault(); say('Please choose two different stops.'); return;
      }
      // The static site on GitHub Pages has no booking server behind it, so it opens
      // the booking demo, which runs the same steps in the browser.
      if (isStatic || opts.base) {
        e.preventDefault();
        var date = form.elements.date && form.elements.date.value;
        location.href = base() + '?from=' + encodeURIComponent(from.value) + '&to=' + encodeURIComponent(to.value) + '&date=' + encodeURIComponent(date || '');
      }
    });
    return { get choice() { return choice; } };
  }

  window.CTBookSearch = { mount: mount };
  var home = document.getElementById('book-search');
  if (home && !home.hasAttribute('data-manual')) {
    var q = new URLSearchParams(location.search);
    mount(home, { from: home.dataset.from || q.get('from') || '', to: home.dataset.to || q.get('to') || '', date: home.dataset.date || q.get('date') || '' });
  }
})();
