'use strict';
const P = require('./phone');
// Seats, kennels, pricing and booking rules.
//
// How the coach works (from public/the-coach.html and how-it-works.html):
// owners sit on the upper deck; dogs travel in kennels on the lower deck.
//
// ASSUMPTIONS (to confirm with Andrew; most are per-trip settings in the admin):
// - Upper deck: rows x seat letters, default 8 rows of A B | C, 2+1 (24 places, less 6C where
//   the stairs arrive, and 6B, too tight beside them = 22 seats). Layout spec 'AB-C/6B,6C*':
//   letters per row, '-' the aisle, then after '/' places with no seat ('*' marks the stairs).
// - Lower deck: kennels in three sizes, default 6 small, 6 medium, 4 large (16, "around 16").
//   Pet weight is a category the customer picks, 1 to 19 kg or 20 to 50 kg (Andrew, 9 Dec 2026), stored as
//   size 'medium' or 'large' ('small' is from older bookings and counts as 1 to 19 kg). Bays (Andrew,
//   10 Dec 2026): 1 to 19 kg pets go in medium bays, 20 to 50 kg in large; if that size is full, the other
//   one. Small (cat) bays are a last resort for 1 to 19 kg pets. See bayTiers.
// - A booking has 1 to 6 passengers. Each passenger takes one seat and may bring up to 2 dogs.
// - The customer can pick each pet's bay on the bay map (Andrew, 8 Dec 2026), or choose Random allocation.
//   Only the size the pet would get now can be picked (bayTiers). Bay size does not change the price.
// - Prices (Andrew, 9 Dec 2026): a flat fare per person and a flat fare per pet, in euros, by band
//   (stops travelled): person 200 / 300 / 400; pet 1 to 19 kg 300 / 500 / 700; pet 20 to 50 kg
//   500 / 700 / 900, for 1 to 6, 7 to 8 and 9 to 12 stops. Each pet is priced on its own by its
//   weight, so a passenger with two pets pays the person fare plus both pet fares. See BANDS below.
// - Passengers can join and leave at any stop on the itinerary. End to end is a full journey;
//   anything shorter is a part journey ('half' in the database) priced by stops travelled.
//   Seats and kennels are held for the whole trip either way, so they are not resold
//   for the rest of the route yet.
// - "Reserve" holds seats and kennels for RESERVE_HOLD_HOURS without payment, then releases them.
// - A boarding pass is issued once the booking is paid.

const crypto = require('node:crypto');
const { tx } = require('./db');
const { boardingPoints, datedPoints, legDirection } = require('./itinerary');
const IDS = require('../public/js/countries');
const HOTELS = require('../public/js/hotels');

const MAX_PASSENGERS = 6;
const MAX_DOGS_PER_PASSENGER = 2;
const RESERVE_HOLD_HOURS = Number(process.env.RESERVE_HOLD_HOURS || 48);
// Payment options (Andrew, 8 Dec 2026): pay the full price now, or pay a reservation deposit now
// and the rest up to 5 days before the journey. Not offered when the journey starts within 5 days.
// Deposit is 20% of the total (Andrew, 8 Dec 2026); DEPOSIT_PERCENT overrides it.
const DEPOSIT_PERCENT = Number(process.env.DEPOSIT_PERCENT || 20);
const BALANCE_DAYS_BEFORE = 5;
// The deposit is refundable if the booking is cancelled up to 14 days before the journey (Andrew, 8 Dec 2026).
const DEPOSIT_REFUND_DAYS = 14;
const DOG_SIZES = ['small', 'medium', 'large'];
/** Bay sizes on the bay map key. */
const SIZE_LABEL = { small: 'Small, pets 1 to 19 kg', medium: 'Medium, pets 1 to 19 kg', large: 'Large, pets 20 to 50 kg' };
/** Weight categories on the booking form, heaviest first. */
const WEIGHT_CHOICES = [['medium', '1–19 kg'], ['large', '20–50 kg']];
/**
 * Bay sizes a pet can use, best first (Andrew, 10 Dec 2026): a 1 to 19 kg pet goes in a medium bay, and a
 * 20 to 50 kg pet in a large bay. If that size is full on the trip, the pet can have the other one. The small
 * (cat) bays are a last resort for 1 to 19 kg pets once medium and large are both full.
 */
function bayTiers(size) { return size === 'large' ? [['large'], ['medium']] : [['medium'], ['large'], ['small']]; }
const tierName = (tier) => [...tier].reverse().join(' or ');
const SIZE_CODE = { S: 'small', M: 'medium', L: 'large' };
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

class BookingError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function newReference() {
  let s = '';
  for (const b of crypto.randomBytes(6)) s += REF_ALPHABET[b % REF_ALPHABET.length];
  return `CT-${s}`;
}

