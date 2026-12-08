'use strict';
const P = require('./phone');
// Customer accounts, sign-in sessions and guest sessions.
//
// - An account is an email + password (scrypt hash). Bookings made while signed in
//   are linked to it (bookings.customer_id).
// - A guest books without an account. Their browser keeps a signed list of the
//   bookings they made or opened (cookie ct_guest), so "My account" still works for
//   them in that browser. The emailed reference + email always works too.
// - A booking is never linked to an account just because the emails match: email
//   addresses are not verified, so linking needs proof (the booking's access token,
//   or its reference + email typed in by a signed-in customer).

const crypto = require('node:crypto');
const { sign, verify } = require('./security');

const SESSION_COOKIE = 'ct_account';
const GUEST_COOKIE = 'ct_guest';
const SESSION_DAYS = 30;
const MAX_GUEST_BOOKINGS = 20;
const MIN_PASSWORD = 8;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS customers (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  phone         TEXT,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS customer_sessions (
  token_hash  TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL
);
`;

class AccountError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function migrate(db) {
  db.exec(SCHEMA);
  const cols = db.prepare(`SELECT name FROM pragma_table_info('bookings')`).all().map(c => c.name);
  if (!cols.includes('customer_id')) db.exec('ALTER TABLE bookings ADD COLUMN customer_id INTEGER REFERENCES customers(id)');
  db.exec('CREATE INDEX IF NOT EXISTS bookings_customer ON bookings(customer_id)');
}

// ---------- Passwords ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function checkPassword(password, stored) {
  const [, salt, hash] = String(stored || '').split('$');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(password), Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, got);
}
// Used so a wrong email takes as long as a wrong password.
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

// ---------- Customers ----------
const cleanEmail = (e) => String(e || '').trim().toLowerCase().slice(0, 200);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

function createCustomer(db, { email, name, phone, phone_cc, password }) {
  email = cleanEmail(email);
  name = String(name || '').trim().slice(0, 120);
  if (!validEmail(email)) throw new AccountError('Please enter a valid email address.');
  if (!name) throw new AccountError('Please enter your name.');
  const tel = P.normalize(phone_cc, String(phone || '').slice(0, 40));
  if (!tel.ok) throw new AccountError(tel.error);
  if (String(password || '').length < MIN_PASSWORD) throw new AccountError(`Please choose a password of at least ${MIN_PASSWORD} characters.`);
  if (db.prepare('SELECT 1 FROM customers WHERE email = ?').get(email)) {
    throw new AccountError('An account already uses this email. Please sign in instead.', 409);
  }
  const r = db.prepare('INSERT INTO customers (email, name, phone, password_hash) VALUES (?,?,?,?)')
    .run(email, name, tel.value || null, hashPassword(password));
  return getCustomer(db, Number(r.lastInsertRowid));
}

function authenticate(db, email, password) {
  const c = db.prepare('SELECT * FROM customers WHERE email = ?').get(cleanEmail(email));
  const ok = checkPassword(password, c ? c.password_hash : DUMMY_HASH);
  if (!c || !ok) return null;
  db.prepare(`UPDATE customers SET last_login_at = datetime('now') WHERE id = ?`).run(c.id);
  return publicCustomer(c);
}

function publicCustomer(c) {
  return c && { id: c.id, email: c.email, name: c.name, phone: c.phone };
}
function getCustomer(db, id) {
  return publicCustomer(db.prepare('SELECT * FROM customers WHERE id = ?').get(id));
}

// ---------- Sessions ----------
const tokenHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function createSession(db, customerId, now = new Date()) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(now.getTime() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO customer_sessions (token_hash, customer_id, expires_at) VALUES (?,?,?)').run(tokenHash(token), customerId, expires);
  return token;
}
function sessionCustomer(db, token, now = new Date()) {
  if (!token) return null;
  const s = db.prepare('SELECT customer_id, expires_at FROM customer_sessions WHERE token_hash = ?').get(tokenHash(token));
  if (!s || s.expires_at < now.toISOString()) return null;
  return getCustomer(db, s.customer_id);
}
function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM customer_sessions WHERE token_hash = ?').run(tokenHash(token));
}

// ---------- Guest booking list (signed cookie) ----------
function encodeGuest(ids) {
  const list = [...new Set(ids.map(Number).filter(n => n > 0))].slice(-MAX_GUEST_BOOKINGS).join('-');
  return `${list}.${sign(`guest:${list}`)}`;
}
function decodeGuest(value) {
  const m = /^([\d-]*)\.([A-Za-z0-9_-]+)$/.exec(String(value || ''));
  if (!m || !verify(`guest:${m[1]}`, m[2])) return [];
  return m[1] ? m[1].split('-').map(Number) : [];
}

// ---------- Linking bookings ----------
function linkBooking(db, bookingId, customerId) {
  db.prepare('UPDATE bookings SET customer_id = ? WHERE id = ? AND customer_id IS NULL').run(customerId, bookingId);
}

/** Bookings for a signed-in customer and/or a guest list, newest first. */
function bookingsFor(db, { customerId = null, guestIds = [] } = {}) {
  const ids = guestIds.filter(Number.isInteger);
  const where = [], args = [];
  if (customerId) { where.push('b.customer_id = ?'); args.push(customerId); }
  // Guest bookings that have since been claimed by an account are not shown to the guest.
  if (ids.length) { where.push(`(b.id IN (${ids.map(() => '?').join(',')}) AND (b.customer_id IS NULL OR b.customer_id = ?))`); args.push(...ids, customerId || -1); }
  if (!where.length) return [];
  return db.prepare(`SELECT b.*, t.code AS trip_code, t.origin, t.destination, t.depart_at
    FROM bookings b JOIN trips t ON t.id = b.trip_id
    WHERE ${where.join(' OR ')} ORDER BY t.depart_at, b.created_at DESC`).all(...args);
}

module.exports = {
  SESSION_COOKIE, GUEST_COOKIE, SESSION_DAYS, MIN_PASSWORD, AccountError,
  migrate, hashPassword, checkPassword, createCustomer, authenticate, getCustomer,
  createSession, sessionCustomer, destroySession, encodeGuest, decodeGuest, linkBooking, bookingsFor,
  cleanEmail,
};
