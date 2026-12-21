'use strict';
// Weekly timetable (Andrew, 8 and 9 Dec 2026): the same journey every week, both directions.
// Each week the coach leaves from the first place (Malaga) on the first weekday (Tuesday, arriving
// Thursday) and comes back from the other end a few days later (Saturday, arriving Monday), ready
// for the next week's departure.
//
// Every week is a normal row in trips, so the admin can still change or cancel a single week.
// topUp() adds any missing weeks up to `weeks_ahead` weeks from today. It never re-adds a week
// that has a trip (cancelled ones included), so a cancelled week stays cancelled.

const itin = require('./itinerary');

const DEFAULTS = { enabled: '1', first_date: '2027-06-01', first_origin: 'Malaga', weeks_ahead: '52', return_days: '4' };
// The return leaves 3 (Friday) or 4 (Saturday) days after the outbound departure: after the
// 3-day outbound arrives, and early enough to be back before next week's departure.
const RETURN_DAYS = [3, 4];
// Andrew's flat fares (9 Dec 2026), in cents, used when there's no earlier trip to copy them from.
// 'single' is the person fare, 'pet_small' a pet 1 to 19 kg, 'pet_large' a pet 20 to 50 kg.
// full = 9 to 12 stops (400 / 700 / 900), half = 1 to 6 stops (200 / 300 / 500); 7 to 8 stops is halfway.
// extra_pet is no longer used (each pet pays its own fare).
const DEFAULT_FARES = { full_single: 40000, full_pet_large: 90000, full_pet_small: 70000, full_extra_pet: 0,
  half_single: 20000, half_pet_large: 50000, half_pet_small: 30000, half_extra_pet: 0 };
const FARE_KEYS = Object.keys(DEFAULT_FARES);
// The standard route both ways, keyed by where it starts.
const STANDARD = { Malaga: { prefix: 'MAL-MAI', days: itin.MALAGA_TO_MAIDSTONE }, Maidstone: { prefix: 'MAI-MAL', days: itin.MAIDSTONE_TO_MALAGA } };
const otherEnd = (origin) => (itin.placeKey(origin) === 'malaga' ? 'Maidstone' : 'Malaga');
const ISO = /^\d{4}-\d{2}-\d{2}$/;

