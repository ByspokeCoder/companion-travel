'use strict';
// Admin "Export and backup" (routes/adminConsole.js):
//  - sheets(db): every list staff need, as rows for one Excel workbook
//  - backup(db): the whole database plus uploaded pet documents, as one JSON file
//  - restore(db, data): put a backup back (after saving the current data first)

const fs = require('node:fs');
const path = require('node:path');

const FORMAT = 'companion-travel-backup';
const has = (db, table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
const all = (db, table, sql) => (has(db, table) ? db.prepare(sql).all() : []);
const eur = (cents) => (cents === null || cents === undefined ? null : Math.round(cents) / 100);
const label = (s) => (s ? String(s).replace(/_/g, ' ') : '');

/** Lists for the Excel export: [{ name, rows: [[header...], [values...]] }]. Needs the refunds table (lib/refunds.js). */
function sheets(db) {
  const bookings = all(db, 'bookings', `SELECT b.*, t.code AS trip_code, t.origin, t.destination, t.depart_at,
      (SELECT COUNT(*) FROM booking_passengers p WHERE p.booking_id = b.id) AS pax,
      (SELECT group_concat(seat_label, ' ') FROM booking_passengers p WHERE p.booking_id = b.id) AS seats,
      (SELECT COUNT(*) FROM booking_dogs d WHERE d.booking_id = b.id) AS pets,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM refunds r WHERE r.booking_id = b.id AND r.status = 'refunded') AS refunded
    FROM bookings b LEFT JOIN trips t ON t.id = b.trip_id ORDER BY b.created_at DESC, b.id DESC`);
  const paid = (b) => (b.paid_at ? b.total_cents : b.deposit_paid_at ? b.deposit_cents : 0);
  const out = [];
  out.push({ name: 'Bookings', rows: [['Reference', 'Status', 'Booked', 'Departure', 'Coach', 'From', 'To', 'Lead booker', 'Email', 'Phone', 'People', 'Seats', 'Pets',
    'Total (EUR)', 'Payment', 'Deposit (EUR)', 'Deposit paid', 'Balance due', 'Paid in full', 'Paid so far (EUR)', 'Refunded (EUR)', 'Cancelled', 'Cancel reason']]
    .concat(bookings.map((b) => [b.reference, label(b.status), b.created_at, b.depart_at, b.trip_code, b.from_stop || b.origin, b.to_stop || b.destination,
      b.customer_name, b.customer_email, b.customer_phone, b.pax, b.seats, b.pets, eur(b.total_cents), label(b.payment_mode), eur(b.deposit_cents),
      b.deposit_paid_at, b.balance_due_at, b.paid_at, eur(paid(b)), eur(b.refunded), b.cancelled_at, b.cancel_reason])) });
  out.push({ name: 'Passengers', rows: [['Booking', 'Departure', 'Name', 'Seat', 'ID type', 'ID number', 'ID country', 'ID expiry', 'Active', 'Checked in']]
    .concat(all(db, 'booking_passengers', `SELECT p.*, b.reference, t.depart_at FROM booking_passengers p JOIN bookings b ON b.id = p.booking_id
      LEFT JOIN trips t ON t.id = p.trip_id ORDER BY t.depart_at, b.reference, p.id`).map((p) => [p.reference, p.depart_at, p.name, p.seat_label,
      label(p.id_type), p.id_number, p.id_country, p.id_expiry, p.active ? 'yes' : 'no', p.checked_in_at])) });
  out.push({ name: 'Pets', rows: [['Booking', 'Departure', 'Pet', 'Species', 'Breed', 'Size', 'Weight (kg)', 'Pet bay', 'Bay size', 'Owner', 'Active', 'Notes']]
    .concat(all(db, 'booking_dogs', `SELECT d.*, b.reference, t.depart_at, p.name AS owner FROM booking_dogs d JOIN bookings b ON b.id = d.booking_id
      LEFT JOIN trips t ON t.id = d.trip_id LEFT JOIN booking_passengers p ON p.id = d.passenger_id ORDER BY t.depart_at, b.reference, d.id`).map((d) => [d.reference,
      d.depart_at, d.name, d.species, d.breed, d.size, d.weight_kg, d.kennel_label, d.kennel_size, d.owner, d.active ? 'yes' : 'no', d.notes])) });
  out.push({ name: 'Accounts', rows: [['Name', 'Email', 'Phone', 'Created', 'Last sign-in', 'Bookings']]
    .concat(all(db, 'customers', `SELECT c.id, c.name, c.email, c.phone, c.created_at, c.last_login_at,
      (SELECT COUNT(*) FROM bookings b WHERE b.customer_email = c.email COLLATE NOCASE) AS n FROM customers c ORDER BY c.created_at DESC`)
      .map((c) => [c.name, c.email, c.phone, c.created_at, c.last_login_at, c.n])) });
  out.push({ name: 'Enquiries', rows: [['Reference', 'Received', 'Status', 'Name', 'Email', 'Phone', 'Topic', 'Message', 'Pet', 'Species', 'Breed', 'Weight (kg)', 'From', 'To', 'Travel date', 'Staff note']]
    .concat(all(db, 'enquiries', 'SELECT * FROM enquiries ORDER BY created_at DESC').map((e) => [e.reference, e.created_at, ({ new: 'Needs a reply', in_progress: 'Replied', closed: 'Closed' })[e.status] || label(e.status), e.name, e.email, e.phone,
      label(e.topic), e.message, e.pet_name, e.pet_species, e.pet_breed, e.pet_weight_kg, e.origin, e.destination, e.travel_date, e.admin_note])) });
  out.push({ name: 'Emails', rows: [['Reference', 'Date', 'Direction', 'From', 'To', 'Subject', 'Message']]
    .concat(all(db, 'email_messages', 'SELECT * FROM email_messages WHERE internal = 0 AND dismissed = 0 ORDER BY sent_at DESC').map((m) => [m.reference || '(not filed)', m.sent_at,
      m.direction === 'in' ? 'From customer' : 'From us', m.from_addr, m.to_addr, m.subject, String(m.body || '').slice(0, 32000)])) });
  out.push({ name: 'Documents', rows: [['Booking', 'Pet', 'Document', 'File', 'Uploaded', 'Status', 'Reviewed', 'Review note', 'Expires']]
    .concat(all(db, 'pet_documents', `SELECT d.*, b.reference, g.name AS pet FROM pet_documents d LEFT JOIN bookings b ON b.id = d.booking_id
      LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id ORDER BY d.uploaded_at DESC`).map((d) => [d.reference, d.pet || 'all pets', label(d.doc_type),
      d.original_name, d.uploaded_at, d.superseded_by ? 'replaced' : d.status, d.reviewed_at, d.review_note, d.expires_on])) });
  out.push({ name: 'Refunds', rows: [['Booking', 'Customer', 'Amount (EUR)', 'Reason', 'Status', 'Recorded', 'Paid back', 'How paid']]
    .concat(all(db, 'refunds', `SELECT r.*, b.reference, b.customer_name FROM refunds r LEFT JOIN bookings b ON b.id = r.booking_id ORDER BY r.created_at DESC`)
      .map((r) => [r.reference, r.customer_name, eur(r.amount_cents), r.reason, label(r.status), r.created_at, r.processed_at, r.payment_note])) });
  out.push({ name: 'Departures', rows: [['Code', 'Departs', 'From', 'To', 'Status', 'Seats sold', 'Pet bays sold', 'Notes']]
    .concat(all(db, 'trips', `SELECT t.*, (SELECT COUNT(*) FROM booking_passengers p WHERE p.trip_id = t.id AND p.active = 1) AS seats,
      (SELECT COUNT(*) FROM booking_dogs d WHERE d.trip_id = t.id AND d.active = 1) AS bays FROM trips t ORDER BY t.depart_at`)
      .map((t) => [t.code, t.depart_at, t.origin, t.destination, t.status, t.seats, t.bays, t.notes])) });
  return out;
}

// ---------- Backup and restore ----------
const tables = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((t) => t.name);
const columns = (db, t) => db.prepare(`SELECT name FROM pragma_table_info(?)`).all(t).map((c) => c.name);
const q = (name) => `"${String(name).replace(/"/g, '""')}"`;
// BLOBs travel as { $b64: '...' } so the backup stays plain JSON.
const toJson = (v) => (v instanceof Uint8Array ? { $b64: Buffer.from(v).toString('base64') } : v);
const fromJson = (v) => (v && typeof v === 'object' && typeof v.$b64 === 'string' ? Buffer.from(v.$b64, 'base64') : v);

/** Everything: every table's rows and every uploaded document file. */
function backup(db, { uploadDir } = {}) {
  const data = { format: FORMAT, version: 1, created_at: new Date().toISOString(), tables: {}, files: {} };
  for (const t of tables(db)) data.tables[t] = db.prepare(`SELECT * FROM ${q(t)}`).all().map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, toJson(v)])));
  // Every file under the upload folder, by its path relative to it (e.g. bookings/CT-ABC123/Bramble/x.enc).
  // Encrypted documents stay encrypted: restoring them needs the same DOCUMENT_KEY.
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) data.files[r] = fs.readFileSync(path.join(dir, e.name)).toString('base64');
    }
  };
  if (uploadDir && fs.existsSync(uploadDir)) walk(uploadDir, '');
  return data;
}

