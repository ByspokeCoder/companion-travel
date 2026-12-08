'use strict';
// Admin console: dashboard, booking search and refunds. The other staff screens
// live in routes/admin.js (booking detail, schedule, manifests, check-in) and
// enquiries-docs/ (documents, enquiries); lib/adminNav.js links them together.
//   GET  /admin                   dashboard: what needs attention, upcoming departures
//   GET  /admin/bookings          search and filter bookings
//   GET  /admin/refunds           refunds to pay and paid
//   POST /admin/bookings/:ref/refunds   record a refund
//   POST /admin/refunds/:id       mark refunded / withdrawn / back to "to pay"

const express = require('express');
const B = require('../lib/booking');
const R = require('../lib/refunds');
const { html, raw, layout, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');

const money = B.formatMoney;
const STATUS_LABEL = { reserved: 'awaiting payment', deposit_paid: 'deposit paid', paid: 'paid', cancelled: 'cancelled' };
const badge = (s, label) => html`<span class="badge badge-${s}">${label || STATUS_LABEL[s] || R.STATUS_LABEL[s] || s}</span>`;
const page = (title, body) => layout({ title, body, admin: true });
const NO_PROVIDER = 'No payment provider is connected yet, so recording a refund here does not send any money. Pay it back yourself (bank transfer or card terminal), then mark it as refunded.';

/** Euro text from a form ("120", "120.50", "1,200") to cents, or NaN. */
const toCents = (v) => Math.round(parseFloat(String(v || '').replace(/[€\s,]/g, '')) * 100);

/** The refunds card on an admin booking page (used by routes/admin.js). */
function refundCard(db, b) {
  const list = R.listForBooking(db, b.id);
  const s = R.suggest(db, b);
  if (!s.paid && !list.length) return '';
  return html`<div class="card" id="refunds">
    <h2>Refunds</h2>
    <p>Paid so far ${money(s.paid)}${s.already ? html` · refunds recorded ${money(s.already)}` : ''} · left to refund ${money(s.left)}</p>
    ${list.length ? html`<div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Amount</th><th>Reason</th><th>Recorded</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map(r => html`<tr><td>${money(r.amount_cents)}</td><td>${r.reason || '-'}</td><td><small>${fmtDateTime(r.created_at)}</small></td>
        <td>${badge(r.status)}${r.payment_note ? html`<br><small>${r.payment_note}</small>` : ''}</td>
        <td>${refundActions(r, `/admin/bookings/${b.reference}#refunds`)}</td></tr>`)}
    </tbody></table></div>` : ''}
    ${s.left > 0 ? html`<form method="post" action="/admin/bookings/${b.reference}/refunds" class="inline">
      <label>Amount (€)<input name="amount" type="number" step="0.01" min="0.01" max="${(s.left / 100).toFixed(2)}" value="${(s.cents / 100).toFixed(2)}" required></label>
      <label>Reason<input name="reason" value="${b.status === 'cancelled' ? 'Booking cancelled' : ''}" placeholder="e.g. booking cancelled"></label>
      <button class="btn" type="submit">Record refund</button></form>
      <p class="hint">${s.why}</p>` : ''}
    <p class="adm-note">${NO_PROVIDER}</p>
  </div>`;
}

function refundActions(r, back) {
  const btn = (status, label, cls = 'btn-light') => html`<button class="btn ${cls}" name="status" value="${status}" type="submit">${label}</button>`;
  return html`<form method="post" action="/admin/refunds/${r.id}" class="inline">
    <input type="hidden" name="back" value="${back}">
    ${r.status === 'to_pay' ? html`<label>How it was paid<input name="note" placeholder="e.g. bank transfer 3 May"></label>${btn('refunded', 'Mark refunded', '')}${btn('withdrawn', 'Withdraw')}` : btn('to_pay', 'Undo')}
  </form>`;
}

function adminConsole({ db, requireAdmin }) {
  R.ensureTable(db);
  const r = express.Router();
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  const guard = (req, res, next) => { res.set('Cache-Control', 'no-store'); requireAdmin(req, res, next); };
  const has = (table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const count = (sql, ...args) => { try { return db.prepare(sql).get(...args).n || 0; } catch { return 0; } };

  // ---------- Dashboard ----------
  r.get('/admin', guard, (req, res) => {
    // Old links: /admin?trip=...&status=...&q=... was the bookings list.
    if (req.query.q || req.query.trip || req.query.status) return res.redirect(302, `/admin/bookings?${new URLSearchParams(req.query)}`);
    B.releaseExpiredHolds(db);
    const now = new Date().toISOString();
    const docsPending = has('pet_documents') ? count(`SELECT COUNT(*) AS n FROM pet_documents WHERE status = 'pending'`) : 0;
    const enqNew = has('enquiries') ? count(`SELECT COUNT(*) AS n FROM enquiries WHERE status = 'new'`) : 0;
    const overdue = db.prepare(`SELECT b.reference, b.customer_name, b.total_cents, b.deposit_cents, b.balance_due_at FROM bookings b
      WHERE b.status = 'deposit_paid' AND b.balance_due_at < ? ORDER BY b.balance_due_at`).all(now);
    const unpaid = count(`SELECT COUNT(*) AS n FROM bookings WHERE status = 'reserved'`);
    const rt = R.totals(db);
    const money_ = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN paid_at IS NOT NULL THEN total_cents WHEN deposit_paid_at IS NOT NULL THEN deposit_cents END), 0) AS taken,
        COALESCE(SUM(CASE WHEN status = 'reserved' THEN total_cents WHEN status = 'deposit_paid' THEN total_cents - deposit_cents END), 0) AS owed
      FROM bookings`).get();
    const trips = db.prepare(`SELECT * FROM trips WHERE depart_at >= ? AND status != 'cancelled' ORDER BY depart_at LIMIT 4`).all(now.slice(0, 10));
    const recent = db.prepare(`SELECT b.reference, b.customer_name, b.status, b.total_cents, b.created_at, t.origin, t.destination, t.depart_at
      FROM bookings b JOIN trips t ON t.id = b.trip_id ORDER BY b.created_at DESC, b.id DESC LIMIT 6`).all();
    const enquiries = has('enquiries') ? db.prepare(`SELECT id, name, topic, created_at FROM enquiries WHERE status = 'new' ORDER BY created_at DESC LIMIT 4`).all() : [];
    const docs = has('pet_documents') ? db.prepare(`SELECT d.id, d.doc_type, d.uploaded_at, b.reference, g.name AS pet FROM pet_documents d
      JOIN bookings b ON b.id = d.booking_id LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id WHERE d.status = 'pending' ORDER BY d.uploaded_at LIMIT 4`).all() : [];
    const tile = (href, label, n, sub, attn) => html`<a class="adm-tile ${attn && n ? 'attn' : ''}" href="${href}"><span>${label}</span><strong>${n}</strong>${sub ? html`<small>${sub}</small>` : ''}</a>`;

    res.send(page('Dashboard', html`
      <h1>Dashboard</h1>
      <div class="adm-tiles">
        ${tile('/admin/documents', 'Documents to review', docsPending, 'pet documents waiting', true)}
        ${tile('/admin/enquiries', 'New enquiries', enqNew, 'not answered yet', true)}
        ${tile('/admin/refunds?status=to_pay', 'Refunds to pay', rt.to_pay || 0, rt.to_pay ? money(rt.to_pay_cents) : 'none outstanding', true)}
        ${tile('/admin/bookings?status=deposit_paid', 'Overdue balances', overdue.length, 'deposit paid, balance late', true)}
        ${tile('/admin/bookings?status=reserved', 'Awaiting payment', unpaid, 'seats held 48 hours')}
        ${tile('/admin/bookings', 'Payments taken', money(money_.taken - rt.refunded_cents), `${money(money_.owed)} still to come`)}
      </div>
      <div class="adm-grid">
        <section class="card"><h2>Next departures</h2>
          ${trips.length ? html`<ul class="adm-list">${trips.map(t => { const m = B.seatMap(db, t); const sold = m.total - m.available; const bays = m.kennels.filter(k => !k.available).length; return html`<li><div>
            <a href="/admin/trips/${t.code}/manifest"><strong>${fmtDate(t.depart_at)}</strong>, ${fmtTime(t.depart_at)}</a><br><small>${t.origin} → ${t.destination} · ${badge(t.status, t.status)}</small>
            <div class="adm-bar" title="${sold} of ${m.total} seats sold"><i style="width:${Math.round(100 * sold / (m.total || 1))}%"></i></div></div>
            <div style="text-align:right"><strong>${sold}/${m.total}</strong> seats<br><small>${bays}/${m.kennels.length} pet bays</small></div></li>`; })}</ul>`
            : html`<p>No departures scheduled.</p>`}
          <p><a href="/admin/schedule">Open the schedule →</a></p></section>
        <section class="card"><h2>Latest bookings</h2>
          ${recent.length ? html`<ul class="adm-list">${recent.map(b => html`<li><div><a href="/admin/bookings/${b.reference}">${b.reference}</a> ${b.customer_name}<br><small>${fmtDate(b.depart_at)} · ${b.origin} → ${b.destination}</small></div>
            <div style="text-align:right">${money(b.total_cents)}<br>${badge(b.status)}</div></li>`)}</ul>` : html`<p>No bookings yet.</p>`}
          <form method="get" action="/admin/bookings" class="inline"><label style="flex:1">Find a booking<input name="q" placeholder="Reference, name, email or pet"></label><button class="btn" type="submit">Search</button></form></section>
        <section class="card"><h2>Documents waiting</h2>
          ${docs.length ? html`<ul class="adm-list">${docs.map(d => html`<li><div><a href="/admin/documents/${d.id}">${d.doc_type.replace(/_/g, ' ')}</a><br><small>${d.reference} · ${d.pet || 'all pets'}</small></div><small>${fmtDate(d.uploaded_at)}</small></li>`)}</ul>`
            : html`<p>Nothing waiting for review.</p>`}
          <p><a href="/admin/documents">Review documents →</a></p></section>
        <section class="card"><h2>New enquiries</h2>
          ${enquiries.length ? html`<ul class="adm-list">${enquiries.map(e => html`<li><div>${e.name}<br><small>${String(e.topic || '').replace(/_/g, ' ')}</small></div><small>${fmtDate(e.created_at)}</small></li>`)}</ul>`
            : html`<p>No new enquiries.</p>`}
          <p><a href="/admin/enquiries">Handle enquiries →</a></p></section>
        ${overdue.length ? html`<section class="card"><h2>Overdue balances</h2><ul class="adm-list">${overdue.map(b => html`<li><div><a href="/admin/bookings/${b.reference}">${b.reference}</a> ${b.customer_name}<br><small>due ${fmtDateTime(b.balance_due_at)}</small></div><strong>${money(b.total_cents - b.deposit_cents)}</strong></li>`)}</ul></section>` : ''}
      </div>`));
  });

  // ---------- Bookings ----------
  function bookingRows({ trip, status, q }) {
    const where = [], args = [];
    if (trip) { where.push('t.code = ?'); args.push(trip); }
    if (status === 'overdue') { where.push(`b.status = 'deposit_paid' AND b.balance_due_at < ?`); args.push(new Date().toISOString()); }
    else if (status) { where.push('b.status = ?'); args.push(status); }
    if (q) {
      where.push(`(b.reference LIKE ? OR b.customer_name LIKE ? OR b.customer_email LIKE ? OR b.customer_phone LIKE ?
        OR EXISTS (SELECT 1 FROM booking_dogs d WHERE d.booking_id = b.id AND d.name LIKE ?)
        OR EXISTS (SELECT 1 FROM booking_passengers p WHERE p.booking_id = b.id AND p.name LIKE ?))`);
      const like = `%${q}%`; args.push(like, like, like, like, like, like);
    }
    return db.prepare(`SELECT b.*, t.code AS trip_code, t.origin, t.destination, t.depart_at,
        (SELECT group_concat(seat_label, ' ') FROM booking_passengers p WHERE p.booking_id = b.id) AS seats,
        (SELECT COUNT(*) FROM booking_dogs d WHERE d.booking_id = b.id) AS dogs
      FROM bookings b JOIN trips t ON t.id = b.trip_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY b.created_at DESC, b.id DESC LIMIT 500`).all(...args);
  }

  r.get('/admin/bookings', guard, (req, res) => {
    B.releaseExpiredHolds(db);
    const f = { trip: String(req.query.trip || ''), status: String(req.query.status || ''), q: String(req.query.q || '').trim().slice(0, 100) };
    const rows = bookingRows(f);
    const trips = db.prepare('SELECT code, origin, destination, depart_at FROM trips ORDER BY depart_at').all();
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    const statuses = [['reserved', 'Awaiting payment'], ['deposit_paid', 'Deposit paid'], ['overdue', 'Balance overdue'], ['paid', 'Paid'], ['cancelled', 'Cancelled']];
    res.send(page('Bookings', html`
      <h1>Bookings</h1>
      <form class="filters card" method="get" action="/admin/bookings">
        <label>Search<input name="q" value="${f.q}" placeholder="Reference, name, email, phone or pet" autofocus></label>
        <label>Departure<select name="trip"><option value="">All departures</option>
          ${trips.map(t => html`<option value="${t.code}" ${f.trip === t.code ? raw('selected') : ''}>${fmtDate(t.depart_at)} ${t.origin} → ${t.destination}</option>`)}
        </select></label>
        <label>Status<select name="status"><option value="">Any</option>
          ${statuses.map(([v, l]) => html`<option value="${v}" ${f.status === v ? raw('selected') : ''}>${l}</option>`)}
        </select></label>
        <button class="btn" type="submit">Search</button>
        <a class="btn btn-light" href="/admin/bookings.csv${qs ? `?${qs}` : ''}">Export CSV</a>
      </form>
      <p class="hint">${rows.length} booking${rows.length === 1 ? '' : 's'}${rows.length === 500 ? ' (first 500)' : ''}. Open a booking to cancel it, take a payment or record a refund.</p>
      <div class="tbl-wrap"><table class="tbl tbl-cards">
        <thead><tr><th>Ref</th><th>Departure</th><th>Lead booker</th><th>Seats</th><th>Pets</th><th>Total</th><th>Status</th><th>Booked</th></tr></thead>
        <tbody>${rows.length === 0 ? raw('<tr><td colspan="8">No bookings match.</td></tr>') : rows.map(b => html`<tr>
          <td><a href="/admin/bookings/${b.reference}"><strong>${b.reference}</strong></a></td>
          <td>${fmtDate(b.depart_at)}<br><small>${b.from_stop || b.origin} → ${b.to_stop || b.destination}</small></td>
          <td>${b.customer_name}<br><small>${b.customer_email}</small></td>
          <td>${b.seats || '-'}</td><td>${b.dogs}</td><td>${money(b.total_cents)}</td>
          <td>${badge(b.status)}${b.status === 'deposit_paid' && b.balance_due_at < new Date().toISOString() ? html` <strong>overdue</strong>` : ''}</td><td><small>${fmtDateTime(b.created_at)}</small></td></tr>`)}
        </tbody></table></div>`));
  });

  // ---------- Refunds ----------
  r.post('/admin/bookings/:ref/refunds', guard, form, (req, res) => {
    const b = B.getBookingByReference(db, req.params.ref);
    if (!b) return res.status(404).send(page('Not found', html`<h1>Booking not found</h1>`));
    try { R.create(db, b, { amountCents: toCents(req.body.amount), reason: req.body.reason }); }
    catch (err) {
      if (!(err instanceof B.BookingError)) throw err;
      return res.status(400).send(page('Refund not recorded', html`<div class="alert">${err.message}</div><p><a href="/admin/bookings/${b.reference}#refunds">Back to ${b.reference}</a></p>`));
    }
    res.redirect(303, `/admin/bookings/${b.reference}#refunds`);
  });

  r.post('/admin/refunds/:id', guard, form, (req, res) => {
    try { R.setStatus(db, Number(req.params.id), String(req.body.status || ''), req.body.note); }
    catch (err) { if (!(err instanceof B.BookingError)) throw err; return res.status(err.status).send(page('Refund', html`<div class="alert">${err.message}</div>`)); }
    const back = String(req.body.back || '');
    res.redirect(303, /^\/admin\/[\w/?=#&.-]*$/.test(back) ? back : '/admin/refunds');
  });

  r.get('/admin/refunds', guard, (req, res) => {
    const status = ['to_pay', 'refunded', 'withdrawn'].includes(req.query.status) ? req.query.status : '';
    const rows = R.list(db, { status });
    const t = R.totals(db);
    const tabs = [['', 'All'], ['to_pay', 'To pay'], ['refunded', 'Refunded'], ['withdrawn', 'Withdrawn']];
    res.send(page('Refunds', html`
      <h1>Refunds</h1>
      <p class="adm-note">${NO_PROVIDER} To start a refund, open the booking and use "Record refund". The ${B.DEPOSIT_PERCENT}% deposit is refundable if the booking is cancelled ${B.DEPOSIT_REFUND_DAYS} or more days before the journey.</p>
      <div class="adm-tiles" style="margin-top:16px">
        <a class="adm-tile ${t.to_pay ? 'attn' : ''}" href="/admin/refunds?status=to_pay"><span>To pay</span><strong>${money(t.to_pay_cents)}</strong><small>${t.to_pay || 0} refund${t.to_pay === 1 ? '' : 's'}</small></a>
        <a class="adm-tile" href="/admin/refunds?status=refunded"><span>Refunded so far</span><strong>${money(t.refunded_cents)}</strong></a>
      </div>
      <form class="filters card" method="get" action="/admin/refunds"><label>Show<select name="status" onchange="this.form.submit()">
        ${tabs.map(([v, l]) => html`<option value="${v}" ${status === v ? raw('selected') : ''}>${l}</option>`)}</select></label>
        <noscript><button class="btn" type="submit">Show</button></noscript></form>
      <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Booking</th><th>Customer</th><th>Departure</th><th>Amount</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>
        ${rows.length ? rows.map(x => html`<tr>
          <td><a href="/admin/bookings/${x.reference}#refunds"><strong>${x.reference}</strong></a><br>${badge(x.booking_status)}</td>
          <td>${x.customer_name}<br><small><a href="mailto:${x.customer_email}">${x.customer_email}</a></small></td>
          <td>${fmtDate(x.depart_at)}<br><small>${x.origin} → ${x.destination}</small></td>
          <td><strong>${money(x.amount_cents)}</strong><br><small>recorded ${fmtDate(x.created_at)}</small></td>
          <td>${x.reason || '-'}</td>
          <td>${badge(x.status)}${x.payment_note ? html`<br><small>${x.payment_note}</small>` : ''}${x.processed_at ? html`<br><small>${fmtDate(x.processed_at)}</small>` : ''}</td>
          <td>${refundActions(x, `/admin/refunds${status ? `?status=${status}` : ''}`)}</td></tr>`) : raw('<tr><td colspan="7">No refunds here.</td></tr>')}
      </tbody></table></div>`));
  });

  return r;
}

module.exports = adminConsole;
module.exports.refundCard = refundCard;
