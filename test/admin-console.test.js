'use strict';
// Admin console: dashboard, booking search, cancel (frees seats and pet bays), refunds.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.PAYMENT_PROVIDER = 'demo';
const { openDb, seedDemoTrips } = require('../lib/db');
const B = require('../lib/booking');
const R = require('../lib/refunds');
const { adminSection } = require('../lib/adminNav');
const { createApp } = require('../server');

const TRIP = 'MAL-MAI-2027-06-01';
const input = (seat = '1A') => ({
  customer: { name: 'Sam Walker', email: 'sam@example.com' }, payment_mode: 'deposit',
  passengers: [{ name: 'Sam Walker', seat, dogs: [{ name: 'Biscuit', size: 'large', weight_kg: 30 }] }],
});
function freshDb() { const db = openDb(':memory:'); seedDemoTrips(db); R.ensureTable(db); return db; }
const at = (iso) => new Date(iso);

test('nav sections', () => {
  assert.equal(adminSection('/admin'), 'dashboard');
  assert.equal(adminSection('/admin/bookings/CT-ABC'), 'bookings');
  assert.equal(adminSection('/admin/trips/X/manifest'), 'schedule');
  assert.equal(adminSection('/admin/schedule'), 'schedule');
  assert.equal(adminSection('/admin/refunds'), 'refunds');
  assert.equal(adminSection('/admin/documents/3'), 'documents');
});

test('refund suggestion follows the 14-day deposit rule', () => {
  const db = freshDb();
  const now = at('2027-01-10T12:00:00Z');
  let b = B.createBooking(db, TRIP, input(), now);
  assert.equal(R.suggest(db, b, now).cents, 0); // nothing paid yet
  b = B.markPaid(db, b.id, 'x', now); // deposit
  assert.equal(b.status, 'deposit_paid');
  let s = R.suggest(db, b, now);
  assert.equal(s.paid, b.deposit_cents);
  assert.equal(s.cents, b.deposit_cents); // months ahead: deposit refundable
  // 10 days before departure (1 June 2027): deposit is kept.
  const late = at('2027-05-22T12:00:00Z');
  s = R.suggest(db, b, late);
  assert.equal(s.inTime, false);
  assert.equal(s.cents, 0);
  b = B.markPaid(db, b.id, 'y', now, { full: true });
  s = R.suggest(db, b, late);
  assert.equal(s.cents, b.total_cents - b.deposit_cents);
  // Can't refund more than was paid, and withdrawn refunds free the amount again.
  const r1 = R.create(db, b, { amountCents: b.total_cents - 100, reason: 'cancelled' }, now);
  assert.throws(() => R.create(db, b, { amountCents: 200 }), /more than is left/);
  R.setStatus(db, r1.id, 'withdrawn');
  assert.equal(R.committedCents(db, b.id), 0);
  R.setStatus(db, r1.id, 'refunded', 'bank transfer');
  assert.equal(R.totals(db).refunded_cents, b.total_cents - 100);
});

