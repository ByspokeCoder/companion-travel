'use strict';
// Requirements checklist per booking (Andrew, 21 Dec 2026): "a checklist per booking, so once all
// the booking deliverables are met you can then issue a boarding pass automatically", showing
// what is outstanding so support staff can chase it, with automatic reminder emails.
//
// What a booking needs depends on who travels and where:
//   Payment     paid in full.
//   Each person passport or ID details given and valid for the journey, then checked by staff,
//               wherever the journey needs that document (public/js/countries.js idRule).
//   Each pet    every required travel document approved (lib/documentsGate.js, which follows
//               enquiries-docs/config.js: direction, species).
//   Hotels      each overnight hotel night booked with the hotel by staff.
// Items are either the customer's to do ('customer') or ours ('staff'). Staff items are ticked
// on the admin booking page and stored in booking_checks.
//
// Once every item is done the boarding passes are issued: bookings.passes_issued_at is set and
// the customer gets an email with the link (issueReady). If an item is later undone (a document
// decision changed back, a tick removed) the passes are withdrawn until it is done again.
// Customers with something still to do get a reminder email (sendReminders): from 30 days
// before they travel, at most once every 7 days, every 2 days in the last week.

const IDS = require('../public/js/countries');
const HOTELS = require('../public/js/hotels');
const { datedPoints, legDirection } = require('./itinerary');
const { documentStatus } = require('./documentsGate');
const { ensureTable: ensureEvents, logEvent } = require('./activity');

const RANK = { approved: 3, pending: 2, rejected: 1 };
const REMINDER_FROM_DAYS = 30;
const REMINDER_EVERY_DAYS = 7;
const REMINDER_LAST_WEEK_EVERY_DAYS = 2;

function ensureTables(db) {
  ensureEvents(db);
  db.exec(`CREATE TABLE IF NOT EXISTS booking_checks (
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    item_key   TEXT NOT NULL,                 -- e.g. id_check:12, hotel:0
    done_at    TEXT NOT NULL,
    note       TEXT,                          -- e.g. the hotel's confirmation number
    PRIMARY KEY (booking_id, item_key)
  )`);
  // Staff notes on checklist rows (Andrew, 21 Dec 2026): each saved note is kept, with the date and time
  // it was saved, and a new one is added below it.
  db.exec(`CREATE TABLE IF NOT EXISTS booking_item_note_log (
    id         INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    item_key   TEXT NOT NULL,
    note       TEXT NOT NULL,
    at         TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS booking_item_note_log_booking ON booking_item_note_log(booking_id);`);
  // Earlier version kept one editable note per row: carry those across once.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'booking_item_notes'").get()) {
    db.exec(`INSERT INTO booking_item_note_log (booking_id, item_key, note, at) SELECT booking_id, item_key, note, updated_at FROM booking_item_notes;
      DROP TABLE booking_item_notes;`);
  }
  const cols = db.prepare('PRAGMA table_info(bookings)').all().map(c => c.name);
  if (!cols.includes('passes_issued_at')) db.exec('ALTER TABLE bookings ADD COLUMN passes_issued_at TEXT');
  if (!cols.includes('last_reminder_at')) db.exec('ALTER TABLE bookings ADD COLUMN last_reminder_at TEXT');
}

const direction = (b) => legDirection(b.trip, b.from_stop, b.to_stop);

/** The day the customer boards (their own joining stop) and the day they arrive. */
function travelDays(b) {
  const pts = datedPoints(b.trip);
  const from = pts.find(p => p.location === (b.from_stop || b.trip.origin)) || pts[0];
  const to = pts.find(p => p.location === (b.to_stop || b.trip.destination)) || pts[pts.length - 1];
  const start = from?.date || String(b.trip.depart_at).slice(0, 10);
  return { start, arrive: to?.arriveDate || to?.date || start };
}

const fmtDay = (d) => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
const euro = (c) => '€' + (c / 100).toFixed(2).replace(/\.00$/, '');

/**
 * The checklist for a booking loaded with getBooking.
 * Returns { ready, issuedAt, groups: [{ title, items }], items, outstanding, customerTodo, staffTodo }.
 * Each item: { key, label, done, who: 'customer'|'staff', status, detail, note, doneAt, manual }.
 *   status: 'done' | 'needed' | 'pending' (waiting for our review) | 'rejected' (customer to send again)
 */
