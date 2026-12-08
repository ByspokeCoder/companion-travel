'use strict';
// Admin pages for trips and bookings. Uses the shared admin sign-in from the
// enquiries-docs module (requireAdmin), so there is one login for the whole site.
//   GET  /admin                      bookings dashboard (filter by trip / status / search)
//   GET  /admin/bookings.csv         export
//   GET  /admin/bookings/:ref        booking detail, POST .../paid, .../cancel
//   GET  /admin/trips                trips with seat fill
//   GET  /admin/schedule             coach schedule: dates and times at each stop; POST /admin/schedule/new adds a trip
//   GET  /admin/schedule/:code, POST edit one trip's stops, dates and times (drives the booking calendar)
//   GET  /admin/trips/new            now redirects to the schedule; GET/POST /admin/trips/:code edits prices and layout
//   GET  /admin/trips/:code/manifest passenger manifest with check-in status
//   GET  /admin/checkin/:token       target of the boarding pass QR code, POST to check in

const express = require('express');
const B = require('../lib/booking');
const itin = require('../lib/itinerary');
const { parsePassengerToken, verifyPassengerToken } = require('../lib/security');
const { html, raw, layout, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');
const { documentStatus } = require('../lib/documentsGate');
const { renderBoardingPasses } = require('../lib/boardingPass');

// Document rules follow the booking's own leg (a part journey may stay within the EU).
const direction = (b) => require('../lib/itinerary').legDirection(b.trip, b.from_stop, b.to_stop);
const DOC_STATUS = { approved: 'approved', pending: 'waiting for review', rejected: 'rejected', missing: 'not uploaded' };

const money = B.formatMoney;
const badge = (s) => html`<span class="badge badge-${s}">${s}</span>`;
const dogText = (d) => `${d.name}${d.breed ? ` (${d.breed})` : ''}, ${d.kennel_label} ${d.kennel_size}${d.weight_kg ? `, ${d.weight_kg} kg` : ''}`;

module.exports = function adminRoutes({ db, requireAdmin, baseUrl }) {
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
        COALESCE(SUM(CASE WHEN status='paid' THEN total_cents WHEN status='deposit_paid' THEN deposit_cents END),0) AS revenue,
        COALESCE(SUM(CASE WHEN status='reserved' THEN total_cents END),0) AS pending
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
        <label>Search<input name="q" value="${f.q}" placeholder="Reference, name, email or pet"></label>
        <button class="btn" type="submit">Filter</button>
        <a class="btn btn-light" href="/admin/bookings.csv${qs ? `?${qs}` : ''}">Export CSV</a>
      </form>
      <div class="tbl-wrap"><table class="tbl tbl-cards">
        <thead><tr><th>Ref</th><th>Trip</th><th>Lead booker</th><th>Seats</th><th>Pets</th><th>Total</th><th>Status</th><th>Booked</th></tr></thead>
        <tbody>${rows.length === 0 ? raw('<tr><td colspan="8">No bookings match.</td></tr>') : rows.map(b => html`<tr>
          <td><a href="/admin/bookings/${b.reference}">${b.reference}</a></td>
          <td>${fmtDate(b.depart_at)}<br><small>${b.origin} → ${b.destination}</small></td>
          <td>${b.customer_name}<br><small>${b.customer_email}</small></td>
          <td>${b.seats}</td><td>${b.dogs}</td><td>${money(b.total_cents)}</td>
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
    const head = ['reference', 'trip', 'depart_at', 'customer_name', 'customer_email', 'customer_phone', 'passengers', 'seats', 'pets', 'journey', 'from_stop', 'to_stop', 'total_eur', 'status', 'payment_mode', 'created_at', 'paid_at'];
    const lines = [head.join(',')].concat(rows.map(b => [b.reference, b.trip_code, b.depart_at, b.customer_name, b.customer_email, b.customer_phone,
      b.pax, b.seats, b.dogs, b.journey, b.from_stop, b.to_stop, (b.total_cents / 100).toFixed(2), b.status, b.payment_mode, b.created_at, b.paid_at].map(cell).join(',')));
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
    const gate = documentStatus(db, b, direction(b));
    res.send(page(`Booking ${b.reference}`, html`
      <p><a href="/admin">← All bookings</a></p>
      <h1>${b.reference} ${badge(b.status)}</h1>
      <div class="grid2">
        <div class="card">
          <h2>Customer</h2>
          <p>${b.customer_name}<br><a href="mailto:${b.customer_email}">${b.customer_email}</a>${b.customer_phone ? html`<br>${b.customer_phone}` : ''}</p>
          <p><small>Booked ${fmtDateTime(b.created_at)} · ${{ reserve: 'Reserve now, pay later', deposit: `${B.DEPOSIT_PERCENT}% deposit, balance later` }[b.payment_mode] || 'Pay in full now'}</small></p>
          ${b.status === 'reserved' ? html`<p>Hold expires ${fmtDateTime(b.hold_expires_at)}</p>` : ''}
          ${b.deposit_cents ? html`<p>Deposit ${money(b.deposit_cents)}${b.deposit_paid_at ? ` paid ${fmtDateTime(b.deposit_paid_at)}` : ' not paid yet'}. Balance ${money(b.total_cents - b.deposit_cents)} due by ${fmtDateTime(b.balance_due_at)} (5pm UK time)${b.status === 'deposit_paid' && new Date(b.balance_due_at) < new Date() ? html` <strong>(overdue)</strong>` : ''}.</p>` : ''}
          ${b.paid_at ? html`<p>Paid ${fmtDateTime(b.paid_at)}${b.payment_ref ? ` · ${b.payment_ref}` : ''}</p>` : ''}
          ${b.cancelled_at ? html`<p>Cancelled ${fmtDateTime(b.cancelled_at)}${b.cancel_reason ? `: ${b.cancel_reason}` : ''}</p>` : ''}
        </div>
        <div class="card">
          <h2>Trip</h2>
          <p><a href="/admin/trips/${t.code}/manifest">${t.origin} → ${t.destination}</a><br>${fmtDate(t.depart_at)}, ${fmtTime(t.depart_at)}</p>
          <p>${b.journey === 'half' ? 'Part journey' : 'Full journey'}: ${b.from_stop || t.origin} to ${b.to_stop || t.destination}</p>
          <p class="total">${money(b.total_cents)}</p>
        </div>
      </div>
      <div class="card">
        <h2>Passengers</h2>
        <table class="tbl"><thead><tr><th>Name</th><th>Seat</th><th>Pets</th><th>Checked in</th></tr></thead><tbody>
          ${b.passengers.map(p => html`<tr><td>${p.name}</td><td>${p.seat_label}${p.active ? '' : raw(' <small>(released)</small>')}</td>
            <td>${p.dogs.length ? p.dogs.map(d => html`<div>${dogText(d)}${docSummary(d.id) ? html` <small>· ${docSummary(d.id)}</small>` : ''}</div>`) : '-'}</td>
            <td>${p.checked_in_at ? fmtDateTime(p.checked_in_at) : '-'}</td></tr>`)}
        </tbody></table>
      </div>
      ${gate.enforced && gate.pets.length ? html`<div class="card"><h2>Boarding pass</h2>
        ${gate.ok ? html`<p>All pet documents are approved${b.status === 'paid' ? ', so the customer can print their boarding passes.' : '. Boarding passes unlock once the booking is paid.'}</p>`
          : html`<p>Not issued yet. Still outstanding:</p><ul>${gate.missing.map(m => html`<li>${m.pet.name}: ${m.label} (${DOC_STATUS[m.status]})</li>`)}</ul>`}
      </div>` : ''}
      ${docs ? html`<div class="card"><h2>Documents</h2>${docs.length === 0 ? html`<p>None uploaded yet.</p>` : html`<ul>${docs.map(d => html`<li><a href="/admin/documents/${d.id}">${d.doc_type}</a>: ${d.original_name} ${badge(d.status)}</li>`)}</ul>`}</div>` : ''}
      <div class="card actions">
        ${b.status === 'paid' ? html`<a class="btn btn-light" href="/admin/bookings/${b.reference}/boarding-pass.pdf" target="_blank" rel="noopener">Download boarding passes${gate.ok ? '' : ' (documents not yet approved)'}</a>` : ''}
        ${b.status === 'reserved' || b.status === 'deposit_paid' ? html`<form method="post" action="/admin/bookings/${b.reference}/paid" class="inline">
          <label>Payment note<input name="payment_ref" placeholder="e.g. bank transfer 12 Mar"></label>
          ${b.status === 'reserved' && b.payment_mode === 'deposit' && b.deposit_cents ? html`<button class="btn btn-light" type="submit" name="amount" value="deposit">Mark deposit paid</button>` : ''}
          <button class="btn" type="submit" name="amount" value="full">Mark as paid in full</button></form>` : ''}
        ${b.status !== 'cancelled' ? html`<form method="post" action="/admin/bookings/${b.reference}/cancel" class="inline">
          <label>Reason<input name="reason" placeholder="optional"></label>
          <button class="btn btn-danger" type="submit">Cancel booking and release seats</button></form>` : ''}
      </div>`));
  });

  // Staff can print a paid booking's passes even before documents are approved,
  // e.g. when the documents were checked in person.
  r.get('/admin/bookings/:ref/boarding-pass.pdf', loadBooking, async (req, res) => {
    const b = req.booking;
    if (b.status !== 'paid') return res.status(409).send(page('Not paid', html`<h1>Boarding passes need a paid booking</h1><p><a href="/admin/bookings/${b.reference}">Back</a></p>`));
    const pdf = await renderBoardingPasses(b, { baseUrl: baseUrl || `${req.protocol}://${req.get('host')}` });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="boarding-pass-${b.reference}.pdf"` });
    res.send(pdf);
  });

  r.post('/admin/bookings/:ref/paid', loadBooking, form, (req, res) => {
    try { B.markPaid(db, req.booking.id, String(req.body.payment_ref || 'manual').slice(0, 200), new Date(), { full: req.body.amount !== 'deposit' }); }
    catch (err) { if (!(err instanceof B.BookingError)) throw err; }
    res.redirect(303, `/admin/bookings/${req.booking.reference}`);
  });
  r.post('/admin/bookings/:ref/cancel', loadBooking, form, (req, res) => {
    B.cancelBooking(db, req.booking.id, String(req.body.reason || 'Cancelled by Companion Travel').slice(0, 300));
    res.redirect(303, `/admin/bookings/${req.booking.reference}`);
  });

  // ---------- Schedule (Andrew, 8 Dec 2026) ----------
  // The days and times the coach is at each place. Admin only. This drives booking: the
  // customer picks a departure, then a date the coach calls there, then a destination.
  const ROUTES = {
    south: { label: 'Malaga to Maidstone (3 days)', prefix: 'MAL-MAI', days: itin.MALAGA_TO_MAIDSTONE, direction: 'to_gb' },
    north: { label: 'Maidstone to Malaga (3 days)', prefix: 'MAI-MAL', days: itin.MAIDSTONE_TO_MALAGA, direction: 'to_eu' },
  };
  // Andrew's prices (29 Nov 2026) for a new trip when there's no earlier trip to copy them from.
  const DEFAULT_FARES = { full_single: 50000, full_pet_large: 150000, full_pet_small: 130000, full_extra_pet: 60000,
    half_single: 25000, half_pet_large: 75000, half_pet_small: 65000, half_extra_pet: 30000 };
  const todayIso = () => new Date().toISOString().slice(0, 10);
  const longDay = (iso) => fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const directionFor = (origin, destination, fallback) => {
    const a = itin.countryOf(origin), b = itin.countryOf(destination);
    return b === 'GB' && a !== 'GB' ? 'to_gb' : a === 'GB' && b !== 'GB' ? 'to_eu' : (a && b ? null : fallback || null);
  };
  const activeBookings = (trip) => db.prepare(`SELECT reference, from_stop, to_stop FROM bookings WHERE trip_id = ? AND status <> 'cancelled'`).all(trip.id);

  function scheduleTable(t) {
    const rows = itin.toRows(t);
    const byDate = [];
    for (const r of rows) { const last = byDate[byDate.length - 1]; if (last && last.date === r.date) last.rows.push(r); else byDate.push({ date: r.date, rows: [r] }); }
    return html`<div class="tbl-wrap"><table class="tbl sched-table"><thead><tr><th>Time</th><th>Place</th><th>What happens</th></tr></thead>
      ${byDate.map(d => html`<tbody><tr class="sched-day"><th colspan="3">${longDay(d.date)}</th></tr>
        ${d.rows.map(r => html`<tr><td>${r.time}${r.until ? `–${r.until}` : ''}</td><td>${r.location}</td><td>${r.activity}</td></tr>`)}</tbody>`)}
    </table></div>`;
  }

  r.get('/admin/schedule', (req, res) => {
    const past = req.query.past === '1', today = todayIso();
    const ends = (t) => String(t.arrive_at || t.depart_at).slice(0, 10);
    const trips = db.prepare('SELECT * FROM trips ORDER BY depart_at').all().filter(t => (ends(t) < today) === past);
    if (past) trips.reverse();
    const err = req.query.error ? String(req.query.error).slice(0, 200) : '';
    res.send(page('Schedule', html`
      <h1>Coach schedule</h1>
      <p class="lead">The days and times the coach calls at each place. Customers can only book the dates listed here: they choose a departure, then one of these dates, then a destination.</p>
      ${err ? html`<div class="alert">${err}</div>` : ''}
      <form method="post" action="/admin/schedule/new" class="card" id="add">
        <h2>Add a trip</h2>
        <p class="hint">Starts from the standard route and times (08:00 departures, overnight in Peñíscola and Clermont-Ferrand). You can change any stop, date or time on the next page.</p>
        <div class="grid3">
          <label>Route<select name="route">${Object.entries(ROUTES).map(([k, v]) => html`<option value="${k}">${v.label}</option>`)}</select></label>
          <label>First day<input type="date" name="start" required min="${todayIso()}"></label>
          <label>Status<select name="status"><option value="open">Open for booking</option><option value="closed">Closed (not bookable yet)</option></select></label>
        </div>
        <button class="btn" type="submit">Add trip</button>
      </form>
      <p>${past ? html`<a href="/admin/schedule">← Upcoming trips</a>` : html`<a href="/admin/schedule?past=1">Past trips</a>`}</p>
      ${trips.length ? '' : html`<div class="card"><p>No ${past ? 'past' : 'upcoming'} trips.</p></div>`}
      ${trips.map(t => { const m = B.seatMap(db, t); return html`<section class="card sched-trip" id="${t.code}">
        <h2>${t.origin} → ${t.destination} ${badge(t.status)}</h2>
        <p>${longDay(t.depart_at.slice(0, 10))}${t.arrive_at ? ` to ${longDay(t.arrive_at.slice(0, 10))}` : ''} · ${m.total - m.available} of ${m.total} seats sold · <small>${t.code}</small></p>
        <p><a class="btn btn-small" href="/admin/schedule/${t.code}">Edit dates and times</a>
          <a class="btn btn-small btn-light" href="/admin/trips/${t.code}">Prices and seats</a>
          <a class="btn btn-small btn-light" href="/admin/trips/${t.code}/manifest">Manifest</a></p>
        ${scheduleTable(t)}
      </section>`; })}`));
  });

  r.post('/admin/schedule/new', form, (req, res) => {
    const route = ROUTES[req.body.route];
    const start = String(req.body.start || '');
    if (!route || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return res.redirect(303, `/admin/schedule?error=${encodeURIComponent('Choose a route and the first day')}#add`);
    // Copy prices, seats and bays from the latest trip on the same route, if there is one.
    const like = db.prepare('SELECT * FROM trips WHERE origin = ? ORDER BY depart_at DESC LIMIT 1').get(route.days[0].stops[0].location) || {};
    let code = `${route.prefix}-${start}`;
    for (let n = 2; B.getTripByCode(db, code); n++) code = `${route.prefix}-${start}-${n}`;
    const rows = [];
    for (const d of route.days) for (const s of d.stops) rows.push({ ...s, date: itin.addDays(start, d.day - 1) });
    const sch = itin.fromRows(rows);
    const fare = (k) => like[`fare_${k}_cents`] ?? DEFAULT_FARES[k];
    db.prepare(`INSERT INTO trips (code, title, origin, destination, pickup_point, depart_at, arrive_at, international, travel_direction,
        seat_rows, seat_letters, kennel_layout,
        fare_full_single_cents, fare_full_pet_large_cents, fare_full_pet_small_cents, fare_full_extra_pet_cents,
        fare_half_single_cents, fare_half_pet_large_cents, fare_half_pet_small_cents, fare_half_extra_pet_cents, itinerary, status, notes)
      VALUES (?,?,?,?,?,?,?,1,?, ?,?,?, ?,?,?,?,?,?,?,?, ?,?,?)`).run(
      code, `${sch.origin} to ${sch.destination}`, sch.origin, sch.destination, like.pickup_point || null, sch.departAt, sch.arriveAt, route.direction,
      like.seat_rows || 8, like.seat_letters || 'AB-C/6B,6C*', like.kennel_layout || 'L1-9,S10-15,M16-24',
      fare('full_single'), fare('full_pet_large'), fare('full_pet_small'), fare('full_extra_pet'),
      fare('half_single'), fare('half_pet_large'), fare('half_pet_small'), fare('half_extra_pet'),
      JSON.stringify(sch.days), req.body.status === 'closed' ? 'closed' : 'open', like.notes || null);
    res.redirect(303, `/admin/schedule/${code}?added=1`);
  });

  function scheduleEditor(res, trip, { rows, error, notice, status = 200 } = {}) {
    rows = rows || itin.toRows(trip);
    const blank = { date: '', time: '', until: '', location: '', activity: '' };
    const all = [...rows, blank, blank, blank];
    const booked = activeBookings(trip);
    const places = [...new Set(itin.MALAGA_TO_MAIDSTONE.flatMap(d => d.stops.map(s => s.location)))];
    res.status(status).send(page(`Schedule ${trip.code}`, html`
      <p><a href="/admin/schedule#${trip.code}">← Schedule</a></p>
      <h1>${trip.origin} → ${trip.destination} ${badge(trip.status)}</h1>
      <p class="hint">${trip.code}${booked.length ? ` · ${booked.length} booking${booked.length === 1 ? '' : 's'} on this trip: if you change a time, let those customers know.` : ''}</p>
      ${notice ? html`<div class="alert alert-ok">${notice}</div>` : ''}
      ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
      <form method="post" action="/admin/schedule/${trip.code}" class="card" id="sched-form">
        <p class="hint">One line per stop, in the order the coach calls. "Time" is when the coach arrives (or departs, for the first stop of a day); "Until" is when it leaves after a break. An overnight stay is two lines: arriving in the evening, then departing from the same place next morning. Customers can join and leave at any stop. Clear a line to remove it.</p>
        <div class="tbl-wrap"><table class="tbl sched-edit"><thead><tr><th>Date</th><th>Time</th><th>Until</th><th>Place</th><th>What happens</th></tr></thead><tbody id="sched-rows">
          ${all.map(r => html`<tr>
            <td class="c-date" data-label="Date"><input type="date" name="date" value="${r.date}" aria-label="Date"></td>
            <td class="c-time" data-label="Time"><input type="time" name="time" value="${r.time}" aria-label="Time"></td>
            <td class="c-time" data-label="Until"><input type="time" name="until" value="${r.until || ''}" aria-label="Until"></td>
            <td class="c-place" data-label="Place"><input name="location" value="${r.location}" list="places" aria-label="Place"></td>
            <td class="c-act" data-label="What happens"><input name="activity" value="${r.activity}" list="activities" aria-label="What happens"></td></tr>`)}
        </tbody></table></div>
        <datalist id="places">${places.map(p => html`<option value="${p}">`)}</datalist>
        <datalist id="activities">${['Depart', 'Animal welfare stop', 'Lunch', 'Overnight stay, pet-friendly hotel', 'Arrive'].map(a => html`<option value="${a}">`)}</datalist>
        <p><button type="button" class="btn btn-light btn-small" id="add-stop">+ Add a stop</button></p>
        <div class="grid2">
          <label>Move the whole trip so it starts on <small>optional: keeps every time and the gaps between days</small><input type="date" name="move_to"></label>
          <label>Status<select name="status">${['open', 'closed', 'cancelled'].map(s => html`<option value="${s}" ${trip.status === s ? raw('selected') : ''}>${{ open: 'Open for booking', closed: 'Closed (not bookable)', cancelled: 'Cancelled' }[s]}</option>`)}</select></label>
        </div>
        <button class="btn" type="submit">Save schedule</button>
      </form>
      <script src="/js/admin-schedule.js?v=20261208a" defer></script>`));
  }

  r.get('/admin/schedule/:code', (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send(page('Not found', html`<h1>Trip not found</h1><p><a href="/admin/schedule">Schedule</a></p>`));
    scheduleEditor(res, trip, { notice: req.query.added ? 'Trip added with the standard times. Check the dates and times, then save.' : req.query.saved ? 'Schedule saved.' : null });
  });

  r.post('/admin/schedule/:code', form, (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send('Trip not found');
    const list = (k) => [].concat(req.body[k] ?? []).map(String);
    const dates = list('date'), times = list('time'), untils = list('until'), places = list('location'), acts = list('activity');
    let rows = dates.map((date, i) => ({ date, time: times[i] || '', until: untils[i] || '', location: places[i] || '', activity: acts[i] || '' }));
    try {
      // Optional: shift every date so the trip starts on another day.
      const moveTo = String(req.body.move_to || '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(moveTo)) {
        const first = rows.find(r => /^\d{4}-\d{2}-\d{2}$/.test(r.date));
        if (first) { const shift = itin.daysBetween(first.date, moveTo); rows = rows.map(r => (/^\d{4}-\d{2}-\d{2}$/.test(r.date) ? { ...r, date: itin.addDays(r.date, shift) } : r)); }
      }
      const sch = itin.fromRows(rows);
      // Every booked passenger's stops must still be on the trip, in the same order.
      const test = { ...trip, depart_at: sch.departAt, itinerary: JSON.stringify(sch.days) };
      const pts = itin.boardingPoints(test).map(p => p.location);
      const broken = activeBookings(trip).filter(b => {
        const i = pts.indexOf(b.from_stop || trip.origin), j = pts.lastIndexOf(b.to_stop || trip.destination);
        return i < 0 || j <= i;
      });
      if (broken.length) throw new B.BookingError(`These bookings join or leave at a stop this change removes or reorders: ${broken.map(b => `${b.reference} (${b.from_stop || trip.origin} to ${b.to_stop || trip.destination})`).join(', ')}. Cancel or move them first.`);
      const status = ['open', 'closed', 'cancelled'].includes(req.body.status) ? req.body.status : trip.status;
      const autoTitle = trip.title === `${trip.origin} to ${trip.destination}`;
      db.prepare(`UPDATE trips SET itinerary = ?, depart_at = ?, arrive_at = ?, origin = ?, destination = ?, title = ?, travel_direction = ?, international = ?, status = ? WHERE id = ?`)
        .run(JSON.stringify(sch.days), sch.departAt, sch.arriveAt, sch.origin, sch.destination,
          autoTitle ? `${sch.origin} to ${sch.destination}` : trip.title,
          directionFor(sch.origin, sch.destination, trip.travel_direction), directionFor(sch.origin, sch.destination, trip.travel_direction) ? 1 : 0, status, trip.id);
    } catch (err) {
      if (!(err instanceof B.BookingError) && !/^(Row|A trip|Itinerary)/.test(err.message) && !/is not after row/.test(err.message)) throw err;
      return scheduleEditor(res, trip, { rows: rows.filter(r => Object.values(r).some(v => String(v).trim())), error: err.message, status: 400 });
    }
    res.redirect(303, `/admin/schedule/${trip.code}?saved=1`);
  });

  // ---------- Trips ----------
  r.get('/admin/trips', (req, res) => {
    const trips = db.prepare('SELECT * FROM trips ORDER BY depart_at DESC').all();
    res.send(page('Trips', html`
      <h1>Trips</h1><p><a class="btn" href="/admin/schedule#add">Add a trip</a> <a class="btn btn-light" href="/admin/schedule">Schedule</a></p>
      <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Date</th><th>Route</th><th>Seats sold</th><th>Pet bays sold</th><th>Fares</th><th>Status</th><th></th></tr></thead><tbody>
      ${trips.map(t => { const m = B.seatMap(db, t); return html`<tr>
        <td>${fmtDate(t.depart_at)}<br><small>${fmtTime(t.depart_at)}</small></td>
        <td>${t.origin} → ${t.destination}<br><small>${t.code}</small></td>
        <td>${m.total - m.available} / ${m.total}</td>
        <td>${m.kennels.filter(k => !k.available).length} / ${m.kennels.length}</td>
        <td>${money(B.fares(t, 'full').single)} · ${money(B.fares(t, 'full').petSmall)}–${money(B.fares(t, 'full').petLarge)} with pet<br><small>1 to 6 stops ${money(B.fares(t, 'half').single)} · ${money(B.fares(t, 'half').petSmall)}–${money(B.fares(t, 'half').petLarge)}</small></td>
        <td>${badge(t.status)}</td>
        <td><a href="/admin/trips/${t.code}/manifest">Manifest</a> · <a href="/admin/schedule/${t.code}">Times</a> · <a href="/admin/trips/${t.code}">Edit</a> · <a href="/admin?trip=${encodeURIComponent(t.code)}">Bookings</a></td></tr>`; })}
      </tbody></table></div>`));
  });

  const FARES = [
    ['full_single', '9 to 12 stops, 1 person'], ['full_pet_large', '9 to 12 stops, with a large animal (over 20 kg)'],
    ['full_pet_small', '9 to 12 stops, with a small animal (20 kg or under)'], ['full_extra_pet', '9 to 12 stops, each extra pet'],
    ['half_single', '1 to 6 stops, 1 person'], ['half_pet_large', '1 to 6 stops, with a large animal (over 20 kg)'],
    ['half_pet_small', '1 to 6 stops, with a small animal (20 kg or under)'], ['half_extra_pet', '1 to 6 stops, each extra pet'],
  ];
  const tripFields = ['code', 'title', 'origin', 'destination', 'pickup_point', 'depart_at', 'arrive_at', 'seat_rows', 'seat_letters', 'kennel_layout',
    'travel_direction', 'status', 'notes', 'itinerary_text', ...FARES.map(([k]) => `fare_${k}`)];
  // Columns written on insert/update, in order.
  const COLS = ['title', 'origin', 'destination', 'pickup_point', 'depart_at', 'arrive_at', 'international', 'travel_direction', 'seat_rows', 'seat_letters',
    'kennel_layout', ...FARES.map(([k]) => `fare_${k}_cents`), 'status', 'notes', 'itinerary'];
  const colValues = (t) => COLS.map(c => (t[c] === '' || t[c] === undefined ? null : t[c]));

  function tripForm(res, { trip = {}, error, isNew }) {
    const v = (k) => trip[k] ?? '';
    const euros = (c) => (c === '' || c === undefined || c === null ? '' : (Number(c) / 100).toFixed(2));
    res.status(error ? 400 : 200).send(page(isNew ? 'Add trip' : `Edit ${trip.code}`, html`
      <p><a href="/admin/trips">← Trips</a></p><h1>${isNew ? 'Add a trip' : `Edit ${trip.code}`}</h1>
      ${error ? html`<div class="alert">${error}</div>` : ''}
      <form method="post" class="card" action="${isNew ? '/admin/trips/new' : `/admin/trips/${trip.code}`}">
        <div class="grid2">
          <label>Code (used in links)<input name="code" value="${v('code')}" placeholder="MAL-MAI-2027-06-01" ${isNew ? '' : raw('readonly')} required pattern="[A-Za-z0-9-]+"></label>
          <label>Title<input name="title" value="${v('title')}" required></label>
          ${isNew ? html`<label>From<input name="origin" value="${v('origin')}" required></label>
          <label>To<input name="destination" value="${v('destination')}" required></label>` : ''}
          <label>Pick-up point<input name="pickup_point" value="${v('pickup_point')}"></label>
          <label>Status<select name="status">${['open', 'closed', 'cancelled'].map(s => html`<option ${v('status') === s ? raw('selected') : ''}>${s}</option>`)}</select></label>
          ${isNew ? html`<label>Departs<input type="datetime-local" name="depart_at" value="${v('depart_at')}" required></label>
          <label>Arrives<input type="datetime-local" name="arrive_at" value="${v('arrive_at')}"></label>` : ''}
          <label>Border crossing<select name="travel_direction">
            ${[['', 'None (UK only)'], ['to_gb', 'Into Great Britain (e.g. Spain to UK)'], ['to_eu', 'Into the EU (e.g. UK to Spain)']].map(([val, label]) => html`<option value="${val}" ${(v('travel_direction') || '') === val ? raw('selected') : ''}>${label}</option>`)}
          </select></label>
          <span></span>
          ${FARES.map(([k, label]) => html`<label>${label} (€)<input type="number" step="0.01" min="0" name="fare_${k}" value="${trip[`fare_${k}`] ?? euros(trip[`fare_${k}_cents`])}" required></label>`)}
          <label>Upper deck seat rows<input type="number" min="1" max="20" name="seat_rows" value="${v('seat_rows') || 8}"></label>
          <label>Seat letters per row (- is the aisle, then / and any places with no seat, * for the stairs)<input name="seat_letters" value="${v('seat_letters') || 'AB-C/6B,6C*'}" pattern="[A-Za-z\-]+(/[0-9]+[A-Za-z]\*?(,[0-9]+[A-Za-z]\*?)*)?"></label>
          <label>Lower deck pet bays<input name="kennel_layout" value="${v('kennel_layout') || 'L1-9,S10-15,M16-24'}" placeholder="L1-9,S10-15,M16-24"><small>S, M or L and the bay numbers, e.g. L1-9 (or S6 for six numbered K1 on)</small></label>
        </div>
        <label>Notes for customers<textarea name="notes" rows="3">${v('notes')}</textarea></label>
${isNew ? html`        <label>Itinerary <small>one stop per line as "time | activity | place", with a "Day 1", "Day 2" line before each day. Passengers can join and leave at any stop. Fares come in three bands: 1 to 6 stops, 7 to 8 stops (halfway between) and 9 to 12 stops (the full fares).</small>
          <textarea name="itinerary_text" rows="16" class="mono" placeholder="Day 1&#10;08:00 | Depart | Malaga&#10;10:00-10:30 | Animal welfare stop | Almeria">${trip.itinerary_text ?? itin.toText(itin.parse(trip.itinerary))}</textarea></label>` : html`<div class="card"><h2>Route, dates and times</h2><p>${trip.origin} → ${trip.destination}, ${fmtDate(String(trip.depart_at || '').slice(0, 10))}. <a href="/admin/schedule/${trip.code}">Edit the stops, dates and times on the schedule</a>.</p></div>`}
        <button class="btn" type="submit">${isNew ? 'Add trip' : 'Save changes'}</button>
      </form>`));
  }
  function parseTrip(body) {
    const t = Object.fromEntries(tripFields.map(k => [k, String(body[k] ?? '').trim()]));
    if (!/^[A-Za-z0-9-]{3,40}$/.test(t.code)) throw new B.BookingError('Code must be 3 to 40 letters, numbers or dashes');
    for (const k of ['title', 'origin', 'destination', 'depart_at']) if (!t[k]) throw new B.BookingError(`Please fill in ${k.replace('_', ' ')}`);
    t.seat_rows = Math.max(1, Math.min(20, parseInt(t.seat_rows, 10) || 8));
    t.seat_letters = String(t.seat_letters || 'AB-C/6B,6C*').toUpperCase().replace(/\s+/g, '');
    if (!/^[A-Z-]*[A-Z][A-Z-]*(\/\d+[A-Z]\*?(,\d+[A-Z]\*?)*)?$/.test(t.seat_letters)) throw new B.BookingError('Seat letters should look like AB-C, or AB-C/6B,6C* where 6B and 6C have no seat and * marks the stairs');
    t.kennel_layout = (t.kennel_layout || 'L1-9,S10-15,M16-24').toUpperCase().replace(/\s+/g, '');
    if (!B.validKennelLayout(t.kennel_layout)) throw new B.BookingError('Pet bays should look like L1-9,S10-15,M16-24');
    t.travel_direction = ['to_gb', 'to_eu'].includes(t.travel_direction) ? t.travel_direction : null;
    t.international = t.travel_direction ? 1 : 0;
    for (const [k, label] of FARES) {
      const cents = Math.round(parseFloat(t[`fare_${k}`]) * 100);
      if (!(cents >= 0)) throw new B.BookingError(`Please give a price for "${label}"`);
      t[`fare_${k}_cents`] = cents;
    }
    if (!['open', 'closed', 'cancelled'].includes(t.status)) t.status = 'open';
    try { t.itinerary = JSON.stringify(itin.fromText(t.itinerary_text)); } catch (e) { throw new B.BookingError(e.message); }
    return t;
  }

  r.get('/admin/trips/new', (req, res) => res.redirect(302, '/admin/schedule#add'));
  r.post('/admin/trips/new', form, (req, res) => {
    try {
      const t = parseTrip(req.body);
      db.prepare(`INSERT INTO trips (code, ${COLS.join(', ')}) VALUES (?, ${COLS.map(() => '?').join(', ')})`).run(t.code, ...colValues(t));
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
      // Route, dates and times are edited on the schedule page; keep them as they are.
      const t = parseTrip({ ...req.body, code: trip.code, origin: trip.origin, destination: trip.destination, depart_at: trip.depart_at,
        arrive_at: trip.arrive_at, itinerary_text: itin.toText(itin.parse(trip.itinerary)) });
      // Don't let a layout change remove seats or kennels that are already sold.
      const sold = db.prepare('SELECT seat_label FROM booking_passengers WHERE trip_id = ? AND active = 1').all(trip.id).map(r => r.seat_label);
      const valid = new Set(B.allSeatLabels(t));
      const lost = sold.filter(s => !valid.has(s));
      if (lost.length) throw new B.BookingError(`That layout would remove sold seats: ${lost.join(', ')}`);
      const kennels = new Map(B.parseKennelLayout(t.kennel_layout).map(k => [k.label, k.size]));
      const soldK = db.prepare('SELECT kennel_label, kennel_size FROM booking_dogs WHERE trip_id = ? AND active = 1').all(trip.id);
      const lostK = soldK.filter(k => kennels.get(k.kennel_label) !== k.kennel_size).map(k => k.kennel_label);
      if (lostK.length) throw new B.BookingError(`That bay layout would change sold pet bays: ${lostK.join(', ')}`);
      db.prepare(`UPDATE trips SET ${COLS.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...colValues(t), trip.id);
    } catch (err) {
      if (!(err instanceof B.BookingError)) throw err;
      return tripForm(res, { trip: { ...req.body, code: trip.code, origin: trip.origin, destination: trip.destination, depart_at: trip.depart_at }, error: err.message });
    }
    res.redirect(303, '/admin/trips');
  });

  r.get('/admin/trips/:code/manifest', (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send(page('Not found', html`<h1>Trip not found</h1>`));
    const pax = db.prepare(`SELECT p.*, b.reference, b.status, b.customer_phone, b.from_stop, b.to_stop, b.journey
      FROM booking_passengers p JOIN bookings b ON b.id = p.booking_id
      WHERE p.trip_id = ? AND p.active = 1 ORDER BY CAST(p.seat_label AS INTEGER), p.seat_label`).all(trip.id);
    const dogs = db.prepare(`SELECT * FROM booking_dogs WHERE trip_id = ? AND active = 1 ORDER BY CAST(replace(replace(kennel_label, 'Bay ', ''), 'K', '') AS INTEGER)`).all(trip.id);
    const owner = new Map(pax.map(p => [p.id, p]));
    const map = B.seatMap(db, trip);
    const checked = pax.filter(p => p.checked_in_at).length;
    res.send(page(`Manifest ${trip.code}`, html`
      <p><a href="/admin/trips">← Trips</a></p>
      <h1>${trip.origin} → ${trip.destination}</h1>
      <p>${fmtDate(trip.depart_at)}, ${fmtTime(trip.depart_at)} · ${pax.length} passenger${pax.length === 1 ? '' : 's'} · ${dogs.length} pet${dogs.length === 1 ? '' : 's'} · ${checked} checked in</p>
      <p class="hint">Print this page for a paper manifest. Scan a boarding pass QR code with your phone camera to check a passenger in.</p>
      <h2>Upper deck: passengers</h2>
      <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Seat</th><th>Passenger</th><th>Joins → leaves</th><th>Pets</th><th>Booking</th><th>Phone</th><th>Checked in</th></tr></thead><tbody>
        ${pax.map(p => html`<tr><td>${p.seat_label}</td><td>${p.name}</td>
          <td>${p.from_stop || trip.origin} → ${p.to_stop || trip.destination}${p.journey === 'half' ? raw(' <small>(part)</small>') : ''}</td>
          <td>${dogs.filter(d => d.passenger_id === p.id).map(d => html`<div>${d.name} → ${d.kennel_label}</div>`)}</td>
          <td><a href="/admin/bookings/${p.reference}">${p.reference}</a> ${badge(p.status)}</td><td>${p.customer_phone || ''}</td>
          <td>${p.checked_in_at ? fmtTime(p.checked_in_at) : '-'}</td></tr>`)}
      </tbody></table></div>
      <h2>Lower deck: kennels</h2>
      <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Bay</th><th>Pet</th><th>Animal, breed, weight</th><th>Owner (seat)</th><th>Documents</th></tr></thead><tbody>
        ${dogs.map(d => { const o = owner.get(d.passenger_id); return html`<tr><td>${d.kennel_label} <small>${d.kennel_size}</small></td><td>${d.name}</td>
          <td>${[d.species !== 'dog' ? d.species : 'dog', d.breed, d.weight_kg && `${d.weight_kg} kg`].filter(Boolean).join(', ')}${d.notes ? html`<br><small>${d.notes}</small>` : ''}</td>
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
        ${pax.dogs.length ? pax.dogs.map(d => html`<p class="checkin-dog">${d.name}${d.breed ? ` (${d.breed})` : ''} → <strong>${d.kennel_label}</strong>${docSummary(d.id) ? html`<br><small>Documents: ${docSummary(d.id)}</small>` : ''}</p>`) : html`<p>No pets</p>`}
        <p>Booking <a href="/admin/bookings/${b.reference}">${b.reference}</a> ${badge(b.status)}</p>
        ${(() => { const g = documentStatus(db, b, direction(b)); return g.ok ? '' : html`<div class="alert">Pet documents not all approved: ${g.missing.map(m => `${m.pet.name} ${m.label.toLowerCase()}`).join(', ')}.</div>`; })()}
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
