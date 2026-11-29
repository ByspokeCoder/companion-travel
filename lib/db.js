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
  code               TEXT NOT NULL UNIQUE,          -- URL-friendly, e.g. LON-EDI-2027-03-14
  title              TEXT NOT NULL,
  origin             TEXT NOT NULL,
  destination        TEXT NOT NULL,
  pickup_point       TEXT,                          -- shown as the "gate" on the boarding pass
  depart_at          TEXT NOT NULL,                 -- ISO 8601, local time of departure
  arrive_at          TEXT,
  international      INTEGER NOT NULL DEFAULT 0,    -- 1 = crosses a border (e.g. Paris): extra documents
  -- Upper deck: owner seats, laid out as rows x letters ('-' marks the aisle)
  seat_rows          INTEGER NOT NULL DEFAULT 8,
  seat_letters       TEXT NOT NULL DEFAULT 'AB-CD',
  -- Lower deck: kennels, e.g. 'S6,M6,L4' = K1-K6 small, K7-K12 medium, K13-K16 large
  kennel_layout      TEXT NOT NULL DEFAULT 'S6,M6,L4',
  price_person_pence INTEGER NOT NULL,              -- owner seat fare
  price_kennel_small_pence  INTEGER NOT NULL,
  price_kennel_medium_pence INTEGER NOT NULL,
  price_kennel_large_pence  INTEGER NOT NULL,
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
  status          TEXT NOT NULL CHECK (status IN ('reserved','paid','cancelled')),
  payment_mode    TEXT NOT NULL CHECK (payment_mode IN ('pay_now','reserve')),
  payment_ref     TEXT,                              -- provider's payment id once paid
  total_pence     INTEGER NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  hold_expires_at TEXT,                              -- unpaid reservations are released after this
  paid_at         TEXT,
  cancelled_at    TEXT,
  cancel_reason   TEXT
);
CREATE INDEX IF NOT EXISTS bookings_trip ON bookings(trip_id);
CREATE INDEX IF NOT EXISTS bookings_email ON bookings(customer_email COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS booking_passengers (
  id            INTEGER PRIMARY KEY,
  booking_id    INTEGER NOT NULL REFERENCES bookings(id),
  trip_id       INTEGER NOT NULL REFERENCES trips(id),
  name          TEXT NOT NULL,
  seat_label    TEXT NOT NULL,                       -- e.g. 3C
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
  passenger_id INTEGER REFERENCES booking_passengers(id),  -- the owner travelling with this dog
  name         TEXT NOT NULL,
  breed        TEXT,
  size         TEXT NOT NULL CHECK (size IN ('small','medium','large')),
  weight_kg    REAL,
  kennel_label TEXT NOT NULL,                     -- e.g. K7
  kennel_size  TEXT NOT NULL,                     -- size of kennel given (may be bigger than the dog's size)
  price_pence  INTEGER NOT NULL,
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
  return db;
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
  // Fares follow public/routes.html ("from" prices); medium and large kennel prices are guesses.
  const insert = db.prepare(`INSERT INTO trips
    (code, title, origin, destination, pickup_point, depart_at, arrive_at, international,
     price_person_pence, price_kennel_small_pence, price_kennel_medium_pence, price_kennel_large_pence, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  insert.run('LON-EDI-2027-03-05', 'London to Edinburgh', 'London', 'Edinburgh', 'Example pick-up point, London',
    '2027-03-05T08:00', '2027-03-05T17:00', 0, 8900, 5900, 6900, 7900,
    'Example trip. About 9 hours with 3 walk stops.');
  insert.run('MAN-WIN-2027-03-13', 'Manchester to the Lake District (Windermere)', 'Manchester', 'Windermere', 'Example pick-up point, Manchester',
    '2027-03-13T09:30', '2027-03-13T12:00', 0, 3500, 2500, 3000, 3500,
    'Example trip. About 2.5 hours with 1 walk stop.');
  insert.run('LON-PAR-2027-04-10', 'London to Paris', 'London', 'Paris', 'Example pick-up point, London',
    '2027-04-10T07:00', '2027-04-10T17:00', 1, 12900, 8900, 9900, 10900,
    'Example trip via the Channel Tunnel. Every dog needs an Animal Health Certificate.');
}

module.exports = { openDb, tx, seedDemoTrips, SCHEMA };