function bookingChecklist(db, b) {
  const dir = direction(b);
  const { start, arrive } = travelDays(b);
  let ticks = {};
  try {
    for (const r of db.prepare('SELECT item_key, done_at, note FROM booking_checks WHERE booking_id = ?').all(b.id)) ticks[r.item_key] = r;
  } catch { ticks = {}; }
  const manual = (key, label, detail) => {
    const t = ticks[key];
    return { key, label, who: 'staff', manual: true, done: !!t, status: t ? 'done' : 'needed', detail: t ? (t.note ? `Ref ${t.note}` : '') : detail, note: t?.note || '', doneAt: t?.done_at || null };
  };
  const groups = [];

  // Payment
  const due = b.total_cents - (b.status === 'deposit_paid' ? (b.deposit_cents || 0) : 0);
  groups.push({ title: 'Payment', items: [{
    key: 'payment', label: 'Paid in full', who: 'customer', done: b.status === 'paid', status: b.status === 'paid' ? 'done' : 'needed',
    detail: b.status === 'paid' ? '' : b.status === 'deposit_paid'
      ? `Balance of ${euro(due)} due by ${fmtDay(String(b.balance_due_at || '').slice(0, 10))}`
      : `${euro(due)} to pay`,
  }] });

  // People: ID wherever this journey checks it
  let idDocs = [];
  try { idDocs = db.prepare("SELECT id, passenger_id, status FROM pet_documents WHERE booking_id = ? AND requirement_key = 'passenger_id' AND superseded_by IS NULL").all(b.id); }
  catch { idDocs = []; } // documents module not installed
  for (const p of b.passengers.filter(x => x.active)) {
    const rule = IDS.idRule(p.id_country, p.id_type, dir);
    if (!rule.required) continue;
    const kind = p.id_type ? IDS.idLabel(p.id_type) : 'Passport or ID';
    let problem = '';
    if (!p.id_type || !p.id_number || !p.id_expiry || !p.id_country) problem = 'Details missing';
    else if (!IDS.allowedTypes(p.id_country, dir).includes(p.id_type)) problem = `A ${kind.toLowerCase()} can't be used on this journey: a passport is needed`;
    else if (p.id_expiry < IDS.mustExpireAfter(arrive)) problem = `Expires ${fmtDay(p.id_expiry)}: must be valid until at least ${fmtDay(IDS.mustExpireAfter(arrive))}`;
    const items = [{
      key: `id_details:${p.id}`, label: `${kind} details valid for the journey`, who: 'customer', done: !problem, status: problem ? 'needed' : 'done',
      detail: problem || [p.id_number, p.id_country, `expires ${fmtDay(p.id_expiry)}`].join(', '),
    }];
    // A photo of the document, uploaded with the pet documents and approved in Admin > Documents (Andrew, 21 Dec 2026).
    const photo = idDocs.filter(d => d.passenger_id === p.id).sort((x, y) => (RANK[y.status] || 0) - (RANK[x.status] || 0) || y.id - x.id)[0];
    const st = photo ? photo.status : 'missing';
    items.push({ key: `id_check:${p.id}`, label: `${kind} photo checked`, done: st === 'approved', who: st === 'pending' ? 'staff' : 'customer',
      status: st === 'approved' ? 'done' : st === 'missing' ? 'needed' : st,
      detail: { approved: 'Approved', pending: 'Uploaded', rejected: 'Not accepted, please upload again', missing: 'Not uploaded' }[st] });
    groups.push({ title: p.name, items });
  }

  // Pets: travel documents
  const docs = documentStatus(db, b, dir);
  for (const { pet, items } of docs.pets) {
    const kg = pet.weight_kg ? `, ${pet.weight_kg} kg` : '';
    groups.push({ title: `${pet.name} (${pet.species === 'other' ? 'pet' : pet.species}${kg})`, items: items.map(i => ({
      key: `doc:${pet.id}:${i.key}`, label: i.label, done: i.status === 'approved',
      who: i.status === 'pending' ? 'staff' : 'customer',
      status: i.status === 'approved' ? 'done' : i.status === 'missing' ? 'needed' : i.status,
      detail: { approved: 'Approved', pending: 'Uploaded', rejected: 'Not accepted, please upload again', missing: 'Not uploaded' }[i.status] || '',
    })) });
  }

  // Overnight hotels
  if (b.hotels && b.hotels.length) {
    groups.push({ title: 'Hotels', items: b.hotels.map((h, n) => manual(`hotel:${h.i ?? n}`, `${h.hotel_name}, ${h.stop}, night of ${fmtDay(h.date)} booked`,
      'Mark it in Hotels')) });
  }

  const notes = {};
  try { for (const r of db.prepare('SELECT item_key, note, at FROM booking_item_note_log WHERE booking_id = ? ORDER BY id').all(b.id)) (notes[r.item_key] ||= []).push({ note: r.note, at: r.at }); } catch { /* table absent */ }
  const payItem = groups[0].items[0];
  if (payItem.done) payItem.doneAt = b.paid_at;
  for (const g of groups) for (const i of g.items) i.notes = notes[i.key] || [];
  const items = groups.flatMap(g => g.items.map(i => ({ ...i, group: g.title })));
  const outstanding = items.filter(i => !i.done);
  return {
    ready: b.status === 'paid' && outstanding.length === 0,
    issuedAt: b.passes_issued_at || null, travelDate: start, direction: dir,
    groups, items, outstanding,
    customerTodo: outstanding.filter(i => i.who === 'customer'),
    staffTodo: outstanding.filter(i => i.who === 'staff'),
  };
}

