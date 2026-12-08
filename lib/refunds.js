'use strict';
// Refunds recorded in the admin console. No payment provider is connected yet,
// so this only tracks refunds (amount, reason, status): staff pay the money back
// themselves (bank transfer, card terminal) and then mark the refund as refunded.
//
// Rule (Andrew, 8 Dec 2026): the 20% reservation deposit is refundable if the
// booking is cancelled up to 14 days before the customer's journey. The console
// suggests an amount from that rule; staff can always change it.

const B = require('./booking');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS refunds (
  id            INTEGER PRIMARY KEY,
  booking_id    INTEGER NOT NULL REFERENCES bookings(id),
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  reason        TEXT,
  status        TEXT NOT NULL DEFAULT 'to_pay' CHECK (status IN ('to_pay','refunded','withdrawn')),
  payment_note  TEXT,                                -- how it was paid back, e.g. "bank transfer 3 May"
  created_at    TEXT NOT NULL,
  processed_at  TEXT
);
CREATE INDEX IF NOT EXISTS refunds_booking ON refunds(booking_id);
`;
const STATUS_LABEL = { to_pay: 'To pay', refunded: 'Refunded', withdrawn: 'Withdrawn' };

function ensureTable(db) { db.exec(SCHEMA); }

/** What the customer has paid so far, from the booking's own payment dates. */
function paidCents(b) {
  if (b.paid_at) return b.total_cents;
  if (b.deposit_paid_at) return b.deposit_cents || 0;
  return 0;
}

function listForBooking(db, bookingId) {
  return db.prepare('SELECT * FROM refunds WHERE booking_id = ? ORDER BY id').all(bookingId);
}
/** Refunds already promised or paid (withdrawn ones don't count). */
function committedCents(db, bookingId) {
  return db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS n FROM refunds WHERE booking_id = ? AND status != 'withdrawn'`).get(bookingId).n;
}

/**
 * A suggested refund for a booking at `now`, with the reasoning shown to staff.
 * 14 days or more before the journey: everything paid. Later than that: the
 * deposit share (20% of the total) is kept. Never more than is left to refund.
 */
function suggest(db, b, now = new Date()) {
  const paid = paidCents(b);
  const already = committedCents(db, b.id);
  const left = Math.max(0, paid - already);
  const start = B.legDeparture(b.trip, b.from_stop);
  const days = start ? Math.floor((start - now) / 86400e3) : null;
  const deadline = start ? new Date(start.getTime() - B.DEPOSIT_REFUND_DAYS * 86400e3) : null;
  const inTime = days === null || days >= B.DEPOSIT_REFUND_DAYS;
  const keep = inTime ? 0 : Math.min(paid, b.deposit_cents || B.depositFor(b.total_cents));
  const cents = Math.max(0, Math.min(left, paid - keep - already));
  let why;
  if (!paid) why = 'Nothing has been paid on this booking, so there is nothing to refund.';
  else if (days === null) why = 'No departure date found, so the suggestion is everything paid.';
  else if (inTime) why = `The journey is ${days} days away, so the deposit is still refundable (${B.DEPOSIT_REFUND_DAYS} days or more before departure): the suggestion is everything paid.`;
  else why = `The journey is ${Math.max(0, days)} day${days === 1 ? '' : 's'} away, past the ${B.DEPOSIT_REFUND_DAYS}-day deposit refund deadline, so the suggestion keeps the ${B.DEPOSIT_PERCENT}% deposit (${B.formatMoney(keep)}).`;
  return { cents, paid, already, left, days, deadline, inTime, keep, why };
}

function create(db, b, { amountCents, reason }, now = new Date()) {
  const amount = Math.round(Number(amountCents));
  if (!(amount > 0)) throw new B.BookingError('Enter a refund amount above zero.');
  const left = paidCents(b) - committedCents(db, b.id);
  if (amount > left) throw new B.BookingError(`That is more than is left to refund (${B.formatMoney(Math.max(0, left))}).`);
  const r = db.prepare('INSERT INTO refunds (booking_id, amount_cents, reason, created_at) VALUES (?, ?, ?, ?)')
    .run(b.id, amount, String(reason || '').trim().slice(0, 300) || null, now.toISOString());
  return db.prepare('SELECT * FROM refunds WHERE id = ?').get(r.lastInsertRowid);
}

function setStatus(db, id, status, note, now = new Date()) {
  if (!STATUS_LABEL[status]) throw new B.BookingError('Unknown refund status.');
  const r = db.prepare('SELECT * FROM refunds WHERE id = ?').get(id);
  if (!r) throw new B.BookingError('Refund not found.', 404);
  db.prepare('UPDATE refunds SET status = ?, payment_note = COALESCE(?, payment_note), processed_at = ? WHERE id = ?')
    .run(status, String(note || '').trim().slice(0, 200) || null, status === 'to_pay' ? null : now.toISOString(), id);
  return db.prepare('SELECT * FROM refunds WHERE id = ?').get(id);
}

function list(db, { status } = {}) {
  return db.prepare(`SELECT r.*, b.reference, b.customer_name, b.customer_email, b.status AS booking_status, t.depart_at, t.origin, t.destination
    FROM refunds r JOIN bookings b ON b.id = r.booking_id JOIN trips t ON t.id = b.trip_id
    WHERE (? = '' OR r.status = ?) ORDER BY CASE r.status WHEN 'to_pay' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 500`).all(status || '', status || '');
}

function totals(db) {
  return db.prepare(`SELECT COALESCE(SUM(CASE WHEN status='to_pay' THEN amount_cents END),0) AS to_pay_cents,
      SUM(status='to_pay') AS to_pay, COALESCE(SUM(CASE WHEN status='refunded' THEN amount_cents END),0) AS refunded_cents
    FROM refunds`).get();
}

module.exports = { ensureTable, paidCents, listForBooking, committedCents, suggest, create, setStatus, list, totals, STATUS_LABEL };
