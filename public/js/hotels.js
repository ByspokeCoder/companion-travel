/* Overnight hotels (Andrew, 17-18 Dec 2026). A journey that stays overnight at Castellón de la Plana or
 * Clermont-Ferrand asks the customer, once they have said how many people are travelling, how many
 * single and double rooms they need and which hotel they want each night; the rooms are added to the
 * price. Prices are per night, breakfast included, with summer and winter rates. The listed price is a
 * single room; a double (one double bed) or twin (two single beds) costs 20% more (Andrew, 18 Dec 2026). The hotels page (public/hotels.html) shows the same hotels.
 * One copy shared by the server (lib/booking.js, routes/booking.js) and the GitHub Pages demo. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CTHotels = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Summer prices for nights from 1 May to 31 October (Andrew, 18 Dec 2026); winter for the rest.
  const SUMMER_MONTHS = { from: 5, to: 10 };
  const HOTELS = {
    'castellon de la plana': [
      { id: 'nh-mindoro', name: 'NH Castellón Mindoro', area: 'City centre', img: 'img/hotels/nh-mindoro-2.jpg', summer: 7000, winter: 5200, perks: ['Breakfast included', 'Pets stay in your room', 'Bar and lounge'] },
      { id: 'silken-turcosa', name: 'Silken Turcosa', area: 'By the port, on the sea promenade', img: 'img/hotels/silken-turcosa-2.jpg', summer: 8600, winter: 5500, perks: ['Breakfast included', 'Pets stay in your room', 'Sea promenade for walks'] },
    ],
    'clermont-ferrand': [
      { id: 'ibis-sud-herbet', name: 'ibis Clermont-Ferrand Sud Herbet', area: 'South Clermont-Ferrand', img: 'img/hotels/ibis-clermont-1.jpg', summer: 5500, winter: 3800, perks: ['Breakfast included', 'Pets stay in your room', 'Air conditioning'] },
      { id: 'kyriad-eco-estaing', name: 'Kyriad ECO Clermont-Ferrand Estaing', area: 'Clermont-Ferrand', img: 'img/hotels/kyriad-clermont-2.jpg', summer: 5400, winter: 4500, perks: ['Breakfast included', 'Pets stay in your room', 'Outdoor terrace'] },
    ],
  };
  const key = (s) => String(s || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const euros = (c) => '€' + (c / 100).toFixed(2).replace(/\.00$/, '');
  /** The hotels to choose from at a stop ([] where there are none). */
  function list(stop) { return HOTELS[key(stop)] || []; }
  function find(stop, id) { return list(stop).filter(h => h.id === id)[0] || null; }
  /** 'summer' or 'winter' for a night starting on a YYYY-MM-DD date. */
  function season(iso) {
    const m = Number(String(iso || '').slice(5, 7));
    return m >= SUMMER_MONTHS.from && m <= SUMMER_MONTHS.to ? 'summer' : 'winter';
  }
  const SHARED_EXTRA_PERCENT = 20;
  /** Price of one room for the night starting on `iso`, in cents. kind: 'single' (default), 'double' or 'twin'. */
  function nightPrice(hotel, iso, kind) {
    const base = hotel[season(iso)];
    return kind === 'double' || kind === 'twin' ? Math.round(base * (100 + SHARED_EXTRA_PERCENT) / 100) : base;
  }
  const KINDS = ['double', 'twin', 'single'];
  const SLEEPS = { single: 1, double: 2, twin: 2 };
  /** A sensible start: a double for every two people, and a single for anyone left. */
  function defaultRooms(people) { const n = Math.max(1, people || 1); return { single: n % 2, double: Math.floor(n / 2), twin: 0 }; }
  /** Rooms must sleep everyone (a single sleeps 1, a double 2), with nobody's room left empty. */
  function checkRooms(rooms, people) {
    const r = {};
    KINDS.forEach(k => { r[k] = Math.max(0, Math.floor(Number(rooms && rooms[k]) || 0)); });
    r.together = !!(rooms && (rooms.together === true || rooms.together === 'yes'));
    const n = Math.max(1, people || 1), beds = KINDS.reduce((t, k) => t + SLEEPS[k] * r[k], 0), count = KINDS.reduce((t, k) => t + r[k], 0);
    if (!count) return { ok: false, error: 'Please choose how many hotel rooms you need.' };
    if (beds < n) return { ok: false, error: `Your rooms sleep ${beds} but ${n} people are travelling. Please add a room.` };
    if (count > n) return { ok: false, error: `That is more rooms than people travelling (${n}). Please choose fewer rooms.` };
    return { ok: true, value: r };
  }
  function roomsText(r) {
    return KINDS.filter(k => r[k]).map(k => r[k] + ' ' + k + (r[k] === 1 ? ' room' : ' rooms')).join(', ') +
      (r.together && KINDS.reduce((t, k) => t + (r[k] || 0), 0) > 1 ? ', together if possible' : '');
  }
  /** One night's price for the rooms chosen. */
  function roomsPrice(hotel, iso, r) { return KINDS.reduce((sum, k) => sum + (r[k] || 0) * nightPrice(hotel, iso, k), 0); }
  const fmtNight = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso || '')
    ? new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '')
    : '';

  /**
   * The overnight stops on a route: points where the coach arrives one day and leaves the next.
   * points: [{ location, arriveDate, date }] in route order. Returns [{ i, location, date }], date = the night.
   */
  function overnights(points) {
    const out = [];
    points.forEach((p, i) => { if (p.arriveDate && p.date && p.arriveDate < p.date && list(p.location).length) out.push({ i, location: p.location, date: p.arriveDate }); });
    return out;
  }
  /** The nights a customer travelling from point index a to b spends on the way (they join after, or leave before, the others). */
  function nightsFor(all, a, b) { return all.filter(n => n.i > a && n.i < b); }

  /** One price line per night: { qty: null, label, unit, amount } (cents), like the fare lines but with no count. */
  function line(n, hotel, r) {
    const amount = roomsPrice(hotel, n.date, r);
    return { qty: null, label: `${hotel.name}, ${n.location}, night of ${fmtNight(n.date)}: ${roomsText(r)}`, unit: amount, amount };
  }

  /**
   * Check the customer's choices for the nights on their journey.
   * chosen: { [point index]: hotel id }. Returns { ok, error } or { ok, value: [{ i, stop, date, hotel_id, hotel_name, cents }] }.
   */
  function choose(nights, chosen, required, rooms, people) {
    const value = [];
    if (!nights.length) return { ok: true, value };
    let r = defaultRooms(people);
    if (rooms && KINDS.some(k => rooms[k] != null)) {
      const c = checkRooms(rooms, people);
      if (!c.ok) return c;
      r = c.value;
    }
    for (const n of nights) {
      const h = find(n.location, chosen && chosen[n.i]);
      if (!h) {
        if (required) return { ok: false, error: `Please choose a hotel for your night in ${n.location}.` };
        continue;
      }
      value.push({ i: n.i, stop: n.location, date: n.date, hotel_id: h.id, hotel_name: h.name, single: r.single, double: r.double, twin: r.twin, together: r.together, cents: roomsPrice(h, n.date, r) });
    }
    return { ok: true, value };
  }
  /** Price lines for saved choices (from choose()). */
  function savedLines(saved) {
    return (saved || []).map(s => ({ qty: null, label: `${s.hotel_name}, ${s.stop}, night of ${fmtNight(s.date)}` + (s.single != null ? ': ' + roomsText(s) : ''), unit: s.cents, amount: s.cents }));
  }

  // ---------- Browser: the "Your hotel" step of the booking form ----------
  // Comes after "Who's travelling". The form carries data-overnights (overnights() as JSON) and has
  // #from_stop / #to_stop selects whose options carry data-i; the step's body has <div id="ck-hotels">.
  // imgBase is the path to the site root.
  const MAX_ROOMS = 6;
  function roomsHtml(r) {
    const sel = (k, label, hint) => '<label class="hotel-room"><span><b>' + label + '</b><small>' + hint + '</small></span><select name="rooms_' + k + '" class="rooms-' + k + '">' +
      Array.from({ length: MAX_ROOMS + 1 }, (_, n) => '<option value="' + n + '"' + (Number(r[k]) === n ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label>';
    return '<fieldset class="hotel-rooms"><legend><strong>Rooms</strong> <small>The same rooms each night. Double and twin rooms cost ' + SHARED_EXTRA_PERCENT + '% more than a single.</small></legend>' +
      '<div class="hotel-room-row">' + sel('double', 'Double rooms', 'One double bed, sleeps 2') + sel('twin', 'Twin rooms', 'Two single beds, sleeps 2') + sel('single', 'Single rooms', 'Sleeps 1') + '</div>' +
      '<p class="hint rooms-note" aria-live="polite"></p>' +
      // Families (Andrew, 18 Dec 2026): e.g. parents in a double and a child in a single, next to each other.
      '<label class="check rooms-together"><input type="checkbox" name="rooms_together" value="yes"' + (r.together ? ' checked' : '') + '>' +
      '<span>Keep our rooms together. We ask the hotel for connecting rooms, or rooms next to each other, for example parents in a double and a child in a single. We can\'t guarantee it, but we always ask.</span></label></fieldset>';
  }
  function priceHtml(h, iso) {
    return '<strong>' + euros(nightPrice(h, iso, 'single')) + '</strong><small>single · ' + euros(nightPrice(h, iso, 'double')) + ' double or twin, per night</small>';
  }
  function nightsHtml(nights, chosen, imgBase) {
    if (!nights.length) return '<p class="hint">Your journey has no overnight stay.</p>';
    return '<p class="hint">Your journey includes ' + (nights.length === 1 ? 'an overnight stay' : nights.length + ' overnight stays') +
      '. Choose a pet-friendly hotel for each night. Breakfast is included, and your pet stays in your room with you.</p>' + nights.map(n => '<fieldset class="hotel-pick" data-night="' + n.i + '"><legend><strong>' + esc(n.location) + '</strong> <small>Night of ' + esc(fmtNight(n.date)) + ' · ' + season(n.date) + ' price</small></legend>' +
        '<div class="hotel-opts">' + list(n.location).map(h => '<label class="hotel-opt"><input type="radio" name="hotel_' + n.i + '" value="' + esc(h.id) + '"' + (chosen[n.i] === h.id ? ' checked' : '') + '>' +
          // Photos load straight away (the step is often hidden while the page loads), with a version so a stale copy isn't reused.
          '<img src="' + esc((imgBase || '') + h.img) + '?v=2" alt="' + esc(h.name) + '" width="88" height="88">' +
          '<span class="hotel-opt-body"><b>' + esc(h.name) + '</b><small>' + esc(h.area) + '</small></span>' +
          '<span class="hotel-opt-price">' + priceHtml(h, n.date) + '</span></label>').join('') +
        '</div></fieldset>').join('') +
      '<p class="hint">See photos of every hotel on our <a href="' + esc((imgBase || '') + 'hotels.html') + '" target="_blank" rel="noopener">hotels page</a> (opens in a new tab).</p>';
  }
  /** The whole step body (also the server's page without JavaScript). */
  function pickerHtml(nights, chosen, imgBase, rooms) {
    return roomsHtml(rooms || defaultRooms(1)) + '<div class="hotel-nights">' + nightsHtml(nights, chosen, imgBase) + '</div>';
  }
  function idx(sel) { const o = sel && sel.selectedOptions && sel.selectedOptions[0]; return o && o.dataset.i != null ? Number(o.dataset.i) : null; }
  /** The nights on the journey chosen in the form right now. */
  function needed(form) {
    const all = JSON.parse(form.dataset.overnights || '[]');
    const a = idx(form.querySelector('#from_stop')), b = idx(form.querySelector('#to_stop'));
    return a == null || b == null ? [] : nightsFor(all, a, b);
  }
  function chosenIn(form) {
    const out = {};
    Array.prototype.forEach.call(form.querySelectorAll('input[type="radio"][name^="hotel_"]:checked'), r => { out[r.name.slice(6)] = r.value; });
    return out;
  }
  /** People travelling: the traveller forms shown (the quote step sets how many). */
  function peopleIn(form) { return Math.max(1, form.querySelectorAll('fieldset.passenger:not([hidden])').length); }
  function roomsIn(form) {
    const g = (k) => { const el = form.querySelector('select[name="rooms_' + k + '"]'); return el ? Number(el.value) : 0; };
    const t = form.querySelector('input[name="rooms_together"]');
    return { single: g('single'), double: g('double'), twin: g('twin'), together: !!(t && t.checked) };
  }
  /** Price lines for the hotels chosen in the form. */
  function formLines(form) {
    const c = chosenIn(form), r = checkRooms(roomsIn(form), peopleIn(form));
    if (!r.ok) return [];
    return needed(form).map(n => { const h = find(n.location, c[n.i]); return h ? line(n, h, r.value) : null; }).filter(Boolean);
  }
  /** Draws the choices, and draws the nights again when the journey changes which nights it includes. */
  function mount(form, opts) {
    const box = form.querySelector('#ck-hotels');
    if (!box) return;
    const base = (opts && opts.imgBase) || '';
    const given = opts && opts.rooms && KINDS.some(k => opts.rooms[k] != null);
    let memo = Object.assign({}, (opts && opts.chosen) || {}), drawn = null, touched = !!given, people = peopleIn(form);
    box.innerHTML = pickerHtml([], {}, base, given ? opts.rooms : defaultRooms(people));
    const nightsBox = box.querySelector('.hotel-nights'), note = box.querySelector('.rooms-note');
    box.addEventListener('change', (e) => { if (/^rooms_/.test(e.target.name || '')) touched = true; });
    function draw() {
      // Until the customer changes the rooms, they follow the number of people: a double per two, a single for one left.
      const n = peopleIn(form);
      if (!touched && n !== people) {
        const d = defaultRooms(n);
        KINDS.forEach(k => { const el = box.querySelector('select[name="rooms_' + k + '"]'); if (el) el.value = String(d[k]); });
      }
      people = n;
      const r = roomsIn(form), beds = KINDS.reduce((t, k) => t + SLEEPS[k] * r[k], 0);
      note.textContent = 'These rooms sleep ' + beds + (beds === 1 ? ' person' : ' people') + '; ' + n + (n === 1 ? ' person is' : ' people are') + ' travelling.';
      note.classList.toggle('id-warn', !checkRooms(r, n).ok);
      const tg = box.querySelector('.rooms-together'); if (tg) tg.hidden = KINDS.reduce((t, k) => t + r[k], 0) < 2;
      const nights = needed(form), sig = JSON.stringify(nights);
      if (sig === drawn) return;
      Object.assign(memo, chosenIn(form));
      nightsBox.innerHTML = nightsHtml(nights, memo, base);
      drawn = sig;
    }
    form.addEventListener('change', draw);
    form.addEventListener('click', () => setTimeout(draw, 0)); // the quote's + and − buttons change the people
    draw();
  }
  /** One-line summary of the choices, for the folded step. */
  function summary(form) {
    const c = chosenIn(form), r = roomsIn(form);
    return roomsText(r) + ' · ' + needed(form).map(n => { const h = find(n.location, c[n.i]); return n.location + ': ' + (h ? h.name : 'not chosen'); }).join(' · ');
  }
  /** An error message if the rooms don't suit the travellers or a night has no hotel yet, else null. */
  function missing(form) {
    if (!needed(form).length) return null;
    const r = checkRooms(roomsIn(form), peopleIn(form));
    if (!r.ok) return r.error;
    const c = chosenIn(form), n = needed(form).filter(x => !find(x.location, c[x.i]))[0];
    return n ? 'Please choose a hotel for your night in ' + n.location + '.' : null;
  }

  return { SUMMER_MONTHS, SHARED_EXTRA_PERCENT, HOTELS, list, find, season, nightPrice, defaultRooms, checkRooms, roomsText, roomsPrice, overnights, nightsFor, choose, savedLines, line, pickerHtml, needed, formLines, mount, summary, missing, fmtNight };
}));