/** Active passengers whose journey checks ID, so they upload a photo of it: [{ id, name }]. */
function passengersNeedingId(db, booking) {
  const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(booking.trip_id);
  if (!trip) return [];
  const dir = legDirection(trip, booking.from_stop, booking.to_stop);
  return db.prepare('SELECT id, name, id_type, id_country FROM booking_passengers WHERE booking_id = ? AND active = 1 ORDER BY id').all(booking.id)
    .filter(p => IDS.idRule(p.id_country, p.id_type, dir).required).map(p => ({ id: p.id, name: p.name }));
}

/** Ticks or unticks a staff item. Only keys this booking's checklist offers are accepted. */
function setCheck(db, b, key, done, note) {
  const item = bookingChecklist(db, b).items.find(i => i.key === key && i.manual);
  if (!item) return false;
  if (!!item.done === !!done) return true;
  logEvent(db, b.id, `${done ? 'Ticked' : 'Unticked'}: ${item.group ? `${item.group}: ` : ''}${item.label}${done && note ? ` (${String(note).trim().slice(0, 200)})` : ''}`, 'staff');
  if (done) {
    db.prepare(`INSERT INTO booking_checks (booking_id, item_key, done_at, note) VALUES (?,?,?,?)
      ON CONFLICT(booking_id, item_key) DO UPDATE SET note = excluded.note`).run(b.id, key, new Date().toISOString(), String(note || '').trim().slice(0, 200) || null);
  } else db.prepare('DELETE FROM booking_checks WHERE booking_id = ? AND item_key = ?').run(b.id, key);
  return true;
}

/** Adds a staff note to one checklist row (kept permanently, with when it was saved), and logs it. */
function addNote(db, b, key, text, now = new Date()) {
  const item = bookingChecklist(db, b).items.find(i => i.key === key);
  const note = String(text || '').trim().slice(0, 1000);
  if (!item || !note) return false;
  db.prepare('INSERT INTO booking_item_note_log (booking_id, item_key, note, at) VALUES (?,?,?,?)').run(b.id, key, note, now.toISOString());
  logEvent(db, b.id, `Note on ${item.group === 'Payment' ? '' : `${item.group}: `}${item.label}: ${note}`, 'staff', now);
  return true;
}

const manageUrl = (b, baseUrl) => `${(baseUrl || '').replace(/\/$/, '')}/account/bookings/${b.reference}`;

function itemLine(i) {
  return `- ${i.group === 'Payment' ? '' : i.group + ': '}${i.label}${i.detail && i.status !== 'done' ? ` (${i.detail})` : ''}`;
}

/**
 * Issues (or withdraws) boarding passes for every upcoming booking whose checklist changed.
 * Emails the customer when passes are issued. getBooking is lib/booking.js getBooking.
 */
