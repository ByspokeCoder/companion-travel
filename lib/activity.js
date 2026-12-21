'use strict';
// Activity log per booking (Andrew, 21 Dec 2026): "a section on the page for logging, eg booking
// received, deposit received, full payment made, passport image uploaded, passport image approved".
// Built from what each module already records (booking dates, pet document events, refunds) plus
// booking_events for things only the requirements checklist knows (staff ticks, reminder emails,
// boarding passes issued or withdrawn). Emails have their own section on the booking page.

const euro = (c) => '€' + (c / 100).toFixed(2).replace(/\.00$/, '');
// SQLite datetime('now') is UTC without a zone; ISO strings already have one.
const iso = (t) => (t && !/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? String(t).replace(' ', 'T') + 'Z' : t);

function ensureTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS booking_events (
    id         INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    at         TEXT NOT NULL,
    actor      TEXT NOT NULL,        -- 'staff', 'customer' or 'system'
    text       TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS booking_events_booking ON booking_events(booking_id);`);
}

function logEvent(db, bookingId, text, actor = 'system', at = new Date()) {
  db.prepare('INSERT INTO booking_events (booking_id, at, actor, text) VALUES (?,?,?,?)').run(bookingId, at.toISOString(), actor, String(text).slice(0, 500));
}

const WHO = { staff: 'Staff', customer: 'Customer', system: 'Automatic', admin: 'Staff' };

/** Everything that happened to a booking, oldest first: [{ at, who, text }]. b is a getBooking result. */
function activityFor(db, b) {
  const out = [];
  const add = (at, who, text) => at && out.push({ at: iso(at), who: WHO[who] || who, text });
  const pets = b.dogs.length;
  add(b.created_at, 'customer', `Booking received: ${b.passengers.length} ${b.passengers.length === 1 ? 'person' : 'people'}${pets ? `, ${pets} pet${pets === 1 ? '' : 's'}` : ''}, ${b.from_stop || b.trip.origin} to ${b.to_stop || b.trip.destination}, ${euro(b.total_cents)}, ${b.payment_mode === 'deposit' ? 'deposit option' : 'pay in full'}`);
  if (b.deposit_paid_at) add(b.deposit_paid_at, 'customer', `Deposit received: ${euro(b.deposit_cents || 0)}`);
  if (b.paid_at) add(b.paid_at, 'customer', b.deposit_paid_at ? `Balance received, paid in full (${euro(b.total_cents)})${b.payment_ref ? ` · ${b.payment_ref}` : ''}`
    : `Full payment received: ${euro(b.total_cents)}${b.payment_ref ? ` · ${b.payment_ref}` : ''}`);
  if (b.cancelled_at) add(b.cancelled_at, 'staff', `Booking cancelled${b.cancel_reason ? `: ${b.cancel_reason}` : ''}`);

  // Pet documents (enquiries-docs): uploads, decisions, replacements.
  try {
    let label = (t) => t;
    try { const { DOC_TYPES } = require('../enquiries-docs/config'); label = (t) => (DOC_TYPES[t] || {}).label || t; } catch { /* module absent */ }
    const petName = (id) => (b.dogs.find(d => d.id === id) || {}).name;
    const paxName = (id) => (b.passengers.find(p => p.id === id) || {}).name;
    const rows = db.prepare(`SELECT e.*, d.doc_type, d.original_name, d.booking_dog_id, d.passenger_id FROM pet_document_events e
      JOIN pet_documents d ON d.id = e.document_id WHERE d.booking_id = ? ORDER BY e.id`).all(b.id);
    for (const r of rows) {
      if (r.action === 'viewed' || r.action === 'encrypted') continue;
      const whose = r.passenger_id ? paxName(r.passenger_id) : petName(r.booking_dog_id);
      const what = `${label(r.doc_type).split(':')[0]}${whose ? ` for ${whose}` : ''}`;
      const who = String(r.actor).startsWith('customer') ? 'customer' : r.actor;
      const verb = r.action === 'uploaded' ? `${who === 'customer' ? 'Uploaded' : 'Staff uploaded'} ${what} (${r.original_name})`
        : r.action === 'approved' ? `Approved ${what}` : r.action === 'rejected' ? `Rejected ${what}`
        : r.action === 'replaced' ? `${what} replaced by a newer file`
        : /^changed from/.test(r.action) ? `${what}: decision ${r.action}` : `${what}: ${r.action}`;
      add(r.at, who, verb + (r.note && r.action !== 'replaced' && !/^replacing/.test(r.note) ? ` (${r.note})` : ''));
    }
  } catch { /* documents module not installed */ }

  try {
    for (const r of db.prepare('SELECT * FROM refunds WHERE booking_id = ? ORDER BY id').all(b.id)) {
      add(r.created_at, 'staff', `Refund of ${euro(r.amount_cents)} recorded${r.reason ? `: ${r.reason}` : ''}`);
      if (r.processed_at) add(r.processed_at, 'staff', `Refund of ${euro(r.amount_cents)} ${r.status === 'withdrawn' ? 'withdrawn' : 'paid back'}${r.payment_note ? ` · ${r.payment_note}` : ''}`);
    }
  } catch { /* refunds table absent */ }

  try { for (const r of db.prepare('SELECT * FROM booking_events WHERE booking_id = ? ORDER BY id').all(b.id)) add(r.at, r.actor, r.text); } catch { /* table absent */ }

  return out.sort((x, y) => String(x.at).localeCompare(String(y.at)));
}

module.exports = { ensureTable, logEvent, activityFor };
