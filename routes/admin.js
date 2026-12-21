'use strict';
// Admin pages for trips and bookings. Uses the shared admin sign-in from the
// enquiries-docs module (requireAdmin), so there is one login for the whole site.
//   (dashboard, booking search and refunds: routes/adminConsole.js)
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
const IDS = require('../public/js/countries');
/** A traveller's ID for staff, e.g. "Passport 123456789, United Kingdom, expires 1 Jan 2031". */
const idText = (p) => p.id_type ? [IDS.idLabel(p.id_type) + (p.id_number ? ` ${p.id_number}` : ''), p.id_country,
  p.id_expiry ? `expires ${new Date(p.id_expiry + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}` : ''].filter(Boolean).join(', ') : '-';
const itin = require('../lib/itinerary');
const { parsePassengerToken, verifyPassengerToken } = require('../lib/security');
const { html, raw, layout, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');
const { documentStatus } = require('../lib/documentsGate');
const { renderBoardingPasses } = require('../lib/boardingPass');
const REQ = require('../lib/requirements');
const HOTELS = require('../public/js/hotels');
const { activityFor } = require('../lib/activity');
const { refundCard } = require('./adminConsole');

// Document rules follow the booking's own leg (a part journey may stay within the EU).
const direction = (b) => require('../lib/itinerary').legDirection(b.trip, b.from_stop, b.to_stop);
const DOC_STATUS = { approved: 'approved', pending: 'waiting for review', rejected: 'rejected', missing: 'not uploaded' };

const money = B.formatMoney;
const badge = (s) => html`<span class="badge badge-${s}">${s}</span>`;
const dogText = (d) => `${d.name}${d.breed ? ` (${d.breed})` : ''}, ${d.kennel_label} ${d.kennel_size}${d.weight_kg ? `, ${d.weight_kg} kg` : ''}`;

module.exports = function adminRoutes({ db, requireAdmin, baseUrl, emailsPanel = () => '', emails = () => null, afterChange = () => {} }) {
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
      const rows = db.prepare('SELECT status, COUNT(*) AS n FROM pet_documents WHERE booking_dog_id = ? AND superseded_by IS NULL GROUP BY status').all(dogId);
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

  // The dashboard (/admin) and booking search (/admin/bookings) are in routes/adminConsole.js.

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
    res.send(page(`Booking ${b.reference}`, html`
      <p><a href="/admin/bookings">← All bookings</a></p>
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
      <div class="card" id="passengers">
        <h2>Passengers</h2>
        <table class="tbl"><thead><tr><th>Name</th><th>ID</th><th>ID check</th><th>Seat</th><th>Pets</th><th>Checked in</th></tr></thead><tbody>
          ${b.passengers.map(p => html`<tr><td>${p.name}</td><td>${idText(p)}</td><td>${idCheckCell(b, p)}</td><td>${p.seat_label}${p.active ? '' : raw(' <small>(released)</small>')}</td>
            <td>${p.dogs.length ? p.dogs.map(d => html`<div>${dogText(d)}${docSummary(d.id) ? html` <small>· ${docSummary(d.id)}</small>` : ''}</div>`) : '-'}</td>
            <td>${p.checked_in_at ? fmtDateTime(p.checked_in_at) : '-'}</td></tr>`)}
        </tbody></table>
      </div>
      ${hotelsCard(b)}
      ${checklistCard(b)}
      ${docs ? html`<div class="card"><h2>Documents</h2>${docs.length === 0 ? html`<p>None uploaded yet.</p>` : html`<ul>${docs.map(d => html`<li><a href="/admin/documents/${d.id}">${d.doc_type}</a>: ${d.original_name} ${badge(d.status)}</li>`)}</ul>`}</div>` : ''}
      <div class="card actions">
        ${b.status === 'paid' ? html`<a class="btn btn-light" href="/admin/bookings/${b.reference}/boarding-pass.pdf" target="_blank" rel="noopener">Download boarding passes${REQ.bookingChecklist(db, b).ready ? '' : ' (checklist not complete)'}</a>` : ''}
        ${b.status === 'reserved' || b.status === 'deposit_paid' ? html`<form method="post" action="/admin/bookings/${b.reference}/paid" class="inline">
          <label>Payment note<input name="payment_ref" placeholder="e.g. bank transfer 12 Mar"></label>
          ${b.status === 'reserved' && b.payment_mode === 'deposit' && b.deposit_cents ? html`<button class="btn btn-light" type="submit" name="amount" value="deposit">Mark deposit paid</button>` : ''}
          <button class="btn" type="submit" name="amount" value="full">Mark as paid in full</button></form>` : ''}
        ${b.status !== 'cancelled' ? html`<form method="post" action="/admin/bookings/${b.reference}/cancel" class="inline" data-confirm="Cancel ${b.reference}? Its seats and pet bays go back on sale straight away.">
          <label>Reason<input name="reason" placeholder="optional"></label>
          <button class="btn btn-danger" type="submit">Cancel booking and release seats and pet bays</button></form>` : ''}
      </div>
      ${refundCard(db, b)}
      ${activityCard(b)}
      ${raw(emailsPanel(b) || '')}`));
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

  // Passport checks and hotel bookings are marked where the work happens (Andrew, 21 Dec 2026); the
  // checklist only shows their status. Both are stored as booking_checks rows (REQ.setCheck).
  function checkForm(b, key, done, label, back, withRef) {
    return html`<form method="post" action="/admin/bookings/${b.reference}/checks" class="inline"><input type="hidden" name="key" value="${key}">
      <input type="hidden" name="done" value="${done ? '0' : '1'}"><input type="hidden" name="back" value="${back}">
      ${withRef && !done ? html`<input name="note" placeholder="Confirmation number" class="input-small"> ` : ''}<button class="btn ${done ? 'btn-light ' : ''}btn-small">${label}</button></form>`;
  }
  function idCheckCell(b, p) {
    if (!p.active) return '-';
    const item = REQ.bookingChecklist(db, b).items.find(i => i.key === `id_check:${p.id}`);
    if (!item) return html`<small>Not needed on this journey</small>`;
    return item.done ? html`Checked <small>${fmtDateTime(item.doneAt)}</small> ${checkForm(b, item.key, true, 'Undo', 'passengers')}`
      : checkForm(b, item.key, false, 'Mark passport checked', 'passengers');
  }
  function hotelsCard(b) {
    if (!b.hotels || !b.hotels.length || b.status === 'cancelled') return '';
    const items = REQ.bookingChecklist(db, b).items.filter(i => i.key.startsWith('hotel:'));
    return html`<div class="card" id="hotels"><h2>Hotels</h2>
      <table class="tbl"><thead><tr><th>Night</th><th>Hotel</th><th>Rooms</th><th>Booked with the hotel</th></tr></thead><tbody>
        ${b.hotels.map((h, n) => {
          const item = items.find(i => i.key === `hotel:${h.i ?? n}`) || {};
          return html`<tr><td>${fmtDate(h.date + 'T12:00:00Z')}</td><td>${h.hotel_name}, ${h.stop}</td><td>${h.single != null ? HOTELS.roomsText(h) : '-'}</td>
            <td>${item.done ? html`Booked${item.note ? html`, ref <strong>${item.note}</strong>` : ''} <small>${fmtDateTime(item.doneAt)}</small> ${checkForm(b, item.key, true, 'Undo', 'hotels')}`
              : checkForm(b, item.key, false, 'Mark booked', 'hotels', true)}</td></tr>`;
        })}
      </tbody></table></div>`;
  }

  // ---------- Requirements checklist (Andrew, 21 Dec 2026) ----------
  // lib/requirements.js decides what each booking needs; staff tick their own items here.
  const WHO = { customer: 'Customer', staff: 'Us' };
  const STATE = { done: 'Done', needed: 'Needed', pending: 'To review', rejected: 'Rejected, customer to re-upload' };
  function checklistCard(b) {
    if (b.status === 'cancelled') return '';
    const c = REQ.bookingChecklist(db, b);
    const back = `/admin/bookings/${b.reference}`;
    return html`<div class="card" id="checklist"><h2>Requirements checklist</h2>
      <p>${c.issuedAt ? html`Boarding passes issued ${fmtDateTime(c.issuedAt)}.` : c.ready ? 'Complete. Boarding passes are being issued.'
        : html`${c.outstanding.length} outstanding (${c.customerTodo.length} with the customer, ${c.staffTodo.length} with us). Boarding passes are issued automatically and emailed once everything is done. This only shows status: passport checks are marked in Passengers and hotel bookings in Hotels.`}
        Travels ${fmtDate(c.travelDate + 'T12:00:00Z')}.</p>
      <table class="tbl req-tbl"><colgroup><col class="c-mark"><col class="c-req"><col class="c-who"><col class="c-status"><col class="c-notes"></colgroup>
        <thead><tr><th></th><th>Requirement</th><th>Waiting on</th><th>Status</th><th>Notes</th></tr></thead><tbody>
        ${c.groups.map(g => html`<tr class="req-group"><th colspan="5">${g.title}</th></tr>${g.items.map(i => {
          const extra = [i.status !== 'done' || !i.key.startsWith('doc:') ? i.detail : '', i.doneAt ? fmtDateTime(i.doneAt) : ''].filter(Boolean).join(' · ');
          return html`<tr>
          <td class="req-mark">${i.done ? '✓' : '✗'}</td>
          <td>${i.label}</td><td>${i.done ? '' : WHO[i.who]}</td>
          <td>${STATE[i.status] || i.status}${extra ? html` <i class="req-detail">${i.key.startsWith('doc:') && !i.done ? html`<a href="/admin/documents?q=${b.reference}">${extra}</a>`
            : i.key.startsWith('id_check:') && !i.done ? html`<a href="#passengers">${extra}</a>` : i.key.startsWith('hotel:') && !i.done ? html`<a href="#hotels">${extra}</a>` : extra}</i>` : ''}</td>
          <td>${i.notes.map(n => html`<div class="req-note-line"><span>${fmtDateTime(n.at)}</span> ${n.note}</div>`)}
            <form method="post" action="${back}/notes" class="req-note"><input type="hidden" name="key" value="${i.key}">
            <input name="note" placeholder="Add a note" maxlength="1000" aria-label="New note: ${i.label}" required><button class="btn btn-light btn-small">Save</button></form></td></tr>`;
        })}`)}
      </tbody></table>
      ${c.customerTodo.length ? html`<form method="post" action="${back}/remind" class="inline">
        <p>${b.last_reminder_at ? `Last reminder emailed ${fmtDateTime(b.last_reminder_at)}. ` : 'No reminder sent yet. '}Automatic reminders go from ${REQ.REMINDER_FROM_DAYS} days before travel, weekly, then every ${REQ.REMINDER_LAST_WEEK_EVERY_DAYS} days in the last week.
        <button class="btn btn-light btn-small">Email a reminder now</button></p></form>` : ''}
      ${req_flash(b)}
    </div>`;
  }
  function activityCard(b) {
    const rows = activityFor(db, b);
    return html`<div class="card" id="activity"><h2>Activity log</h2>
      <table class="tbl"><thead><tr><th>When</th><th>Who</th><th>What happened</th></tr></thead><tbody>
        ${rows.map(r => html`<tr><td>${fmtDateTime(r.at)}</td><td>${r.who}</td><td>${r.text}</td></tr>`)}
      </tbody></table></div>`;
  }
  const flashes = new Map();
  const req_flash = (b) => { const m = flashes.get(b.reference); flashes.delete(b.reference); return m ? html`<p><strong>${m}</strong></p>` : ''; };

  r.post('/admin/bookings/:ref/checks', loadBooking, form, async (req, res) => {
    REQ.setCheck(db, req.booking, String(req.body.key || ''), req.body.done === '1', req.body.note);
    await afterChange();
    const back = ['passengers', 'hotels'].includes(req.body.back) ? req.body.back : 'checklist';
    res.redirect(303, `/admin/bookings/${req.booking.reference}#${back}`);
  });
  r.post('/admin/bookings/:ref/notes', loadBooking, form, (req, res) => {
    REQ.addNote(db, req.booking, String(req.body.key || ''), req.body.note);
    res.redirect(303, `/admin/bookings/${req.booking.reference}#checklist`);
  });
  r.post('/admin/bookings/:ref/remind', loadBooking, form, async (req, res) => {
    let ok = false;
    try { ok = await REQ.sendReminder(db, req.booking, { emails: emails(), baseUrl, manual: true }); } catch (e) { console.error(e); }
    flashes.set(req.booking.reference, ok ? 'Reminder emailed.' : 'Reminder not sent: the bookings mailbox is not connected yet.');
    res.redirect(303, `/admin/bookings/${req.booking.reference}#checklist`);
  });

  // Everything outstanding on upcoming bookings, for support staff to chase.
  r.get('/admin/outstanding', (req, res) => {
    const who = ['customer', 'staff'].includes(req.query.who) ? req.query.who : '';
    const list = REQ.outstandingBookings(db, { getBooking: B.getBooking })
      .filter(({ c }) => !who || (who === 'customer' ? c.customerTodo.length : c.staffTodo.length));
    const tab = (v, label) => html`<a href="/admin/outstanding${v ? `?who=${v}` : ''}"${who === v ? raw(' aria-current="page"') : ''}>${label}</a>`;
    res.send(page('Outstanding', html`
      <h1>Outstanding</h1>
      <p>Upcoming bookings that still need something before their boarding passes can be issued, soonest first.</p>
      <p>${tab('', 'All')} · ${tab('customer', 'Waiting on the customer')} · ${tab('staff', 'Waiting on us')}</p>
      ${list.length ? html`<table class="tbl"><thead><tr><th>Travels</th><th>Booking</th><th>Customer</th><th>Waiting on the customer</th><th>Waiting on us</th><th>Last reminder</th></tr></thead><tbody>
        ${list.map(({ b, c }) => html`<tr>
          <td>${fmtDate(c.travelDate + 'T12:00:00Z')}</td>
          <td><a href="/admin/bookings/${b.reference}#checklist">${b.reference}</a><br><small>${b.from_stop || b.trip.origin} to ${b.to_stop || b.trip.destination}</small></td>
          <td>${b.customer_name}<br><a href="mailto:${b.customer_email}?subject=${encodeURIComponent(`Your booking ${b.reference}`)}">${b.customer_email}</a>${b.customer_phone ? html`<br>${b.customer_phone}` : ''}</td>
          <td>${c.customerTodo.length ? html`<ul>${c.customerTodo.map(i => html`<li>${i.group === 'Payment' ? '' : `${i.group}: `}${i.label}${i.detail ? html` <small>(${i.detail})</small>` : ''}</li>`)}</ul>` : '-'}</td>
          <td>${c.staffTodo.length ? html`<ul>${c.staffTodo.map(i => html`<li>${i.group === 'Payment' ? '' : `${i.group}: `}${i.label}</li>`)}</ul>` : '-'}</td>
          <td>${b.last_reminder_at ? fmtDateTime(b.last_reminder_at) : '-'}</td></tr>`)}
      </tbody></table>` : html`<p>Nothing outstanding.</p>`}`));
  });

  r.post('/admin/bookings/:ref/paid', loadBooking, form, (req, res) => {
    try { B.markPaid(db, req.booking.id, String(req.body.payment_ref || 'manual').slice(0, 200), new Date(), { full: req.body.amount !== 'deposit' }); }
    catch (err) { if (!(err instanceof B.BookingError)) throw err; }
    afterChange();
    res.redirect(303, `/admin/bookings/${req.booking.reference}`);
  });
  r.post('/admin/bookings/:ref/cancel', loadBooking, form, (req, res) => {
    B.cancelBooking(db, req.booking.id, String(req.body.reason || 'Cancelled by Companion Travel').slice(0, 300));
    res.redirect(303, `/admin/bookings/${req.booking.reference}#refunds`);
  });

  // ---------- Schedule (Andrew, 8 Dec 2026) ----------
  // The days and times the coach is at each place. Admin only. This drives booking: the
  // customer picks a departure, then a date the coach calls there, then a destination.
  const ROUTES = {
    south: { label: 'Malaga to Maidstone (3 days)', prefix: 'MAL-MAI', days: itin.MALAGA_TO_MAIDSTONE, direction: 'to_gb' },
    north: { label: 'Maidstone to Malaga (3 days)', prefix: 'MAI-MAL', days: itin.MAIDSTONE_TO_MALAGA, direction: 'to_eu' },
  };
  const W = require('../lib/weekly');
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
    const added = req.query.added !== undefined ? Number(req.query.added) || 0 : null;
    // The calendar opens on the month asked for, else this month, else the first departure's month.
    const firstTrip = db.prepare(`SELECT depart_at FROM trips WHERE substr(depart_at, 1, 10) >= ? ORDER BY depart_at LIMIT 1`).get(today);
    const ym = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : (firstTrip ? firstTrip.depart_at.slice(0, 7) : today.slice(0, 7));
    const offN = req.query.off !== undefined ? Number(req.query.off) || 0 : null, backN = req.query.back !== undefined ? Number(req.query.back) || 0 : null;
    res.send(page('Schedule', html`
      <h1>Coach schedule</h1>
      <p class="lead">The days and times the coach calls at each place. Customers can only book the dates listed here: they choose a departure, then one of these dates, then a destination.</p>
      ${err ? html`<div class="alert">${err}</div>` : ''}
      ${offN !== null ? html`<div class="alert alert-ok">Out of service saved. ${offN} departure${offN === 1 ? '' : 's'} cancelled.</div>` : ''}
      ${backN !== null ? html`<div class="alert alert-ok">Back in service. ${backN} departure${backN === 1 ? '' : 's'} open for booking again.</div>` : ''}
      ${past ? '' : calendarHtml(ym)}
      ${past ? '' : breaksHtml()}
      ${added !== null ? html`<div class="alert alert-ok">Weekly timetable saved. ${added ? `${added} new trip${added === 1 ? '' : 's'} added.` : 'No trips were missing.'}</div>` : ''}
      ${(() => { const w = W.settings(db); return html`<form method="post" action="/admin/schedule/weekly" class="card" id="weekly">
        <h2>Weekly timetable</h2>
        <p class="hint">Both directions every week: ${w.firstOrigin} to ${w.firstOrigin === 'Malaga' ? 'Maidstone' : 'Malaga'} leaves on the weekday of the first journey, then after a rest day the coach comes back. New trips copy the stops, times and prices of the latest trip from the same place. You can still change or cancel any single trip below.</p>
        <div class="grid2">
          <label class="check"><input type="checkbox" name="enabled" value="1" ${w.enabled ? raw('checked') : ''}> <span>Repeat every week</span></label><span></span>
          <label>First weekly journey<input type="date" name="first_date" value="${w.firstDate}" required></label>
          <label>It starts from<select name="first_origin">${['Malaga', 'Maidstone'].map(o => html`<option ${w.firstOrigin === o ? raw('selected') : ''}>${o}</option>`)}</select></label>
          <label>The return leaves<select name="return_days">${[[4, '4 days later (one rest day, e.g. Saturday)'], [3, '3 days later (no rest day, e.g. Friday)']].map(([d, l]) => html`<option value="${d}" ${w.returnDays === d ? raw('selected') : ''}>${l}</option>`)}</select></label>
          <label>Keep this many weeks bookable ahead<input type="number" name="weeks_ahead" min="1" max="104" value="${w.weeksAhead}"></label>
        </div>
        <button class="btn" type="submit">Save and add missing weeks</button>
      </form>`; })()}
      <details class="card" id="add"${err ? raw(' open') : ''}><summary><strong>Add an extra trip</strong> <small>outside the weekly timetable</small></summary>
      <form method="post" action="/admin/schedule/new">
        <p class="hint">Starts from the stops and times of the latest trip from the same place. You can change any stop, date or time on the next page.</p>
        <div class="grid3">
          <label>Route<select name="route">${Object.entries(ROUTES).map(([k, v]) => html`<option value="${k}">${v.label}</option>`)}</select></label>
          <label>First day<input type="date" name="start" required min="${todayIso()}"></label>
          <label>Status<select name="status"><option value="open">Open for booking</option><option value="closed">Closed (not bookable yet)</option></select></label>
        </div>
        <button class="btn" type="submit">Add trip</button>
      </form></details>
      <h2>${past ? 'Past trips' : 'Upcoming trips'} <small>(${trips.length})</small></h2>
      <p>${past ? html`<a href="/admin/schedule">← Upcoming trips</a>` : html`<a href="/admin/schedule?past=1">Past trips</a>`}</p>
      ${trips.length ? '' : html`<div class="card"><p>No ${past ? 'past' : 'upcoming'} trips.</p></div>`}
      <div class="sched-list">${trips.map((t, n) => { const m = B.seatMap(db, t); return html`<details class="card sched-trip" id="${t.code}" ${n === 0 && !past ? raw('open') : ''}>
        <summary><span class="sched-when">${fmtDate(t.depart_at.slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span>
          <span class="sched-route">${t.origin} → ${t.destination}</span> ${badge(t.status)}
          <small>${m.total - m.available} of ${m.total} seats sold</small></summary>
        <p>${longDay(t.depart_at.slice(0, 10))}${t.arrive_at ? ` to ${longDay(t.arrive_at.slice(0, 10))}` : ''} · <small>${t.code}</small></p>
        <p><a class="btn btn-small" href="/admin/schedule/${t.code}">Edit dates and times</a>
          <a class="btn btn-small btn-light" href="/admin/trips/${t.code}">Prices and seats</a>
          <a class="btn btn-small btn-light" href="/admin/trips/${t.code}/manifest">Manifest</a></p>
        ${scheduleTable(t)}
      </details>`; })}</div>`));
  });

  r.post('/admin/schedule/weekly', form, (req, res) => {
    try {
      W.saveSettings(db, { enabled: req.body.enabled === '1', firstDate: String(req.body.first_date || ''), firstOrigin: String(req.body.first_origin || ''), weeksAhead: req.body.weeks_ahead, returnDays: Number(req.body.return_days) || 4 });
    } catch (e) { return res.redirect(303, `/admin/schedule?error=${encodeURIComponent(e.message)}`); }
    const added = W.topUp(db);
    res.redirect(303, `/admin/schedule?added=${added.length}`);
  });

  r.post('/admin/schedule/new', form, (req, res) => {
    const route = ROUTES[req.body.route];
    const start = String(req.body.start || '');
    if (!route || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return res.redirect(303, `/admin/schedule?error=${encodeURIComponent('Choose a route and the first day')}#add`);
    const off = W.breakOverlapping(db, start, itin.addDays(start, 2));
    if (off) return res.redirect(303, `/admin/schedule/day/${start}?error=${encodeURIComponent(`The coach is out of service then (${W.breakLabel(off)}). Put it back in service first.`)}`);
    const code = W.addTrip(db, { origin: route.days[0].stops[0].location, date: start, status: req.body.status === 'closed' ? 'closed' : 'open' });
    res.redirect(303, `/admin/schedule/${code}?added=1`);
  });

  // ---------- Calendar, out of service and single departures (Andrew, 21 Dec 2026) ----------
  // A month calendar of departures. Click a day to cancel or reopen a departure, add an extra
  // one, or take the coach out of service. Booked dates are never changed without a warning that
  // lists the customers affected, and their bookings are left for staff to move or refund.
  const monthName = (ym) => fmtDate(`${ym}-01`, { month: 'long', year: 'numeric' });
  const addMonths = (ym, n) => { const d = new Date(`${ym}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
  const shortRoute = (t) => `${t.origin} → ${t.destination}`;
  const liveCount = (t) => db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE trip_id = ? AND status <> 'cancelled'`).get(t.id).n;
  const STATUS_WORD = { open: 'open', closed: 'closed', cancelled: 'cancelled' };

  function calendarHtml(ym) {
    W.ensureTable(db);
    const first = `${ym}-01`, dow = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
    const start = itin.addDays(first, -dow);
    const trips = db.prepare('SELECT * FROM trips WHERE substr(depart_at, 1, 10) BETWEEN ? AND ? ORDER BY depart_at').all(start, itin.addDays(start, 41));
    const brks = W.breaks(db), today = todayIso();
    const weeks = [];
    for (let w = 0; w < 6; w++) {
      const days = [];
      for (let d = 0; d < 7; d++) days.push(itin.addDays(start, w * 7 + d));
      if (w > 3 && days[0].slice(0, 7) !== ym) break;
      weeks.push(days);
    }
    return html`<div class="card" id="calendar">
      <h2>Calendar</h2>
      <p class="cal-nav"><a href="/admin/schedule?month=${addMonths(ym, -1)}#calendar">← ${monthName(addMonths(ym, -1))}</a> <strong>${monthName(ym)}</strong> <a href="/admin/schedule?month=${addMonths(ym, 1)}#calendar">${monthName(addMonths(ym, 1))} →</a></p>
      <p class="hint">Each departure shows where it starts and how many bookings it has. Click a day to cancel or reopen a departure, add an extra one, or take the coach out of service.</p>
      <div class="tbl-wrap"><table class="tbl cal"><thead><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => html`<th>${d}</th>`)}</tr></thead><tbody>
      ${weeks.map(days => html`<tr>${days.map(day => {
        const off = brks.find(b => b.from_date <= day && b.to_date >= day);
        const here = trips.filter(t => t.depart_at.slice(0, 10) === day);
        return html`<td class="cal-day${day.slice(0, 7) !== ym ? ' cal-other' : ''}${off ? ' cal-off' : ''}${day === today ? ' cal-today' : ''}">
          <a class="cal-num" href="/admin/schedule/day/${day}">${Number(day.slice(8))}</a>
          ${off && off.from_date === day || off && day === days[0] ? html`<div class="cal-offnote">Out of service: ${W.breakLabel(off)}</div>` : ''}
          ${here.map(t => { const n = liveCount(t); return html`<div class="cal-trip cal-${t.status}"><a href="/admin/schedule/day/${day}">${t.origin} →</a> ${t.status !== 'open' ? html`<span class="badge badge-${t.status}">${STATUS_WORD[t.status] || t.status}</span>` : ''}<br><small>${n} booking${n === 1 ? '' : 's'}</small></div>`; })}
        </td>`;
      })}</tr>`)}
      </tbody></table></div>
    </div>`;
  }

  function breaksHtml() {
    const list = W.breaks(db).filter(b => b.to_date >= todayIso());
    return html`<div class="card" id="breaks"><h2>Out of service</h2>
      ${list.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>From</th><th>To</th><th>Why</th><th>Departures cancelled</th><th></th></tr></thead><tbody>
        ${list.map(b => { const n = db.prepare('SELECT COUNT(*) AS n FROM trips WHERE break_id = ?').get(b.id).n; return html`<tr><td>${longDay(b.from_date)}</td><td>${longDay(b.to_date)}</td><td>${W.breakLabel(b)}</td><td>${n}</td>
          <td><form method="post" action="/admin/schedule/breaks/${b.id}/remove" class="inline" data-confirm="Put the coach back in service for these dates? The departures cancelled for this reopen for booking."><button class="btn btn-small btn-light" type="submit">Put back in service</button></form></td></tr>`; })}
      </tbody></table></div>` : html`<p class="hint">None planned. To add one, click the first day on the calendar.</p>`}
    </div>`;
  }

  /** The customers on these bookings, for staff to contact. */
  function affectedTable(list) {
    return html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Booking</th><th>Departure</th><th>Customer</th><th>Email</th><th>Phone</th><th>Their journey</th><th>Status</th></tr></thead><tbody>
      ${list.map(b => html`<tr><td><a href="/admin/bookings/${b.reference}">${b.reference}</a></td><td>${fmtDate(b.depart_date)} <small>${b.trip_code}</small></td><td>${b.customer_name}</td>
        <td><a href="mailto:${b.customer_email}">${b.customer_email}</a></td><td>${b.customer_phone || '-'}</td><td>${b.from_stop} to ${b.to_stop}</td><td>${badge(b.status)}</td></tr>`)}
    </tbody></table></div>`;
  }

  function confirmPage(res, { title, intro, list, action, fields, yes, back }) {
    res.status(409).send(page(title, html`
      <p><a href="${back}">← Back</a></p>
      <h1>${title}</h1>
      <div class="alert" role="alert">${intro}</div>
      <h2>Customers affected (${list.length})</h2>
      ${affectedTable(list)}
      <p class="hint">Their bookings are not changed or refunded automatically. Contact each customer, then move, cancel or refund the booking from its page.</p>
      <form method="post" action="${action}">
        ${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
        <input type="hidden" name="confirm" value="1">
        <button class="btn btn-danger" type="submit">${yes}</button> <a class="btn btn-light" href="${back}">Don't change anything</a>
      </form>`));
  }

  r.get('/admin/schedule/day/:date', (req, res) => {
    const day = String(req.params.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.redirect(302, '/admin/schedule');
    W.ensureTable(db);
    const trips = db.prepare('SELECT * FROM trips WHERE substr(depart_at, 1, 10) = ? ORDER BY depart_at').all(day);
    const onRoad = db.prepare(`SELECT * FROM trips WHERE substr(depart_at, 1, 10) < ? AND status <> 'cancelled' ORDER BY depart_at`).all(day).filter(t => W.tripEnd(t) >= day);
    const off = W.breakOverlapping(db, day);
    const err = req.query.error ? String(req.query.error).slice(0, 300) : '';
    const done = req.query.done ? String(req.query.done).slice(0, 300) : '';
    res.send(page(`Schedule ${day}`, html`
      <p><a href="/admin/schedule?month=${day.slice(0, 7)}#calendar">← Calendar</a></p>
      <h1>${longDay(day)}</h1>
      ${done ? html`<div class="alert alert-ok">${done}</div>` : ''}
      ${err ? html`<div class="alert" role="alert">${err}</div>` : ''}
      ${off ? html`<div class="alert">Out of service ${longDay(off.from_date)} to ${longDay(off.to_date)}: ${W.breakLabel(off)}. <a href="/admin/schedule#breaks">See out of service dates</a></div>` : ''}
      <h2>Departures this day</h2>
      ${trips.length ? '' : html`<p>No departure starts this day.${onRoad.length ? html` The coach is on the road: ${onRoad.map(t => html`<a href="/admin/schedule/day/${t.depart_at.slice(0, 10)}">${shortRoute(t)} from ${fmtDate(t.depart_at.slice(0, 10))}</a>`)}.` : ''}</p>`}
      ${trips.map(t => { const list = W.bookingsOn(db, [t]); return html`<div class="card">
        <h3>${shortRoute(t)} ${badge(t.status)}</h3>
        <p>${longDay(t.depart_at.slice(0, 10))} ${fmtTime(t.depart_at)} to ${longDay(W.tripEnd(t))} · <small>${t.code}</small>${t.cancel_note ? html`<br>Reason: ${t.cancel_note}` : ''}</p>
        <p>${list.length} booking${list.length === 1 ? '' : 's'}. <a href="/admin/schedule/${t.code}">Add or remove stops, change times</a> · <a href="/admin/bookings?trip=${encodeURIComponent(t.code)}">Bookings</a> · <a href="/admin/trips/${t.code}/manifest">Manifest</a></p>
        ${t.status === 'cancelled' ? html`
          ${list.length ? html`<p><strong>Customers to contact:</strong> this departure is cancelled but these bookings are still live.</p>${affectedTable(list)}` : ''}
          <form method="post" action="/admin/schedule/${t.code}/reopen" class="inline"><button class="btn btn-small" type="submit">Reopen this departure</button></form>`
        : html`<form method="post" action="/admin/schedule/${t.code}/cancel" class="inline">
          <label>Reason <input name="reason" placeholder="e.g. private hire" maxlength="200"></label>
          <button class="btn btn-small btn-danger" type="submit">Cancel this departure</button></form>`}
      </div>`; })}
      <details class="card"${trips.length ? '' : raw(' open')}><summary><strong>Add an extra departure on this day</strong></summary>
        <form method="post" action="/admin/schedule/new">
          <input type="hidden" name="start" value="${day}">
          <p class="hint">Starts with the stops and times of the latest departure from the same place. You can change them on the next page.</p>
          <div class="grid2">
            <label>Route<select name="route">${Object.entries(ROUTES).map(([k, v]) => html`<option value="${k}">${v.label}</option>`)}</select></label>
            <label>Status<select name="status"><option value="open">Open for booking</option><option value="closed">Closed (not bookable yet)</option></select></label>
          </div>
          <button class="btn" type="submit">Add departure</button>
        </form></details>
      <details class="card"><summary><strong>Take the coach out of service</strong> <small>repairs, private hire and so on</small></summary>
        <form method="post" action="/admin/schedule/breaks">
          <p class="hint">Every departure on the road during these days is cancelled and hidden from customers, and the weekly timetable won't add any. If any have bookings you'll see the customers first.</p>
          <div class="grid2">
            <label>First day<input type="date" name="from" value="${day}" required></label>
            <label>Last day<input type="date" name="to" value="${itin.addDays(day, 6)}" required></label>
            <label>Why<select name="reason">${Object.entries(W.REASONS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
            <label>Note <small>optional, for staff</small><input name="note" maxlength="200" placeholder="e.g. MOT and annual service"></label>
          </div>
          <button class="btn" type="submit">Take out of service</button>
        </form></details>`));
  });

  r.post('/admin/schedule/breaks', form, (req, res) => {
    const from = String(req.body.from || ''), to = String(req.body.to || ''), reason = String(req.body.reason || ''), note = String(req.body.note || '');
    const back = `/admin/schedule/day/${/^\d{4}-\d{2}-\d{2}$/.test(from) ? from : todayIso()}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && to >= from && req.body.confirm !== '1') {
      const list = W.bookingsOn(db, W.tripsBetween(db, from, to));
      if (list.length) return confirmPage(res, { title: 'These dates have bookings', back,
        intro: `Taking the coach out of service from ${longDay(from)} to ${longDay(to)} cancels departures that customers have booked.`,
        list, action: '/admin/schedule/breaks', fields: { from, to, reason, note }, yes: 'Take out of service anyway' });
    }
    try {
      const r2 = W.addBreak(db, { from, to, reason, note });
      res.redirect(303, `/admin/schedule?month=${from.slice(0, 7)}&off=${r2.cancelled.length}#breaks`);
    } catch (e) { res.redirect(303, `${back}?error=${encodeURIComponent(e.message)}`); }
  });

  r.post('/admin/schedule/breaks/:id/remove', form, (req, res) => {
    const out = W.removeBreak(db, Number(req.params.id));
    res.redirect(303, `/admin/schedule?back=${out ? out.reopened.length + out.added.length : 0}#breaks`);
  });

  function scheduleEditor(res, trip, { rows, error, notice, affected, skipped, status = 200 } = {}) {
    rows = rows || itin.toRows(trip);
    const blank = { date: '', time: '', until: '', location: '', activity: '' };
    const all = [...rows, blank, blank, blank];
    const booked = activeBookings(trip);
    const places = [...new Set(itin.MALAGA_TO_MAIDSTONE.flatMap(d => d.stops.map(s => s.location)))];
    res.status(status).send(page(`Schedule ${trip.code}`, html`
      <p><a href="/admin/schedule/day/${trip.depart_at.slice(0, 10)}">← ${longDay(trip.depart_at.slice(0, 10))}</a> · <a href="/admin/schedule?month=${trip.depart_at.slice(0, 7)}#calendar">Calendar</a></p>
      <h1>${trip.origin} → ${trip.destination} ${badge(trip.status)}</h1>
      <p class="hint">${trip.code}${booked.length ? ` · ${booked.length} booking${booked.length === 1 ? '' : 's'} on this trip: if you change a time, let those customers know.` : ''}</p>
      ${notice ? html`<div class="alert alert-ok">${notice}</div>` : ''}
      ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
      ${affected && affected.length ? html`<h2>Customers affected (${affected.length})</h2>${affectedTable(affected)}
        <p class="hint">Nothing was saved. These customers join or leave at a stop you took out. Contact them and move or cancel their bookings first, or keep that stop on this departure. You can still remove it from later weeks with no bookings: edit one of those and tick the box at the bottom.</p>` : ''}
      ${skipped && skipped.length ? html`<div class="alert">Not changed because they already have bookings: ${skipped.map((t, i) => html`${i ? ', ' : ''}<a href="/admin/schedule/${t.code}">${fmtDate(t.depart_at.slice(0, 10))}</a>`)}. Edit those one at a time if their customers aren't affected.</div>` : ''}
      <form method="post" action="/admin/schedule/${trip.code}" class="card" id="sched-form">
        <p class="hint">One line per stop, in the order the coach calls. "Time" is when the coach arrives (or departs, for the first stop of a day); "Until" is when it leaves after a break. An overnight stay is two lines: arriving in the evening, then departing from the same place next morning. Customers can join and leave at any stop. Use "+ Add a stop" to add one and "Remove" to take one out.</p>
        <div class="tbl-wrap"><table class="tbl sched-edit"><thead><tr><th>Date</th><th>Time</th><th>Until</th><th>Place</th><th>What happens</th><th></th></tr></thead><tbody id="sched-rows">
          ${all.map(r => html`<tr>
            <td class="c-date" data-label="Date"><input type="date" name="date" value="${r.date}" aria-label="Date"></td>
            <td class="c-time" data-label="Time"><input type="time" name="time" value="${r.time}" aria-label="Time"></td>
            <td class="c-time" data-label="Until"><input type="time" name="until" value="${r.until || ''}" aria-label="Until"></td>
            <td class="c-place" data-label="Place"><input name="location" value="${r.location}" list="places" aria-label="Place"></td>
            <td class="c-act" data-label="What happens"><input name="activity" value="${r.activity}" list="activities" aria-label="What happens"></td>
            <td class="c-rm" data-label=""><button type="button" class="btn btn-light btn-small sched-rm">Remove</button></td></tr>`)}
        </tbody></table></div>
        <datalist id="places">${places.map(p => html`<option value="${p}">`)}</datalist>
        <datalist id="activities">${['Depart', 'Animal welfare stop', 'Lunch', 'Overnight stay, pet-friendly hotel', 'Arrive'].map(a => html`<option value="${a}">`)}</datalist>
        <p><button type="button" class="btn btn-light btn-small" id="add-stop">+ Add a stop</button></p>
        <div class="grid2">
          <label>Move the whole trip so it starts on <small>optional: keeps every time and the gaps between days</small><input type="date" name="move_to"></label>
          <label>Status<select name="status">${['open', 'closed', 'cancelled'].map(s => html`<option value="${s}" ${trip.status === s ? raw('selected') : ''}>${{ open: 'Open for booking', closed: 'Closed (not bookable)', cancelled: 'Cancelled' }[s]}</option>`)}</select></label>
        </div>
        <label class="check"><input type="checkbox" name="apply_later" value="1"> <span>Also use these stops and times for every later week from ${trip.origin}, and for new weeks the timetable adds (each keeps its own date). Weeks that already have bookings are not changed.</span></label>
        <button class="btn" type="submit">Save schedule</button>
      </form>
      <script src="/js/admin-schedule.js?v=20261221a" defer></script>`));
  }

  r.post('/admin/schedule/:code/cancel', form, (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send('Trip not found');
    const day = trip.depart_at.slice(0, 10), back = `/admin/schedule/day/${day}`;
    const reason = String(req.body.reason || '').slice(0, 200);
    const list = W.bookingsOn(db, [trip]);
    if (list.length && req.body.confirm !== '1') return confirmPage(res, { title: 'This departure has bookings', back,
      intro: `Cancelling ${shortRoute(trip)} on ${longDay(day)} hides it from customers. ${list.length} booking${list.length === 1 ? ' is' : 's are'} on it.`,
      list, action: `/admin/schedule/${trip.code}/cancel`, fields: { reason }, yes: 'Cancel the departure anyway' });
    W.cancelTrip(db, trip.code, reason);
    res.redirect(303, `${back}?done=${encodeURIComponent(`${shortRoute(trip)} cancelled.${list.length ? ' Contact the customers listed below.' : ''}`)}`);
  });

  r.post('/admin/schedule/:code/reopen', form, (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send('Trip not found');
    const back = `/admin/schedule/day/${trip.depart_at.slice(0, 10)}`;
    try { W.reopenTrip(db, trip.code); } catch (e) { return res.redirect(303, `${back}?error=${encodeURIComponent(e.message)}`); }
    res.redirect(303, `${back}?done=${encodeURIComponent(`${shortRoute(trip)} is open for booking again.`)}`);
  });

  r.get('/admin/schedule/:code', (req, res) => {
    const trip = B.getTripByCode(db, req.params.code);
    if (!trip) return res.status(404).send(page('Not found', html`<h1>Trip not found</h1><p><a href="/admin/schedule">Schedule</a></p>`));
    const later = Number(req.query.later) || 0;
    const skipped = req.query.skipped ? W.bookedLaterWeeks(db, trip) : [];
    scheduleEditor(res, trip, { skipped, notice: req.query.added ? 'Trip added with the standard times. Check the dates and times, then save.'
      : req.query.saved ? `Schedule saved.${req.query.later !== undefined ? ` ${later} later week${later === 1 ? '' : 's'} updated to match.` : ''}` : null });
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
      if (broken.length) {
        const refs = new Set(broken.map(b => b.reference));
        return scheduleEditor(res, trip, { rows: rows.filter(r => Object.values(r).some(v => String(v).trim())), status: 409,
          error: `This change takes out or reorders a stop that customers have booked: ${broken.map(b => `${b.reference} (${b.from_stop || trip.origin} to ${b.to_stop || trip.destination})`).join(', ')}.`,
          affected: W.bookingsOn(db, [trip]).filter(b => refs.has(b.reference)) });
      }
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
    let later = '';
    if (req.body.apply_later === '1') { const saved = B.getTripByCode(db, trip.code); later = `&later=${W.applyToLaterWeeks(db, saved).length}&skipped=${W.bookedLaterWeeks(db, saved).length}`; }
    res.redirect(303, `/admin/schedule/${trip.code}?saved=1${later}`);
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
        <td>${money(B.fares(t, 'full').person)} a person · ${money(B.fares(t, 'full').petSmall)}–${money(B.fares(t, 'full').petLarge)} a pet<br><small>1 to 6 stops ${money(B.fares(t, 'half').person)} · ${money(B.fares(t, 'half').petSmall)}–${money(B.fares(t, 'half').petLarge)}</small></td>
        <td>${badge(t.status)}</td>
        <td><a href="/admin/trips/${t.code}/manifest">Manifest</a> · <a href="/admin/schedule/${t.code}">Times</a> · <a href="/admin/trips/${t.code}">Edit</a> · <a href="/admin/bookings?trip=${encodeURIComponent(t.code)}">Bookings</a></td></tr>`; })}
      </tbody></table></div>`));
  });

  // Flat fares (Andrew, 9 Dec 2026): one per person and one per pet, by weight. The 7 to 8 stop band is halfway.
  const FARES = [
    ['full_single', '9 to 12 stops, each person'], ['full_pet_small', '9 to 12 stops, each pet 1 to 19 kg'],
    ['full_pet_large', '9 to 12 stops, each pet 20 to 50 kg'],
    ['half_single', '1 to 6 stops, each person'], ['half_pet_small', '1 to 6 stops, each pet 1 to 19 kg'],
    ['half_pet_large', '1 to 6 stops, each pet 20 to 50 kg'],
  ];
  const tripFields = ['code', 'title', 'origin', 'destination', 'pickup_point', 'depart_at', 'arrive_at', 'seat_rows', 'seat_letters', 'kennel_layout',
    'travel_direction', 'status', 'notes', 'itinerary_text', ...FARES.map(([k]) => `fare_${k}`)];
  // Columns written on insert/update, in order.
  const COLS = ['title', 'origin', 'destination', 'pickup_point', 'depart_at', 'arrive_at', 'international', 'travel_direction', 'seat_rows', 'seat_letters',
    'kennel_layout', ...FARES.map(([k]) => `fare_${k}_cents`), 'fare_full_extra_pet_cents', 'fare_half_extra_pet_cents', 'status', 'notes', 'itinerary'];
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
    t.fare_full_extra_pet_cents = 0; t.fare_half_extra_pet_cents = 0; // old combined-ticket columns, unused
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
      <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Seat</th><th>Passenger</th><th>ID</th><th>Joins → leaves</th><th>Pets</th><th>Booking</th><th>Phone</th><th>Checked in</th></tr></thead><tbody>
        ${pax.map(p => html`<tr><td>${p.seat_label}</td><td>${p.name}</td><td>${idText(p)}</td>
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
