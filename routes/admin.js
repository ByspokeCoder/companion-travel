'use strict';
// Admin pages for trips and bookings. Uses the shared admin sign-in from the
// enquiries-docs module (requireAdmin), so there is one login for the whole site.
//   GET  /admin                      bookings dashboard (filter by trip / status / search)
//   GET  /admin/bookings.csv         export
//   GET  /admin/bookings/:ref        booking detail, POST .../paid, .../cancel
//   GET  /admin/trips                trips with seat fill
//   GET  /admin/trips/new, POST      add trip; GET/POST /admin/trips/:code edit
//   GET  /admin/trips/:code/manifest passenger manifest with check-in status
//   GET  /admin/checkin/:token       target of the boarding pass QR code, POST to check in

const express = require('express');
const B = require('../lib/booking');
const itin = require('../lib/itinerary');
const { parsePassengerToken, verifyPassengerToken } = require('../lib/security');
const { html, raw, layout, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');

const money = B.poundsFromPence;
const badge = (s) => html`<span class="badge badge-${s}">${s}</span>`;
const dogText = (d) => `${d.name}${d.breed ? ` (${d.breed})` : ''}, kennel ${d.kennel_label} ${d.kennel_size}${d.weight_kg ? `, ${d.weight_kg} kg` : ''}`;

module.exports = function adminRoutes({ db, requireAdmin }) {
  if (typeof requireAdmin !== 'function') throw new Error('adminRoutes needs requireAdmin');
  const r = express.Router();
  const form = express.urlencoded({ extended: false, limit: '50kb' });
  r.use('/admin', (req, res, next) => {
    // /admin/login and /admin/logout belong to the shared sign-in module.
    if (req.path === '/login' || req.path === '/logout') return next('router');
    res.set('Cache-Control', 'no-store');
    requireAdmin(req, res, next);
  });
  const page = (title, body) => layout({ title, body, admin: true });

  // Document review status per dog, if the documents module is installed.
  function docSummary(dogId) {
    try {
      const rows = db.prepare('SELECT status, COUNT(*) AS n FROM pet_documents WHERE booking_dog_id = ? GROUP BY status').all(dogId);
      if (!rows.length) return 'no documents';
      return rows.map(r => `${r.n} ${r.status}`).join(', ');
    } catch { return null; }
  }

  function bookingRows({ trip, status, q }) {
    const where = [], args = [];
    if (trip) { where.push('t.code = ?'); args.push(trip); }
    if (status) { where.push('b.status = ?'); args.push(status); }
    if (q) {
      where.push(`(b.reference LIKE ? OR b.customer_name LIKE ? OR b.customer_email LIKE ?
        OR EXISTS (SELECT 1 FROM booking_dogs d WHERE d.booking_id = b.id AND d.name LIKE ?))`);
      const like = `%${q}%`; args.push(like, like, like, like);
    }
    return db.prepare(`SELECT b.*, t.code AS trip_code, t.origin, t.destination, t.depart_at,
        (SELECT COUNT(*) FROM booking_passengers p WHERE p.booking_id = b.id) AS pax,
        (SELECT group_concat(seat_label, ' ') FROM booking_passengers p WHERE p.booking_id = b.id) AS seats,
        (SELECT COUNT(*) FROM booking_dogs d WHERE d.booking_id = b.id) AS dogs
      FROM bookings b JOIN trips t ON t.id = b.trip_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY b.created_at DESC LIMIT 500`).all(...args);
  }

  // ---------- Dashboard ----------
  r.get('/admin', (req, res) => {
    B.releaseExpiredHolds(db);
    const f = { trip: String(req.query.trip || ''), status: String(req.query.status || ''), q: String(req.query.q || '').trim() };
    const rows = bookingRows(f);
    const trips = db.prepare('SELECT code, origin, destination, depart_at FROM trips ORDER BY depart_at').all();
    const stats = db.prepare(`SELECT
        SUM(status='paid') AS paid, SUM(status='reserved') AS reserved,
        COALESCE(SUM(CASE WHEN status='paid' THEN total_pence END),0) AS revenue,
        COALESCE(SUM(CASE WHEN status='reserved' THEN total_pence END),0) AS pending
      FROM bookings`).get();
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    res.send(page('Bookings', html`
      <h1>Bookings</h1>
      <div class="stats">
        <div class="card stat"><span>Paid bookings</span><strong>${stats.paid || 0}</strong></div>
        <div class="card stat"><span>Awaiting payment</span><strong>${stats.reserved || 0}</strong></div>
        <div class="card stat"><span>Taken</span><strong>${money(stats.revenue)}</strong></div>
        <div class="card stat"><span>Pending</span><strong>${money(stats.pending)}</strong></div>
      </div>
      <form class="filters card" method="get" action="/admin">
        <label>Trip<select name="trip"><option value="">All trips</option>
          ${trips.map(t => html`<option value="${t.code}" ${f.trip === t.code ? raw('selected') : ''}>${fmtDate(t.depart_at)} ${t.origin} → ${t.destination}</option>`)}
        </select></label>
        <label>Status<select name="status"><option value="">Any</option>
          ${['reserved', 'paid', 'cancelled'].map(s => html`<option ${f.status === s ? raw('selected') : ''}>${s}</option>`)}
        </select></label>
        <label>Search<input name="q" value="${f.q}" placeholder="Reference, name, email or dog"></label>
        <button class="btn" type="submit">Filter</button>
        <a class="btn btn-light" href="/admin/bookings.csv${qs ? `?${qs}` : ''}">Export CSV</a>
      </form>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>Ref</th><th>Trip</th><th>Lead booker</th><th>Seats</th><th>Dogs</th><th>Total</th><th>Status</th><th>Booked</th></tr></thead>
        <tbody>${rows.length === 0 ? raw('<tr><td colspan="8">No bookings match.</td></tr>') : rows.map(b => html`<tr>
          <td><a href="/admin/bookings/${b.reference}">${b.reference}</a></td>
          <td>${fmtDate(b.depart_at)}<br><small>${b.origin} → ${b.destination}</small></td>
          <td>${b.customer_name}<br><small>${b.customer_email}</small></td>
          <td>${b.seats}</td><td>${b.dogs}</td><td>${money(b.total_pence)}</td>
          <td>${badge(b.status)}</td><td><small>${fmtDateTime(b.created_at)}</small></td></tr>`)}
        </tbody></table></div>`));
  });

  r.get('/admin/bookings.csv', (req, res) => {
    const rows = bookingRows({ trip: req.query.trip, status: req.query.status, q: String(req.query.q || '').trim() });
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['reference', 'trip', 'depart_at', 'customer_name', 'customer_email', 'customer_phone', 'passengers', 'seats', 'dogs', 'total_gbp', 'status', 'payment_mode', 'created_at', 'paid_at'];
    const lines = [head.join(',')].concat(rows.map(b => [b.reference, b.trip_code, b.depart_at, b.customer_name, b.customer_email, b.customer_phone,
      b.pax, b.seats, b.dogs, (b.total_pence / 100).toFixed(2), b.status, b.payment_mode, b.created_at, b.paid_at].map(cell).join(',')));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="bookings.csv"' });
    res.send(lines.join('\n'));
  });

  // ---------- Booking detail ----------
  const loadBooking = (req, res, next) => {
    const b = B.getBookingByReference(db, req.params.ref);
    if (!b) return res.status(404).send(page('Not found', html`<h1>Booking not found</h1>`));
    req.booking = b; next();
  };

  r.get('/admin/bookings/:ref', loadBooking, (req, res) => {
    const b = req.booking, t = b.trip;
    const docs = (() => {
      try { return db.prepare('SELECT id, doc_type, status, original_name FROM pet_documents WHERE booking_id = ? ORDER BY id').all(b.id); }
      catch { return null; } // documents module not installed
    })();
    res.send(page(`Booking ${b.reference}`, html`
      <p><a href="/admin">← All bookings</a></p>
      <h1>${b.reference} ${badge(b.status)}</h1>
      <div class="grid2">
        <div class="card">
          <h2>Customer</h2>
          <p>${b.customer_name}<br><a href="mailto:${b.customer_email}">${b.customer_email}</a>${b.customer_phone ? html`<br>${b.customer_phone}` : ''}</p>
          <p><small>Booked ${fmtDateTime(b.created_at)} · ${b.payment_mode === 'reserve' ? 'Reserve now, pay later' : 'Pay now'}</small></p>
          ${b.status === 'reserved' ? html`<p>Hold expires ${fmtDateTime(b.hold_expires_at)}</p>` : ''}
          ${b.paid_at ? html`<p>Paid ${fmtDateTime(b.paid_at)}${b.payment_ref ? ` · ${b.payment_ref}` : ''}</p>` : ''}
          ${b.cancelled_at ? html`<p>Cancelled ${fmtDateTime(b.cancelled_at)}${b.cancel_reason ? `: ${b.cancel_reason}` : ''}</p>` : ''}
        </div>
        <div class="card">
          <h2>Trip</h2>
          <p><a href="/admin/trips/${t.code}/manifest">${t.origin} → ${t.destination}</a><br>${fmtDate(t.depart_at)}, ${fmtTime(t.depart_at)}</p>
          <p class="total">${money(b.total_pence)}</p>
        </div>
      </div>
      <div class="card">
        <h2>Passengers</h2>
        <table class="tbl"><thead><tr><th>Name</th><th>Seat</th><th>Dogs</th><th>Checked in</th></tr></thead><tbody>
          ${b.passengers.map(p => html`<tr><td>${p.name}</td><td>${p.seat_label}${p.active ? '' : raw(' <small>(released)</small>')}</td>
            <td>${p.dogs.length ? p.dogs.map(d => html`<div>${dogText(d)}${docSummary(d.id) ? html` <small>· ${docSummary(d.id)}</small>` : ''}</div>`) : '-'}</td>
            <td>${p.checked_in_at ? fmtDateTime(p.checked_in_at) : '-'}</td></tr>`)}
        </tbody></table>
      </div>
      ${docs ? html`<div class="card"><h2>Documents</h2>${docs.length === 0 ? html`<p>None uploaded yet.</p>` : html`<ul>${docs.map(d => html`<li><a href="/admin/documents/${d.id}">${d.doc_type}</a>: ${d.original_name} ${badge(d.status)}</li>`)}</ul>`}</div>` : ''}
      <div class="card actions">
        ${b.status === 'reserved' ? html`<form method="post" action="/admin/bookings/${b.reference}/paid" class="inline">
          <label>Payment note<input name="payment_ref" placeholder="e.g. bank transfer 12 Mar"></label>
          <button class="btn" type="submit">Mark as paid</button></form>` : ''}
        ${b.status !== 'cancelled' ? html`<form method="post" action="/admin/bookings/${b.reference}/cancel" class="inline">
          <label>Reason<input name="reason" placeholder="optional"></label>
          <button class="btn btn-danger" type="submit">Cancel booking and release seats</button></form>` : ''}
      </div>`));
  });

  r.post('/admin/bookings/:ref/paid', loadBooking, form, (req, res) => {
    try { B.markPaid(db, req.booking.id, String(req.body.payment_ref || 'manual').slice(0, 200)); }
    catch (err) { if (!(err instanceof B.BookingError)) throw err; }
    res.redirect(303, `/admin/bookings/${req.booking.reference}`);
  });
  r.post('/admin/bookings/:ref/cancel', loadBooking, form, (req, res) => {
    B.cancelBooking(db, req.booking.id, String(req.body.reason || 'Cancelled by Companion Travel').slice(0, 300));
    res.redirect(303, `/admin/bookings/${req.booking.reference}`);
  });

  // ---------- Trips ----------
  r.get('/admin/trips', (req, res) => {
    const trips = db.prepare('SELECT * FROM trips ORDER BY depart_at DESC').all();
    res.send(page('Trips', html`
      <h1>Trips</h1><p><a class="btn" href="/admin/trips/new">Add a trip</a></p>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Route</th><th>Seats sold</th><th>Kennels sold</th><th>Fares</th><th>Status</th><th></th></tr></thead><tbody>
      ${trips.map(t => { const m = B.seatMap(db, t); return html`<tr>
        <td>${fmtDate(t.depart_at)}<br><small>${fmtTime(t.depart_at)}</small></td>
        <td>${t.origin} → ${t.destination}<br><small>${t.code}</small></td>
        <td>${m.total - m.available} / ${m.total}</td>
        <td>${m.kennels.filter(k => !k.available).length} / ${m.kennels.length}</td>
        <td>Seat ${money(t.price_person_pence)}<br><small>Kennels ${money(t.price_kennel_small_pence)} / ${money(t.price_kennel_medium_pence)} / ${money(t.price_kennel_large_pence)}</small></td>
        <td>${badge(t.status)}</td>
        <td><a href="/admin/trips/${t.code}/manifest">Manifest</a> · <a href="/admin/trips/${t.code}">Edit</a> · <a href="/admin?trip=${encodeURIComponent(t.code)}">Bookings</a></td></tr>`; })}
      </tbody></table></div>`));
  });

  const tripFields = ['code', 'title', 'origin', 'destination', 'pickup_point', 'depart_at', 'arrive_at', 'seat_rows', 'seat_letters', 'kennel_layout', 'travel_direction', 'price_person', 'price_small', 'price_medium', 'price_large', 'status', 'notes', 'itinerary_text'];
  function tripForm(res, { trip = {}, error, isNew }) {
    const v = (k) => trip[k] ?? '';
    const pounds = (p) => (p === '' || p === undefined || p === null ? '' : (Number(p) / 100).toFixed(2));
    res.status(error ? 400 : 200).send(page(isNew ? 'Add trip' : `Edit ${trip.code}`, html`
      <p><a href="/admin/trips">← Trips</a></p><h1>${isNew ? 'Add a trip' : `Edit ${trip.code}`}</h1>
      ${error ? html`<div class="alert">${error}</div>` : ''}
      <form method="post" class="card" action="${isNew ? '/admin/trips/new' : `/admin/trips/${trip.code}`}">
        <div class="grid2">
          <label>Code (used in links)<input name="code" value="${v('code')}" placeholder="MAL-MAI-2027-03-01" ${isNew ? '' : raw('readonly')} required pattern="[A-Za-z0-9-]+"></label>
          <label>Title<input name="title" value="${v('title')}" required></label>
          <label>From<input name="origin" value="${v('origin')}" required></label>
          <label>To<input name="destination" value="${v('destination')}" required></label>
          <label>Pick-up point<input name="pickup_point" value="${v('pickup_point')}"></label>
          <label>Status<select name="status">${['open', 'closed', 'cancelled'].map(s => html`<option ${v('status') === s ? raw('selected') : ''}>${s}</option>`)}</select></label>
          <label>Departs<input type="datetime-local" name="depart_at" value="${v('depart_at')}" required></label>
          <label>Arrives<input type="datetime-local" name="arrive_at" value="${v('arrive_at')}"></label>
          <label>Seat fare (£)<input type="number" step="0.01" min="0" name="price_person" value="${trip.price_person ?? pounds(trip.price_person_pence)}" required></label>
          <label>Border crossing<select name="travel_direction">
            ${[['', 'None (UK only)'], ['to_gb', 'Into Great Britain (e.g. Spain to UK)'], ['to_eu', 'Into the EU (e.g. UK to Spain)']].map(([val, label]) => html`<option value="${val}" ${(v('travel_direction') || '') === val ? raw('selected') : ''}>${label}</option>`)}
          </select></label>
          <label>Small kennel fare (£)<input type="number" step="0.01" min="0" name="price_small" value="${trip.price_small ?? pounds(trip.price_kennel_small_pence)}" required></label>
          <label>Medium kennel fare (£)<input type="number" step="0.01" min="0" name="price_medium" value="${trip.price_medium ?? pounds(trip.price_kennel_medium_pence)}" required></label>
          <label>Large kennel fare (£)<input type="number" step="0.01" min="0" name="price_large" value="${trip.price_large ?? pounds(trip.price_kennel_large_pence)}" required></label>
          <label>Upper deck seat rows<input type="number" min="1" max="20" name="seat_rows" value="${v('seat_rows') || 8}"></label>
          <label>Seat letters per row (- is the aisle)<input name="seat_letters" value="${v('seat_letters') || 'AB-CD'}" pattern="[A-Za-z-]+"></label>
          <label>Lower deck kennels<input name="kennel_layout" value="${v('kennel_layout') || 'S6,M6,L4'}" placeholder="S6,M6,L4"><small>S, M, L and how many of each</small></label>
        </div>
        <label>Notes for customers<textarea name="notes" rows="3">${v('notes')}</textarea></label>
        <label>Itinerary <small>one stop per line as "time | activity | place", with a "Day 1", "Day 2" line before each day</small>
          <textarea name="itinerary_text" rows="16" class="mono" placeholder="Day 1&#10;08:00 | Depart | Malaga&#10;10:00-10:30 | Animal welfare stop | Almeria">${trip.itinerary_text ?? itin.toText(itin.parse(trip.itinerary))}</textarea></label>
        <button class="btn" type="submit">${isNew ? 'Add trip' : 'Save changes'}</button>
      </form>`));
  }
  function parseTrip(body) {
    const t = Object.fromEntries(tripFields.map(k => [k, String(body[k] ?? '').trim()]));
    if (!/^[A-Za-z0-9-]{3,40}$/.test(t.code)) throw new B.BookingError('Code must be 3 to 40 letters, numbers or dashes');
    for (const k of ['title', 'origin', 'destination', 'depart_at']) if (!t[k]) throw new B.BookingError(`Please fill in ${k.replace('_', ' ')}`);
    t.seat_rows = Math.max(1, Math.min(20, parseInt(t.seat_rows, 10) || 8));
    t.seat_letters = (t.seat_letters || 'AB-CD').toUpperCase();
    if (!/^[A-Z-]+$/.test(t.seat_letters) || !/[A-Z]/.test(t.seat_letters)) throw new B.BookingError('Seat letters should look like AB-CD');
    t.kennel_layout = (t.kennel_layout || 'S6,M6,L4').toUpperCase().replace(/\s+/g, '');
    if (!B.validKennelLayout(t.kennel_layout)) throw new B.BookingError('Kennels should look like S6,M6,L4');
    t.travel_direction = ['to_gb', 'to_eu'].includes(t.travel_direction) ? t.travel_direction : null;
    t.international = t.travel_direction ? 1 : 0;
    const pence = (x) => Math.round(parseFloat(x) * 100);
    t.price_person_pence = pence(t.price_person);
    t.price_kennel_small_pence = pence(t.price_small);
    t.price_kennel_medium_pence = pence(t.price_medium);
    t.price_kennel_large_pence = pence(t.price_large);
    for (const k of ['price_person_pence', 'price_kennel_small_pence', 'price_kennel_medium_pence', 'price_kennel_large_pence']) {
      if (!(t[k] >= 0)) throw new B.BookingError('Please give the seat fare and all three kennel fares');
    }
    if (!['open', 'closed', 'cancelled'].includes(t.status)) t.status = 'open';
    try { t.itinerary = JSON.stringify(itin.fromText(t.itinerary_text)); } catch (e) { throw new B.BookingError(e.message); }
    return t;
  }

  r.get('/admin/trips/new', (req, res) => tripForm(res, { isNew: true }));
  r.post('/admin/trips/new', form, (req, res) => {
    let t;
    try {
      t = parseTrip(req.body);
      db.prepare(`INSERT INTO trips (code,title,origin,destination,pickup_point,depart_at,arrive_at,international,travel_direction,seat_rows,seat_letters,kennel_layout,
          price_person_pence,price_kennel_small_pence,price_kennel_medium_pence,price_kennel_large_pence,status,notes,itinerary)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(t.code, t.title, t.origin, t.destination, t.pickup_point || null, t.depart_at, t.arrive_at || null,
        t.international, t.travel_direction, t.seat_rows, t.seat_letters, t.kennel_layout, t.price_person_pence, t.price_kennel_small_pence, t.price_kennel_medium_pence,
        t.price_kennel_large_pence, t.status, t.notes || null, t.itinerary);
    } catch (err) {
      const msg = err instanceof B.BookingError ? err.message : /UNIQUE/.test(err.message) ? 'A trip with that code already exists' : null;
      if (!msg) throw err;
      return tripForm(res, { trip: req.body, error: msg, isNew: true });
    }
    res.redirect(303, '/admin/trips');
  });

  r.get('/admin/trips/:code', (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send(page('Not found', html`<h1>Trip not found</h1>`));
    tripForm(res, { trip });
  });
  r.post('/admin/trips/:code', form, (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send('Trip not found');
    try {
      const t = parseTrip({ ...req.body, code: trip.code });
      // Don't let a layout change remove seats or kennels that are already sold.
      const sold = db.prepare('SELECT seat_label FROM booking_passengers WHERE trip_id = ? AND active = 1').all(trip.id).map(r => r.seat_label);
      const valid = new Set(B.allSeatLabels(t));
      const lost = sold.filter(s => !valid.has(s));
      if (lost.length) throw new B.BookingError(`That layout would remove sold seats: ${lost.join(', ')}`);
      const kennels = new Map(B.parseKennelLayout(t.kennel_layout).map(k => [k.label, k.size]));
      const soldK = db.prepare('SELECT kennel_label, kennel_size FROM booking_dogs WHERE trip_id = ? AND active = 1').all(trip.id);
      const lostK = soldK.filter(k => kennels.get(k.kennel_label) !== k.kennel_size).map(k => k.kennel_label);
      if (lostK.length) throw new B.BookingError(`That kennel layout would change sold kennels: ${lostK.join(', ')}`);
      db.prepare(`UPDATE trips SET title=?,origin=?,destination=?,pickup_point=?,depart_at=?,arrive_at=?,international=?,travel_direction=?,seat_rows=?,seat_letters=?,kennel_layout=?,
        price_person_pence=?,price_kennel_small_pence=?,price_kennel_medium_pence=?,price_kennel_large_pence=?,status=?,notes=?,itinerary=? WHERE id=?`).run(
        t.title, t.origin, t.destination, t.pickup_point || null, t.depart_at, t.arrive_at || null, t.international, t.travel_direction, t.seat_rows, t.seat_letters,
        t.kennel_layout, t.price_person_pence, t.price_kennel_small_pence, t.price_kennel_medium_pence, t.price_kennel_large_pence, t.status, t.notes || null, t.itinerary, trip.id);
    } catch (err) {
      if (!(err instanceof B.BookingError)) throw err;
      return tripForm(res, { trip: { ...req.body, code: trip.code }, error: err.message });
    }
    res.redirect(303, '/admin/trips');
  });

  r.get('/admin/trips/:code/manifest', (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send(page('Not found', html`<h1>Trip not found</h1>`));
    const pax = db.prepare(`SELECT p.*, b.reference, b.status, b.customer_phone
      FROM booking_passengers p JOIN bookings b ON b.id = p.booking_id
      WHERE p.trip_id = ? AND p.active = 1 ORDER BY CAST(p.seat_label AS INTEGER), p.seat_label`).all(trip.id);
    const dogs = db.prepare(`SELECT * FROM booking_dogs WHERE trip_id = ? AND active = 1 ORDER BY CAST(substr(kennel_label, 2) AS INTEGER)`).all(trip.id);
    const owner = new Map(pax.map(p => [p.id, p]));
    const map = B.seatMap(db, trip);
    const checked = pax.filter(p => p.checked_in_at).length;
    res.send(page(`Manifest ${trip.code}`, html`
      <p><a href="/admin/trips">← Trips</a></p>
      <h1>${trip.origin} → ${trip.destination}</h1>
      <p>${fmtDate(trip.depart_at)}, ${fmtTime(trip.depart_at)} · ${pax.length} passenger${pax.length === 1 ? '' : 's'} · ${dogs.length} dog${dogs.length === 1 ? '' : 's'} · ${checked} checked in</p>
      <p class="hint">Print this page for a paper manifest. Scan a boarding pass QR code with your phone camera to check a passenger in.</p>
      <h2>Upper deck: passengers</h2>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Seat</th><th>Passenger</th><th>Dogs</th><th>Booking</th><th>Phone</th><th>Checked in</th></tr></thead><tbody>
        ${pax.map(p => html`<tr><td>${p.seat_label}</td><td>${p.name}</td>
          <td>${dogs.filter(d => d.passenger_id === p.id).map(d => html`<div>${d.name} → ${d.kennel_label}</div>`)}</td>
          <td><a href="/admin/bookings/${p.reference}">${p.reference}</a> ${badge(p.status)}</td><td>${p.customer_phone || ''}</td>
          <td>${p.checked_in_at ? fmtTime(p.checked_in_at) : '-'}</td></tr>`)}
      </tbody></table></div>
      <h2>Lower deck: kennels</h2>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kennel</th><th>Dog</th><th>Breed, weight</th><th>Owner (seat)</th><th>Documents</th></tr></thead><tbody>
        ${dogs.map(d => { const o = owner.get(d.passenger_id); return html`<tr><td>${d.kennel_label} <small>${d.kennel_size}</small></td><td>${d.name}</td>
          <td>${[d.breed, d.weight_kg && `${d.weight_kg} kg`].filter(Boolean).join(', ') || '-'}${d.notes ? html`<br><small>${d.notes}</small>` : ''}</td>
          <td>${o ? `${o.name} (${o.seat_label})` : '-'}</td><td>${docSummary(d.id) ?? '-'}</td></tr>`; })}
      </tbody></table></div>
      <div class="grid2 print-hide">
        <div><h2>Seat map</h2>${require('./booking').seatMapHtml(map)}</div>
        <div>${require('./booking').kennelPanelHtml(trip, map, { detailed: true })}</div>
      </div>`));
  });

  // ---------- QR check-in ----------
  function resolveToken(token) {
    const t = parsePassengerToken(token);
    if (!t) return null;
    const p = db.prepare(`SELECT p.*, b.reference, b.status, b.id AS bid FROM booking_passengers p JOIN bookings b ON b.id = p.booking_id WHERE p.id = ?`).get(t.passengerId);
    if (!p || !verifyPassengerToken(token, p.reference)) return null;
    return p;
  }

  r.get('/admin/checkin/:token', (req, res) => {
    const p = resolveToken(req.params.token);
    if (!p) return res.status(404).send(page('Invalid pass', html`<div class="alert"><h1>Not a valid boarding pass</h1><p>This QR code wasn't issued by Companion Travel, or it has been altered.</p></div>`));
    const b = B.getBooking(db, p.bid), pax = b.passengers.find(x => x.id === p.id);
    const ok = b.status === 'paid' && pax.active;
    res.send(page(`Check in ${pax.name}`, html`
      <div class="card checkin ${ok ? 'ok' : 'bad'}">
        <h1>${pax.name}</h1>
        <p class="checkin-seat">Seat ${pax.seat_label}</p>
        <p>${b.trip.origin} → ${b.trip.destination}, ${fmtDate(b.trip.depart_at)} ${fmtTime(b.trip.depart_at)}</p>
        ${pax.dogs.length ? pax.dogs.map(d => html`<p class="checkin-dog">${d.name}${d.breed ? ` (${d.breed})` : ''} → kennel <strong>${d.kennel_label}</strong>${docSummary(d.id) ? html`<br><small>Documents: ${docSummary(d.id)}</small>` : ''}</p>`) : html`<p>No dogs</p>`}
        <p>Booking <a href="/admin/bookings/${b.reference}">${b.reference}</a> ${badge(b.status)}</p>
        ${!ok ? html`<div class="alert">Do not board: this booking is ${b.status}${pax.active ? '' : ' and the seat was released'}.</div>`
          : pax.checked_in_at ? html`<p class="checkin-done">Already checked in at ${fmtTime(pax.checked_in_at)}</p>`
          : html`<form method="post"><button class="btn btn-big" type="submit">Check in</button></form>`}
      </div>`));
  });
  r.post('/admin/checkin/:token', (req, res) => {
    const p = resolveToken(req.params.token);
    if (!p) return res.status(404).send('Invalid pass');
    const b = B.getBooking(db, p.bid);
    if (b.status === 'paid' && p.active) B.checkInPassenger(db, p.id);
    res.redirect(303, req.originalUrl);
  });

  return r;
};
