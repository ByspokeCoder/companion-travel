'use strict';
// Requirements checklist per booking (Andrew, 21 Dec 2026): what each booking needs, staff ticks,
// automatic boarding pass issue, reminder emails and the admin Outstanding list.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.PAYMENT_PROVIDER = 'demo';
const { openDb, seedDemoTrips } = require('../lib/db');
const B = require('../lib/booking');
const REQ = require('../lib/requirements');
const { migrate: docsTables } = require('../enquiries-docs/db');

const TRIP = 'MAL-MAI-2027-06-01';
const PASSPORT = (n) => ({ id_type: 'passport', id_number: `12345678${n}`, id_expiry: '2031-01-01', id_country: 'United Kingdom' });
const input = (over = {}) => ({
  customer: { name: 'Sam Walker', email: 'sam@example.com', phone: '07700 900000' },
  payment_mode: 'pay_now',
  passengers: [
    { name: 'Sam Walker', seat: '1A', ...PASSPORT(1), dogs: [{ name: 'Biscuit', breed: 'Labrador', size: 'large', weight_kg: '32' }] },
    { name: 'Alex Walker', seat: '1B', ...PASSPORT(2) },
  ],
  hotels: { 4: 'nh-mindoro', 8: 'kyriad-eco-estaing' },
  ...over,
});
function setup() {
  const db = openDb(':memory:'); seedDemoTrips(db); docsTables(db);
  const b = B.createBooking(db, TRIP, input());
  return { db, id: b.id, get: () => B.getBooking(db, b.id) };
}
const approveDocs = (db, id) => {
  const ins = db.prepare(`INSERT INTO pet_documents (booking_id, doc_type, original_name, stored_name, mime_type, size_bytes, sha256, status)
    VALUES (?, ?, 'x.pdf', ?, 'application/pdf', 1, 'x', 'approved')`);
  for (const t of ['pet_passport', 'rabies_vaccination', 'microchip_record', 'health_certificate', 'declaration', 'tapeworm_treatment']) ins.run(id, t, `${id}-${t}`);
};
// Passport photos (Andrew, 21 Dec 2026): uploaded with the documents and approved in Admin > Documents.
const approveIds = (db, id, status = 'approved') => {
  for (const p of db.prepare('SELECT id FROM booking_passengers WHERE booking_id = ?').all(id)) {
    db.prepare(`INSERT INTO pet_documents (booking_id, passenger_id, requirement_key, doc_type, original_name, stored_name, mime_type, size_bytes, sha256, status)
      VALUES (?, ?, 'passenger_id', 'passenger_id', 'p.jpg', ?, 'image/jpeg', 1, 'x', ?)`).run(id, p.id, `${id}-pax-${p.id}-${Math.random()}`, status);
  }
};
const fakeEmails = () => { const sent = []; return { sent, send: async (m) => { sent.push(m); return { id: sent.length }; } }; };

test('checklist: 2 people and a pet over 20 kg on the full journey', () => {
  const { db, get } = setup();
  const c = REQ.bookingChecklist(db, get());
  assert.deepEqual(c.groups.map(g => g.title), ['Payment', 'Sam Walker', 'Alex Walker', 'Biscuit (dog, 32 kg)', 'Hotels']);
  const keys = c.items.map(i => i.key);
  assert.ok(keys.includes('payment'));
  assert.equal(keys.filter(k => k.startsWith('id_check:')).length, 2, 'passport checked for each person');
  assert.equal(keys.filter(k => k.startsWith('id_details:')).length, 2);
  assert.equal(keys.filter(k => k.startsWith('hotel:')).length, 2, 'one per overnight hotel night');
  const pet = c.groups[3].items.map(i => i.label);
  assert.ok(pet.includes('Rabies vaccination') && pet.includes('Tapeworm treatment') && pet.includes('Signed declaration'));
  assert.equal(c.ready, false);
  assert.ok(c.customerTodo.some(i => i.key === 'payment'));
  assert.ok(c.items.filter(i => i.key.startsWith('id_details:')).every(i => i.done), 'valid passports given');
});

test('checklist: an ID expiring too soon is flagged for the customer', () => {
  const db = openDb(':memory:'); seedDemoTrips(db);
  const b = B.createBooking(db, TRIP, input({ passengers: [{ name: 'Jo', seat: '2A' }] }));
  db.prepare("UPDATE booking_passengers SET id_type = 'passport', id_number = 'X1', id_country = 'United Kingdom', id_expiry = '2027-07-01' WHERE booking_id = ?").run(b.id);
  const item = REQ.bookingChecklist(db, B.getBooking(db, b.id)).items.find(i => i.key.startsWith('id_details:'));
  assert.equal(item.done, false);
  assert.match(item.detail, /must be valid until at least/);
});