const CURRENCY = 'EUR';
const moneyFmt = new Intl.NumberFormat('en-GB', { style: 'currency', currency: CURRENCY });
function formatMoney(cents) {
  return moneyFmt.format((cents || 0) / 100).replace(/\.00$/, '');
}

const LARGE_PET_KG = 20; // this weight and over pays the 20 to 50 kg pet fare

/**
 * The trip's 9 to 12 stop ('full') or 1 to 6 stop ('half') fares, in cents:
 * { person, petSmall (1 to 19 kg), petLarge (20 to 50 kg) }, each charged once per person or pet.
 * (The fare_*_extra_pet_cents columns are left over from the old combined tickets and no longer used.)
 */
function fares(trip, journey = 'full') {
  const j = journey === 'half' ? 'half' : 'full';
  return {
    person: trip[`fare_${j}_single_cents`],
    petSmall: trip[`fare_${j}_pet_small_cents`],
    petLarge: trip[`fare_${j}_pet_large_cents`],
  };
}

// Three price bands by stops travelled (Andrew, 29 Nov 2026): 1 to 6 stops, 7 to 8 stops,
// 9 to 12 stops. Flat fares (Andrew, 9 Dec 2026): person 200 / 300 / 400, pet 1 to 19 kg
// 300 / 500 / 700, pet 20 to 50 kg 500 / 700 / 900.
// The trip's fare_half_* columns hold the 1 to 6 stop band, fare_full_* the 9 to 12 band,
// and the middle band is halfway between them (rounded to the nearest 5 euros).
const BANDS = [
  { min: 1, max: 6, label: '1 to 6 stops' },
  { min: 7, max: 8, label: '7 to 8 stops' },
  { min: 9, max: Infinity, label: '9 to 12 stops' },
];
const ROUND_TO = 500;

function bandFares(trip, band) {
  const full = fares(trip, 'full'), low = fares(trip, 'half');
  if (band === 0) return low;
  if (band === 2) return full;
  const mid = (k) => Math.round((low[k] + full[k]) / 2 / ROUND_TO) * ROUND_TO;
  return { person: mid('person'), petSmall: mid('petSmall'), petLarge: mid('petLarge') };
}
const bandFor = (segments) => BANDS.findIndex(b => segments >= b.min && segments <= b.max);

/** The trip's price bands: [{ label, min, max, fares }]. */
function fareBands(trip) {
  return BANDS.map((b, i) => ({ ...b, fares: bandFares(trip, i) }));
}

/** Fares for travelling `segments` stops: the band it falls in. The whole route is always the full fare. */
function faresForStops(trip, segments, totalSegments) {
  if (segments >= totalSegments) return fares(trip, 'full');
  return bandFares(trip, Math.max(0, bandFor(segments)));
}

/** Fares between two stops on a trip (by name), or the full fares if they aren't found. */
function legFares(trip, fromStop, toStop) {
  const pts = boardingPoints(trip);
  const i = fromStop ? pts.findIndex(p => p.location === fromStop) : 0;
  const j = toStop ? pts.findIndex(p => p.location === toStop) : pts.length - 1;
  if (i < 0 || j <= i) return fares(trip, 'full');
  return faresForStops(trip, j - i, pts.length - 1);
}

/** Fares for every possible number of stops travelled, for the booking form's live total. */
function fareSteps(trip) {
  const total = boardingPoints(trip).length - 1;
  return Array.from({ length: total }, (_, k) => faresForStops(trip, k + 1, total));
}

/** Price for one passenger with their pets ([{ size or weight_kg }]): the person fare plus each pet's own fare. */
function passengerFare(f, dogs = []) {
  return f.person + dogs.reduce((sum, d) => sum + (isLargePet(d) ? f.petLarge : f.petSmall), 0);
}
/** 20 to 50 kg pet fare: the 20 to 50 kg category (or an exact weight of 20 kg or more, if one was given). */
function isLargePet(d) {
  const w = Number(d.weight_kg);
  return w > 0 ? w >= LARGE_PET_KG : d.size === 'large';
}

// Ticket and band names as on the Fares page (public/charges.html), so the summary matches it.
const BAND_SHORT = ['Band 1 (1–6 stops)', 'Band 2 (7–8 stops)', 'Band 3 (9–12 stops)'];
const TICKETS = [
  { key: 'person', label: 'Person', fare: 'person' },
  { key: 'small', label: 'Pet 1–19 kg', fare: 'petSmall' },
  { key: 'large', label: 'Pet 20–50 kg', fare: 'petLarge' },
];
/** Band name ("Band 1 (1–6 stops)") for travelling `segments` stops. */
function bandLabel(segments) { return BAND_SHORT[Math.max(0, bandFor(segments))] || BAND_SHORT[2]; }

