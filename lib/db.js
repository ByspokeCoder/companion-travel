'use strict';
// Shared SQLite database (node:sqlite, built into Node 22.5+).
// This file owns the trips and bookings tables. Other modules (enquiries,
// documents) receive the same db handle and create only their own tables.

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS trips (
  id                 INTEGER PRIMARY KEY,
  code               TEXT NOT NULL UNIQUE,          -- URL-friendly, e.g. MAL-MAI-2027-06-01
  title              TEXT NOT NULL,
  origin             TEXT NOT NULL,
  destination        TEXT NOT NULL,
  pickup_point       TEXT,                          -- shown as the "gate" on the boarding pass
  depart_at          TEXT NOT NULL,                 -- ISO 8601, local time of departure
  arrive_at          TEXT,
  international      INTEGER NOT NULL DEFAULT 0,    -- 1 = crosses a border: extra documents
  travel_direction   TEXT CHECK (travel_direction IN ('to_gb','to_eu')), -- which border rules apply
  -- Upper deck: owner seats, laid out as rows x letters ('-' marks the aisle)
  seat_rows          INTEGER NOT NULL DEFAULT 8,
  seat_letters       TEXT NOT NULL DEFAULT 'AB-C/6B,6C*', -- 2+1, no seats at 6B and 6C (stairs)
  -- Lower deck pet bays (coach plan): Bay 1-9 large, Bay 10-15 small (cat bays), Bay 16-24 medium
  kennel_layout      TEXT NOT NULL DEFAULT 'L1-9,S10-15,M16-24',
  -- Fares in cents (EUR): single = each person, pet_large = each pet 20 to 50 kg,
  -- pet_small = each pet 1 to 19 kg. extra_pet is no longer used (left at 0).
  -- A half journey is any booking that joins or leaves at a midway stop.
  fare_full_single_cents     INTEGER NOT NULL,
  fare_full_pet_large_cents  INTEGER NOT NULL,
  fare_full_pet_small_cents  INTEGER NOT NULL,
  fare_full_extra_pet_cents  INTEGER NOT NULL,
  fare_half_single_cents     INTEGER NOT NULL,
  fare_half_pet_large_cents  INTEGER NOT NULL,
  fare_half_pet_small_cents  INTEGER NOT NULL,
  fare_half_extra_pet_cents  INTEGER NOT NULL,
  itinerary          TEXT,                          -- JSON day-by-day stops, see lib/itinerary.js
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
  notes              TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bookings (
  id              INTEGER PRIMARY KEY,
  reference       TEXT NOT NULL UNIQUE,              -- customer-facing, CT-XXXXXX
  access_token    TEXT NOT NULL,                     -- secret in the "manage booking" link
  trip_id         INTEGER NOT NULL REFERENCES trips(id),
  customer_name   TEXT NOT NULL,
  customer_email  TEXT NOT NULL,
  customer_phone  TEXT,
  status          TEXT NOT NULL CHECK (status IN ('reserved','deposit_paid','paid','cancelled')),
  payment_mode    TEXT NOT NULL CHECK (payment_mode IN ('pay_now','deposit','reserve')), -- reserve: older bookings only
  payment_ref     TEXT,                              -- provider's payment id once paid
  journey         TEXT NOT NULL DEFAULT 'full' CHECK (journey IN ('full','half')),
  from_stop       TEXT,                              -- where the party joins, e.g. Malaga
  to_stop         TEXT,                              -- where they leave, e.g. Maidstone
  total_cents     INTEGER NOT NULL,                  -- in EUR cents
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  hold_expires_at TEXT,                              -- unpaid reservations are released after this
  paid_at         TEXT,
  cancelled_at    TEXT,
  cancel_reason   TEXT,
  deposit_cents   INTEGER,                           -- deposit bookings: paid first, the rest by balance_due_at
  deposit_paid_at TEXT,
  balance_due_at  TEXT,                              -- 5 days before the customer's journey starts
  hotels_json     TEXT                               -- overnight hotel rooms chosen: [{ i, stop, date, hotel_id, hotel_name, cents }]
);
CREATE INDEX IF NOT EXISTS bookings_trip ON bookings(trip_id);
CREATE INDEX IF NOT EXISTS bookings_email ON bookings(customer_email COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS booking_passengers (
  id            INTEGER PRIMARY KEY,
  booking_id    INTEGER NOT NULL REFERENCES bookings(id),
  trip_id       INTEGER NOT NULL REFERENCES trips(id),
  name          TEXT NOT NULL,
  seat_label    TEXT NOT NULL,                       -- e.g. 3C
  id_type       TEXT,                                -- passport | national_id (Andrew, 9 Dec 2026)
  id_number     TEXT,
  id_expiry     TEXT,                                -- YYYY-MM-DD
  id_country    TEXT,                                -- issuing country
  active        INTEGER NOT NULL DEFAULT 1,          -- 0 once the booking is cancelled/expired
  checked_in_at TEXT
);
-- One active passenger per seat per trip: this is what stops double booking.
CREATE UNIQUE INDEX IF NOT EXISTS seat_taken
  ON booking_passengers(trip_id, seat_label) WHERE active = 1;

CREATE TABLE IF NOT EXISTS booking_dogs (
  id           INTEGER PRIMARY KEY,
  booking_id   INTEGER NOT NULL REFERENCES bookings(id),
  trip_id      INTEGER NOT NULL REFERENCES trips(id),
  passenger_id INTEGER REFERENCES booking_passengers(id),  -- the owner travelling with this pet
  name         TEXT NOT NULL,
  species      TEXT NOT NULL DEFAULT 'dog' CHECK (species IN ('dog','cat','other')), -- table is named for dogs, but any pet
  breed        TEXT,
  size         TEXT NOT NULL CHECK (size IN ('small','medium','large')),
  weight_kg    REAL,
  kennel_label TEXT NOT NULL,                     -- e.g. K7
  kennel_size  TEXT NOT NULL,                     -- size of kennel given (may be bigger than the pet's size)
  active       INTEGER NOT NULL DEFAULT 1,
  notes        TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS kennel_taken
  ON booking_dogs(trip_id, kennel_label) WHERE active = 1;
`;

function openDb(file = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'companion.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') {
    try { db.exec('PRAGMA journal_mode = WAL;'); } catch { /* some filesystems refuse WAL */ }
  }
  db.exec(SCHEMA);
  migrateDeposits(db);
  migrateFlatFares(db);
  // Requirements checklist per booking (Andrew, 21 Dec 2026): staff ticks and boarding pass issue date.
  require('./requirements').ensureTables(db);
  // Overnight hotels (Andrew, 18 Dec 2026): older databases lack this column.
  if (!db.prepare('PRAGMA table_info(bookings)').all().some(c => c.name === 'hotels_json')) db.exec('ALTER TABLE bookings ADD COLUMN hotels_json TEXT');
  // Traveller ID (Andrew, 9 Dec 2026): older databases lack these columns.
  const pcols = db.prepare('PRAGMA table_info(booking_passengers)').all().map(c => c.name);
  for (const c of ['id_type', 'id_number', 'id_expiry', 'id_country']) {
    if (!pcols.includes(c)) db.exec(`ALTER TABLE booking_passengers ADD COLUMN ${c} TEXT`);
  }
  // Coach plan update (29 Nov 2026): upper deck is 2+1, 22 seats. Move trips still on the
  // old 4-across default, as long as nobody holds a seat on them yet.
  // 6B removed too (Andrew, 29 Nov 2026): not enough space beside the stairs. 22 seats.
  db.exec(`UPDATE trips SET seat_rows = 8, seat_letters = 'AB-C/6B,6C*'
    WHERE seat_letters IN ('AB-CD', 'AB-C/6C') AND seat_rows = 8
      AND id NOT IN (SELECT trip_id FROM booking_passengers WHERE active = 1)`);
  // Lower deck: 24 numbered pet bays from the coach plan instead of 16 kennels (Andrew, 29 Nov 2026).
  db.exec(`UPDATE trips SET kennel_layout = 'L1-9,S10-15,M16-24'
    WHERE kennel_layout = 'S6,M6,L4' AND id NOT IN (SELECT trip_id FROM booking_dogs WHERE active = 1)`);
  return db;
}

/**
 * Deposit option (Andrew, 8 Dec 2026): older databases have a bookings table whose CHECKs
 * don't allow 'deposit' / 'deposit_paid' and lack the deposit columns. SQLite can't alter a
 * CHECK, so rebuild the table with the current definition and copy the rows across.
 */
function migrateDeposits(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bookings'").get();
  if (!row || row.sql.includes('deposit_paid')) return;
  const create = SCHEMA.match(/CREATE TABLE IF NOT EXISTS bookings \([\s\S]*?\n\);/)[0]
    .replace('CREATE TABLE IF NOT EXISTS bookings', 'CREATE TABLE bookings_new');
  const cols = db.prepare('PRAGMA table_info(bookings)').all().map(c => c.name).join(', ');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    tx(db, () => {
      db.exec(create);
      db.exec(`INSERT INTO bookings_new (${cols}) SELECT ${cols} FROM bookings`);
      db.exec('DROP TABLE bookings');
      db.exec('ALTER TABLE bookings_new RENAME TO bookings');
      db.exec('CREATE INDEX IF NOT EXISTS bookings_trip ON bookings(trip_id)');
      db.exec('CREATE INDEX IF NOT EXISTS bookings_email ON bookings(customer_email COLLATE NOCASE)');
    });
  } finally { db.exec('PRAGMA foreign_keys = ON'); }
}

/**
 * Flat fares (Andrew, 9 Dec 2026): a fare per person and a fare per pet replace the old combined
 * tickets. Trips still on the old default prices (500 / 1,500 / 1,300 / 600 full, half that for
 * 1 to 6 stops) move to the new ones. Bookings already made keep the total they were sold at.
 */
function migrateFlatFares(db) {
  const { DEFAULT_FARES: F } = require('./weekly');
  db.prepare(`UPDATE trips SET
      fare_full_single_cents = ?, fare_full_pet_large_cents = ?, fare_full_pet_small_cents = ?, fare_full_extra_pet_cents = 0,
      fare_half_single_cents = ?, fare_half_pet_large_cents = ?, fare_half_pet_small_cents = ?, fare_half_extra_pet_cents = 0
    WHERE fare_full_single_cents = 50000 AND fare_full_pet_large_cents = 150000 AND fare_full_pet_small_cents = 130000
      AND fare_full_extra_pet_cents = 60000 AND fare_half_single_cents = 25000`)
    .run(F.full_single, F.full_pet_large, F.full_pet_small, F.half_single, F.half_pet_large, F.half_pet_small);
}

/** Run fn inside a transaction; rolls back if it throws. */
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Adds a couple of example trips so a fresh install has something to show. */
function seedDemoTrips(db) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM trips').get();
  if (n > 0) return;
  // The real route (Malaga to Maidstone over 3 days, and the same route back).
  // PLACEHOLDERS to confirm: departure dates and pick-up points.
  const { MALAGA_TO_MAIDSTONE, MAIDSTONE_TO_MALAGA } = require('./itinerary');
  const insert = db.prepare(`INSERT INTO trips
    (code, title, origin, destination, pickup_point, depart_at, arrive_at, international, travel_direction,
     fare_full_single_cents, fare_full_pet_large_cents, fare_full_pet_small_cents, fare_full_extra_pet_cents,
     fare_half_single_cents, fare_half_pet_large_cents, fare_half_pet_small_cents, fare_half_extra_pet_cents, itinerary, notes)
    VALUES (?,?,?,?,?,?,?,1,?, ?,?,?,?,?,?,?,?, ?,?)`);
  // Andrew's flat fares (9 Dec 2026), in euro cents, per person and per pet, by stops travelled.
  const FARES = require('./weekly').DEFAULT_FARE_LIST;
  insert.run('MAL-MAI-2027-06-01', 'Malaga to Maidstone', 'Malaga', 'Maidstone', 'Malaga (pick-up point to confirm)',
    '2027-06-01T08:00', '2027-06-03T18:00', 'to_gb', ...FARES, JSON.stringify(MALAGA_TO_MAIDSTONE),
    'Three days through Spain and France with overnight stays in Castellón de la Plana and Clermont-Ferrand. Dates are placeholders.');
  // Both directions every week (Andrew, 9 Dec 2026): out Tuesday to Thursday, back Saturday to Monday.
  insert.run('MAI-MAL-2027-06-05', 'Maidstone to Malaga', 'Maidstone', 'Malaga', 'Maidstone (pick-up point to confirm)',
    '2027-06-05T08:00', '2027-06-07T18:00', 'to_eu', ...FARES, JSON.stringify(MAIDSTONE_TO_MALAGA),
    'Three days through France and Spain with overnight stays in Clermont-Ferrand and Castellón de la Plana. Dates are placeholders.');
}

module.exports = { openDb, tx, seedDemoTrips, SCHEMA };