test('boarding passes are issued automatically once everything is done, and withdrawn if undone', async () => {
  const { db, id, get } = setup();
  const emails = fakeEmails();
  const opts = { getBooking: B.getBooking, emails, baseUrl: 'https://example.test', now: new Date('2027-05-20T10:00:00Z') };
  B.markPaid(db, id, 'test', new Date());
  approveDocs(db, id);
  approveIds(db, id, 'pending');
  let c = REQ.bookingChecklist(db, get());
  assert.equal(c.items.filter(i => i.key.startsWith('id_check:') && i.who === 'staff' && i.status === 'pending').length, 2, 'uploaded passports wait for review');
  db.prepare("UPDATE pet_documents SET status = 'approved' WHERE requirement_key = 'passenger_id'").run();
  assert.deepEqual(await REQ.issueReady(db, opts), []);
  assert.equal(get().passes_issued_at, null);
  const staff = REQ.bookingChecklist(db, get()).staffTodo;
  assert.equal(staff.length, 2); // 2 hotel nights
  for (const i of staff) REQ.setCheck(db, get(), i.key, true, i.key.startsWith('hotel') ? 'CONF123' : '');
  assert.equal(REQ.bookingChecklist(db, get()).items.find(i => i.key.startsWith('hotel')).note, 'CONF123');
  const ref = get().reference;
  assert.deepEqual(await REQ.issueReady(db, opts), [ref]);
  assert.ok(get().passes_issued_at);
  assert.equal(emails.sent.length, 1);
  assert.match(emails.sent[0].subject, /boarding passes are ready/);
  assert.equal(emails.sent[0].ref, ref);
  assert.deepEqual(await REQ.issueReady(db, opts), [], 'only emailed once');
  REQ.setCheck(db, get(), staff[0].key, false);
  await REQ.issueReady(db, opts);
  assert.equal(get().passes_issued_at, null);
  const log = require('../lib/activity').activityFor(db, get()).map(r => r.text).join('\n');
  assert.match(log, /Booking received/);
  assert.match(log, /Full payment received/);
  assert.match(log, /Ticked: Hotels: .* booked \(CONF123\)/);
  assert.match(log, /boarding passes issued/);
  assert.match(log, /Unticked/);
  assert.match(log, /Boarding passes withdrawn/);
});

test('reminder emails: from 30 days before travel, weekly, then every 2 days', async () => {
  const { db, get } = setup();
  const emails = fakeEmails();
  const at = (d) => ({ getBooking: B.getBooking, emails, now: new Date(d) });
  assert.deepEqual(await REQ.sendReminders(db, at('2027-04-01T09:00:00Z')), [], 'too early');
  const ref = get().reference;
  assert.deepEqual(await REQ.sendReminders(db, at('2027-05-05T09:00:00Z')), [ref]);
  assert.match(emails.sent[0].text, /Paid in full/);
  assert.match(emails.sent[0].text, /Biscuit/);
  assert.doesNotMatch(emails.sent[0].text, /checked by us/, 'staff items are not the customer\'s to do');
  assert.deepEqual(await REQ.sendReminders(db, at('2027-05-08T09:00:00Z')), [], 'not again within a week');
  assert.deepEqual(await REQ.sendReminders(db, at('2027-05-12T09:00:00Z')), [ref]);
  assert.deepEqual(await REQ.sendReminders(db, at('2027-05-27T09:00:00Z')), [ref]);
  assert.deepEqual(await REQ.sendReminders(db, at('2027-05-28T09:00:00Z')), []);
  assert.deepEqual(await REQ.sendReminders(db, at('2027-05-29T09:00:00Z')), [ref], 'every 2 days in the last week');
  assert.deepEqual(await REQ.sendReminders(db, { getBooking: B.getBooking, emails: null, now: new Date('2027-05-31T09:00:00Z') }), [], 'no mailbox, no reminders');
});