/**
 * Itemised fare lines, one per ticket type from the Fares page, in its order, e.g.
 * "2x Person, Band 3 (9–12 stops)", "1x Pet 1–19 kg, Band 3 (9–12 stops)".
 * Returns [{ qty, label, unit, amount }] (cents).
 */
function fareLines(f, band, passengers) {
  const items = TICKETS.map(t => ({ key: t.key, label: t.label, unit: f[t.fare], qty: 0 }));
  const by = Object.fromEntries(items.map(i => [i.key, i]));
  for (const p of passengers) {
    by.person.qty++;
    for (const d of p.dogs || p.pets || []) by[isLargePet(d) ? 'large' : 'small'].qty++;
  }
  return items.filter(i => i.qty).map(i => ({ qty: i.qty, label: `${i.label}, ${band}`, unit: i.unit, amount: i.qty * i.unit }));
}

/** When the customer's own journey starts: the trip's departure moved to the joining stop's day and time. */
function legDeparture(trip, fromStop) {
  const start = new Date(trip.depart_at);
  if (isNaN(start)) return null;
  const pts = boardingPoints(trip);
  const p = pts.find(x => x.location === fromStop) || pts[0];
  const d = new Date(start.getTime() + ((p.day || 1) - 1) * 86400e3);
  const [h, m] = String(p.time || '').split(':').map(Number);
  const [h0, m0] = String(pts[0].time || '').split(':').map(Number);
  if (h >= 0 && h0 >= 0) d.setTime(d.getTime() + ((h - h0) * 60 + ((m || 0) - (m0 || 0))) * 60e3);
  return d;
}
// Full payment is due by 5pm UK local time (Andrew, 8 Dec 2026), BALANCE_DAYS_BEFORE days before departure.
const BALANCE_DUE_HOUR_UK = 17;
const ukDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
const ukHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' });
/** The instant it is `hour`:00 in the UK (GMT or BST) on a YYYY-MM-DD day. */
function ukTime(isoDay, hour) {
  const guess = new Date(`${isoDay}T${String(hour).padStart(2, '0')}:00:00Z`);
  const shift = Number(ukHour.format(guess)) - hour; // 1 in summer time, 0 in winter
  return new Date(guess.getTime() - shift * 3600e3);
}
/** The UK calendar day (YYYY-MM-DD) of an instant. */
function ukDate(d) { return ukDay.format(new Date(d)); }
/** When the balance is due: 5pm UK time, 5 days before the customer's departure date. Or null. */
function balanceDueDate(trip, fromStop) {
  const pts = boardingPoints(trip);
  const p = pts.find(x => x.location === fromStop) || pts[0];
  const start = String(trip.depart_at || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const day = new Date(`${start}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + (p.day || 1) - 1 - BALANCE_DAYS_BEFORE);
  return ukTime(day.toISOString().slice(0, 10), BALANCE_DUE_HOUR_UK);
}
/** A deposit is only offered if the balance due date is still ahead. */
function depositAvailable(trip, fromStop, now = new Date()) {
  const due = balanceDueDate(trip, fromStop);
  return !!due && due > now;
}
/** Deposit for a total, rounded to whole euros. */
function depositFor(totalCents) { return Math.round(totalCents * DEPOSIT_PERCENT / 100 / 100) * 100; }

/** What the customer pays next: { kind: 'full' | 'deposit' | 'balance', cents } or null when nothing is due. */
function amountDue(b) {
  if (b.status === 'reserved') return b.payment_mode === 'deposit' && b.deposit_cents
    ? { kind: 'deposit', cents: b.deposit_cents } : { kind: 'full', cents: b.total_cents };
  if (b.status === 'deposit_paid') return { kind: 'balance', cents: b.total_cents - (b.deposit_cents || 0) };
  return null;
}

/** Fare lines for a saved booking (with trip, from_stop, to_stop and passengers). */
function bookingFareLines(b) {
  const pts = boardingPoints(b.trip);
  const i = Math.max(0, pts.findIndex(p => p.location === b.from_stop));
  let j = pts.findIndex(p => p.location === b.to_stop); if (j <= i) j = pts.length - 1;
  return fareLines(legFares(b.trip, b.from_stop, b.to_stop), bandLabel(j - i), b.passengers).concat(HOTELS.savedLines(b.hotels));
}

// ---------- Layouts ----------

/** Upper deck seats, in display order, with aisle gaps. */
function seatLayout(trip) {
  const [letters, gaps = ''] = String(trip.seat_letters || '').split('/');
  const none = new Map(gaps.split(',').map(s => s.trim()).filter(Boolean).map(s => [s.replace('*', ''), s.endsWith('*')]));
  const rows = [];
  for (let r = 1; r <= trip.seat_rows; r++) {
    const cells = [];
    for (const ch of letters) cells.push(ch === '-' ? { aisle: true } : none.has(`${r}${ch}`) ? { aisle: true, noSeat: true, stairs: none.get(`${r}${ch}`) } : { label: `${r}${ch}`, row: r });
    rows.push({ row: r, cells });
  }
  return rows;
}

function allSeatLabels(trip) {
  return seatLayout(trip).flatMap(r => r.cells.filter(c => !c.aisle).map(c => c.label));
}

/**
 * Lower deck pet bays. The coach plan (29 Nov 2026) is 'L1-9,S10-15,M16-24':
 * bays 1-9 on the floor tier (111 cm, bay 5 is 156 cm) for pets over 20 kg,
 * bays 10-15 upper tier (50 cm, the cat bays) for pets under 10 kg,
 * bays 16-24 upper tier (100 cm) for pets 10 to 20 kg. Labels are 'Bay 1' to 'Bay 24'.
 * The older count form 'S6,M6,L4' (labels K1, K2...) still works.
 */
function parseKennelLayout(spec) {
  const out = [];
  let n = 0;
  for (const part of String(spec || '').split(',')) {
    const r = /^\s*([SML])\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/i.exec(part);
    if (r) { for (let b = Number(r[2]); b <= Number(r[3]); b++) out.push({ label: `Bay ${b}`, size: SIZE_CODE[r[1].toUpperCase()], n: b }); continue; }
    const m = /^\s*([SML])\s*(\d{1,2})\s*$/i.exec(part);
    if (!m) continue;
    for (let i = 0; i < Number(m[2]); i++) { n++; out.push({ label: `K${n}`, size: SIZE_CODE[m[1].toUpperCase()], n }); }
  }
  return out.sort((a, b) => a.n - b.n);
}

/**
 * Where each bay sits on the lower deck, from Sheet 2 (bay elevations) of the coach drawing: both
 * sides seen from the aisle, rear on the left, front on the right, widths in cm. Each tier is 600 cm.
 * Used to draw the bay map when the trip uses the standard 24 bays.
 */
const row = (from, to, w) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => ({ bay: from + (to > from ? i : -i), w }));
const BAY_ELEVATION = [
  { side: 'Left side', rows: [
    { tier: 'Upper tier', cells: [...row(10, 15, 50), ...row(16, 18, 100)] },
    { tier: 'Floor tier', cells: [...row(1, 4, 111), { bay: 5, w: 156 }] },
  ] },
  { side: 'Right side', rows: [
    { tier: 'Upper tier', cells: row(24, 19, 100) },
    { tier: 'Floor tier', cells: [...row(9, 6, 111), { fixed: 'Kit locker', w: 156 }] },
  ] },
];

/** True when the trip's bays are exactly the 24 on the coach drawing, so the map can follow it. */
function usesElevation(kennels) {
  const drawn = BAY_ELEVATION.flatMap(s => s.rows.flatMap(r => r.cells.filter(c => c.bay).map(c => `Bay ${c.bay}`)));
  const labels = new Set(kennels.map(k => k.label));
  return drawn.length === labels.size && drawn.every(l => labels.has(l));
}

function validKennelLayout(spec) {
  const parts = String(spec || '').split(',');
  const labels = parseKennelLayout(spec).map(k => k.label);
  return parts.length > 0 && parts.every(p => /^\s*[SML]\s*\d{1,2}(\s*-\s*\d{1,2})?\s*$/i.test(p)) && labels.length > 0 && new Set(labels).size === labels.length;
}

// ---------- Availability ----------

/** Cancels reservations whose hold has passed. Cheap enough to run on every read. */
function releaseExpiredHolds(db, now = new Date()) {
  const expired = db.prepare(`SELECT id FROM bookings
    WHERE status = 'reserved' AND hold_expires_at IS NOT NULL AND hold_expires_at < ?`).all(now.toISOString());
  for (const { id } of expired) cancelBooking(db, id, 'Reservation hold expired');
  return expired.length;
}

function takenSeats(db, tripId) {
  return new Set(db.prepare('SELECT seat_label FROM booking_passengers WHERE trip_id = ? AND active = 1')
    .all(tripId).map(r => r.seat_label));
}

function takenKennels(db, tripId) {
  return new Set(db.prepare('SELECT kennel_label FROM booking_dogs WHERE trip_id = ? AND active = 1')
    .all(tripId).map(r => r.kennel_label));
}

/** Seat map and kennel availability, for pages and the JSON API. */
function seatMap(db, trip) {
  releaseExpiredHolds(db);
  const taken = takenSeats(db, trip.id);
  const rows = seatLayout(trip).map(r => ({
    ...r, cells: r.cells.map(c => (c.aisle ? c : { ...c, available: !taken.has(c.label) })),
  }));
  const total = allSeatLabels(trip).length;

  const kTaken = takenKennels(db, trip.id);
  const kennels = parseKennelLayout(trip.kennel_layout).map(k => ({ ...k, available: !kTaken.has(k.label) }));
  const kennelsBySize = Object.fromEntries(DOG_SIZES.map(s => {
    const list = kennels.filter(k => k.size === s);
    return [s, { total: list.length, available: list.filter(k => k.available).length }];
  }));
  return { rows, total, available: total - taken.size, kennels, kennelsBySize };
}

function getTripByCode(db, code) {
  return db.prepare('SELECT * FROM trips WHERE code = ?').get(String(code || ''));
}

function listOpenTrips(db) {
  return db.prepare(`SELECT * FROM trips WHERE status = 'open' AND depart_at >= ? ORDER BY depart_at`)
    .all(new Date().toISOString().slice(0, 16));
}

function quote(trip, passengers, route = null, hotels = []) {
  const f = route ? faresForStops(trip, route.segments, route.totalSegments) : fares(trip, 'full');
  return {
    people: passengers.length,
    dogs: passengers.reduce((n, p) => n + (p.dogs || []).length, 0),
    total_cents: passengers.reduce((sum, p) => sum + passengerFare(f, p.dogs || []), 0) + hotels.reduce((sum, x) => sum + x.cents, 0),
  };
}

/** Resolves joining/leaving stops; anything other than end to end is a half journey. */
function resolveJourney(trip, fromStop, toStop) {
  const pts = boardingPoints(trip);
  // Case- and accent-insensitive, so "castellon de la plana" matches "Castellón de la Plana".
  const key = (s) => String(s).trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const names = pts.map(p => key(p.location));
  const from = fromStop ? names.indexOf(key(fromStop)) : 0;
  const to = toStop ? names.indexOf(key(toStop)) : pts.length - 1;
  if (from < 0 || from === pts.length - 1) throw new BookingError(`${fromStop} is not a stop where you can join this trip`);
  if (to < 0) throw new BookingError(`${toStop} is not a stop where you can leave this trip`);
  if (to <= from) throw new BookingError('Please choose a leaving stop after your joining stop');
  return {
    from: pts[from], to: pts[to], a: from, b: to,
    journey: from === 0 && to === pts.length - 1 ? 'full' : 'half',
    segments: to - from, totalSegments: pts.length - 1,
  };
}

// ---------- Validation ----------

function clean(s, max = 200) {
  return String(s ?? '').trim().slice(0, max);
}

function cleanDog(d) {
  if (!d || !clean(d.name, 80)) return null;
  const w = parseFloat(d.weight_kg);
  return {
    name: clean(d.name, 80), species: ['dog', 'cat', 'other'].includes(clean(d.species, 10).toLowerCase()) ? clean(d.species, 10).toLowerCase() : 'dog', breed: clean(d.breed, 80), size: clean(d.size, 10).toLowerCase(),
    weight_kg: Number.isFinite(w) && w > 0 && w < 150 ? Math.round(w * 10) / 10 : null,
    notes: clean(d.notes, 500),
    bay: clean(d.bay, 12),
  };
}

/**
 * Validates and normalises a booking request.
 * input: { customer: {name,email,phone}, payment_mode,
 *          passengers: [{ name, seat, dogs: [{ name, breed, size, weight_kg, notes }] }] }
 * (a single `dog` object per passenger is also accepted)
 */
function validateRequest(trip, input) {
  if (!trip) throw new BookingError('Trip not found', 404);
  if (trip.status !== 'open') throw new BookingError('This trip is not taking bookings');

  const customer = {
    name: clean(input?.customer?.name, 120),
    email: clean(input?.customer?.email, 200).toLowerCase(),
    phone: '',
  };
  const phone = P.normalize(input?.customer?.phone_cc, clean(input?.customer?.phone, 40));
  if (!phone.ok) throw new BookingError(phone.error);
  customer.phone = phone.value;
  if (!customer.name) throw new BookingError('Please give the lead booker\'s name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) throw new BookingError('Please give a valid email address');

  const payment_mode = input?.payment_mode === 'deposit' ? 'deposit' : 'pay_now';
  const route = resolveJourney(trip, input?.from_stop, input?.to_stop);
  if (payment_mode === 'deposit' && !depositAvailable(trip, route.from.location, input?.now)) {
    throw new BookingError(`A deposit isn't available when the journey starts within ${BALANCE_DAYS_BEFORE} days. Please choose to pay the full price now.`);
  }

  const raw = Array.isArray(input?.passengers) ? input.passengers : [];
  const passengers = raw
    .map(p => ({
      name: clean(p?.name, 120),
      seat: clean(p?.seat, 8).toUpperCase(),
      id: p?.id_type || p?.id_number || p?.id_expiry || p?.id_country
        ? { type: p.id_type, number: p.id_number, expiry: p.id_expiry, country: p.id_country } : null,
      dogs: (Array.isArray(p?.dogs) ? p.dogs : p?.dog ? [p.dog] : []).map(cleanDog).filter(Boolean),
    }))
    .filter(p => p.name || p.seat);

  if (passengers.length === 0) throw new BookingError('Please add at least one passenger');
  if (passengers.length > MAX_PASSENGERS) throw new BookingError(`A booking can have at most ${MAX_PASSENGERS} passengers`);

  const seats = new Set(allSeatLabels(trip));
  const seen = new Set();
  const bays = parseKennelLayout(trip.kennel_layout), seenBays = new Set();
  for (const [i, p] of passengers.entries()) {
    if (!p.name) throw new BookingError(`Passenger ${i + 1} needs a name`);
    // Identification (Andrew, 9 Dec 2026): the booking form always sends it; checked whenever given, or when required.
    if (p.id || input?.requireId) {
      const pts = datedPoints(trip);
      const day = (pts.find(x => x.location === route.from.location) || {}).date;
      const arrive = (pts.find(x => x.location === route.to.location) || {}).arriveDate;
      const r = IDS.checkId(p.name, p.id?.type, p.id?.number, p.id?.expiry, p.id?.country, day, legDirection(trip, route.from.location, route.to.location), arrive);
      if (!r.ok) throw new BookingError(r.error);
      p.id = r.value;
    }
    // No seat chosen: one is given at random when the booking is made (Andrew, 10 Dec 2026).
    if (p.seat) {
      if (!seats.has(p.seat)) throw new BookingError(`Seat ${p.seat} does not exist on this coach`);
      if (seen.has(p.seat)) throw new BookingError(`Seat ${p.seat} is chosen twice`);
      seen.add(p.seat);
    }
    if (p.dogs.length > MAX_DOGS_PER_PASSENGER) throw new BookingError(`Each passenger can bring up to ${MAX_DOGS_PER_PASSENGER} pets`);
    for (const d of p.dogs) {
      if (!DOG_SIZES.includes(d.size)) throw new BookingError(`Please choose ${d.name}'s weight: 1–19 kg or 20–50 kg (it sets the price)`);
      if (d.species === 'other' && !d.breed) throw new BookingError(`Please tell us what kind of animal ${d.name} is`);
      if (d.bay) {
        const k = bays.find(x => x.label.toLowerCase() === d.bay.toLowerCase());
        if (!k) throw new BookingError(`${d.bay} does not exist on this coach`);
        if (!bayTiers(d.size).flat().includes(k.size)) throw new BookingError(`${k.label} is too small for ${d.name}. Please choose a ${tierName(bayTiers(d.size)[0])} bay, or choose Random allocation.`);
        if (seenBays.has(k.label)) throw new BookingError(`${k.label} is chosen twice`);
        seenBays.add(k.label);
        d.bay = k.label;
      }
    }
  }
  // Overnight hotels (Andrew, 18 Dec 2026): single and double rooms for the travellers, and a hotel for each night, chosen
  // from public/js/hotels.js. The booking form always asks (requireHotels); checked whenever given.
  const nights = HOTELS.nightsFor(HOTELS.overnights(datedPoints(trip)), route.a, route.b);
  const h = HOTELS.choose(nights, input?.hotels || {}, !!input?.requireHotels, input?.rooms, passengers.length);
  if (!h.ok) throw new BookingError(h.error);
  return { customer, payment_mode, passengers, route, hotels: h.value };
}

/**
 * Gives each pet a bay. Pets with a bay chosen on the bay map get it, if it is still free and of the size
 * the pet would get now (see bayTiers). The rest get their preferred size first, else the next
 * size up. Mutates `taken`.
 */
function allocateKennels(trip, dogs, taken) {
  const kennels = parseKennelLayout(trip.kennel_layout);
  const isFree = (k) => !taken.has(k.label);
  // The bay size the pet can have now: its preferred one, or the next in bayTiers once that is full.
  const fitsNow = (size) => bayTiers(size).find(tier => kennels.some(k => tier.includes(k.size) && isFree(k)));
  const own = (d, k) => bayTiers(d.size)[0].includes(k.size);
  // Chosen bays first, own-size choices before bigger ones, so an upgrade is checked against what is left.
  const chosen = dogs.filter(d => d.bay).map(d => ({ d, k: kennels.find(x => x.label === d.bay) }))
    .sort((a, b) => own(b.d, b.k) - own(a.d, a.k));
  for (const { d, k } of chosen) {
    if (taken.has(k.label)) throw new BookingError(`Sorry, ${k.label} has just been taken. Please choose another bay for ${d.name}, or choose Random allocation.`, 409);
    const fits = fitsNow(d.size);
    if (!fits || !fits.includes(k.size)) throw new BookingError(`${k.label} is kept for ${k.size} pets while ${tierName(fits || [])} bays are free. Please choose a ${tierName(fits || [])} bay for ${d.name}, or choose Random allocation.`);
    taken.add(k.label);
    d.kennel = k;
  }
  // Place 20 to 50 kg pets first so a smaller pet never takes the last large bay a large pet needed.
  const sorted = dogs.filter(d => !d.bay).sort((a, b) => (b.size === 'large') - (a.size === 'large'));
  for (const d of sorted) {
    const k = bayTiers(d.size).map(tier => tier.map(s => kennels.find(x => x.size === s && isFree(x))).find(Boolean)).find(Boolean);
    if (!k) throw new BookingError(`Sorry, there are no pet bays left on this trip that suit ${d.name}.`, 409);
    taken.add(k.label);
    d.kennel = k;
  }
}

// ---------- Commands ----------

function createBooking(db, tripCode, input, now = new Date()) {
  releaseExpiredHolds(db, now);
  const trip = getTripByCode(db, tripCode);
  const req = validateRequest(trip, { ...input, now });
  const { total_cents } = quote(trip, req.passengers, req.route, req.hotels);
  const holdExpires = new Date(now.getTime() + RESERVE_HOLD_HOURS * 3600e3).toISOString();

  return tx(db, () => {
    const taken = takenSeats(db, trip.id);
    const clash = req.passengers.filter(p => taken.has(p.seat)).map(p => p.seat);
    if (clash.length) throw new BookingError(`Sorry, seat ${clash.join(', ')} has just been taken. Please choose another.`, 409);
    // Anyone without a seat gets a random free one.
    const free = allSeatLabels(trip).filter(l => !taken.has(l) && !req.passengers.some(p => p.seat === l));
    for (const p of req.passengers.filter(x => !x.seat)) {
      if (!free.length) throw new BookingError('Sorry, there are no seats left on this coach.', 409);
      p.seat = free.splice(crypto.randomInt(free.length), 1)[0];
    }
    allocateKennels(trip, req.passengers.flatMap(p => p.dogs), takenKennels(db, trip.id));

    let reference;
    do { reference = newReference(); } while (db.prepare('SELECT 1 FROM bookings WHERE reference = ?').get(reference));
    const access_token = crypto.randomBytes(18).toString('base64url');
    const { lastInsertRowid: bookingId } = db.prepare(`INSERT INTO bookings
      (reference, access_token, trip_id, customer_name, customer_email, customer_phone,
       status, payment_mode, journey, from_stop, to_stop, total_cents, created_at, hold_expires_at, deposit_cents, balance_due_at, hotels_json)
      VALUES (?,?,?,?,?,?, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      reference, access_token, trip.id, req.customer.name, req.customer.email, req.customer.phone || null,
      req.payment_mode, req.route.journey, req.route.from.location, req.route.to.location, total_cents, now.toISOString(), holdExpires,
      req.payment_mode === 'deposit' ? depositFor(total_cents) : null,
      req.payment_mode === 'deposit' ? balanceDueDate(trip, req.route.from.location).toISOString() : null,
      req.hotels.length ? JSON.stringify(req.hotels) : null);

    const insP = db.prepare('INSERT INTO booking_passengers (booking_id, trip_id, name, seat_label, id_type, id_number, id_expiry, id_country) VALUES (?,?,?,?,?,?,?,?)');
    const insD = db.prepare(`INSERT INTO booking_dogs (booking_id, trip_id, passenger_id, name, species, breed, size, weight_kg, kennel_label, kennel_size, notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (const p of req.passengers) {
      const { lastInsertRowid: pid } = insP.run(bookingId, trip.id, p.name, p.seat, p.id?.id_type || null, p.id?.id_number || null, p.id?.id_expiry || null, p.id?.id_country || null);
      for (const d of p.dogs) {
        insD.run(bookingId, trip.id, pid, d.name, d.species, d.breed || null, d.size, d.weight_kg, d.kennel.label, d.kennel.size, d.notes || null);
      }
    }
    return getBooking(db, Number(bookingId));
  });
}

/** Full booking with trip, passengers and each passenger's dogs. */
function getBooking(db, id) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  if (!b) return null;
  b.trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(b.trip_id);
  b.passengers = db.prepare('SELECT * FROM booking_passengers WHERE booking_id = ? ORDER BY id').all(id);
  b.dogs = db.prepare('SELECT * FROM booking_dogs WHERE booking_id = ? ORDER BY id').all(id);
  for (const p of b.passengers) p.dogs = b.dogs.filter(d => d.passenger_id === p.id);
  try { b.hotels = JSON.parse(b.hotels_json || '[]'); } catch { b.hotels = []; }
  return b;
}

function getBookingByReference(db, reference) {
  const row = db.prepare('SELECT id FROM bookings WHERE reference = ?').get(clean(reference, 20).toUpperCase());
  return row ? getBooking(db, row.id) : null;
}

/** Customer lookup: reference + email (case-insensitive). */
function findBookingForCustomer(db, reference, email) {
  releaseExpiredHolds(db);
  const b = getBookingByReference(db, reference);
  if (!b) return null;
  return b.customer_email.toLowerCase() === clean(email, 200).toLowerCase() ? b : null;
}

/** Customer access via the secret "manage booking" link. Constant-time compare. */
function findBookingByToken(db, reference, token) {
  releaseExpiredHolds(db);
  const b = getBookingByReference(db, reference);
  if (!b || !token) return null;
  const a = Buffer.from(b.access_token), t = Buffer.from(String(token));
  return a.length === t.length && crypto.timingSafeEqual(a, t) ? b : null;
}

/**
 * Records the next payment. A deposit booking's first payment is the deposit (status
 * deposit_paid, seats kept); the next one, or { full: true }, pays the booking in full.
 */
function markPaid(db, id, paymentRef, now = new Date(), { full = false } = {}) {
  const b = getBooking(db, id);
  if (!b) throw new BookingError('Booking not found', 404);
  if (b.status === 'paid') return b;
  if (b.status === 'cancelled') throw new BookingError('This booking was cancelled, so it cannot be paid. Please book again.', 409);
  if (!full && b.status === 'reserved' && b.payment_mode === 'deposit' && b.deposit_cents) {
    db.prepare(`UPDATE bookings SET status = 'deposit_paid', deposit_paid_at = ?, payment_ref = ?, hold_expires_at = NULL WHERE id = ?`)
      .run(now.toISOString(), paymentRef || null, id);
    return getBooking(db, id);
  }
  db.prepare(`UPDATE bookings SET status = 'paid', paid_at = ?, payment_ref = ?, hold_expires_at = NULL WHERE id = ?`)
    .run(now.toISOString(), paymentRef || null, id);
  return getBooking(db, id);
}

function cancelBooking(db, id, reason, now = new Date()) {
  return tx(db, () => {
    db.prepare(`UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, hold_expires_at = NULL
      WHERE id = ? AND status != 'cancelled'`).run(now.toISOString(), reason || null, id);
    db.prepare('UPDATE booking_passengers SET active = 0 WHERE booking_id = ?').run(id);
    db.prepare('UPDATE booking_dogs SET active = 0 WHERE booking_id = ?').run(id);
    return getBooking(db, id);
  });
}

function checkInPassenger(db, passengerId, now = new Date()) {
  db.prepare('UPDATE booking_passengers SET checked_in_at = COALESCE(checked_in_at, ?) WHERE id = ?')
    .run(now.toISOString(), passengerId);
  return db.prepare('SELECT * FROM booking_passengers WHERE id = ?').get(passengerId);
}

module.exports = {
  BookingError, MAX_PASSENGERS, MAX_DOGS_PER_PASSENGER, RESERVE_HOLD_HOURS, DOG_SIZES, SIZE_LABEL, WEIGHT_CHOICES, isLargePet,
  seatLayout, seatMap, allSeatLabels, parseKennelLayout, validKennelLayout, BAY_ELEVATION, usesElevation, fares, faresForStops, fareBands, legFares, fareSteps, passengerFare, fareLines, bookingFareLines, bandLabel, DEPOSIT_PERCENT, BALANCE_DAYS_BEFORE, DEPOSIT_REFUND_DAYS, legDeparture, balanceDueDate, ukDate, ukTime, depositAvailable, depositFor, amountDue, LARGE_PET_KG, quote, formatMoney, resolveJourney, boardingPoints, CURRENCY,
  getTripByCode, listOpenTrips, createBooking, getBooking, getBookingByReference,
  findBookingForCustomer, findBookingByToken, markPaid, cancelBooking, checkInPassenger,
  releaseExpiredHolds, validateRequest,
};