test('console pages: dashboard, search, cancel frees seat and bay, refund', async (t) => {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-up-'));
  const db = openDb(':memory:');
  const app = createApp({ db, adminPassword: 'pw', enquiriesDocs: { uploadDir, secret: 's', adminPassword: 'pw' } });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(body) });

  let res = await fetch(`${base}/admin/refunds`, { redirect: 'manual' });
  assert.match(res.headers.get('location') || '', /^\/admin\/login/);
  res = await post('/admin/login', { password: 'pw', next: '/admin' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const get = async (url) => { const r = await fetch(base + url, { headers: { cookie }, redirect: 'manual' }); return { status: r.status, location: r.headers.get('location'), text: await r.text() }; };

  const b = B.markPaid(db, B.createBooking(db, TRIP, input('2A')).id, 'card', new Date(), { full: true });
  const bay = b.dogs[0].kennel_label;

  let p = await get('/admin');
  assert.equal(p.status, 200);
  assert.match(p.text, /Dashboard/);
  assert.match(p.text, /class="adm-nav"/);
  assert.match(p.text, /href="\/admin\/schedule"/);
  assert.match(p.text, new RegExp(b.reference));
  p = await get('/admin?q=Biscuit');
  assert.equal(p.location, '/admin/bookings?q=Biscuit');
  p = await get('/admin/bookings?q=Biscuit');
  assert.match(p.text, new RegExp(b.reference));
  p = await get('/admin/bookings?q=nobody-here');
  assert.match(p.text, /No bookings match/);
  p = await get('/admin/documents');
  assert.match(p.text, /class="adm-nav"/); // documents pages share the console header

  // Cancel: seat and bay go back on sale.
  res = await post(`/admin/bookings/${b.reference}/cancel`, { reason: 'Customer asked' }, cookie);
  assert.equal(res.status, 303);
  const trip = B.getTripByCode(db, TRIP);
  const map = B.seatMap(db, trip);
  assert.ok(map.rows.flatMap(r => r.cells).find(c => c.label === '2A').available);
  assert.ok(map.kennels.find(k => k.label === bay).available);

  p = await get(`/admin/bookings/${b.reference}`);
  assert.match(p.text, /Record refund/);
  assert.match(p.text, /does not send any money/);
  res = await post(`/admin/bookings/${b.reference}/refunds`, { amount: '100.50', reason: 'Booking cancelled' }, cookie);
  assert.equal(res.status, 303);
  res = await post(`/admin/bookings/${b.reference}/refunds`, { amount: '999999' }, cookie);
  assert.equal(res.status, 400);
  p = await get('/admin/refunds?status=to_pay');
  assert.match(p.text, /€100\.50/);
  const id = db.prepare('SELECT id FROM refunds').get().id;
  res = await post(`/admin/refunds/${id}`, { status: 'refunded', note: 'bank transfer', back: '/admin/refunds' }, cookie);
  assert.equal(res.headers.get('location'), '/admin/refunds');
  res = await post(`/admin/refunds/${id}`, { status: 'to_pay', back: 'https://evil.example/' }, cookie);
  assert.equal(res.headers.get('location'), '/admin/refunds');
  assert.equal(db.prepare('SELECT status FROM refunds').get().status, 'to_pay');
});

test('export to Excel, back up and restore', async (t) => {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-up-'));
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-bk-'));
  const db = openDb(':memory:');
  const app = createApp({ db, adminPassword: 'pw', backupDir, enquiriesDocs: { uploadDir, secret: 's', adminPassword: 'pw' } });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let res = await fetch(`${base}/admin/backup`, { redirect: 'manual' });
  assert.match(res.headers.get('location') || '', /^\/admin\/login/); // staff only
  res = await fetch(`${base}/admin/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=pw&next=%2Fadmin' });
  const cookie = res.headers.get('set-cookie').split(';')[0];

  const b = B.createBooking(db, TRIP, input('3A'));
  fs.writeFileSync(path.join(uploadDir, 'doc-1.bin'), 'file body');
  let p = await (await fetch(`${base}/admin/data`, { headers: { cookie } })).text();
  assert.match(p, /Download Excel file/);

  res = await fetch(`${base}/admin/export.xlsx`, { headers: { cookie } });
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  const xl = Buffer.from(await res.arrayBuffer());
  assert.equal(xl.subarray(0, 2).toString(), 'PK');
  assert.ok(xl.includes(b.reference) && xl.includes('Accounts') && xl.includes('Enquiries'));

  const backup = await (await fetch(`${base}/admin/backup`, { headers: { cookie } })).text();
  const data = JSON.parse(backup);
  assert.equal(data.tables.bookings.length, 1);
  assert.equal(data.files['doc-1.bin'], Buffer.from('file body').toString('base64'));

  // Change things, then restore: back to one booking and the file returns.
  B.createBooking(db, TRIP, input('4A'));
  fs.unlinkSync(path.join(uploadDir, 'doc-1.bin'));
  const restore = (file, confirm = 'yes') => {
    const fd = new FormData();
    fd.append('backup', new Blob([file]), 'backup.json');
    if (confirm) fd.append('confirm', confirm);
    return fetch(`${base}/admin/restore`, { method: 'POST', body: fd, headers: { cookie }, redirect: 'manual' });
  };
  assert.equal((await restore(backup, '')).status, 400);
  assert.equal((await restore('{"not":"a backup"}')).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 2);
  res = await restore(backup);
  assert.equal(res.status, 303);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 1);
  assert.equal(db.prepare('SELECT reference FROM bookings').get().reference, b.reference);
  assert.equal(fs.readFileSync(path.join(uploadDir, 'doc-1.bin'), 'utf8'), 'file body');
  assert.equal(fs.readdirSync(backupDir).length, 1); // the data from before the restore was kept
});