test('admin: checklist on the booking page, ticks and the Outstanding list', async (t) => {
  const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
  const { createApp } = require('../server');
  const db = openDb(':memory:'); seedDemoTrips(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-req-'));
  const app = createApp({ db, weekly: false, reminders: false, adminPassword: 'pw',
    enquiriesDocs: { adminPassword: 'pw', sessionSecret: 'x'.repeat(32), uploadDir: dir, documentKey: 'k'.repeat(64) } });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const b = B.createBooking(db, TRIP, input());
  const post = (url, body, cookie) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie || '', origin: base }, body: new URLSearchParams(body) });
  let res = await post(`${base}/admin/login`, { password: 'pw', next: '/admin' });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  const get = (u) => fetch(`${base}${u}`, { headers: { cookie } });
  res = await get(`/admin/bookings/${b.reference}`);
  let text = await res.text();
  assert.match(text, /Requirements checklist/);
  assert.match(text, /Passport photo checked/);
  res = await get('/admin/outstanding');
  text = await res.text();
  assert.match(text, new RegExp(b.reference));
  assert.match(text, /Waiting on the customer/);
  const key = REQ.bookingChecklist(db, B.getBooking(db, b.id)).staffTodo.find(i => i.key.startsWith('hotel:')).key;
  res = await post(`${base}/admin/bookings/${b.reference}/checks`, { key, done: '1', note: 'seen' }, cookie);
  assert.equal(res.status, 303);
  assert.ok(REQ.bookingChecklist(db, B.getBooking(db, b.id)).items.find(i => i.key === key).done);
  res = await post(`${base}/admin/bookings/${b.reference}/notes`, { key: 'payment', note: 'Paying by bank transfer on Friday' }, cookie);
  assert.equal(res.status, 303);
  await post(`${base}/admin/bookings/${b.reference}/notes`, { key: 'payment', note: 'Paid by transfer, waiting to clear' }, cookie);
  assert.deepEqual(REQ.bookingChecklist(db, B.getBooking(db, b.id)).items.find(i => i.key === 'payment').notes.map(n => n.note),
    ['Paying by bank transfer on Friday', 'Paid by transfer, waiting to clear'], 'notes are kept, newest added below');
  // The customer uploads a passport photo for a passenger with the pet documents; staff approve it in Documents.
  res = await post(`${base}/documents/lookup`, { reference: b.reference, email: 'sam@example.com' });
  const cust = (res.headers.get('set-cookie') || '').split(';')[0];
  res = await fetch(`${base}/documents/booking/${b.reference}`, { headers: { cookie: cust } });
  text = await res.text();
  assert.match(text, /Passports and ID/);
  assert.match(text, /name="passenger_id" value="\d+"/);
  const paxId = db.prepare('SELECT id FROM booking_passengers WHERE booking_id = ? ORDER BY id').get(b.id).id;
  const f = new FormData(); f.append('requirement', 'passenger_id'); f.append('passenger_id', String(paxId));
  f.append('file', new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])]), 'passport.jpg');
  res = await fetch(`${base}/documents/booking/${b.reference}/upload`, { method: 'POST', body: f, headers: { cookie: cust, origin: base }, redirect: 'manual' });
  assert.equal(res.status, 303);
  const idDoc = db.prepare("SELECT * FROM pet_documents WHERE passenger_id = ?").get(paxId);
  assert.equal(idDoc.requirement_key, 'passenger_id');
  assert.match(idDoc.stored_name, /passenger-\d+-sam-walker/);
  let item = REQ.bookingChecklist(db, B.getBooking(db, b.id)).items.find(i => i.key === `id_check:${paxId}`);
  assert.equal(item.status, 'pending');
  res = await get('/admin/documents');
  assert.match(await res.text(), /Passport or ID card/);
  await post(`${base}/admin/documents/${idDoc.id}/review`, { decision: 'approved' }, cookie);
  item = REQ.bookingChecklist(db, B.getBooking(db, b.id)).items.find(i => i.key === `id_check:${paxId}`);
  assert.equal(item.done, true);
  res = await post(`${base}/admin/bookings/${b.reference}/remind`, {}, cookie);
  assert.equal(res.status, 303);
  res = await get(`/admin/bookings/${b.reference}`);
  text = await res.text();
  assert.match(text, /Reminder not sent|Reminder emailed/);
  assert.match(text, /Activity log/);
  assert.match(text, /req-note-line"><span>[^<]+<\/span> Paying by bank transfer on Friday/);
  assert.match(text, /id="hotels"/);
  assert.doesNotMatch(text, /req-tick/);
  assert.match(text, /Note on Paid in full: Paying by bank transfer on Friday/);
  assert.match(text, /Booking received: 2 people, 1 pet/);
  assert.match(text, /Ticked: Hotels: .* booked \(seen\)/);
});
