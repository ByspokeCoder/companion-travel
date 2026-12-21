'use strict';
// Public booking pages and JSON API.
//   GET  /book                          journey picker: departure, then date, then destination
//   GET  /api/journeys                  open coaches with dated stops (for the journey picker)
//   GET  /trips                         upcoming trips
//   GET  /trips/:code                   seat map + booking form
//   POST /trips/:code/book              create booking (form)
//   GET  /booking                       find my booking (reference + email)
//   POST /booking/find
//   GET  /booking/:ref?t=TOKEN          booking confirmation / manage
//   GET  /booking/:ref/boarding-pass.pdf?t=TOKEN
//   GET  /booking/:ref/confirmed?t=TOKEN booking confirmation (last step of the flow)
//   GET  /pay/:ref?t=TOKEN, POST        test card checkout (only when PAYMENT_PROVIDER=demo)
//   GET  /api/trips, GET /api/trips/:code, POST /api/bookings

const express = require('express');
const B = require('../lib/booking');
const payments = require('../lib/payments');
const { renderBoardingPasses } = require('../lib/boardingPass');
const { documentStatus } = require('../lib/documentsGate');
const { bookingChecklist } = require('../lib/requirements');
const { html, raw, layout, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');
const itin = require('../lib/itinerary');
const A = require('../lib/accounts');
const P = require('../lib/phone');
const IDS = require('../public/js/countries');
const TERMS = require('../public/js/terms');
const HOTELS = require('../public/js/hotels');
const views = require('./views');
const { statusBadge, tripSummary, dayDate, documentsCardHtml, stepsHtml } = views;

function itineraryHtml(t) {
  const days = itin.parse(t.itinerary);
  if (!days.length) return '';
  return html`<section class="bk-itin">
    <h2>Your journey</h2>
    <div class="itin-days">${days.map(d => html`<div class="card itin-day">
      <h3>Day ${d.day} <small>${dayDate(t, d.day)}</small></h3>
      <ol>${d.stops.map(s => html`<li class="itin-stop itin-${/overnight/i.test(s.activity) ? 'night' : /depart|arrive/i.test(s.activity) ? 'end' : /lunch/i.test(s.activity) ? 'lunch' : 'stop'}">
        <span class="itin-time">${s.time}${s.until ? `–${s.until}` : ''}</span>
        <span class="itin-place">${s.location}</span>
        <span class="itin-what">${s.activity}</span></li>`)}</ol>
    </div>`)}</div>
    <p class="hint">Times are local: Spain and France are one hour ahead of the UK.</p>
  </section>`;
}


const money = B.formatMoney;

function seatMapHtml(map, { interactive = false, mine = new Set() } = {}) {
  return html`<div class="seatmap" aria-label="Seat map">
    <div class="seatmap-front">Upper deck · front of coach</div>
    ${map.rows.map(r => html`<div class="seat-row">
      <span class="row-no">${r.row}</span>
      ${r.cells.map(c => c.stairs ? raw('<span class="seat-stairs" title="Stairs">Stairs</span>') : c.noSeat ? raw('<span class="seat-none" title="No seat"></span>') : c.aisle ? raw('<span class="aisle"></span>') : html`<button type="button"
        class="seat${c.available === false ? ' taken' : ''}${mine.has(c.label) ? ' mine' : ''}"
        data-seat="${c.label}" ${c.available === false || !interactive ? raw('disabled') : ''}
        title="Seat ${c.label}${c.available === false ? ' (taken)' : ''}">${c.label}</button>`)}
    </div>`)}
    <div class="seat-legend">
      <span><i class="seat demo"></i> Available</span>
      <span><i class="seat demo taken"></i> Taken</span>
      <span><i class="seat demo mine"></i> Your choice</span>
    </div>
  </div>`;
}

/**
 * Lower deck bay map, laid out like Sheet 2 of the coach drawing (both sides seen from the aisle,
 * rear on the left, front on the right), showing which bays are taken. On the booking page
 * (interactive) a bay can be clicked to give it to the highlighted pet; public/js/booking.js
 * greys out bays that don't suit that pet.
 */
const SIZE_SHORT = { small: 'S', medium: 'M', large: 'L' };
function bayMapHtml(map, { interactive = false } = {}) {
  const byLabel = new Map(map.kennels.map(k => [k.label, k]));
  const bayBtn = (k, w) => html`<button type="button"
        class="bay k-${k.size}${k.available ? '' : ' taken'}" data-bay="${k.label}" data-size="${k.size}" ${w ? raw(`style="flex:${w} 1 0"`) : ''}
        ${!k.available || !interactive ? raw('disabled') : ''} title="${k.label}${k.available ? '' : ' (taken)'}"
        aria-label="${k.label}, ${k.size}${k.available ? '' : ', taken'}"><b>${k.label.replace(/^Bay /, '')}</b><small>${SIZE_SHORT[k.size]}</small></button>`;
  const body = B.usesElevation(map.kennels)
    ? html`<p class="hint bay-swipe">Swipe sideways to see every bay.</p><div class="bay-scroll"><div class="bay-deck">
        <div class="bay-ends"><span>Rear</span><span>Front</span></div>
        ${B.BAY_ELEVATION.map(side => html`<div class="bay-side"><div class="bay-side-head">${side.side}</div>
          ${side.rows.map(r => html`<div class="bay-tier ${r.tier === 'Floor tier' ? 'floor' : 'upper'}" aria-label="${side.side}, ${r.tier.toLowerCase()}">
            ${r.cells.map(c => c.fixed ? html`<span class="bay-fixed" style="flex:${c.w} 1 0">${c.fixed}</span>` : bayBtn(byLabel.get(`Bay ${c.bay}`), c.w))}
          </div>`)}
        </div>`)}
      </div></div>`
    : html`${[...B.DOG_SIZES].reverse().filter(s => map.kennelsBySize[s].total).map(s => html`<div class="bay-tier bay-grid">${map.kennels.filter(k => k.size === s).map(k => bayBtn(k))}</div>`)}`;
  return html`<div class="baymap" id="baymap" aria-label="Pet bay map">
    ${interactive ? html`<p class="bay-status" id="bay-status" aria-live="polite">Add a pet to a passenger to choose its bay.</p>` : ''}
    ${body}
    <ul class="bay-sizes">${[...B.DOG_SIZES].reverse().filter(s => map.kennelsBySize[s].total).map(s => html`<li><b>${SIZE_SHORT[s]}</b> ${B.SIZE_LABEL[s]}: ${map.kennelsBySize[s].available} of ${map.kennelsBySize[s].total} free</li>`)}</ul>
    <div class="seat-legend">
      <span><i class="bay demo"></i> Free</span>
      <span><i class="bay demo taken"></i> Taken</span>
      <span><i class="bay demo mine"></i> Your choice</span>
      ${interactive ? html`<span><i class="bay demo off"></i> Not for this pet</span>` : ''}
    </div>
  </div>`;
}

/** Bay map for the admin trip page (read only). */
function kennelPanelHtml(trip, map) {
  return html`<div class="kennels"><h3>Lower deck pet bays</h3>${bayMapHtml(map)}</div>`;
}

/** Fares by how far you travel: the trip's three price bands. */
function faresTableHtml(trip) {
  const bands = B.fareBands(trip);
  return html`<div class="tbl-wrap"><table class="tbl fares-tbl"><thead><tr><th>Ticket</th>${bands.map((b, i) => html`<th>Band ${i + 1}<br><small>${b.label}</small></th>`)}</tr></thead><tbody>
    <tr><td>Person</td>${bands.map(b => html`<td>${money(b.fares.person)}</td>`)}</tr>
    <tr><td>Pet 1–19 kg</td>${bands.map(b => html`<td>${money(b.fares.petSmall)}</td>`)}</tr>
    <tr><td>Pet 20–50 kg</td>${bands.map(b => html`<td>${money(b.fares.petLarge)}</td>`)}</tr>
  </tbody></table></div>`;
}

function dogFields(i, j, v, map) {
  const k = (f) => `p${i}_d${j}_${f}`;
  const shown = !!(v(`d${j}_name`) || v(`d${j}_size`));
  const other = v(`d${j}_species`) === 'other';
  return html`<div class="dog-fields pet-slot" data-pet="${j}" ${shown ? '' : raw('hidden')}>
    <div class="slot-head"><p class="dog-title">Pet ${j + 1}</p><button type="button" class="link remove-pet">Remove</button></div>
    <div class="grid4">
      <label>Name<input name="${k('name')}" value="${v(`d${j}_name`)}"></label>
      <label>Animal<select name="${k('species')}">
        ${[['dog', 'Dog'], ['cat', 'Cat'], ['other', 'Other']].map(([val, label]) => html`<option value="${val}" ${(v(`d${j}_species`) || 'dog') === val ? raw('selected') : ''}>${label}</option>`)}
      </select></label>
      <label><span class="breed-label">${other ? 'What animal?' : 'Breed'}</span><input name="${k('breed')}" value="${v(`d${j}_breed`)}" placeholder="${other ? 'e.g. rabbit' : 'optional'}"></label>
      <label>Weight<select name="${k('size')}" class="dog-size">
        <option value="">Choose</option>
        ${B.WEIGHT_CHOICES.map(([s, label]) => html`<option value="${s}" ${v(`d${j}_size`) === s ? raw('selected') : ''}>${label}</option>`)}
      </select></label>
    </div>
    <label class="bay-pick">Bay<select name="${k('bay')}" class="bay-select">
      <option value="">Automatic: best free bay for its weight</option>
      ${map.kennels.filter(b => b.available).map(b => html`<option value="${b.label}" data-size="${b.size}" ${v(`d${j}_bay`) === b.label ? raw('selected') : ''}>${b.label} (${b.size})</option>`)}
    </select></label>
  </div>`;
}

/** A passenger's name from the form: First name + Last name (Andrew, 9 Dec 2026), or the older single p{i}_name. */
function paxName(body, i) {
  const first = body[`p${i}_first`], last = body[`p${i}_last`];
  if (first === undefined && last === undefined) return body[`p${i}_name`];
  return [first, last].map(x => String(x || '').trim()).filter(Boolean).join(' ');
}
/** First and last name to show in the form: as typed, or split from a stored full name. */
function nameParts(values, i) {
  if (values[`p${i}_first`] !== undefined || values[`p${i}_last`] !== undefined) return { first: values[`p${i}_first`] || '', last: values[`p${i}_last`] || '' };
  const full = String(values[`p${i}_name`] || '').trim(), k = full.indexOf(' ');
  return k < 0 ? { first: full, last: '' } : { first: full.slice(0, k), last: full.slice(k + 1) };
}

function passengerFieldset(i, map, values = {}) {
  const v = (k) => values[`p${i}_${k}`] || '';
  const nm = nameParts(values, i);
  const seats = map.rows.flatMap(r => r.cells.filter(c => !c.aisle && c.available));
  // Passenger 1 always shows; others appear with "+ Add another passenger" (or when already filled in).
  const shown = i === 0 || !!(nm.first || nm.last || v('seat') || v('d0_name'));
  return html`<fieldset class="card passenger" data-index="${i}" ${shown ? '' : raw('hidden')}>
    <legend>${i === 0 ? 'Passenger 1 (you)' : `Passenger ${i + 1}`}</legend>
    ${i > 0 ? html`<button type="button" class="link remove-pax">Remove passenger</button>` : ''}
    <div class="grid3 pax-names">
      <label>First name<input name="p${i}_first" value="${nm.first}" autocomplete="${i === 0 ? 'given-name' : 'off'}" ${i === 0 ? raw('required') : ''}></label>
      <label>Last name<input name="p${i}_last" value="${nm.last}" autocomplete="${i === 0 ? 'family-name' : 'off'}" ${i === 0 ? raw('required') : ''}></label>
      <label>Seat<select name="p${i}_seat" class="seat-select">
        <option value="">Random seat</option>
        ${seats.map(s => html`<option value="${s.label}" ${v('seat') === s.label ? raw('selected') : ''}>${s.label}</option>`)}
      </select></label>
    </div>
    ${raw(IDS.idFieldsHtml(i, values))}
    ${Array.from({ length: B.MAX_DOGS_PER_PASSENGER }, (_, j) => dogFields(i, j, v, map))}
    <button type="button" class="btn btn-light btn-small add-pet">+ Add a pet</button>
  </fieldset>`;
}

function formToRequest(body) {
  const passengers = [];
  for (let i = 0; i < B.MAX_PASSENGERS; i++) {
    const dogs = [];
    for (let j = 0; j < B.MAX_DOGS_PER_PASSENGER; j++) {
      const f = (k) => body[`p${i}_d${j}_${k}`];
      dogs.push({ name: f('name'), species: f('species'), breed: f('breed'), size: f('size'), bay: f('bay') });
    }
    passengers.push({ name: paxName(body, i), seat: body[`p${i}_seat`], dogs,
      id_type: body[`p${i}_id_type`], id_number: body[`p${i}_id_number`], id_expiry: body[`p${i}_id_expiry`], id_country: body[`p${i}_id_country`] });
  }
  return {
    customer: { name: body.customer_name || paxName(body, 0), email: body.customer_email, phone: body.customer_phone, phone_cc: body.customer_phone_cc },
    payment_mode: body.payment_mode,
    from_stop: body.from_stop, to_stop: body.to_stop,
    passengers,
    // Overnight hotels: hotel_<route point index> = hotel id.
    rooms: body.rooms_single != null || body.rooms_double != null ? { single: body.rooms_single, double: body.rooms_double, twin: body.rooms_twin, together: body.rooms_together } : null,
    hotels: Object.fromEntries(Object.keys(body).filter(k => /^hotel_\d+$/.test(k)).map(k => [k.slice(6), String(body[k])])),
  };
}

function publicTrip(t, map) {
  return {
    code: t.code, title: t.title, origin: t.origin, destination: t.destination,
    pickup_point: t.pickup_point, depart_at: t.depart_at, arrive_at: t.arrive_at,
    international: !!t.international, travel_direction: t.travel_direction, notes: t.notes, itinerary: itin.parse(t.itinerary),
    currency: B.CURRENCY,
    fares_cents: { full: B.fares(t, 'full'), by_stops: B.fareSteps(t) },
    boarding_points: B.boardingPoints(t),
    seats_total: map.total, seats_available: map.available,
    kennels: map.kennelsBySize,
  };
}

function publicBooking(b) {
  return {
    reference: b.reference, status: b.status, payment_mode: b.payment_mode, currency: B.CURRENCY, total_cents: b.total_cents,
    journey: b.journey, from_stop: b.from_stop, to_stop: b.to_stop,
    hold_expires_at: b.hold_expires_at, trip: b.trip.code,
    passengers: b.passengers.map(p => ({
      name: p.name, seat: p.seat_label,
      dogs: p.dogs.map(d => ({ name: d.name, breed: d.breed, size: d.size, weight_kg: d.weight_kg, kennel: d.kennel_label })),
    })),
  };
}

// Document rules follow the booking's own leg (a part journey may stay within the EU).
const direction = (b) => require('../lib/itinerary').legDirection(b.trip, b.from_stop, b.to_stop);
let docsConfig = null;
try { docsConfig = require('../enquiries-docs/config'); } catch { /* documents module not installed */ }

/** What pets need for this leg, straight from the documents module's rules so the two can't drift. */
// Pet documents notice (Andrew, 8 Dec 2026): shown low in the form, only once a pet is added,
// listing each pet's own requirements for this leg, with a required acknowledgement tick.
// public/js/booking.js builds it from this data; the server checks the tick (petDocsAckNeeded).
const DOC_DIRS = ['to_gb', 'to_eu', 'eu_internal'];
function petDocsData(trip, points) {
  if (!docsConfig) return null;
  const legs = {};
  for (const a of points) for (const b of points) legs[`${a.location}|${b.location}`] = itin.legDirection(trip, a.location, b.location);
  const reqs = {};
  for (const d of DOC_DIRS) {
    reqs[d] = {};
    for (const sp of ['dog', 'cat', 'other']) {
      // "Dogs only." is implied once the list is per pet.
      reqs[d][sp] = docsConfig.requirementsFor(d, sp).map(r => ({ label: r.label, hint: String(r.hint || '').replace(/^Dogs only\.\s*/, '') }));
    }
  }
  return { legs, reqs };
}
/** True when the booking has a pet on a leg that needs documents, so the acknowledgement is required. */
function petDocsAckNeeded(trip, input) {
  if (!docsConfig) return false;
  // Blank form rows are dropped later by validateRequest, so count only named passengers' named pets.
  const pets = (input.passengers || []).filter(p => String(p.name || '').trim() || p.seat)
    .flatMap(p => p.dogs || []).filter(d => String(d.name || '').trim());
  if (!pets.length) return false;
  const dir = itin.legDirection(trip, input.from_stop, input.to_stop);
  return DOC_DIRS.includes(dir) && pets.some(d => docsConfig.requirementsFor(dir, d.species).length);
}

/**
 * One step of the step-by-step booking form (public/js/checkout-steps.js). Without JavaScript all
 * steps show in order; with it, one opens at a time and finished ones fold to a summary.
 */
function stepHtml(name, n, title, body, last = false) {
  return html`<section class="ck-step" data-step="${name}" id="step-${name}">
    <div class="ck-head"><span class="ck-num" aria-hidden="true">${n}</span>
      <div class="ck-titles"><span class="ck-where"></span><h2>${title}</h2><p class="ck-sum"></p></div>
      <button type="button" class="link ck-edit" hidden>Edit</button></div>
    <div class="ck-body">${body}</div>
    ${last ? '' : html`<div class="ck-actions" hidden><p class="ck-error" role="alert"></p><button type="button" class="btn ck-next">Continue</button></div>`}
  </section>`;
}

/** Contact step: signed in, sign in, create an account, or continue as a guest. */
function contactFieldsetHtml(customer, values, nextUrl) {
  // Comes just before Payment (Andrew, 9 Dec 2026): register, sign in or continue as a guest.
  if (customer) {
    return html`<div class="card account-top signed-in">
      <p>Booking as <strong>${customer.name}</strong> (${customer.email}). It will appear in <a href="/account">My account</a>.</p>
      <input type="hidden" name="customer_email" value="${customer.email}">
      ${raw(P.fieldHtml(values.customer_phone !== undefined
        ? { name: 'customer_phone', cc: values.customer_phone_cc, number: values.customer_phone }
        : { name: 'customer_phone', stored: customer.phone }))}
    </div>`;
  }
  const mode = values.account_mode === 'create' ? 'create' : 'guest';
  return html`<fieldset class="card account-pick account-top">
    <legend class="sr-only">Register, sign in or continue as a guest</legend>
    <div class="account-choices">
      <label class="choice"><input type="radio" name="account_mode" value="create" ${mode === 'create' ? raw('checked') : ''}> Register</label>
      <a class="choice" href="/account/signin?next=${encodeURIComponent(nextUrl)}">Sign in</a>
      <label class="choice"><input type="radio" name="account_mode" value="guest" ${mode === 'guest' ? raw('checked') : ''}> Continue as guest</label>
    </div>
    <div class="grid2">
      <label>Email<input type="email" name="customer_email" value="${values.customer_email || ''}" autocomplete="email" required></label>
      ${raw(P.fieldHtml({ name: 'customer_phone', cc: values.customer_phone_cc, number: values.customer_phone }))}
    </div>
    <label class="account-password">Choose a password <small>at least ${A.MIN_PASSWORD} characters</small>
      <input type="password" name="account_password" minlength="${A.MIN_PASSWORD}" autocomplete="new-password"></label>
    <p class="hint account-hint">Registering keeps your bookings, documents and boarding passes together in My account.</p>
  </fieldset>`;
}

/** Test card numbers accepted by the test checkout. Anything else is refused so nobody types a real card. */
const TEST_CARDS = { '4242424242424242': 'ok', '4000000000000002': 'declined' };

module.exports = function bookingRoutes({ db, baseUrl, account = null }) {
  const r = express.Router();
  const form = express.urlencoded({ extended: false, limit: '50kb' });
  const json = express.json({ limit: '50kb' });
  const manageUrl = (b) => `/booking/${b.reference}?t=${b.access_token}`;
  const confirmUrl = (b) => `/booking/${b.reference}/confirmed?t=${b.access_token}`;
  const remember = (req, res, b) => account && account.remember(req, res, b);
  const base = (req) => baseUrl || `${req.protocol}://${req.get('host')}`;

  // ---------- Step 1: journey picker ----------
  /** What the journey picker needs: each open coach's stops with the dates it calls there. */
  function journeyData(trips) {
    return trips.map(t => ({ code: t.code, points: itin.datedPoints(t).map(p => ({ l: p.location, d: p.date, t: p.time, ad: p.arriveDate, at: p.arriveTime })) }));
  }
  /**
   * The three journey fields: where you join, the date (a calendar of the days the coach calls
   * there), then where you get off. Without JavaScript they are plain selects and a date field.
   */
  function journeyFieldsHtml({ names, fromOpts, toOpts, date }) {
    return html`<div class="jp-fields">
        <label>Departure<select name="${names.from}" id="${names.from}" class="jp-from" required>${fromOpts}</select></label>
        <div class="jp-date-field"><label for="jp_date">Departure date</label><input type="date" name="${names.date}" id="jp_date" class="jp-date" value="${date || ''}"></div>
        <label>Destination<select name="${names.to}" id="${names.to}" class="jp-to" required>${toOpts}</select></label>
      </div>
      <p class="hint jp-hint" aria-live="polite"></p>`;
  }
  const pickerScripts = html`<script src="/js/journey-picker.js?v=20261209a"></script>`;

  // ---------- Journey search (no JavaScript, and links from the home page) ----------
  /** Every place you can join or leave, in route order. */
  function allStops(trips) {
    const seen = [];
    for (const t of trips) for (const p of B.boardingPoints(t)) if (!seen.includes(p.location)) seen.push(p.location);
    return seen;
  }
  /** Open trips that call at `from` and then `to`, departing on or after `date`. */
  function searchTrips(trips, from, to, date) {
    const out = [];
    for (const t of trips) {
      const pts = B.boardingPoints(t);
      const i = pts.findIndex(p => p.location === from), j = pts.findIndex(p => p.location === to);
      if (i < 0 || j <= i || i === pts.length - 1) continue;
      const leaves = new Date(t.depart_at); leaves.setDate(leaves.getDate() + pts[i].day - 1);
      if (date && leaves.toISOString().slice(0, 10) < date) continue;
      const journey = i === 0 && j === pts.length - 1 ? 'full' : 'half';
      out.push({ t, from: pts[i], to: pts[j], journey, stops: j - i, map: B.seatMap(db, t) });
    }
    return out;
  }

  // ---------- Search bar and results (Andrew, 17 Dec 2026: like a coach booking site) ----------
  // From ⇄ To, a calendar of the days the coach runs, Search; then every coach for that journey from
  // the chosen date on, each with times, stops, seats and pet bays left, a fold-out list of stops and
  // a Book button. The in-browser demo (public/demo/demo.js) uses the same markup.
  const STOP_LABEL = { Malaga: 'Málaga', Almeria: 'Almería', 'Castellon de la Plana': 'Castellón de la Plana' };
  const shortDay = (iso) => fmtDate(iso + 'T12:00:00Z', { weekday: 'short', day: 'numeric', month: 'short' });
  function searchBarHtml(stops, q = {}) {
    const opts = (ph, sel) => html`<option value="">${ph}</option>${stops.map(s => html`<option value="${s}" ${sel === s ? raw('selected') : ''}>${STOP_LABEL[s] || s}</option>`)}`;
    return html`<form class="searchbar" id="book-search" method="get" action="/book" data-from="${q.from || ''}" data-to="${q.to || ''}" data-date="${q.date || ''}">
      <div class="book-fields">
        <label class="bf-stop">From<select name="from" class="jp-from" required>${opts('Departure stop', q.from)}</select></label>
        <label class="bf-stop">To<select name="to" class="jp-to" required>${opts('Destination stop', q.to)}</select></label>
        <div class="jp-date-field"><label for="book-date">Departure date</label><input type="date" name="date" id="book-date" class="jp-date" value="${q.date || ''}"></div>
        <button class="btn book-submit" type="submit">Search</button>
      </div><p class="book-msg" role="status" hidden></p></form>
      ${pickerScripts}
      <script src="/js/book-search.js?v=20261218a" defer></script>`;
  }
  function resultCardHtml({ t, from, to, stops, map }, chosen) {
    const pts = itin.datedPoints(t), i = pts.findIndex(p => p.location === from.location), j = pts.findIndex(p => p.location === to.location);
    const via = pts.slice(i, j + 1), dep = pts[i], arr = pts[j];
    const nights = (arr.arriveDay || 0) - (dep.day || 0), bays = map.kennels.filter(k => k.available).length;
    const f = B.legFares(t, from.location, to.location);
    const href = `/trips/${t.code}?from=${encodeURIComponent(from.location)}&to=${encodeURIComponent(to.location)}`;
    return html`<article class="result${chosen ? ' chosen' : ''}">
      <header class="res-when"><strong>${fmtDate(dep.date + 'T12:00:00Z', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</strong>${chosen ? raw('<span class="res-tag">Your date</span>') : ''}</header>
      <div class="res-body">
        <ol class="res-line">
          <li class="res-dep"><time>${dep.time}</time><span><b>${dep.location}</b><small>${shortDay(dep.date)}</small></span></li>
          <li class="res-mid">${stops} stop${stops === 1 ? '' : 's'}${nights ? ` · ${nights} overnight stay${nights === 1 ? '' : 's'}` : ''}</li>
          <li class="res-arr"><time>${arr.arriveTime}</time><span><b>${arr.location}</b><small>${shortDay(arr.arriveDate)}</small></span></li>
        </ol>
        <ul class="res-meta"><li>${t.origin} to ${t.destination} coach</li><li>${map.available ? `${map.available} seats left` : 'Fully booked'}</li><li>${bays} pet bays left</li></ul>
        <div class="res-buy"><p class="res-price"><b>${B.formatMoney(f.person)}</b> <small>a person</small></p>
          <p class="res-pets">Pets from ${B.formatMoney(f.petSmall)}</p>
          ${map.available ? html`<a class="btn" href="${href}">Book</a>` : raw('<span class="btn btn-outline" aria-disabled="true">Fully booked</span>')}</div>
      </div>
      <details class="res-details"><summary>Journey details</summary>
        <ol class="res-stops">${via.map((p, k) => html`<li class="${k === 0 || k === via.length - 1 ? 'end' : ''}"><time>${k === 0 ? p.time : p.arriveTime}</time><span><b>${p.location}</b><small>${k === 0 ? `Board ${shortDay(p.date)}` : k === via.length - 1 ? `Arrive ${shortDay(p.arriveDate)}` : p.day !== p.arriveDay ? `Overnight stay, leaves ${shortDay(p.date)} ${p.time}` : `Leaves ${p.time}`}</small></span></li>`)}</ol>
      </details>
    </article>`;
  }
  function resultsAsideHtml(r) {
    const f = B.legFares(r.t, r.from.location, r.to.location);
    return html`<aside class="res-aside">
      <div class="card"><h3>Fares for this journey</h3><p class="hint">${B.bandLabel(r.stops)}</p>
        <dl class="res-fares"><dt>Person</dt><dd>${B.formatMoney(f.person)}</dd><dt>Pet 1–19 kg</dt><dd>${B.formatMoney(f.petSmall)}</dd><dt>Pet 20–50 kg</dt><dd>${B.formatMoney(f.petLarge)}</dd></dl>
        <p class="hint">Flat fares, each pet priced on its own. <a href="/charges.html">All fares</a></p></div>
      <div class="card"><h3>Good to know</h3><ul class="res-notes">
        <li>Pay in full, or reserve with a ${B.DEPOSIT_PERCENT}% deposit and pay the rest ${B.BALANCE_DAYS_BEFORE} days before you travel.</li>
        <li>Upload each pet's travel documents in My account after booking. Boarding passes are issued once they're approved.</li>
        <li>You can join or leave the coach at any stop.</li></ul></div>
    </aside>`;
  }

  r.get('/book', (req, res) => {
    const trips = B.listOpenTrips(db);
    const stops = allStops(trips);
    // Match stop names without caring about accents or case ("Castellon" finds "Castellón").
    const canon = (v) => stops.find(s => itin.placeKey(s) === itin.placeKey(v)) || String(v || '');
    const q = { from: canon(req.query.from), to: canon(req.query.to), date: /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : '' };
    const searched = q.from && q.to;
    const results = searched ? searchTrips(trips, q.from, q.to, q.date) : [];
    // Nothing chosen yet: a blank search (Andrew, 8 Dec 2026).
    if (!searched && !req.query.list) {
      return res.send(layout({ title: 'Book a journey', body: html`
      ${stepsHtml(1)}
      <div class="res-head"><h1>Book a journey</h1>
      <p class="lead">Choose where you join the coach and where you get off, then the day you travel.</p></div>
      ${trips.length ? html`${searchBarHtml(stops)}
        <div class="start-tiles">
          <a class="card start-tile" href="/book?from=Malaga&amp;to=Maidstone"><b>Málaga → Maidstone</b><small>Tuesdays 08:00, arrives Thursday 18:00</small></a>
          <a class="card start-tile" href="/book?from=Maidstone&amp;to=Malaga"><b>Maidstone → Málaga</b><small>Saturdays 08:00, arrives Monday 18:00</small></a>
          <a class="card start-tile" href="/book?list=1"><b>See all coaches</b><small>Every open coach, both directions</small></a></div>`
      : html`<div class="card"><p>There are no coaches open for booking right now. <a href="/enquire?topic=booking">Ask us</a> about the next dates.</p></div>`}` }));
    }
    if (searched) {
      // One coach at a time (Andrew, 18 Dec 2026): the first coach on or after the date, with
      // "Earlier coach" above and "Later coach" below it to step a week at a time, like a scroll wheel.
      const all = searchTrips(trips, q.from, q.to, '');
      const legStart = (r) => itin.datedPoints(r.t).find(p => p.location === r.from.location).date;
      let at = q.date ? all.findIndex(r => legStart(r) >= q.date) : 0;
      if (at < 0) at = -1;
      const cur = all[at], prev = at > 0 ? all[at - 1] : (at < 0 && all.length ? all[all.length - 1] : null), next = at >= 0 ? all[at + 1] : null;
      const chosen = q.date && cur && legStart(cur) === q.date;
      const link = (r) => `/book?from=${encodeURIComponent(q.from)}&to=${encodeURIComponent(q.to)}&date=${legStart(r)}`;
      const stepper = (r, label, cls) => r
        ? html`<p class="res-step ${cls}"><a href="${link(r)}">${label} <small>${fmtDate(legStart(r))}</small></a></p>`
        : html`<p class="res-step ${cls} none">${cls === 'up' ? 'No earlier coach' : 'No later coach open yet'}</p>`;
      return res.send(layout({ title: `${q.from} to ${q.to}`, body: html`
      ${stepsHtml(1)}
      ${searchBarHtml(stops, q)}
      <div class="res-head"><h1>Coaches from ${q.from} to ${q.to}</h1>
        <p class="lead">${all.length ? `${chosen ? 'Your coach' : cur ? `The next coach${q.date ? ` from ${fmtDate(q.date)}` : ''}` : 'Earlier coaches'} below. Use Earlier coach and Later coach to see other weeks, then press Book. Next you add everyone travelling, your pets and your hotel rooms.` : 'No journeys found'}</p></div>
      ${all.length ? html`<div class="res-grid"><div class="res-list res-one">
          ${stepper(prev, '‹ Earlier coach', 'up')}
          ${cur ? resultCardHtml(cur, chosen) : html`<div class="card"><p>No coach runs from ${q.from} to ${q.to} on or after ${fmtDate(q.date)} yet.</p></div>`}
          ${stepper(next, 'Later coach ›', 'down')}</div>
          ${resultsAsideHtml(cur || prev)}</div>`
        : html`<div class="card"><p>No coach runs from ${q.from} to ${q.to}${q.date ? ` on or after ${fmtDate(q.date)}` : ''}. The coach runs Malaga to Maidstone and back, so check the direction, or <a href="/book?list=1">see all journeys</a>. <a href="/enquire?topic=booking">Ask us</a> if you need another date.</p></div>`}` }));
    }
    res.send(layout({ title: 'Book a journey', body: html`
      ${stepsHtml(1)}
      <h1>Book a journey</h1>
      ${searchBarHtml(stops)}
      <h2>Upcoming coaches</h2>
        <div class="trip-list">${trips.map(t => html`<a class="card trip-card" href="/book?from=${encodeURIComponent(t.origin)}&to=${encodeURIComponent(t.destination)}">
          <div class="trip-route">${t.origin} <span>→</span> ${t.destination}</div>
          <div class="trip-meta">${fmtDate(t.depart_at)} · departs ${fmtTime(t.depart_at)}${tripSummary(t) ? ` · ${tripSummary(t)}` : ''}</div>
        </a>`)}</div>
    ` }));
  });

  // ---------- Trips ----------
  // The old trip list now lives on the journey search page.
  r.get('/trips', (req, res) => res.redirect(301, '/book'));

  function tripPage(req, res, trip, { values = {}, error = null, status = 200 } = {}) {
    const map = B.seatMap(db, trip);
    const points = B.boardingPoints(trip);
    const pay = values.payment_mode || 'pay_now';
    res.status(status).send(layout({ title: trip.title, body: html`
      ${stepsHtml(2)}
      <h1 class="sr-only">Book your journey</h1>
      ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
      ${map.available === 0 ? html`<div class="card"><p>This trip is fully booked. <a href="/enquire?topic=waitlist">Join the waiting list.</a></p></div>` : html`
      <form method="post" action="/trips/${trip.code}/book" id="book-form"
            data-legs="${JSON.stringify(Object.fromEntries(points.flatMap((a, x) => points.slice(x + 1).map(b => [`${a.location}|${b.location}`, itin.legDirection(trip, a.location, b.location)]))))}"
            data-arrive="${JSON.stringify(Object.fromEntries(itin.datedPoints(trip).map(p => [p.location, p.arriveDate])))}"
            data-fares="${JSON.stringify(B.fareSteps(trip))}" data-stops="${points.length}"
            data-overnights="${JSON.stringify(HOTELS.overnights(itin.datedPoints(trip)))}"
            data-deposit="${JSON.stringify({ percent: B.DEPOSIT_PERCENT, refundDays: B.DEPOSIT_REFUND_DAYS, balanceDays: B.BALANCE_DAYS_BEFORE, due: Object.fromEntries(points.map(p => [p.location, B.depositAvailable(trip, p.location) ? views.dueText(B.balanceDueDate(trip, p.location)) : null])) })}">
          ${stepHtml('journey', 1, 'Your journey', html`
          ${(() => {
            const trips = B.listOpenTrips(db);
            const pts = itin.datedPoints(trip);
            const from = pts.find(p => p.location === values.from_stop) || pts[0];
            const to = pts.find(p => p.i > from.i && p.location === values.to_stop) || pts[pts.length - 1];
            return html`<fieldset class="card journey-pick" id="journey" data-trip="${trip.code}" data-date="${from.date}"
                data-trips="${JSON.stringify(journeyData(trips.some(o => o.code === trip.code) ? trips : [trip, ...trips]))}">
            <legend class="sr-only">Your journey</legend>
            ${journeyFieldsHtml({ names: { from: 'from_stop', date: 'trip_date', to: 'to_stop' }, date: from.date,
              fromOpts: points.slice(0, -1).map((p, k) => html`<option value="${p.location}" data-i="${k}" ${from.location === p.location ? raw('selected') : ''}>${p.location}, day ${p.day} at ${p.time}</option>`),
              toOpts: points.slice(1).map((p, k) => html`<option value="${p.location}" data-i="${k + 1}" ${to.location === p.location ? raw('selected') : ''}>${p.location}, day ${p.arriveDay} around ${p.arriveTime}</option>`) })}
            <p class="hint" id="journey-kind">Full journey</p>
          </fieldset>`;
          })()}
          `)}
          ${stepHtml('quote', 2, "Who's travelling", html`
          <div class="ck-quote" id="ck-quote" data-max-people="${B.MAX_PASSENGERS}" data-max-pets="${B.MAX_DOGS_PER_PASSENGER}"></div>`)}
          ${stepHtml('hotels', 3, 'Your hotel', html`
          ${(() => {
            // Overnight hotels (Andrew, 18 Dec 2026): once the travellers are known, the rooms and a hotel for each night.
            const ix = (loc, d) => { const k = points.findIndex(p => p.location === loc); return k < 0 ? d : k; };
            const nights = HOTELS.nightsFor(HOTELS.overnights(itin.datedPoints(trip)), ix(values.from_stop, 0), ix(values.to_stop, points.length - 1));
            const chosen = Object.fromEntries(Object.keys(values).filter(k => /^hotel_\d+$/.test(k)).map(k => [k.slice(6), values[k]]));
            const rooms = values.rooms_single != null || values.rooms_double != null ? { single: Number(values.rooms_single) || 0, double: Number(values.rooms_double) || 0, twin: Number(values.rooms_twin) || 0, together: values.rooms_together === 'yes' } : null;
            return html`<div class="card ck-hotels" id="ck-hotels" data-chosen="${JSON.stringify(chosen)}" data-rooms="${JSON.stringify(rooms)}">${raw(HOTELS.pickerHtml(nights, chosen, '/', rooms || undefined))}</div>`;
          })()}`)}
          ${stepHtml('passengers', 4, 'Traveller details', html`
        <div class="book-grid">
        <div class="book-form">
          ${Array.from({ length: B.MAX_PASSENGERS }, (_, i) => passengerFieldset(i, map, values))}
          <button type="button" class="btn btn-light add-pax" id="add-pax">+ Add another passenger</button>
          <p class="hint pax-limit">Up to ${B.MAX_PASSENGERS} passengers, each with up to ${B.MAX_DOGS_PER_PASSENGER} pets.</p>
        </div>
        <div class="book-map">
          <h3>Choose seats</h3>
          <p class="hint">Owners sit on the upper deck. Click a seat to give it to the highlighted passenger, or use the seat lists. If you don't choose a seat, one will be given to you at random.</p>
          ${seatMapHtml(map, { interactive: true })}
        </div>
        </div>`)}
          ${stepHtml('pets', 5, 'Pet documents and bays', html`
          ${(() => { const d = petDocsData(trip, points); return d ? html`<div class="card pet-docs" id="pet-docs" hidden data-docs="${JSON.stringify(d)}">
            <h3>Your pet's travel documents</h3>
            <div id="pet-docs-list"></div>
            <label class="check docs-ack"><input type="checkbox" name="docs_ack" value="yes" id="docs_ack" ${values.docs_ack === 'yes' ? raw('checked') : ''}>
              <span>I understand that each pet above must have these documents, that I upload them in My account after booking, and that boarding passes are only issued once every document is approved. A pet without the right documents cannot travel.</span></label>
          </div>` : ''; })()}
          <h3 class="bay-head">Choose pet bays</h3>
          <div class="ck-pets" id="ck-pets" aria-label="Choose which pet to pick a bay for"></div>
          <p class="hint">Pets travel on the lower deck, each in its own bay sized by weight. Pick a pet above, then choose Random allocation and we'll give it the best free bay, or click a free bay on the map.</p>
          ${bayMapHtml(map, { interactive: true })}
          `)}
          ${stepHtml('details', 6, req.customer ? 'Your details' : 'Register, sign in or continue as a guest', html`
  ${contactFieldsetHtml(req.customer, values, `/trips/${trip.code}?from=${encodeURIComponent(values.from_stop || '')}&to=${encodeURIComponent(values.to_stop || '')}`)}`)}
          ${stepHtml('payment', 7, 'Payment', html`
          <fieldset class="card">
            <legend class="sr-only">Payment</legend>
            ${(() => {
              const from = values.from_stop || points[0].location, ok = B.depositAvailable(trip, from);
              const due = ok ? views.dueText(B.balanceDueDate(trip, from)) : '';
              return html`<label class="radio"><input type="radio" name="payment_mode" value="pay_now" ${pay !== 'deposit' || !ok ? raw('checked') : ''}> Pay the full price now</label>
            <label class="radio" id="deposit-option"><input type="radio" name="payment_mode" value="deposit" ${pay === 'deposit' && ok ? raw('checked') : ''} ${ok ? '' : raw('disabled')}>
              <span>Pay a ${B.DEPOSIT_PERCENT}% reservation deposit now (full payment must be made latest ${B.BALANCE_DAYS_BEFORE} days before departure date)
              <small class="hint" id="deposit-note">${ok ? `Full payment due by ${due}. The deposit is refundable if you cancel up to ${B.DEPOSIT_REFUND_DAYS} days before your journey.` : `Not available when your journey starts within ${B.BALANCE_DAYS_BEFORE} days.`}</small></span></label>`;
            })()}
            <h3 class="fare-head">Price summary</h3>
            <table class="fare-lines"><tbody id="fare-lines"><tr><td class="hint">Add a passenger to see the price.</td><td></td></tr></tbody>
              <tfoot><tr><th scope="row">Total</th><td class="num"><strong id="total">${money(0)}</strong></td></tr>
                <tr id="deposit-row" hidden><td>Deposit to pay now (${B.DEPOSIT_PERCENT}%)</td><td class="num" id="deposit-amount"></td></tr></tfoot></table>
            ${raw(TERMS.html(values.terms_ack === 'yes'))}
            <button class="btn" type="submit">Continue to payment</button>
          </fieldset>
          `, true)}
        <div class="mobile-total" aria-hidden="true"><span>Total <strong id="total-m">${money(0)}</strong></span><button class="btn" type="submit" tabindex="-1">Continue</button></div>
      </form>
      <section class="fares"><h2>Prices</h2>${faresTableHtml(trip)}
        <p class="hint">You can join and leave at any stop on the journey planner. The fare depends on how many stops you travel: 1 to 6, 7 to 8, or 9 to 12 (the whole way from ${points[0].location} to ${points[points.length - 1].location}). The total updates as you choose.</p></section>
      ${itineraryHtml(trip)}
      ${pickerScripts}
      <script src="/js/terms.js?v=bc7125d0" defer></script>
      <script src="/js/countries.js?v=20261218z" defer></script>
      <script src="/js/hotels.js?v=20261218h" defer></script>
      <script src="/js/checkout-steps.js?v=20261218b1" defer></script>
      <script src="/js/booking.js?v=20261218b1" defer></script>
      <script src="/js/seat-picker.js?v=20261217a" defer></script>`}` }));
  }

  r.get('/trips/:code', (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip || trip.status === 'cancelled') return res.status(404).send(layout({ title: 'Trip not found', body: html`<h1>Trip not found</h1><p><a href="/trips">See all trips</a></p>` }));
    const canon = (v) => v && (B.boardingPoints(trip).find(p => itin.placeKey(p.location) === itin.placeKey(v)) || {}).location;
    tripPage(req, res, trip, { values: { from_stop: canon(req.query.from), to_stop: canon(req.query.to) } });
  });

  r.post('/trips/:code/book', form, (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send('Trip not found');
    const body = { ...req.body };
    if (req.customer) body.customer_email = req.customer.email;
    const input = formToRequest(body);
    input.requireId = true; // the booking form always asks for each traveller's ID
    input.requireHotels = true; // and for a hotel for each overnight stay
    if (req.customer && !input.customer.name) input.customer.name = req.customer.name;
    try {
      for (let i = 0; i < B.MAX_PASSENGERS; i++) {
        const first = String(body[`p${i}_first`] || '').trim(), last = String(body[`p${i}_last`] || '').trim();
        if (!first !== !last) throw new B.BookingError(`Please enter both a first name and a last name for passenger ${i + 1}.`);
      }
      if (body.terms_ack !== 'yes') throw new B.BookingError(TERMS.ERROR);
      if (body.docs_ack !== 'yes' && petDocsAckNeeded(trip, input)) {
        throw new B.BookingError('Please read your pet\'s travel document requirements and tick the box to confirm you understand them.');
      }
      // Check the account details first, so a bad password doesn't leave a half-made booking.
      const creating = !req.customer && body.account_mode === 'create';
      if (creating) {
        if (String(body.account_password || '').length < A.MIN_PASSWORD) throw new B.BookingError(`Please choose a password of at least ${A.MIN_PASSWORD} characters, or continue as a guest.`);
        if (db.prepare('SELECT 1 FROM customers WHERE email = ?').get(A.cleanEmail(body.customer_email))) {
          throw new B.BookingError('An account already uses this email. Please sign in first, or continue as a guest.', 409);
        }
      }
      const b = B.createBooking(db, trip.code, input);
      if (creating && account) {
        const c = A.createCustomer(db, { email: b.customer_email, name: b.customer_name, phone: b.customer_phone, password: body.account_password });
        account.signIn(req, res, c);
      }
      remember(req, res, b);
      const pay = payments.checkoutUrl(b);
      res.redirect(303, pay || confirmUrl(b));
    } catch (err) {
      if (!(err instanceof B.BookingError) && !(err instanceof A.AccountError)) throw err;
      delete body.account_password;
      tripPage(req, res, trip, { values: body, error: err.message, status: err.status });
    }
  });

  // ---------- Find / manage booking ----------
  function findPage(res, { error, values = {}, status = 200 } = {}) {
    res.status(status).send(layout({ title: 'Manage booking', body: html`
      <h1>Manage your booking</h1>
      <form method="post" action="/booking/find" class="card narrow">
        ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
        <label>Booking reference<input name="reference" placeholder="CT-XXXXXX" value="${values.reference || ''}" required></label>
        <label>Email used to book<input type="email" name="email" value="${values.email || ''}" required></label>
        <button class="btn" type="submit">Find booking</button>
      </form>` }));
  }
  r.get('/booking', (req, res) => res.redirect(302, '/account'));
  r.post('/booking/find', form, (req, res) => {
    const b = B.findBookingForCustomer(db, req.body.reference, req.body.email);
    if (!b) return findPage(res, { error: 'We couldn\'t find a booking with that reference and email.', values: req.body, status: 404 });
    res.redirect(303, manageUrl(b));
  });

  const withBooking = (req, res, next) => {
    const b = B.findBookingByToken(db, req.params.ref, req.query.t);
    if (!b) return res.status(404).send(layout({ title: 'Booking not found', body: html`<h1>Booking not found</h1><p>This link may be out of date. <a href="/booking">Find your booking</a> with your reference and email.</p>` }));
    req.booking = b;
    next();
  };

  // ---------- Step 4: confirmation ----------
  r.get('/booking/:ref/confirmed', withBooking, (req, res) => {
    const b = req.booking;
    remember(req, res, b);
    const docs = documentStatus(db, b, direction(b));
    const needsDocs = docs.enforced && docs.pets.length && !docs.ok;
    const pay = B.amountDue(b) ? payments.checkoutUrl(b) : null;
    res.send(layout({ title: `Booking ${b.reference} confirmed`, body: html`
      ${stepsHtml(4)}
      <div class="card confirm-hero">
        <h1>${{ paid: 'Booking confirmed', deposit_paid: 'Deposit paid, seats reserved' }[b.status] || 'Seats reserved'}</h1>
        <p class="lead">Your booking reference is <strong class="ref">${b.reference}</strong>. Keep it safe: you'll need it with ${b.customer_email} to find your booking.</p>
        <p>${statusBadge(b)}</p>
      </div>
      ${views.bookingSummaryHtml(b)}
      <div class="card">
        <h2>What happens next</h2>
        <ol class="next-steps">
          ${B.amountDue(b) ? html`<li>${views.paymentDueHtml(b)} ${pay ? html`<a href="${pay}">Pay now</a>` : 'We\'ll be in touch to take payment.'}</li>` : ''}
          ${needsDocs ? html`<li><strong>Upload your pet's documents.</strong> This is required before we can issue your boarding passes, and we check every document.</li>` : ''}
          <li><strong>Print your boarding passes</strong> from My account. They are issued automatically, and we email you, once everything on your checklist is done${b.status !== 'paid' ? ', including payment' : ''}.</li>
          <li><strong>Arrive 30 minutes before departure</strong> so we can check your pet in.</li>
        </ol>
        <a class="btn" href="/account/bookings/${b.reference}">Go to My account</a>
        <p class="hint">Questions about your booking? Email <a href="mailto:bookings@companiontravel.co.uk">bookings@companiontravel.co.uk</a> with your booking reference.</p>
      </div>
      ${!req.customer && account ? html`<form method="post" action="/account/register" class="card narrow">
        <h2>Save this booking to an account</h2>
        <p class="hint">Optional. Sign in from any device to upload documents and print your passes.</p>
        <input type="hidden" name="next" value="/account/bookings/${b.reference}">
        <input type="hidden" name="email" value="${b.customer_email}"><input type="hidden" name="name" value="${b.customer_name}">
        <label>Choose a password <small>at least ${A.MIN_PASSWORD} characters</small><input type="password" name="password" minlength="${A.MIN_PASSWORD}" autocomplete="new-password" required></label>
        <button class="btn btn-light" type="submit">Create account</button>
      </form>` : ''}
    ` }));
  });

  r.get('/booking/:ref', withBooking, (req, res) => {
    const b = req.booking, t = b.trip;
    remember(req, res, b);
    const pay = B.amountDue(b) ? payments.checkoutUrl(b) : null;
    const docs = documentStatus(db, b, direction(b));
    const c = bookingChecklist(db, b);
    res.send(layout({ title: `Booking ${b.reference}`, body: html`
      <h1>Booking ${b.reference}</h1>
      <p>${statusBadge(b)}</p>
      <p class="hint">Bookmark this page: it's your link to manage the booking and print boarding passes.</p>
      <div class="card">
        <h2>${b.from_stop || t.origin} → ${b.to_stop || t.destination}</h2>
        ${b.journey === 'half' ? html`<p><span class="badge">Part journey</span> on the ${t.origin} to ${t.destination} trip</p>` : ''}
        <p>Departs ${fmtDate(t.depart_at)} at ${fmtTime(t.depart_at)}${t.pickup_point ? ` from ${t.pickup_point}` : ''}${t.arrive_at ? html`<br>Arrives ${fmtDate(t.arrive_at)} around ${fmtTime(t.arrive_at)}` : ''}${tripSummary(t) ? html`<br>${tripSummary(t)}` : ''}</p>
        <table class="tbl"><thead><tr><th>Passenger</th><th>Seat</th><th>Pets and bays</th></tr></thead><tbody>
          ${b.passengers.map(p => html`<tr><td>${p.name}</td><td>${p.seat_label}</td>
            <td>${p.dogs.length ? p.dogs.map(d => html`<div>${d.name}${d.breed ? ` (${d.breed})` : ''}: <strong>${d.kennel_label}</strong> (${d.kennel_size})</div>`) : '-'}</td></tr>`)}
        </tbody></table>
        ${views.fareBreakdownHtml(b)}
      </div>
      ${b.status !== 'cancelled' ? views.checklistCardHtml(c) : ''}
      ${b.status !== 'cancelled' ? documentsCardHtml(docs, views.uploadButtonHtml(b)) : ''}
      ${c.ready ? html`
        <div class="card actions">
          <a class="btn" href="/booking/${b.reference}/boarding-pass.pdf?t=${b.access_token}" target="_blank" rel="noopener">Print boarding passes (PDF)</a>
          <a class="btn btn-light" href="/account/bookings/${b.reference}">My account</a>
        </div>` : ''}
      ${B.amountDue(b) ? html`
        <div class="card">
          <p>${views.paymentDueHtml(b)} Boarding passes are issued once the booking is paid in full and everything on your checklist is done.</p>
          ${pay ? html`<a class="btn" href="${pay}">${views.payLabel(b)}</a>`
                : html`<p>We'll be in touch to take payment. Questions? <a href="/enquire?topic=booking">Send us a message</a> quoting ${b.reference}.</p>`}
          <p><a href="/documents">Upload your pet's travel documents</a> while you wait.</p>
        </div>` : ''}
      ${b.status === 'cancelled' ? html`<div class="card"><p>This booking was cancelled${b.cancel_reason ? `: ${b.cancel_reason}` : ''}. <a href="/trips/${t.code}">Book again</a></p></div>` : ''}
    ` }));
  });

  r.get('/booking/:ref/boarding-pass.pdf', withBooking, async (req, res) => {
    const b = req.booking;
    if (!bookingChecklist(db, b).ready) {
      return res.status(403).send(layout({ title: 'Not yet available', body: html`<h1>Boarding passes aren't ready yet</h1>
        <p>They are issued once your booking is paid and everything on your checklist is done.
        <a href="/booking/${b.reference}?t=${b.access_token}">Back to your booking</a></p>` }));
    }
    const pdf = await renderBoardingPasses(b, { baseUrl: base(req) });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="boarding-pass-${b.reference}.pdf"`, 'Cache-Control': 'private, no-store' });
    res.send(pdf);
  });

  // ---------- Demo checkout (stand-in for a real payment provider) ----------
  if (payments.PROVIDER === 'demo') {
    function payPage(res, b, { error = null, status = 200, values = {} } = {}) {
      res.status(status).send(layout({ title: 'Payment', body: html`
        ${stepsHtml(3)}
        <h1>Payment</h1>
        <div class="pay-grid">
          <form method="post" action="/pay/${b.reference}?t=${b.access_token}" class="card pay-card" autocomplete="off">
            <div class="alert alert-info"><strong>Test payment page.</strong> No money is taken. Use card number <strong>4242 4242 4242 4242</strong>, any future expiry date and any 3-digit security code. <span class="hint">4000 0000 0000 0002 shows a declined card.</span></div>
            ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
            <label>Name on card<input name="card_name" value="${values.card_name || b.customer_name}" required></label>
            <label>Card number<input name="card_number" inputmode="numeric" placeholder="4242 4242 4242 4242" maxlength="23" required></label>
            <div class="grid2">
              <label>Expiry (MM/YY)<input name="card_expiry" placeholder="MM/YY" maxlength="5" inputmode="numeric" autocomplete="cc-exp" data-card-expiry required></label>
              <label>Security code<input name="card_cvc" inputmode="numeric" placeholder="123" maxlength="4" required></label>
            </div>
            <button class="btn btn-big" type="submit">${views.payLabel(b).replace(/ now$/, '')}</button>
            <p class="hint">Or <a href="${confirmUrl(b)}">pay later</a>: ${b.status === 'deposit_paid' ? `full payment is due by ${views.dueText(b.balance_due_at)}` : `your seats are held until ${fmtDateTime(b.hold_expires_at)}`}.</p>
          </form>
          <script src="/js/card-expiry.js?v=20261218a" defer></script>
          <div class="card">
            <h2>Order summary</h2>
            <p>${b.from_stop} → ${b.to_stop}<br>${(() => { const l = views.legTimes(b); return l.from ? `Departs ${dayDate(b.trip, l.from.day)} at ${l.from.time}` : fmtDate(b.trip.depart_at); })()} · ${b.journey === 'half' ? 'Part journey' : 'Full journey'}</p>
            <ul class="plain">${b.passengers.map(p => html`<li>${p.name}, seat ${p.seat_label}${p.dogs.length ? ` with ${p.dogs.map(d => `${d.name} (${d.kennel_label})`).join(' and ')}` : ''}</li>`)}</ul>
            ${views.fareBreakdownHtml(b)}
            ${b.deposit_cents && b.status !== 'paid' && views.refundNote(b) ? html`<p class="hint">${views.refundNote(b)}</p>` : ''}
            <p class="hint">Booking ${b.reference}</p>
          </div>
        </div>` }));
    }
    r.get('/pay/:ref', withBooking, (req, res) => {
      const b = req.booking;
      if (!B.amountDue(b)) return res.redirect(303, confirmUrl(b));
      payPage(res, b);
    });
    r.post('/pay/:ref', withBooking, form, (req, res) => {
      const b = req.booking;
      if (!B.amountDue(b)) return res.redirect(303, confirmUrl(b));
      // Card details are only checked against the test numbers, never stored or logged.
      const number = String(req.body.card_number || '').replace(/[\s-]/g, '');
      const [mm, yy] = String(req.body.card_expiry || '').split('/').map(n => Number(n));
      const exp = mm >= 1 && mm <= 12 && yy >= 0 ? new Date(2000 + yy, mm, 1) : null;
      const values = { card_name: req.body.card_name };
      let error = null;
      if (!TEST_CARDS[number]) error = 'This is a test payment page. Please use the test card 4242 4242 4242 4242.';
      else if (!exp || exp <= new Date()) error = 'Please enter an expiry date in the future, as MM/YY.';
      else if (!/^\d{3,4}$/.test(String(req.body.card_cvc || ''))) error = 'Please enter the 3-digit security code.';
      else if (TEST_CARDS[number] === 'declined') error = 'Your card was declined. Please try another card.';
      if (error) return payPage(res, b, { error, values, status: 402 });
      try {
        const paid = B.markPaid(db, b.id, `test_${Date.now()}`);
        res.redirect(303, confirmUrl(paid));
      } catch (err) {
        if (!(err instanceof B.BookingError)) throw err;
        payPage(res, b, { error: err.message, values, status: err.status });
      }
    });
  }

  // ---------- JSON API ----------
  r.get('/api/journeys', (req, res) => res.json(journeyData(B.listOpenTrips(db))));
  r.get('/api/trips', (req, res) => {
    res.json(B.listOpenTrips(db).map(t => publicTrip(t, B.seatMap(db, t))));
  });
  r.get('/api/trips/:code', (req, res) => {
    const t = B.getTripByCode(db, req.params.code);
    if (!t) return res.status(404).json({ error: 'Trip not found' });
    const map = B.seatMap(db, t);
    res.json({ ...publicTrip(t, map), seats: map.rows });
  });
  r.post('/api/bookings', json, (req, res) => {
    try {
      const b = B.createBooking(db, req.body?.trip, req.body);
      res.status(201).json({
        ...publicBooking(b),
        manage_url: `${base(req)}${manageUrl(b)}`,
        checkout_url: payments.checkoutUrl(b) ? `${base(req)}${payments.checkoutUrl(b)}` : null,
        deposit_cents: b.deposit_cents, balance_due_at: b.balance_due_at,
      });
    } catch (err) {
      if (!(err instanceof B.BookingError)) throw err;
      res.status(err.status).json({ error: err.message });
    }
  });

  return r;
};
module.exports.seatMapHtml = seatMapHtml;
module.exports.itineraryHtml = itineraryHtml;
module.exports.kennelPanelHtml = kennelPanelHtml;
module.exports.bayMapHtml = bayMapHtml;
