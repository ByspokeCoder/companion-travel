// Journey picker (Andrew, 8 Dec 2026): starts blank. Choose where you join the coach, then a
// date from a calendar that only offers the days the coach calls there, then where you get
// off (only the stops after that one on that coach). Used by the booking server's /book and
// trip pages and by the in-browser demo, so it takes its data as an argument.
//
// CTJourney.mount(root, { trips, from, date, to, onChange(state), order })
//   order 'stops' (the home page search): departure, then destination, then the calendar, which
//   then only offers the days a coach leaves the departure for that destination, like an airline site.
//   trips: [{ code, points: [{ l: place, d: boarding date, t: time, ad: arrival date, at: arrival time }] }]
//   root holds select.jp-from, input.jp-date (a date field without JavaScript) and select.jp-to.
//   onChange gets { complete, code, from, date, to, fromIndex, toIndex } after every choice.
(function () {
  'use strict';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function nice(iso, long) {
    var p = iso.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return d.toLocaleDateString('en-GB', long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }

  function mount(root, opts) {
    var trips = opts.trips || [], now = today(), stopsFirst = opts.order === 'stops';
    var texts = opts.texts || {};
    var fromSel = root.querySelector('.jp-from'), toSel = root.querySelector('.jp-to'), dateIn = root.querySelector('.jp-date');
    var state = { from: '', date: '', to: '' };

    // Every place you can join, in route order, with the dates the coach leaves from there.
    function calls(place, to) {
      var out = [];
      trips.forEach(function (t) {
        t.points.forEach(function (p, i) {
          if (p.l !== place || i >= t.points.length - 1 || !p.d || p.d < now) return;
          var j = -1;
          if (to) t.points.forEach(function (q, k) { if (k > i && q.l === to && j < 0) j = k; });
          if (!to || j > i) out.push({ code: t.code, i: i, j: j, date: p.d, time: p.t });
        });
      });
      return out.sort(function (a, b) { return (a.date + a.time).localeCompare(b.date + b.time); });
    }
    var places = [];
    trips.forEach(function (t) { t.points.forEach(function (p, i) { if (i < t.points.length - 1 && places.indexOf(p.l) < 0 && calls(p.l).length) places.push(p.l); }); });

    // The date field becomes a button that opens the calendar; the value goes in a hidden field.
    var wrap = document.createElement('div');
    wrap.className = 'jp-date-wrap';
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'jp-date-btn'; btn.setAttribute('aria-haspopup', 'dialog');
    var hidden = document.createElement('input');
    hidden.type = 'hidden'; hidden.name = dateIn.name; hidden.className = 'jp-date';
    var cal = document.createElement('div');
    cal.className = 'jp-cal'; cal.hidden = true; cal.setAttribute('role', 'dialog'); cal.setAttribute('aria-label', 'Choose a departure date');
    if (dateIn.id) btn.id = dateIn.id;
    wrap.appendChild(btn); wrap.appendChild(hidden); wrap.appendChild(cal);
    dateIn.parentNode.replaceChild(wrap, dateIn);
    var hint = root.querySelector('.jp-hint');

    function fillFrom() {
      fromSel.innerHTML = '<option value="">' + esc(texts.from || 'Choose where you join') + '</option>' + places.map(function (p) {
        return '<option value="' + esc(p) + '"' + (p === state.from ? ' selected' : '') + '>' + esc(p) + '</option>';
      }).join('');
    }
    function legsFor() {
      // Stops after the chosen one on each coach leaving from there that day.
      var out = [];
      calls(state.from).filter(function (c) { return c.date === state.date; }).forEach(function (c) {
        var t = trips.filter(function (x) { return x.code === c.code; })[0];
        t.points.slice(c.i + 1).forEach(function (p, k) {
          if (!out.some(function (o) { return o.l === p.l; })) out.push({ l: p.l, code: c.code, fi: c.i, ti: c.i + 1 + k, ad: p.ad, at: p.at });
        });
      });
      return out;
    }
    // Stops first: every place after the departure on any coach that leaves from there.
    function reachable() {
      var out = [];
      calls(state.from).forEach(function (c) {
        var t = trips.filter(function (x) { return x.code === c.code; })[0];
        t.points.slice(c.i + 1).forEach(function (p) { if (out.indexOf(p.l) < 0) out.push(p.l); });
      });
      // In route order of the first coach that has them all is good enough; keep the first-seen order.
      return out;
    }
    function fillTo() {
      if (stopsFirst) {
        var dests = state.from ? reachable() : [];
        if (dests.indexOf(state.to) < 0) state.to = '';
        toSel.innerHTML = '<option value="">' + esc(dests.length ? (texts.to || 'Choose where you get off') : 'Choose the departure first') + '</option>' + dests.map(function (p) {
          return '<option value="' + esc(p) + '"' + (p === state.to ? ' selected' : '') + '>' + esc(p) + '</option>';
        }).join('');
        toSel.disabled = !dests.length;
        return;
      }
      var legs = state.from && state.date ? legsFor() : [];
      if (!legs.some(function (o) { return o.l === state.to; })) state.to = '';
      toSel.innerHTML = '<option value="">' + (legs.length ? 'Choose where you get off' : 'Choose a date first') + '</option>' + legs.map(function (o) {
        return '<option value="' + esc(o.l) + '" data-i="' + o.ti + '" data-trip="' + esc(o.code) + '" data-from-i="' + o.fi + '"' + (o.l === state.to ? ' selected' : '') + '>' +
          esc(o.l) + (o.ad ? ', ' + esc(nice(o.ad).replace(/ \d{4}$/, '')) + ' around ' + esc(o.at) : '') + '</option>';
      }).join('');
      toSel.disabled = !legs.length;
    }
    function paintDate() {
      hidden.value = state.date;
      var ready = stopsFirst ? state.from && state.to : state.from;
      btn.disabled = !ready;
      var t0 = state.date && available()[state.date];
      btn.textContent = state.date ? nice(state.date) + (t0 ? ', ' + t0[0] : '') : ready ? 'Choose a date' : stopsFirst ? 'Choose both stops first' : 'Choose where you join first';
      btn.classList.toggle('empty', !state.date);
    }
    function emit() {
      if (stopsFirst) {
        var c = state.from && state.to && state.date ? calls(state.from, state.to).filter(function (x) { return x.date === state.date; })[0] : null;
        if (hint) hint.textContent = !state.from ? 'Start with where you join the coach.' : !state.to ? 'Now choose where you get off.' : !state.date ? 'Now choose a date: only the days the coach leaves ' + state.from + ' are offered.' : '';
        if (opts.onChange) opts.onChange({ complete: !!c, code: c ? c.code : null, from: state.from, date: state.date, to: state.to, fromIndex: c ? c.i : null, toIndex: c ? c.j : null });
        return;
      }
      var o = toSel.selectedOptions[0];
      var done = !!(state.from && state.date && state.to && o && o.dataset.trip);
      // The booking form reads the joining stop's position on the coach from data-i.
      var fo = fromSel.selectedOptions[0];
      if (fo) fo.dataset.i = done ? o.dataset.fromI : '';
      if (hint) hint.textContent = !state.from ? 'Start with where you join the coach.' : !state.date ? 'Now choose the date you travel from ' + state.from + '.' : !state.to ? 'Now choose where you get off.' : '';
      if (opts.onChange) opts.onChange({ complete: done, code: done ? o.dataset.trip : null, from: state.from, date: state.date, to: state.to, fromIndex: done ? Number(o.dataset.fromI) : null, toIndex: done ? Number(o.dataset.i) : null });
    }

    // ---------- Calendar ----------
    var shown = null; // first day of the month on show, YYYY-MM
    function available() { var m = {}; if (stopsFirst && !state.to) return m; calls(state.from, stopsFirst ? state.to : null).forEach(function (c) { (m[c.date] = m[c.date] || []).push(c.time); }); return m; }
    function months(av) { var ks = Object.keys(av).sort(), out = []; ks.forEach(function (d) { var m = d.slice(0, 7); if (out.indexOf(m) < 0) out.push(m); }); return out; }
    function drawCal() {
      var av = available(), ms = months(av);
      if (!ms.length) { cal.innerHTML = '<p class="jp-cal-none">No upcoming dates from here.</p>'; return; }
      if (ms.indexOf(shown) < 0) shown = state.date ? state.date.slice(0, 7) : ms[0];
      var y = Number(shown.slice(0, 4)), m = Number(shown.slice(5, 7)), k = ms.indexOf(shown);
      var first = new Date(Date.UTC(y, m - 1, 1)), lead = (first.getUTCDay() + 6) % 7, len = new Date(Date.UTC(y, m, 0)).getUTCDate();
      var cells = '';
      for (var i = 0; i < lead; i++) cells += '<span></span>';
      for (var d = 1; d <= len; d++) {
        var iso = shown + '-' + String(d).padStart(2, '0');
        cells += av[iso]
          ? '<button type="button" class="jp-day' + (iso === state.date ? ' on' : '') + '" data-date="' + iso + '" aria-label="' + esc(nice(iso, true)) + ', departs ' + esc(av[iso].join(' and ')) + '">' + d + '<small>' + esc(av[iso][0]) + '</small></button>'
          : '<span class="jp-off">' + d + '</span>';
      }
      cal.innerHTML = '<div class="jp-cal-head">' +
        '<button type="button" class="jp-nav" data-step="-1" aria-label="Earlier month"' + (k > 0 ? '' : ' disabled') + '>‹</button>' +
        '<strong>' + MONTHS[m - 1] + ' ' + y + '</strong>' +
        '<button type="button" class="jp-nav" data-step="1" aria-label="Later month"' + (k < ms.length - 1 ? '' : ' disabled') + '>›</button></div>' +
        '<div class="jp-grid">' + WEEKDAYS.map(function (w) { return '<span class="jp-wd">' + w + '</span>'; }).join('') + cells + '</div>' +
        '<p class="jp-cal-foot">' + (stopsFirst ? 'The coach leaves ' + esc(state.from) + ' for ' + esc(state.to) + ' on the highlighted days, at the time shown.' : 'The coach calls at ' + esc(state.from) + ' on the highlighted days.') + ' <button type="button" class="link jp-close">Close</button></p>';
    }
    function openCal() {
      if (!state.from || (stopsFirst && !state.to)) return;
      drawCal(); cal.hidden = false; btn.setAttribute('aria-expanded', 'true');
      var f = cal.querySelector('.jp-day.on') || cal.querySelector('.jp-day');
      if (f) f.focus();
    }
    function closeCal(focusBtn) { if (cal.hidden) return; cal.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (focusBtn) btn.focus(); }
    btn.addEventListener('click', function () { if (cal.hidden) openCal(); else closeCal(); });
    cal.addEventListener('click', function (e) {
      e.stopPropagation(); // the calendar redraws, so the click target may no longer be in it
      var t = e.target.closest('button');
      if (!t) return;
      if (t.classList.contains('jp-nav')) { var ms = months(available()); shown = ms[ms.indexOf(shown) + Number(t.dataset.step)] || shown; drawCal(); var n = cal.querySelector('.jp-nav[data-step="' + t.dataset.step + '"]'); if (n && !n.disabled) n.focus(); return; }
      if (t.classList.contains('jp-close')) return closeCal(true);
      if (t.dataset.date) {
        state.date = t.dataset.date; closeCal(false); paintDate(); if (!stopsFirst) fillTo(); emit();
        if (!state.to) toSel.focus(); else btn.focus();
      }
    });
    document.addEventListener('click', function (e) { if (!cal.hidden && !wrap.contains(e.target)) closeCal(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !cal.hidden) closeCal(true); });

    // Stops first: a date stays chosen only while a coach still leaves that day for the new stops.
    function stopsChanged(openIfNeeded) {
      fillTo();
      if (state.date && !available()[state.date]) state.date = '';
      var ds = Object.keys(available());
      if (!state.date && ds.length === 1) state.date = ds[0];
      paintDate(); emit();
      if (openIfNeeded && state.from && state.to && !state.date) openCal();
    }
    fromSel.addEventListener('change', function () {
      if (stopsFirst) { state.from = fromSel.value; stopsChanged(false); if (state.from && !state.to) toSel.focus(); return; }
      state.from = fromSel.value; state.date = ''; state.to = '';
      // One date only: choose it straight away.
      var ds = Object.keys(available());
      if (ds.length === 1) state.date = ds[0];
      paintDate(); fillTo(); emit();
      if (state.from && !state.date) openCal();
      else if (state.date) toSel.focus();
    });
    toSel.addEventListener('change', function () {
      state.to = toSel.value;
      if (stopsFirst) return stopsChanged(true);
      emit();
    });

    // Start from what the page was given (e.g. a trip page opened with ?from=&to=), if it's valid.
    if (opts.from && places.indexOf(opts.from) >= 0) {
      state.from = opts.from;
      if (stopsFirst) {
        state.to = opts.to || '';
        if (reachable().indexOf(state.to) < 0) state.to = '';
        if (opts.date && available()[opts.date]) state.date = opts.date;
      } else {
        var av = available();
        if (opts.date && av[opts.date]) state.date = opts.date;
        if (state.date && opts.to) state.to = opts.to;
      }
    }
    fillFrom(); paintDate(); fillTo(); emit();
    return {
      state: state,
      // Swap departure and destination (home page ⇄ button), keeping the date if a coach still fits.
      swap: function () {
        var f = state.to, t = state.from;
        state.from = places.indexOf(f) >= 0 ? f : ''; state.to = t;
        fillFrom(); fillTo();
        if (state.date && !available()[state.date]) state.date = '';
        paintDate(); emit();
      },
    };
  }
  window.CTJourney = { mount: mount };
})();
