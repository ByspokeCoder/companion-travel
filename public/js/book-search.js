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
  var isStaticSite = /(\.github\.io|(^|\.)companiontravel\.co\.uk)$/.test(location.hostname) || location.protocol === 'file:';


  // From / To lists that open on the page (Andrew, 18 Dec 2026): the browser's own drop-down list ran
  // off the bottom of the window under the home page ticket. On computers the select is shown as a
  // button with its own list; if the list would not fit below, the page scrolls up first so it does.
  // The real select stays in the form (hidden), so the journey picker and the form work as before.
  // Phones and tablets keep their own pickers.
  var wideScreen = window.matchMedia && window.matchMedia('(min-width: 601px) and (pointer: fine)').matches;
  var openList = null;
  function closeOpenList(focusBtn) { if (openList) { var o = openList; openList = null; o.close(focusBtn); } }
  document.addEventListener('mousedown', function (e) { if (openList && !openList.wrap.contains(e.target)) closeOpenList(false); });

  function enhanceStop(sel) {
    if (sel.dataset.ssDone) return;
    sel.dataset.ssDone = '1';
    var wrap = sel.parentNode;
    wrap.classList.add('ss-wrap');
    sel.classList.add('ss-hidden');
    sel.tabIndex = -1;
    sel.setAttribute('aria-hidden', 'true');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ss-btn';
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    var list = document.createElement('ul');
    list.className = 'ss-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;
    sel.insertAdjacentElement('afterend', btn);
    btn.insertAdjacentElement('afterend', list);
    var active = -1;

    function refresh() {
      var o = sel.options[sel.selectedIndex];
      btn.textContent = o ? o.text : '';
      btn.classList.toggle('empty', !sel.value);
      btn.disabled = sel.disabled;
      if (sel.disabled && !list.hidden) closeOpenList(false);
    }
    function items() { return Array.prototype.slice.call(list.querySelectorAll('li[aria-disabled="false"]')); }
    function mark(i) {
      var its = items(); if (!its.length) return;
      active = (i + its.length) % its.length;
      its.forEach(function (li, k) { li.classList.toggle('active', k === active); });
      its[active].scrollIntoView({ block: 'nearest' });
    }
    function choose(v) {
      sel.value = v;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      closeOpenList(true);
    }
    function open() {
      if (sel.disabled) return;
      closeOpenList(false);
      list.innerHTML = '';
      Array.prototype.forEach.call(sel.options, function (o) {
        if (!o.value) return;
        var li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.dataset.value = o.value;
        li.textContent = o.text;
        li.setAttribute('aria-disabled', o.disabled ? 'true' : 'false');
        li.setAttribute('aria-selected', o.value === sel.value ? 'true' : 'false');
        list.appendChild(li);
      });
      list.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      openList = { wrap: wrap, close: function (focusBtn) {
        list.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (focusBtn) btn.focus();
      } };
      var its = items(), cur = its.findIndex(function (li) { return li.dataset.value === sel.value; });
      mark(cur < 0 ? 0 : cur);
      // Scroll the page up when the list would run off the bottom of the window.
      var below = window.innerHeight - list.getBoundingClientRect().bottom - 16;
      if (below < 0) window.scrollBy({ top: -below, behavior: 'smooth' });
    }
    btn.addEventListener('click', function () { if (list.hidden) open(); else closeOpenList(true); });
    btn.addEventListener('keydown', function (e) {
      if (list.hidden) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
        return;
      }
      var its = items();
      if (e.key === 'ArrowDown') { e.preventDefault(); mark(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active - 1); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (its[active]) choose(its[active].dataset.value); }
      else if (e.key === 'Escape' || e.key === 'Tab') { closeOpenList(e.key === 'Escape'); }
    });
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) {
      var li = e.target.closest('li');
      if (li && li.getAttribute('aria-disabled') === 'false') choose(li.dataset.value);
    });
    // Clicking the field's label opens the list instead of focusing the hidden select.
    wrap.addEventListener('click', function (e) { if (e.target === wrap) { e.preventDefault(); btn.focus(); open(); } });
    new MutationObserver(refresh).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    sel._ssRefresh = refresh;
    sel.addEventListener('change', refresh);
    sel.form && sel.form.addEventListener('change', refresh);
    refresh();
  }
  function enhanceStops(form) {
    if (!wideScreen) return;
    Array.prototype.forEach.call(form.querySelectorAll('.bf-stop select'), enhanceStop);
  }

  function mount(form, opts) {
    opts = opts || {};
    var msg = form.querySelector('.book-msg');
    var from = form.elements.from, to = form.elements.to;
    var isStatic = isStaticSite;
    var picker = null, choice = null;

    enhanceStops(form);
    // The picker can set a stop without a change event, so the buttons follow its onChange too.
    function refreshStops() { Array.prototype.forEach.call(form.querySelectorAll('.bf-stop select'), function (s) { if (s._ssRefresh) s._ssRefresh(); }); }

    function say(text) { if (!msg) return; msg.textContent = text; msg.hidden = !text; }

    function start(trips) {
      if (!window.CTJourney || !trips || !trips.length) return;
      picker = window.CTJourney.mount(form, {
        trips: trips, order: 'stops', texts: { from: 'Departure stop', to: 'Destination stop' },
        from: opts.from, to: opts.to, date: opts.date,
        onChange: function (s) { choice = s; say(''); refreshStops(); },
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