async function issueReady(db, { getBooking, emails = null, baseUrl = '', now = new Date() } = {}) {
  const today = now.toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT b.id FROM bookings b JOIN trips t ON t.id = b.trip_id
    WHERE b.status = 'paid' AND date(t.depart_at, '+7 days') >= ?`).all(today);
  const issued = [];
  for (const { id } of rows) {
    const b = getBooking(db, id);
    const c = bookingChecklist(db, b);
    if (c.ready && !b.passes_issued_at) {
      db.prepare('UPDATE bookings SET passes_issued_at = ? WHERE id = ?').run(now.toISOString(), id);
      issued.push(b.reference);
      logEvent(db, id, 'Everything on the checklist done: boarding passes issued and emailed to the customer', 'system', now);
      if (emails) {
        try {
          await emails.send({ to: b.customer_email, ref: b.reference, source: 'system', subject: 'Your boarding passes are ready',
            text: `Hello ${b.customer_name},\n\nEverything for booking ${b.reference} is complete, so your boarding passes are ready.\n\n` +
              `Print them or save them to your phone from My account:\n${manageUrl(b, baseUrl)}\n\nThere is one pass per passenger, showing your seat and pet bay.\n\nSee you on board,\nCompanion Travel` });
        } catch (e) { console.error('[requirements] boarding pass email failed', b.reference, e.message); }
      }
    } else if (!c.ready && b.passes_issued_at) {
      db.prepare('UPDATE bookings SET passes_issued_at = NULL WHERE id = ?').run(id);
      logEvent(db, id, `Boarding passes withdrawn: ${c.outstanding.map(i => `${i.group}: ${i.label}`).join('; ')} no longer done`, 'system', now);
    }
  }
  return issued;
}

/** Whether a booking is due a reminder now (see the rule at the top). */
function reminderDue(b, c, now = new Date()) {
  if (b.status === 'cancelled' || !c.customerTodo.length) return false;
  const daysLeft = (Date.parse(c.travelDate + 'T00:00:00Z') - now) / 864e5;
  if (daysLeft < 0 || daysLeft > REMINDER_FROM_DAYS) return false;
  if (!b.last_reminder_at) return true;
  const gap = daysLeft <= 7 ? REMINDER_LAST_WEEK_EVERY_DAYS : REMINDER_EVERY_DAYS;
  return (now - Date.parse(b.last_reminder_at)) / 864e5 >= gap - 0.05;
}

function reminderText(b, c, baseUrl) {
  return `Hello ${b.customer_name},\n\nYou travel with us on ${fmtDay(c.travelDate)} (booking ${b.reference}). ` +
    `Before we can issue your boarding passes, we still need:\n\n${c.customerTodo.map(itemLine).join('\n')}\n\n` +
    `You can do all of this in My account:\n${manageUrl(b, baseUrl)}\n\nIf you have any questions, just reply to this email.\n\nCompanion Travel`;
}

/** Sends one reminder now. Returns true if the email went (false when no mailbox is connected). */
async function sendReminder(db, b, { emails, baseUrl = '', now = new Date(), manual = false }) {
  const c = bookingChecklist(db, b);
  if (!emails || !c.customerTodo.length) return false;
  const sent = await emails.send({ to: b.customer_email, ref: b.reference, source: 'system', subject: 'Reminder: what we still need before you travel', text: reminderText(b, c, baseUrl) });
  if (!sent) return false;
  db.prepare('UPDATE bookings SET last_reminder_at = ? WHERE id = ?').run(now.toISOString(), b.id);
  logEvent(db, b.id, `Reminder emailed: ${c.customerTodo.length} item${c.customerTodo.length === 1 ? '' : 's'} still needed`, manual ? 'staff' : 'system', now);
  return true;
}

async function sendReminders(db, { getBooking, emails = null, baseUrl = '', now = new Date() } = {}) {
  if (!emails) return [];
  const today = now.toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT b.id FROM bookings b JOIN trips t ON t.id = b.trip_id
    WHERE b.status != 'cancelled' AND date(t.depart_at, '+7 days') >= ? AND date(t.depart_at) <= date(?, '+${REMINDER_FROM_DAYS + 7} days')`).all(today, today);
  const sent = [];
  for (const { id } of rows) {
    const b = getBooking(db, id);
    if (!reminderDue(b, bookingChecklist(db, b), now)) continue;
    try { if (await sendReminder(db, b, { emails, baseUrl, now })) sent.push(b.reference); }
    catch (e) { console.error('[requirements] reminder failed', b.reference, e.message); }
  }
  return sent;
}

/** Every upcoming booking with something outstanding, soonest first (the admin Outstanding list). */
function outstandingBookings(db, { getBooking, now = new Date() }) {
  const today = now.toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT b.id FROM bookings b JOIN trips t ON t.id = b.trip_id
    WHERE b.status != 'cancelled' AND date(t.depart_at, '+7 days') >= ? ORDER BY t.depart_at, b.id`).all(today);
  const out = [];
  for (const { id } of rows) {
    const b = getBooking(db, id);
    const c = bookingChecklist(db, b);
    if (c.travelDate < today) continue;
    if (c.outstanding.length) out.push({ b, c });
  }
  return out.sort((x, y) => x.c.travelDate.localeCompare(y.c.travelDate));
}

module.exports = { ensureTables, passengersNeedingId, bookingChecklist, setCheck, addNote, issueReady, sendReminder, sendReminders, reminderDue, reminderText, outstandingBookings, travelDays,
  REMINDER_FROM_DAYS, REMINDER_EVERY_DAYS, REMINDER_LAST_WEEK_EVERY_DAYS };
