/* Overnight hotels (Andrew, 17-18 Dec 2026). A journey that stays overnight at Castellón de la Plana or
 * Clermont-Ferrand asks the customer to choose a hotel for each night, early in the booking, and the
 * room is added to the price. Prices are per room, per night, breakfast included, with summer and
 * winter rates. The hotels page (public/hotels.html) shows the same hotels.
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
  /** Price of one room for the night starting on `iso`, in cents. */
  function nightPrice(hotel, iso) { return hotel[season(iso)]; }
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

  /** One price line per night: { qty, label, unit, amount } (cents), like the fare lines. */
  function line(n, hotel) {
    const amount = nightPrice(hotel, n.date);
    return { qty: 1, label: `Hotel room, ${hotel.name}, ${n.location}, night of ${fmtNight(n.date)}`, unit: amount, amount };
  }

  /**
   * Check the customer's choices for the nights on their journey.
   * chosen: { [point index]: hotel id }. Returns { ok, error } or { ok, value: [{ i, stop, date, hotel_id, hotel_name, cents }] }.
   */
  function choose(nights, chosen, required) {
    const value = [];
    for (const n of nights) {
      const h = find(n.location, chosen && chosen[n.i]);
      if (!h) {
        if (required) return { ok: false, error: `Please choose a hotel for your night in ${n.location}.` };
        continue;
      }
      value.push({ i: n.i, stop: n.location, date: n.date, hotel_id: h.id, hotel_name: h.name, cents: nightPrice(h, n.date) });
    }
    return { ok: true, value };
  }
  /** Price lines for saved choices (from choose()). */
  function savedLines(saved) {
    return (saved || []).map(s => ({ qty: 1, label: `Hotel room, ${s.hotel_name}, ${s.stop}, night of ${fmtNight(s.date)}`, unit: s.cents, amount: s.cents }));
  }

  // ---------- Browser: the "Your hotel" step of the booking form ----------
  // The form carries data-overnights (overnights() as JSON) and has #from_stop / #to_stop selects whose
  // options carry data-i. The step's body has <div id="ck-hotels">. imgBase is the path to the site root.
  function pickerHtml(nights, chosen, imgBase) {
    if (!nights.length) return '<p class="hint">Your journey has no overnight stay.</p>';
    return '<p class="hint">Your journey includes ' + (nights.length === 1 ? 'an overnight stay' : nights.length + ' overnight stays') +
      '. Choose a pet-friendly hotel for each night. Prices are per room, per night, with breakfast included, and your pet stays in your room with you.</p>' +
      nights.map(n => '<fieldset class="hotel-pick" data-night="' + n.i + '"><legend><strong>' + esc(n.location) + '</strong> <small>Night of ' + esc(fmtNight(n.date)) + ' · ' + season(n.date) + ' price</small></legend>' +
        '<div class="hotel-opts">' + list(n.location).map(h => '<label class="hotel-opt"><input type="radio" name="hotel_' + n.i + '" value="' + esc(h.id) + '"' + (chosen[n.i] === h.id ? ' checked' : '') + '>' +
          '<img src="' + esc((imgBase || '') + h.img) + '" alt="" loading="lazy">' +
          '<span class="hotel-opt-body"><b>' + esc(h.name) + '</b><small>' + esc(h.area) + '</small>' +
          '<span class="hotel-opt-perks">' + h.perks.map(p => '<i>' + esc(p) + '</i>').join('') + '</span></span>' +
          '<span class="hotel-opt-price"><strong>' + euros(nightPrice(h, n.date)) + '</strong><small>per night</small></span></label>').join('') +
        '</div></fieldset>').join('') +
      '<p class="hint">See photos of every hotel on our <a href="' + esc((imgBase || '') + 'hotels.html') + '" target="_blank" rel="noopener">hotels page</a>.</p>';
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
  /** Price lines for the hotels chosen in the form. */
  function formLines(form) {
    const c = chosenIn(form);
    return needed(form).map(n => { const h = find(n.location, c[n.i]); return h ? line(n, h) : null; }).filter(Boolean);
  }
  /** Draws the choices, and draws them again when the journey changes which nights it includes. */
  function mount(form, opts) {
    const box = form.querySelector('#ck-hotels');
    if (!box) return;
    const base = (opts && opts.imgBase) || '';
    let memo = Object.assign({}, (opts && opts.chosen) || {}), drawn = null;
    function draw() {
      const nights = needed(form), sig = JSON.stringify(nights);
      if (sig === drawn) return;
      Object.assign(memo, chosenIn(form));
      box.innerHTML = pickerHtml(nights, memo, base);
      drawn = sig;
    }
    form.addEventListener('change', draw);
    draw();
  }
  /** One-line summary of the choices, for the folded step. */
  function summary(form) {
    const c = chosenIn(form);
    return needed(form).map(n => { const h = find(n.location, c[n.i]); return n.location + ': ' + (h ? h.name : 'not chosen'); }).join(' · ');
  }
  /** An error message if a night on the journey has no hotel yet, else null. */
  function missing(form) {
    const c = chosenIn(form), n = needed(form).filter(x => !find(x.location, c[x.i]))[0];
    return n ? 'Please choose a hotel for your night in ' + n.location + '.' : null;
  }

  return { SUMMER_MONTHS, HOTELS, list, find, season, nightPrice, overnights, nightsFor, choose, savedLines, line, pickerHtml, needed, formLines, mount, summary, missing, fmtNight };
}));
