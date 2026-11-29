'use strict';
// Public booking pages and JSON API.
//   GET  /trips                         upcoming trips
//   GET  /trips/:code                   seat map + booking form
//   POST /trips/:code/book              create booking (form)
//   GET  /booking                       find my booking (reference + email)
//   POST /booking/find
//   GET  /booking/:ref?t=TOKEN          booking confirmation / manage
//   GET  /booking/:ref/boarding-pass.pdf?t=TOKEN
//   GET  /pay/:ref?t=TOKEN, POST        demo checkout (only when PAYMENT_PROVIDER=demo)
//   GET  /api/trips, GET /api/trips/:code, POST /api/bookings

const express = require('express');
const B = require('../lib/booking');
const payments = require('../lib/payments');
const { renderBoardingPasses } = require('../lib/boardingPass');
const { documentStatus } = require('../lib/documentsGate');
const { html, raw, layout, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');
const itin = require('../lib/itinerary');

/** "3 days, overnight in Peñíscola and Clermont-Ferrand" */
function tripSummary(t) {
  const days = itin.parse(t.itinerary);
  if (days.length < 2) return '';
  const nights = itin.overnights(days);
  return `${days.length} days, overnight in ${nights.join(' and ')}`;
}

/** Date of day N of a trip, from its departure date. */
function dayDate(t, n) {
  const d = new Date(t.depart_at);
  if (isNaN(d)) return '';
  d.setDate(d.getDate() + n - 1);
  return fmtDate(d.toISOString().slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short' });
}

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
      ${r.cells.map(c => c.aisle ? raw('<span class="aisle"></span>') : html`<button type="button"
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

function kennelPanelHtml(trip, map, { detailed = false } = {}) {
  return html`<div class="kennels">
    <h3>Lower deck kennels</h3>
    <p class="hint">Each pet gets its own kennel, sized to fit. We assign kennel numbers when you book.</p>
    <table class="tbl kennel-tbl"><thead><tr><th>Size</th><th>Left</th></tr></thead><tbody>
      ${B.DOG_SIZES.map(s => html`<tr><td>${B.SIZE_LABEL[s]}</td>
        <td>${map.kennelsBySize[s].available} of ${map.kennelsBySize[s].total}</td></tr>`)}
    </tbody></table>
    ${detailed ? html`<div class="kennel-grid">${map.kennels.map(k => html`<span class="kennel k-${k.size}${k.available ? '' : ' taken'}" title="${k.label} ${k.size}${k.available ? '' : ' (taken)'}">${k.label}</span>`)}</div>` : ''}
  </div>`;
}

function faresTableHtml(trip) {
  const full = B.fares(trip, 'full'), half = B.fares(trip, 'half');
  return html`<table class="tbl fares-tbl"><thead><tr><th>Per passenger</th><th>Full journey</th><th>Half journey</th></tr></thead><tbody>
    <tr><td>1 person, no pet</td><td>${money(full.single)}</td><td>${money(half.single)}</td></tr>
    <tr><td>1 person with a large animal (over ${B.LARGE_PET_KG} kg)</td><td>${money(full.petLarge)}</td><td>${money(half.petLarge)}</td></tr>
    <tr><td>1 person with a small animal (${B.LARGE_PET_KG} kg or under)</td><td>${money(full.petSmall)}</td><td>${money(half.petSmall)}</td></tr>
    <tr><td>Each extra pet</td><td>${money(full.extra)}</td><td>${money(half.extra)}</td></tr>
  </tbody></table>`;
}

function dogFields(i, j, v) {
  const k = (f) => `p${i}_d${j}_${f}`;
  return html`<div class="dog-fields">
    <p class="dog-title">Pet ${j + 1}</p>
    <div class="grid4">
      <label>Name<input name="${k('name')}" value="${v(`d${j}_name`)}"></label>
      <label>Animal<select name="${k('species')}">
        ${[['dog', 'Dog'], ['cat', 'Cat'], ['other', 'Other']].map(([val, label]) => html`<option value="${val}" ${(v(`d${j}_species`) || 'dog') === val ? raw('selected') : ''}>${label}</option>`)}
      </select></label>
      <label>Breed<input name="${k('breed')}" value="${v(`d${j}_breed`)}"></label>
      <label>Weight (kg)<input name="${k('weight_kg')}" type="number" min="0.5" max="120" step="0.1" value="${v(`d${j}_weight_kg`)}" placeholder="for price"></label>
      <label>Kennel size<select name="${k('size')}" class="dog-size">
        <option value="">Choose</option>
        ${B.DOG_SIZES.map(s => html`<option value="${s}" ${v(`d${j}_size`) === s ? raw('selected') : ''}>${B.SIZE_LABEL[s]}</option>`)}
      </select></label>
    </div>
  </div>`;
}

function passengerFieldset(i, map, values = {}) {
  const v = (k) => values[`p${i}_${k}`] || '';
  const seats = map.rows.flatMap(r => r.cells.filter(c => !c.aisle && c.available));
  const hasDog = v('d0_name') || v('d1_name');
  return html`<fieldset class="card passenger" data-index="${i}">
    <legend>${i === 0 ? 'Passenger 1 (you)' : `Passenger ${i + 1}`}${i > 0 ? raw(' <small>optional</small>') : ''}</legend>
    <div class="grid2">
      <label>Full name<input name="p${i}_name" value="${v('name')}" autocomplete="${i === 0 ? 'name' : 'off'}" ${i === 0 ? raw('required') : ''}></label>
      <label>Seat<select name="p${i}_seat" class="seat-select">
        <option value="">Choose a seat</option>
        ${seats.map(s => html`<option value="${s.label}" ${v('seat') === s.label ? raw('selected') : ''}>${s.label}</option>`)}
      </select></label>
    </div>
    <details class="dog" ${hasDog || i === 0 ? raw('open') : ''}>
      <summary>Pets travelling with ${i === 0 ? 'you' : 'this passenger'} (up to ${B.MAX_DOGS_PER_PASSENGER})</summary>
      ${Array.from({ length: B.MAX_DOGS_PER_PASSENGER }, (_, j) => dogFields(i, j, v))}
    </details>
  </fieldset>`;
}

function formToRequest(body) {
  const passengers = [];
  for (let i = 0; i < B.MAX_PASSENGERS; i++) {
    const dogs = [];
    for (let j = 0; j < B.MAX_DOGS_PER_PASSENGER; j++) {
      const f = (k) => body[`p${i}_d${j}_${k}`];
      dogs.push({ name: f('name'), species: f('species'), breed: f('breed'), size: f('size'), weight_kg: f('weight_kg') });
    }
    passengers.push({ name: body[`p${i}_name`], seat: body[`p${i}_seat`], dogs });
  }
  return {
    customer: { name: body.customer_name || body.p0_name, email: body.customer_email, phone: body.customer_phone },
    payment_mode: body.payment_mode,
    from_stop: body.from_stop, to_stop: body.to_stop,
    passengers,
  };
}

function statusBadge(b) {
  const label = { reserved: 'Reserved, awaiting payment', paid: 'Paid and confirmed', cancelled: 'Cancelled' }[b.status];
  return html`<span class="badge badge-${b.status}">${label}</span>`;
}

function publicTrip(t, map) {
  return {
    code: t.code, title: t.title, origin: t.origin, destination: t.destination,
    pickup_point: t.pickup_point, depart_at: t.depart_at, arrive_at: t.arrive_at,
    international: !!t.international, travel_direction: t.travel_direction, notes: t.notes, itinerary: itin.parse(t.itinerary),
    currency: B.CURRENCY,
    fares_cents: { full: B.fares(t, 'full'), half: B.fares(t, 'half') },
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

// Document rules follow the booking's own leg (a half journey may stay within the EU).
const direction = (b) => require('../lib/itinerary').legDirection(b.trip, b.from_stop, b.to_stop);
const DOC_BADGE = { approved: 'Approved', pending: 'Being checked', rejected: 'Please re-upload', missing: 'Needed' };

function documentsCardHtml(docs) {
  if (!docs.enforced || !docs.pets.length) return '';
  return html`<div class="card">
    <h2>Pet documents</h2>
    <p>${docs.ok ? 'All documents are approved.' : 'We check every document before the journey. Your boarding passes are issued once everything below is approved.'}</p>
    ${docs.pets.map(({ pet, items }) => html`<h3>${pet.name}</h3><ul class="doc-list">
      ${items.map(i => html`<li><span>${i.label}</span> <span class="badge badge-${i.status === 'missing' ? 'pending' : i.status}">${DOC_BADGE[i.status]}</span></li>`)}
    </ul>`)}
    ${docs.ok ? '' : html`<a class="btn" href="/documents">Upload documents</a>`}
  </div>`;
}

module.exports = function bookingRoutes({ db, baseUrl }) {
  const r = express.Router();
  const form = express.urlencoded({ extended: false, limit: '50kb' });
  const json = express.json({ limit: '50kb' });
  const manageUrl = (b) => `/booking/${b.reference}?t=${b.access_token}`;
  const base = (req) => baseUrl || `${req.protocol}://${req.get('host')}`;

  // ---------- Trips ----------
  r.get('/trips', (req, res) => {
    const trips = B.listOpenTrips(db).map(t => ({ t, map: B.seatMap(db, t) }));
    res.send(layout({ title: 'Book a seat', body: html`
      <h1>Book a seat</h1>
      <p class="lead">Choose a trip, pick your seats on the upper deck, and add a kennel for each pet.</p>
      ${trips.length === 0 ? html`<div class="card"><p>No trips are open for booking right now. <a href="/enquire">Ask us about the next one.</a></p></div>` : ''}
      <div class="trip-list">${trips.map(({ t, map }) => html`
        <a class="card trip-card" href="/trips/${t.code}">
          <div class="trip-route">${t.origin} <span>→</span> ${t.destination}</div>
          <div class="trip-title">${t.title}</div>
          <div class="trip-meta">${fmtDate(t.depart_at)} · departs ${fmtTime(t.depart_at)}${t.arrive_at ? ` · arrives ${fmtDate(t.arrive_at)}` : ''}</div>
          ${tripSummary(t) ? html`<div class="trip-meta">${tripSummary(t)}</div>` : ''}
          <div class="trip-meta">From ${money(B.fares(t, 'full').single)} per passenger, ${money(B.fares(t, 'full').petSmall)} with a pet</div>
          <div class="trip-seats ${map.available === 0 ? 'full' : ''}">${map.available === 0 ? 'Fully booked' : `${map.available} seats and ${map.kennels.filter(k => k.available).length} kennels left`}</div>
        </a>`)}
      </div>` }));
  });

  function tripPage(res, trip, { values = {}, error = null, status = 200 } = {}) {
    const map = B.seatMap(db, trip);
    const points = B.boardingPoints(trip);
    const pay = values.payment_mode || 'pay_now';
    res.status(status).send(layout({ title: trip.title, body: html`
      <p><a href="/trips">← All trips</a></p>
      <h1>${trip.origin} → ${trip.destination}</h1>
      <p class="lead">Departs ${fmtDate(trip.depart_at)} at ${fmtTime(trip.depart_at)}${trip.pickup_point ? ` from ${trip.pickup_point}` : ''}${trip.arrive_at ? `. Arrives ${fmtDate(trip.arrive_at)} around ${fmtTime(trip.arrive_at)}` : ''}.</p>
      ${trip.notes ? html`<p>${trip.notes}</p>` : ''}
      ${itineraryHtml(trip)}
      ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
      ${map.available === 0 ? html`<div class="card"><p>This trip is fully booked. <a href="/enquire?topic=waitlist">Join the waiting list.</a></p></div>` : html`
      ${trip.international ? html`<div class="alert alert-info">This trip crosses ${trip.travel_direction === 'to_gb' ? 'into the UK' : 'into the EU'}. Every pet needs a microchip, a rabies vaccination and a pet passport or Animal Health Certificate${trip.travel_direction === 'to_gb' ? ', and dogs also need a tapeworm treatment from a vet 1 to 5 days before arriving in the UK' : ''}. <a href="/documents">Upload documents</a> once you've booked.</div>` : ''}
      <section class="fares"><h2>Prices</h2>${faresTableHtml(trip)}
        <p class="hint">A half journey joins or leaves at ${points.slice(1, -1).map(p => p.location).join(' or ')}.</p></section>
      <form method="post" action="/trips/${trip.code}/book" id="book-form"
            data-fares="${JSON.stringify({ full: B.fares(trip, 'full'), half: B.fares(trip, 'half') })}" data-stops="${points.length}">
          <fieldset class="card journey-pick">
            <legend>Your journey</legend>
            <div class="grid2">
              <label>Joining at<select name="from_stop" id="from_stop">
                ${points.slice(0, -1).map((p, k) => html`<option value="${p.location}" data-i="${k}" ${(values.from_stop || points[0].location) === p.location ? raw('selected') : ''}>${p.location}, day ${p.day} at ${p.time}</option>`)}
              </select></label>
              <label>Leaving at<select name="to_stop" id="to_stop">
                ${points.slice(1).map((p, k) => html`<option value="${p.location}" data-i="${k + 1}" ${(values.to_stop || points[points.length - 1].location) === p.location ? raw('selected') : ''}>${p.location}${p.arrival ? `, arriving day ${p.day} around ${p.time}` : `, day ${p.day} morning`}</option>`)}
              </select></label>
            </div>
            <p class="hint" id="journey-kind">Full journey</p>
          </fieldset>
        <div class="book-grid">
        <div class="book-map">
          <h2>Choose seats</h2>
          <p class="hint">Owners sit on the upper deck. Click a seat to give it to the highlighted passenger, or use the seat lists.</p>
          ${seatMapHtml(map, { interactive: true })}
          ${kennelPanelHtml(trip, map)}
        </div>
        <div class="book-form">
          <h2>Who's travelling</h2>
          ${[0, 1].map(i => passengerFieldset(i, map, values))}
          <details class="more-pax" ${[2, 3, 4, 5].some(i => values[`p${i}_name`]) ? raw('open') : ''}>
            <summary>Add more passengers (up to ${B.MAX_PASSENGERS})</summary>
            ${Array.from({ length: B.MAX_PASSENGERS - 2 }, (_, k) => passengerFieldset(k + 2, map, values))}
          </details>
          <fieldset class="card">
            <legend>Contact details</legend>
            <div class="grid2">
              <label>Email<input type="email" name="customer_email" value="${values.customer_email || ''}" autocomplete="email" required></label>
              <label>Phone <small>optional</small><input type="tel" name="customer_phone" value="${values.customer_phone || ''}" autocomplete="tel"></label>
            </div>
          </fieldset>
          <fieldset class="card">
            <legend>Payment</legend>
            <label class="radio"><input type="radio" name="payment_mode" value="pay_now" ${pay === 'pay_now' ? raw('checked') : ''}> Pay now and get your boarding passes straight away</label>
            <label class="radio"><input type="radio" name="payment_mode" value="reserve" ${pay === 'reserve' ? raw('checked') : ''}> Reserve now, pay within ${B.RESERVE_HOLD_HOURS} hours</label>
            <p class="total">Total: <strong id="total">${money(0)}</strong> <span class="hint">One way, per passenger. The fare with a pet covers one animal, priced by its weight: large animals are over 20 kg, small animals 20 kg or under. Each extra pet is charged separately.</span></p>
            <button class="btn" type="submit">Continue</button>
          </fieldset>
        </div>
        </div>
        <div class="mobile-total" aria-hidden="true"><span>Total <strong id="total-m">${money(0)}</strong></span><button class="btn" type="submit" tabindex="-1">Continue</button></div>
      </form>
      <script src="/js/booking.js" defer></script>`}` }));
  }

  r.get('/trips/:code', (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip || trip.status === 'cancelled') return res.status(404).send(layout({ title: 'Trip not found', body: html`<h1>Trip not found</h1><p><a href="/trips">See all trips</a></p>` }));
    tripPage(res, trip);
  });

  r.post('/trips/:code/book', form, (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send('Trip not found');
    try {
      const b = B.createBooking(db, trip.code, formToRequest(req.body));
      const pay = b.payment_mode === 'pay_now' && payments.checkoutUrl(b);
      res.redirect(303, pay || manageUrl(b));
    } catch (err) {
      if (!(err instanceof B.BookingError)) throw err;
      tripPage(res, trip, { values: req.body, error: err.message, status: err.status });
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
  r.get('/booking', (req, res) => findPage(res));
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

  r.get('/booking/:ref', withBooking, (req, res) => {
    const b = req.booking, t = b.trip;
    const pay = b.status === 'reserved' ? payments.checkoutUrl(b) : null;
    const docs = documentStatus(db, b, direction(b));
    res.send(layout({ title: `Booking ${b.reference}`, body: html`
      <h1>Booking ${b.reference}</h1>
      <p>${statusBadge(b)}</p>
      <p class="hint">Bookmark this page: it's your link to manage the booking and print boarding passes.</p>
      <div class="card">
        <h2>${b.from_stop || t.origin} → ${b.to_stop || t.destination}</h2>
        ${b.journey === 'half' ? html`<p><span class="badge">Half journey</span> on the ${t.origin} to ${t.destination} trip</p>` : ''}
        <p>Departs ${fmtDate(t.depart_at)} at ${fmtTime(t.depart_at)}${t.pickup_point ? ` from ${t.pickup_point}` : ''}${t.arrive_at ? html`<br>Arrives ${fmtDate(t.arrive_at)} around ${fmtTime(t.arrive_at)}` : ''}${tripSummary(t) ? html`<br>${tripSummary(t)}` : ''}</p>
        <table class="tbl"><thead><tr><th>Passenger</th><th>Seat</th><th>Pets and kennels</th></tr></thead><tbody>
          ${b.passengers.map(p => html`<tr><td>${p.name}</td><td>${p.seat_label}</td>
            <td>${p.dogs.length ? p.dogs.map(d => html`<div>${d.name}${d.breed ? ` (${d.breed})` : ''}: kennel ${d.kennel_label}, ${d.kennel_size}</div>`) : '-'}</td></tr>`)}
        </tbody></table>
        <p class="total">Total ${money(b.total_cents)}</p>
      </div>
      ${b.status !== 'cancelled' ? documentsCardHtml(docs) : ''}
      ${b.status === 'paid' && docs.ok ? html`
        <div class="card actions">
          <a class="btn" href="/booking/${b.reference}/boarding-pass.pdf?t=${b.access_token}" target="_blank" rel="noopener">Print boarding passes (PDF)</a>
          <a class="btn btn-light" href="/documents">Upload your pet's travel documents</a>
        </div>` : ''}
      ${b.status === 'reserved' ? html`
        <div class="card">
          <p>Your seats are held until <strong>${fmtDateTime(b.hold_expires_at)}</strong>. Boarding passes are issued once the booking is paid and your pet documents are approved.</p>
          ${pay ? html`<a class="btn" href="${pay}">Pay ${money(b.total_cents)} now</a>`
                : html`<p>We'll be in touch to take payment. Questions? <a href="/enquire?topic=booking">Send us a message</a> quoting ${b.reference}.</p>`}
          <p><a href="/documents">Upload your pet's travel documents</a> while you wait.</p>
        </div>` : ''}
      ${b.status === 'cancelled' ? html`<div class="card"><p>This booking was cancelled${b.cancel_reason ? `: ${b.cancel_reason}` : ''}. <a href="/trips/${t.code}">Book again</a></p></div>` : ''}
    ` }));
  });

  r.get('/booking/:ref/boarding-pass.pdf', withBooking, async (req, res) => {
    const b = req.booking;
    const docs = documentStatus(db, b, direction(b));
    if (b.status !== 'paid' || !docs.ok) {
      return res.status(403).send(layout({ title: 'Not yet available', body: html`<h1>Boarding passes aren't ready yet</h1>
        <p>${b.status !== 'paid' ? 'They are issued once your booking is paid and your pet documents are approved.' : 'They are issued once your pet documents are approved.'}
        <a href="/booking/${b.reference}?t=${b.access_token}">Back to your booking</a></p>` }));
    }
    const pdf = await renderBoardingPasses(b, { baseUrl: base(req) });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="boarding-pass-${b.reference}.pdf"`, 'Cache-Control': 'private, no-store' });
    res.send(pdf);
  });

  // ---------- Demo checkout (stand-in for a real payment provider) ----------
  if (payments.PROVIDER === 'demo') {
    r.get('/pay/:ref', withBooking, (req, res) => {
      const b = req.booking;
      if (b.status !== 'reserved') return res.redirect(303, manageUrl(b));
      res.send(layout({ title: 'Payment', body: html`
        <h1>Payment</h1>
        <div class="card narrow">
          <div class="alert alert-info"><strong>Test checkout.</strong> No payment provider is connected yet, so no money is taken. This page stands in for Stripe or similar.</div>
          <p>Booking ${b.reference}: ${b.passengers.length} passenger(s), ${b.dogs.length} dog(s)</p>
          <p class="total">Amount due ${money(b.total_cents)}</p>
          <form method="post" action="/pay/${b.reference}?t=${b.access_token}"><button class="btn" type="submit">Pay ${money(b.total_cents)} (test)</button></form>
          <p><a href="${manageUrl(b)}">Pay later instead</a> (seats held until ${fmtDateTime(b.hold_expires_at)})</p>
        </div>` }));
    });
    r.post('/pay/:ref', withBooking, (req, res) => {
      try {
        const b = B.markPaid(db, req.booking.id, `demo_${Date.now()}`);
        res.redirect(303, manageUrl(b));
      } catch (err) {
        if (!(err instanceof B.BookingError)) throw err;
        res.redirect(303, manageUrl(req.booking));
      }
    });
  }

  // ---------- JSON API ----------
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
        checkout_url: b.payment_mode === 'pay_now' && payments.checkoutUrl(b) ? `${base(req)}${payments.checkoutUrl(b)}` : null,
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