/** Checks a backup before anything is changed. Returns a short summary or throws. */
function check(data) {
  if (!data || data.format !== FORMAT || typeof data.tables !== 'object' || !data.tables) throw new Error('This is not a Companion Travel backup file.');
  for (const [t, rows] of Object.entries(data.tables)) if (!Array.isArray(rows)) throw new Error(`The backup is damaged (table ${t}).`);
  const n = (t) => (data.tables[t] || []).length;
  return { created_at: data.created_at, bookings: n('bookings'), customers: n('customers'), enquiries: n('enquiries'), documents: n('pet_documents'), files: Object.keys(data.files || {}).length };
}

/**
 * Replaces the data in every table the backup holds with the backup's rows,
 * all in one transaction (nothing changes if any row fails). Tables the backup
 * does not know are left alone. Then writes the uploaded document files back.
 */
function restore(db, data, { uploadDir } = {}) {
  const summary = check(data);
  const present = new Set(tables(db));
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    for (const [t, rows] of Object.entries(data.tables)) {
      if (!present.has(t)) continue;
      const cols = new Set(columns(db, t));
      db.exec(`DELETE FROM ${q(t)}`);
      for (const row of rows) {
        const keys = Object.keys(row).filter((k) => cols.has(k));
        if (!keys.length) continue;
        db.prepare(`INSERT INTO ${q(t)} (${keys.map(q).join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => fromJson(row[k])));
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw new Error(`Restore failed, nothing was changed: ${err.message}`);
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  if (uploadDir && data.files) {
    fs.mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
    const root = path.resolve(uploadDir);
    for (const [name, b64] of Object.entries(data.files)) {
      // Relative paths inside the upload folder only: no "..", no absolute paths, no hidden files.
      const parts = String(name).split('/');
      if (parts.some((p) => !p || p.startsWith('.') || p.includes('\\'))) continue;
      const dest = path.resolve(root, ...parts);
      if (!dest.startsWith(root + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      fs.writeFileSync(dest, Buffer.from(String(b64), 'base64'), { mode: 0o600 });
    }
  }
  return summary;
}

/** Saves a backup file in backupDir (kept before every restore), keeping the newest `keep`. */
function saveBackup(db, { uploadDir, backupDir, keep = 20 } = {}) {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const file = path.join(backupDir, `companion-travel-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(backup(db, { uploadDir })), { mode: 0o600 });
  const old = fs.readdirSync(backupDir).filter((f) => f.startsWith('companion-travel-backup-')).sort().reverse().slice(keep);
  old.forEach((f) => fs.unlinkSync(path.join(backupDir, f)));
  return file;
}

module.exports = { FORMAT, sheets, backup, check, restore, saveBackup };