function ensureTable(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schedule_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  // Weeks the timetable has already filled, so a week that was moved or deleted isn't added again.
  db.exec('CREATE TABLE IF NOT EXISTS schedule_weeks (week_date TEXT PRIMARY KEY, trip_code TEXT)');
  // Out of service periods (Andrew, 21 Dec 2026): annual repairs, private hire and so on. Trips in
  // the period are cancelled, and the weekly timetable never adds a trip there.
  db.exec(`CREATE TABLE IF NOT EXISTS schedule_breaks (id INTEGER PRIMARY KEY, from_date TEXT NOT NULL, to_date TEXT NOT NULL,
    reason TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const cols = db.prepare('PRAGMA table_info(trips)').all().map(c => c.name);
  if (!cols.includes('break_id')) db.exec('ALTER TABLE trips ADD COLUMN break_id INTEGER');
  if (!cols.includes('cancel_note')) db.exec('ALTER TABLE trips ADD COLUMN cancel_note TEXT');
}
function settings(db) {
  ensureTable(db);
  const s = { ...DEFAULTS };
  for (const r of db.prepare('SELECT key, value FROM schedule_settings').all()) if (r.key in s) s[r.key] = r.value;
  const rd = parseInt(s.return_days, 10);
  return { enabled: s.enabled === '1', firstDate: s.first_date, firstOrigin: s.first_origin, weeksAhead: Math.max(1, Math.min(104, parseInt(s.weeks_ahead, 10) || 52)),
    returnDays: RETURN_DAYS.includes(rd) ? rd : 4 };
}
function saveSettings(db, { enabled, firstDate, firstOrigin, weeksAhead, returnDays = 4 }) {
  ensureTable(db);
  if (!ISO.test(firstDate || '')) throw new Error('Choose the date of the first weekly journey');
  if (!STANDARD[firstOrigin]) throw new Error('The first weekly journey starts from Malaga or Maidstone');
  const set = db.prepare('INSERT INTO schedule_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  set.run('enabled', enabled ? '1' : '0');
  set.run('first_date', firstDate);
  set.run('first_origin', firstOrigin);
  set.run('weeks_ahead', String(Math.max(1, Math.min(104, parseInt(weeksAhead, 10) || 52))));
  set.run('return_days', String(RETURN_DAYS.includes(Number(returnDays)) ? Number(returnDays) : 4));
}

/** A trip's itinerary moved to start on `date` (same times, same gaps between days). */
function shiftedTo(template, date) {
  const days = itin.parse(template.itinerary);
  const lastDay = days[days.length - 1], lastStop = lastDay.stops[lastDay.stops.length - 1];
  return {
    itinerary: JSON.stringify(days),
    departAt: `${date}T${days[0].stops[0].time}`,
    arriveAt: `${itin.addDays(date, lastDay.day - 1)}T${lastStop.time}`,
  };
}

/** The latest trip from `origin` that leaves before `date`: the pattern for that week. */
function templateFor(db, origin, date) {
  return db.prepare(`SELECT * FROM trips WHERE origin = ? AND substr(depart_at, 1, 10) < ? AND status <> 'cancelled' ORDER BY depart_at DESC LIMIT 1`).get(origin, date)
    || db.prepare(`SELECT * FROM trips WHERE origin = ? ORDER BY depart_at DESC LIMIT 1`).get(origin)
    || null;
}

/**
 * Adds a trip from `origin` starting on `date`, copying stops, times, prices and layout from
 * the latest earlier trip from there (or the standard route). Returns the new trip's code.
 */
function addTrip(db, { origin, date, status = 'open', template = undefined }) {
  const std = STANDARD[origin] || STANDARD.Malaga;
  const like = template === undefined ? templateFor(db, origin, date) : template;
  const base = like || { itinerary: JSON.stringify(std.days), origin, destination: otherEnd(origin) };
  const when = shiftedTo(base, date);
  const days = itin.parse(when.itinerary);
  const first = days[0].stops[0].location, lastDay = days[days.length - 1];
  const last = lastDay.stops[lastDay.stops.length - 1].location;
  const prefix = (STANDARD[first] || {}).prefix || `${first.slice(0, 3).toUpperCase()}-${last.slice(0, 3).toUpperCase()}`;
  let code = `${prefix}-${date}`;
  for (let n = 2; db.prepare('SELECT 1 FROM trips WHERE code = ?').get(code); n++) code = `${prefix}-${date}-${n}`;
  const a = itin.countryOf(first), b = itin.countryOf(last);
  const direction = b === 'GB' && a !== 'GB' ? 'to_gb' : a === 'GB' && b !== 'GB' ? 'to_eu' : null;
  const l = like || {};
  db.prepare(`INSERT INTO trips (code, title, origin, destination, pickup_point, depart_at, arrive_at, international, travel_direction,
      seat_rows, seat_letters, kennel_layout,
      fare_full_single_cents, fare_full_pet_large_cents, fare_full_pet_small_cents, fare_full_extra_pet_cents,
      fare_half_single_cents, fare_half_pet_large_cents, fare_half_pet_small_cents, fare_half_extra_pet_cents, itinerary, status, notes)
    VALUES (?,?,?,?,?,?,?,?,?, ?,?,?, ?,?,?,?,?,?,?,?, ?,?,?)`).run(
    code, `${first} to ${last}`, first, last, l.pickup_point || null, when.departAt, when.arriveAt, direction ? 1 : 0, direction,
    l.seat_rows || 8, l.seat_letters || 'AB-C/6B,6C*', l.kennel_layout || 'L1-9,S10-15,M16-24',
    ...FARE_KEYS.map(k => l[`fare_${k}_cents`] ?? DEFAULT_FARES[k]),
    when.itinerary, status, l.notes || null);
  return code;
}

/** Every departure (outbound and return, each week) from the first one up to `weeks_ahead` weeks after today. */
function weeks(s, today) {
  const end = itin.addDays(today > s.firstDate ? today : s.firstDate, s.weeksAhead * 7);
  const out = [];
  for (let k = 0; ; k++) {
    const date = itin.addDays(s.firstDate, k * 7);
    if (date > end || k > 520) break;
    out.push({ date, origin: s.firstOrigin });
    const back = itin.addDays(date, s.returnDays);
    if (back <= end) out.push({ date: back, origin: otherEnd(s.firstOrigin) });
  }
  return out;
}

/** Adds the missing weekly trips. Weeks already over, and weeks that have any trip, are left alone. */
function topUp(db, now = new Date()) {
  const s = settings(db);
  if (!s.enabled) return [];
  const today = now.toISOString().slice(0, 10);
  const added = [];
  for (const w of weeks(s, today)) {
    if (itin.addDays(w.date, 3) < today) continue;
    if (db.prepare('SELECT 1 FROM schedule_weeks WHERE week_date = ?').get(w.date)) continue;
    // Out of service: skip it, but don't mark it filled, so it comes back if the period is removed.
    if (breakOverlapping(db, w.date, itin.addDays(w.date, 2))) continue;
    const there = db.prepare('SELECT code FROM trips WHERE substr(depart_at, 1, 10) = ?').get(w.date);
    const code = there ? there.code : addTrip(db, { origin: w.origin, date: w.date });
    db.prepare('INSERT INTO schedule_weeks (week_date, trip_code) VALUES (?, ?)').run(w.date, code);
    if (!there) added.push(code);
  }
  return added;
}

/**
 * Copies one trip's stops and times to every later trip from the same place that has no
 * bookings and isn't cancelled (each keeps its own start date). Returns the codes changed.
 */
function applyToLaterWeeks(db, trip) {
  const later = db.prepare(`SELECT * FROM trips WHERE origin = ? AND depart_at > ? AND status <> 'cancelled'
    AND id NOT IN (SELECT trip_id FROM bookings WHERE status <> 'cancelled') ORDER BY depart_at`).all(trip.origin, trip.depart_at);
  const changed = [];
  for (const t of later) {
    const when = shiftedTo(trip, t.depart_at.slice(0, 10));
    db.prepare('UPDATE trips SET itinerary = ?, depart_at = ?, arrive_at = ?, destination = ?, title = ? WHERE id = ?')
      .run(when.itinerary, when.departAt, when.arriveAt, trip.destination, `${trip.origin} to ${trip.destination}`, t.id);
    changed.push(t.code);
  }
  return changed;
}

// ---------- Out of service periods and single departures (Andrew, 21 Dec 2026) ----------
const tripEnd = (t) => String(t.arrive_at || t.depart_at).slice(0, 10);
const REASONS = { repairs: 'Annual repairs or servicing', private_hire: 'Private hire', other: 'Other' };

function breaks(db) {
  ensureTable(db);
  return db.prepare('SELECT * FROM schedule_breaks ORDER BY from_date').all();
}
/** The out of service period covering any day from `from` to `to`, if there is one. */
function breakOverlapping(db, from, to = from) {
  ensureTable(db);
  return db.prepare('SELECT * FROM schedule_breaks WHERE from_date <= ? AND to_date >= ? ORDER BY from_date LIMIT 1').get(to, from) || null;
}
/** Trips (not cancelled) on the road on any day from `from` to `to`. */
function tripsBetween(db, from, to) {
  return db.prepare(`SELECT * FROM trips WHERE status <> 'cancelled' ORDER BY depart_at`).all()
    .filter(t => t.depart_at.slice(0, 10) <= to && tripEnd(t) >= from);
}
/** Live bookings on these trips, with what staff need to contact the customer. */
function bookingsOn(db, trips) {
  const out = [];
  for (const t of trips) {
    for (const b of db.prepare(`SELECT reference, customer_name, customer_email, customer_phone, from_stop, to_stop, status, total_cents FROM bookings
        WHERE trip_id = ? AND status <> 'cancelled' ORDER BY created_at`).all(t.id)) {
      out.push({ ...b, trip_code: t.code, depart_date: t.depart_at.slice(0, 10), from_stop: b.from_stop || t.origin, to_stop: b.to_stop || t.destination });
    }
  }
  return out;
}
/** Takes the coach out of service from `from` to `to`: every trip on the road then is cancelled. Bookings are left as they are. */
function addBreak(db, { from, to, reason, note }) {
  ensureTable(db);
  if (!ISO.test(from || '') || !ISO.test(to || '')) throw new Error('Choose the first and last day out of service');
  if (to < from) throw new Error('The last day out of service must be on or after the first');
  if (!REASONS[reason]) throw new Error('Choose why the coach is out of service');
  const label = String(note || '').trim().slice(0, 200);
  if (reason === 'other' && !label) throw new Error('Add a note saying why the coach is out of service');
  const id = Number(db.prepare('INSERT INTO schedule_breaks (from_date, to_date, reason, note) VALUES (?, ?, ?, ?)').run(from, to, reason, label || null).lastInsertRowid);
  const cancelled = [];
  for (const t of tripsBetween(db, from, to)) {
    db.prepare(`UPDATE trips SET status = 'cancelled', break_id = ?, cancel_note = ? WHERE id = ?`).run(id, breakLabel({ reason, note: label }), t.id);
    cancelled.push(t.code);
  }
  return { id, cancelled };
}
const breakLabel = (b) => [REASONS[b.reason] || b.reason, b.note].filter(Boolean).join(': ');
/** Puts the coach back in service: trips cancelled by this period reopen, and missing weekly trips come back on the next top up. */
function removeBreak(db, id, now = new Date()) {
  ensureTable(db);
  const b = db.prepare('SELECT * FROM schedule_breaks WHERE id = ?').get(id);
  if (!b) return null;
  db.prepare('DELETE FROM schedule_breaks WHERE id = ?').run(id);
  const reopened = db.prepare('SELECT code FROM trips WHERE break_id = ?').all(id).map(r => r.code);
  db.prepare(`UPDATE trips SET status = 'open', break_id = NULL, cancel_note = NULL WHERE break_id = ?`).run(id);
  const added = topUp(db, now);
  return { reopened, added };
}
function cancelTrip(db, code, note) {
  ensureTable(db);
  db.prepare(`UPDATE trips SET status = 'cancelled', cancel_note = ? WHERE code = ?`).run(String(note || '').trim().slice(0, 200) || null, code);
}
function reopenTrip(db, code) {
  ensureTable(db);
  const t = db.prepare('SELECT * FROM trips WHERE code = ?').get(code);
  if (!t) return;
  const b = breakOverlapping(db, t.depart_at.slice(0, 10), tripEnd(t));
  if (b) throw new Error(`The coach is out of service then (${breakLabel(b)}, ${b.from_date} to ${b.to_date}). Put it back in service first.`);
  db.prepare(`UPDATE trips SET status = 'open', break_id = NULL, cancel_note = NULL WHERE id = ?`).run(t.id);
}
/** Later trips from the same place that have bookings, so a pattern change skips them. */
function bookedLaterWeeks(db, trip) {
  return db.prepare(`SELECT * FROM trips WHERE origin = ? AND depart_at > ? AND status <> 'cancelled'
    AND id IN (SELECT trip_id FROM bookings WHERE status <> 'cancelled') ORDER BY depart_at`).all(trip.origin, trip.depart_at);
}

module.exports = { REASONS, breaks, breakOverlapping, breakLabel, tripsBetween, bookingsOn, addBreak, removeBreak, cancelTrip, reopenTrip, bookedLaterWeeks, tripEnd,
   RETURN_DAYS, DEFAULTS, DEFAULT_FARES, DEFAULT_FARE_LIST: Object.values(DEFAULT_FARES), STANDARD, settings, saveSettings, topUp, addTrip, applyToLaterWeeks, weeks, ensureTable };
