const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const createRouter = require('../enquiries-docs');

// Stub of the booking module's tables, matching its agreed schema.
function setup({ travelDirection, currentBookings, mailbox = null } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bookings (id INTEGER PRIMARY KEY, reference TEXT UNIQUE, trip_id INTEGER, customer_name TEXT, customer_email TEXT,
      customer_phone TEXT, status TEXT, payment_mode TEXT, total_pence INTEGER, created_at TEXT, hold_expires_at TEXT, paid_at TEXT);
    CREATE TABLE booking_dogs (id INTEGER PRIMARY KEY, booking_id INTEGER, passenger_id INTEGER, name TEXT, breed TEXT, size TEXT);
    INSERT INTO bookings (id, reference, customer_name, customer_email, status) VALUES (1,'CT-ABC123','Jo Bloggs','jo@example.com','paid'),(2,'CT-ZZZ999','Sam','sam@example.com','paid');
    INSERT INTO booking_dogs (id, booking_id, name) VALUES (1,1,'Biscuit'),(2,1,'Pepper'),(3,2,'Rex');`);
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-'));
  const events = [];
  const app = express();
  app.use(createRouter({ db, uploadDir, secret: 'test-secret', adminPassword: 'pw', travelDirection, currentBookings, mailbox, notify: (e, d) => events.push([e, d]) }));
  return new Promise((resolve) => { const server = app.listen(0, () => resolve({ db, uploadDir, events, server, base: `http://127.0.0.1:${server.address().port}` })); });
}

const post = (url, body, cookie) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie && { cookie }) }, body: new URLSearchParams(body) });
const cookieOf = (res) => res.headers.get('set-cookie').split(';')[0];
// Status of one checklist row ('missing', 'pending', ...) within a pet's section.
const rowStatus = (section, label) => {
  const row = section.split('<li class="req-row"').find((r) => r.includes(`<strong>${label}</strong>`));
  return row && row.match(/class="badge (\w+)"/)[1];
};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

async function uploadDoc(base, cookie, fields, buf = PDF, name = 'rabies.pdf', ref = 'CT-ABC123') {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([buf]), name);
  return fetch(`${base}/documents/booking/${ref}/upload`, { method: 'POST', redirect: 'manual', headers: { cookie }, body: fd });
}

test('enquiry flow: validates, stores, and shows in admin', async () => {
  const { base, db, events, server } = await setup();
  try {
    let r = await post(`${base}/enquire`, { name: '', email: 'bad', topic: 'x', message: 'hi' });
    assert.equal(r.status, 400);
    const html = await r.text();
    assert.match(html, /valid email/); assert.match(html, /at least 10/);
    assert.match(await (await fetch(`${base}/enquire`)).text(), /<select name="phone_cc" aria-label="Country code"/);
    r = await post(`${base}/enquire`, { name: 'Jo', email: 'jo@example.com', topic: 'coaching', message: 'A long enough message.', phone: 'abc', phone_cc: '+34' });
    assert.equal(r.status, 400);
    const again = await r.text();
    assert.match(again, /check the mobile number/); assert.match(again, /<option value="\+34" selected>/);

    r = await post(`${base}/enquire`, { name: 'Jo <script>', email: 'Jo@Example.com', topic: 'coaching', message: 'Flying LHR to JFK with a spaniel in March.', pet_weight_kg: '12.5', phone: '612 345 678', phone_cc: '+34' });
    assert.equal(r.status, 303);
    const row = db.prepare('SELECT * FROM enquiries').get();
    assert.equal(row.email, 'jo@example.com'); assert.equal(row.pet_weight_kg, 12.5); assert.equal(row.phone, '+34 612345678');
    assert.equal(events[0][0], 'enquiry.created');

    // honeypot
    await post(`${base}/enquire`, { name: 'Bot', email: 'b@b.co', topic: 'other', message: 'spam spam spam', website: 'x' });
    assert.equal(db.prepare('SELECT count(*) n FROM enquiries').get().n, 1);

    assert.equal((await fetch(`${base}/admin/enquiries`, { redirect: 'manual' })).status, 303);
    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw', next: '/admin/enquiries' }));
    const list = await (await fetch(`${base}/admin/enquiries`, { headers: { cookie: admin } })).text();
    assert.match(list, /Jo &lt;script&gt;/); assert.doesNotMatch(list, /<script>/);
    r = await post(`${base}/admin/enquiries/${row.id}`, { status: 'closed', admin_note: 'Called back' }, admin);
    assert.equal(r.status, 303);
    assert.equal(db.prepare('SELECT status FROM enquiries').get().status, 'closed');
  } finally { server.close(); }
});

test('document upload, access control, and admin review', async () => {
  const { base, db, uploadDir, events, server } = await setup();
  try {
    let r = await post(`${base}/documents/lookup`, { reference: 'CT-ABC123', email: 'wrong@example.com' });
    assert.equal(r.status, 404);
    r = await post(`${base}/documents/lookup`, { reference: 'ct-abc123', email: 'JO@example.com' });
    assert.equal(r.status, 303);
    const cust = cookieOf(r);
    assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);

    let page = await (await fetch(`${base}/documents/booking`, { headers: { cookie: cust } })).text();
    assert.match(page, /Biscuit/); assert.match(page, /Pepper/); assert.match(page, /badge missing/);

    // fake file type (HTML renamed .pdf) is refused
    r = await uploadDoc(base, cust, { doc_type: 'vaccination_record' }, Buffer.from('<html><script>alert(1)</script>'), 'x.pdf');
    assert.equal(r.status, 400); assert.match(await r.text(), /PDF, JPG, PNG or HEIC/);
    // dog from another booking is refused
    r = await uploadDoc(base, cust, { doc_type: 'vaccination_record', booking_dog_id: '3' });
    assert.equal(r.status, 400);
    // expired document refused
    r = await uploadDoc(base, cust, { doc_type: 'vaccination_record', expires_on: '2020-01-01' });
    assert.equal(r.status, 400);
    // too big
    r = await uploadDoc(base, cust, { doc_type: 'other' }, Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024)]));
    assert.equal(r.status, 400); assert.match(await r.text(), /larger than 10 MB/);

    r = await uploadDoc(base, cust, { doc_type: 'pet_passport', booking_dog_id: '1', expires_on: '2099-01-01' }, PDF, '../../etc/pass"wd.pdf');
    assert.equal(r.status, 303);
    const doc = db.prepare('SELECT * FROM pet_documents').get();
    assert.equal(doc.booking_id, 1); assert.equal(doc.booking_dog_id, 1); assert.equal(doc.status, 'pending');
    assert.equal(doc.original_name, 'pass_wd.pdf');
    assert.ok(fs.existsSync(path.join(uploadDir, doc.stored_name)));
    // Filed by booking and pet, under a name that says what it is, and encrypted on disk.
    assert.match(doc.stored_name, /^bookings\/CT-ABC123\/pet-1-biscuit\/\d{4}-\d{2}-\d{2}_pet-passport_[0-9a-f]{8}\.pdf\.enc$/);
    assert.equal(doc.encrypted, 1);
    const onDisk = fs.readFileSync(path.join(uploadDir, doc.stored_name));
    assert.equal(onDisk.subarray(0, 4).toString(), 'CTD1'); assert.ok(!onDisk.includes(Buffer.from('%PDF')));
    // Indexed with customer and pet.
    assert.equal(doc.customer_name, 'Jo Bloggs'); assert.equal(doc.customer_email, 'jo@example.com'); assert.equal(doc.pet_name, 'Biscuit');
    assert.equal(events.at(-1)[0], 'document.uploaded');

    page = await (await fetch(`${base}/documents/booking`, { headers: { cookie: cust } })).text();
    assert.match(page, /badge pending/);

    // owner can fetch their file with safe headers; another booking cannot
    r = await fetch(`${base}/documents/file/${doc.id}`, { headers: { cookie: cust } });
    assert.equal(r.status, 200); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await r.clone().arrayBuffer()), PDF); // decrypted for the owner
    assert.match(r.headers.get('content-disposition'), /CT-ABC123 Biscuit - EU pet passport\.pdf/);
    assert.match(r.headers.get('content-security-policy'), /sandbox/);
    const other = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-ZZZ999', email: 'sam@example.com' }));
    assert.equal((await fetch(`${base}/documents/file/${doc.id}`, { headers: { cookie: other } })).status, 404);
    assert.equal((await fetch(`${base}/admin/documents/${doc.id}/file`, { headers: { cookie: cust }, redirect: 'manual' })).status, 303);
    // forged cookie
    assert.equal((await fetch(`${base}/documents/booking`, { headers: { cookie: 'ct_docs=eyJraW5kIjoiYm9va2luZyIsImJpZCI6MX0.forged' }, redirect: 'manual' })).status, 303);

    assert.equal((await post(`${base}/admin/login`, { password: 'nope' })).status, 401);
    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw' }));
    const queue = await (await fetch(`${base}/admin/documents`, { headers: { cookie: admin } })).text();
    assert.match(queue, /CT-ABC123/); assert.match(queue, /Biscuit/);
    const detail = await (await fetch(`${base}/admin/documents/${doc.id}`, { headers: { cookie: admin } })).text();
    assert.match(detail, /iframe/); assert.match(detail, /jo@example.com/);

    r = await post(`${base}/admin/documents/${doc.id}/review`, { decision: 'rejected', review_note: '' }, admin);
    assert.equal(r.status, 400);
    r = await post(`${base}/admin/documents/${doc.id}/review`, { decision: 'rejected', review_note: 'Vet signature missing on page 2' }, admin);
    assert.equal(r.status, 303);
    page = await (await fetch(`${base}/documents/booking`, { headers: { cookie: cust } })).text();
    assert.match(page, /Vet signature missing/);
    r = await post(`${base}/admin/documents/${doc.id}/review`, { decision: 'approved' }, admin);
    assert.equal(db.prepare('SELECT status FROM pet_documents').get().status, 'approved');
    const actions = db.prepare('SELECT action FROM pet_document_events ORDER BY id').all().map((e) => e.action);
    assert.deepEqual(actions, ['uploaded', 'rejected', 'changed from rejected to approved']);

    // cross-site POST blocked
    r = await fetch(`${base}/admin/documents/${doc.id}/review`, { method: 'POST', headers: { cookie: admin, origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, body: 'decision=rejected&review_note=x' });
    assert.equal(r.status, 403);
    // open redirect guarded
    r = await post(`${base}/admin/login`, { password: 'pw', next: '//evil.example' });
    assert.equal(r.headers.get('location'), '/admin/documents');
  } finally { server.close(); }
});

test('checklist follows travel direction; a pet passport covers several items', async () => {
  const toGb = await setup({ travelDirection: () => 'to_gb' });
  const toEu = await setup({ travelDirection: () => 'to_eu' });
  try {
    const checklistOf = async (env) => {
      const c = cookieOf(await post(`${env.base}/documents/lookup`, { reference: 'CT-ABC123', email: 'jo@example.com' }));
      const html = await (await fetch(`${env.base}/documents/booking`, { headers: { cookie: c } })).text();
      return { c, html: html.split('<details class="card extra-upload"')[0] };
    };
    let { c, html } = await checklistOf(toGb);
    assert.match(html, /Spain or France to the UK/); assert.match(html, /Tapeworm treatment<\/strong>/);
    assert.match(html, /EU pet passport or Animal Health Certificate<\/strong>/); assert.match(html, /Rabies vaccination<\/strong>[^]*?21 days[^]*?3 years/);
    assert.match(html, /Signed declaration<\/strong>[^]*?not for sale/); assert.doesNotMatch(html, /48 hours/);
    ({ html } = await checklistOf(toEu));
    assert.match(html, /UK to Spain/); assert.doesNotMatch(html, /Tapeworm|Signed declaration|EU pet passport or/);
    assert.match(html, /Animal Health Certificate \(AHC\)<\/strong>[^]*?10 days/);

    // One EU passport upload for Biscuit satisfies passport, microchip and rabies; not tapeworm or the declaration.
    ({ c } = await checklistOf(toGb));
    assert.equal((await uploadDoc(toGb.base, c, { doc_type: 'pet_passport', booking_dog_id: '1' })).status, 303);
    ({ html } = await checklistOf(toGb));
    const biscuit = html.split('<h3>Biscuit</h3>')[1].split('</ul>')[0];
    assert.equal((biscuit.match(/badge pending/g) || []).length, 3);
    assert.equal(rowStatus(biscuit, 'Signed declaration'), 'missing');
    assert.equal(rowStatus(biscuit, 'Tapeworm treatment'), 'missing');
    const pepper = html.split('<h3>Pepper</h3>')[1].split('</ul>')[0];
    assert.doesNotMatch(pepper, /badge pending/);
    const eu = await setup({ travelDirection: () => 'eu_internal' });
    try {
      ({ html } = await checklistOf(eu));
      assert.match(html, /between Spain and France/);
      const pepper = html.split('<h3>Pepper</h3>')[1].split('</ul>')[0];
      assert.deepEqual([...pepper.matchAll(/<strong>([^<]+)<\/strong>/g)].map((m) => m[1]), ['EU pet passport', 'Microchip', 'Rabies vaccination']);
      assert.doesNotMatch(html, /Tapeworm|declaration|Animal Health Certificate/);
      // One passport upload covers everything for Spain <-> France; a separate rabies record does not.
      const c3 = cookieOf(await post(`${eu.base}/documents/lookup`, { reference: 'CT-ABC123', email: 'jo@example.com' }));
      await uploadDoc(eu.base, c3, { doc_type: 'rabies_vaccination', booking_dog_id: '2' });
      ({ html } = await checklistOf(eu));
      assert.doesNotMatch(html.split('<h3>Pepper</h3>')[1].split('</ul>')[0], /badge pending/);
      await uploadDoc(eu.base, c3, { doc_type: 'pet_passport', booking_dog_id: '2' });
      ({ html } = await checklistOf(eu));
      assert.equal((html.split('<h3>Pepper</h3>')[1].split('</ul>')[0].match(/badge pending/g) || []).length, 3);
    } finally { eu.server.close(); }
    const dom = await setup({ travelDirection: () => 'domestic' });
    try {
      ({ html } = await checklistOf(dom));
      assert.match(html, /no travel documents are needed/);
      assert.doesNotMatch(html, /<ul class="req-list">/);
    } finally { dom.server.close(); }
  } finally { toGb.server.close(); toEu.server.close(); }
});

test('dogs removed from a booking drop off the checklist', async () => {
  // Matches the booking module's newer schema, which has booking_dogs.active.
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bookings (id INTEGER PRIMARY KEY, reference TEXT UNIQUE, customer_name TEXT, customer_email TEXT, status TEXT);
    CREATE TABLE booking_dogs (id INTEGER PRIMARY KEY, booking_id INTEGER, name TEXT, active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO bookings VALUES (1,'CT-ABC123','Jo','jo@example.com','paid');
    INSERT INTO booking_dogs (id, booking_id, name, active) VALUES (1,1,'Biscuit',1),(2,1,'Pepper',0);`);
  const app = express();
  app.use(createRouter({ db, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ed-')), secret: 's', adminPassword: 'pw', notify() {} }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const c = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-ABC123', email: 'jo@example.com' }));
    const html = await (await fetch(`${base}/documents/booking`, { headers: { cookie: c } })).text();
    assert.match(html, /Biscuit/); assert.doesNotMatch(html, /Pepper/);
  } finally { server.close(); }
});

test('cats skip the dog-only tapeworm rule and get cat vaccination wording', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bookings (id INTEGER PRIMARY KEY, reference TEXT UNIQUE, customer_name TEXT, customer_email TEXT, status TEXT);
    CREATE TABLE booking_dogs (id INTEGER PRIMARY KEY, booking_id INTEGER, name TEXT, species TEXT);
    INSERT INTO bookings VALUES (1,'CT-CAT001','Al','al@example.com','paid');
    INSERT INTO booking_dogs VALUES (1,1,'Rex','dog'),(2,1,'Mittens','cat');`);
  const app = express();
  app.use(createRouter({ db, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ed-')), secret: 's', adminPassword: 'pw', travelDirection: () => 'to_gb', notify() {} }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const c = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-CAT001', email: 'al@example.com' }));
    const html = await (await fetch(`${base}/documents/booking`, { headers: { cookie: c } })).text();
    const rex = html.split('<h3>Rex</h3>')[1].split('</ul>')[0];
    const mittens = html.split('<h3>Mittens</h3>')[1].split('</ul>')[0];
    assert.match(rex, /Tapeworm/);
    assert.doesNotMatch(mittens, /Tapeworm/); assert.match(mittens, /Signed declaration/);
    assert.match(mittens, /Rabies vaccination/);
    assert.doesNotMatch(html, /your dog/i);
  } finally { server.close(); }
});

test('enquiry records the type of animal, and older databases are upgraded', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bookings (id INTEGER PRIMARY KEY, reference TEXT, customer_name TEXT, customer_email TEXT, status TEXT);
    CREATE TABLE booking_dogs (id INTEGER PRIMARY KEY, booking_id INTEGER, name TEXT);
    CREATE TABLE enquiries (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT, pet_name TEXT, pet_breed TEXT,
      pet_weight_kg REAL, origin TEXT, destination TEXT, travel_date TEXT, topic TEXT NOT NULL, message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new', admin_note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  const app = express();
  app.use(createRouter({ db, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ed-')), secret: 's', adminPassword: 'pw', notify() {} }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const form = await (await fetch(`${base}/enquire`)).text();
    assert.match(form, /Type of animal/); assert.doesNotMatch(form, /your dog|Dog's name/i);
    await post(`${base}/enquire`, { name: 'Al', email: 'al@example.com', topic: 'booking', message: 'Can my cat come to Maidstone?', pet_species: 'cat' });
    await post(`${base}/enquire`, { name: 'Bo', email: 'bo@example.com', topic: 'booking', message: 'Something odd here please', pet_species: 'llama<script>' });
    assert.deepEqual(db.prepare('SELECT pet_species FROM enquiries ORDER BY id').all().map((r) => r.pet_species), ['cat', null]);
  } finally { server.close(); }
});

test('documentStatus clears a booking only when every pet has every document approved', async () => {
  const env = await setup({ travelDirection: () => 'to_gb' });
  try {
    const { db, base } = env;
    const booking = db.prepare('SELECT * FROM bookings WHERE id = 1').get();
    const status = (dir) => createRouter({ db, uploadDir: env.uploadDir, secret: 's', travelDirection: () => dir, notify() {} }).documentStatus(booking);
    let st = status('to_gb');
    assert.equal(st.cleared, false);
    assert.equal(st.outstanding.length, 10); // 2 dogs x (microchip, rabies, passport or AHC, tapeworm, declaration)
    assert.equal(status('domestic').cleared, true);

    const c = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-ABC123', email: 'jo@example.com' }));
    for (const t of ['pet_passport', 'declaration', 'tapeworm_treatment']) assert.equal((await uploadDoc(base, c, { doc_type: t })).status, 303);
    st = status('to_gb');
    assert.equal(st.cleared, false); assert.ok(st.outstanding.every((o) => o.status === 'pending'));

    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw' }));
    const ids = db.prepare('SELECT id FROM pet_documents ORDER BY id').all().map((r) => r.id);
    await post(`${base}/admin/documents/${ids[0]}/review`, { decision: 'approved' }, admin);
    await post(`${base}/admin/documents/${ids[1]}/review`, { decision: 'approved' }, admin);
    await post(`${base}/admin/documents/${ids[2]}/review`, { decision: 'rejected', review_note: 'Treatment date missing' }, admin);
    st = status('to_gb');
    assert.equal(st.cleared, false);
    assert.deepEqual(st.outstanding.map((o) => [o.pet, o.label, o.status]), [['Biscuit', 'Tapeworm treatment', 'rejected'], ['Pepper', 'Tapeworm treatment', 'rejected']]);
    // Leaving the UK needs an AHC; a passport doesn't count for that.
    assert.deepEqual(status('to_eu').outstanding.map((o) => o.label), ['Animal Health Certificate (AHC)', 'Animal Health Certificate (AHC)']);
    await post(`${base}/admin/documents/${ids[2]}/review`, { decision: 'approved' }, admin);
    assert.equal(status('to_gb').cleared, true);

    // A passenger travelling without a pet is always cleared.
    db.exec(`INSERT INTO bookings (id, reference, customer_name, customer_email, status) VALUES (9,'CT-NOPET1','Kim','kim@example.com','paid')`);
    const solo = db.prepare('SELECT * FROM bookings WHERE id = 9').get();
    assert.equal(createRouter({ db, uploadDir: env.uploadDir, secret: 's', travelDirection: () => 'to_gb', notify() {} }).documentStatus(solo).cleared, true);
    const c2 = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-NOPET1', email: 'kim@example.com' }));
    assert.match(await (await fetch(`${base}/documents/booking`, { headers: { cookie: c2 } })).text(), /no pets on this booking/);
  } finally { env.server.close(); }
});

test('My account: signed-in customers reach their bookings without reference + email', async () => {
  // Stand-in for the booking module's session: header x-test-account lists booking ids.
  const currentBookings = (req) => {
    const ids = String(req.get('x-test-account') || '').split(',').filter(Boolean).map(Number);
    return ids.map((id) => ({ id, reference: id === 1 ? 'CT-ABC123' : 'CT-ZZZ999', status: 'paid' }));
  };
  const env = await setup({ currentBookings });
  try {
    const { base } = env;
    const as = (ids) => ({ 'x-test-account': ids });
    // One booking: straight to it. Several: a list. None: the lookup form.
    let r = await fetch(`${base}/documents`, { headers: as('1'), redirect: 'manual' });
    assert.equal(r.status, 303); assert.equal(r.headers.get('location'), '/documents/booking/CT-ABC123');
    let html = await (await fetch(`${base}/documents`, { headers: as('1,2') })).text();
    assert.match(html, /CT-ABC123/); assert.match(html, /CT-ZZZ999/);
    assert.match(await (await fetch(`${base}/documents`)).text(), /Booking reference/);

    html = await (await fetch(`${base}/documents/booking/CT-ABC123`, { headers: as('1') })).text();
    assert.match(html, /Back to My account/); assert.doesNotMatch(html, /Not you\? Sign out/);
    // Someone else's booking is off limits.
    r = await fetch(`${base}/documents/booking/CT-ZZZ999`, { headers: as('1'), redirect: 'manual' });
    assert.equal(r.status, 303); assert.equal(r.headers.get('location'), '/documents');

    // Upload from the account page returns there; an off-site returnTo is ignored.
    const fd = (ret) => { const f = new FormData(); f.append('doc_type', 'pet_passport'); f.append('returnTo', ret); f.append('file', new Blob([PDF]), 'p.pdf'); return f; };
    r = await fetch(`${base}/documents/booking/CT-ABC123/upload`, { method: 'POST', redirect: 'manual', headers: as('1'), body: fd('/account/bookings/CT-ABC123') });
    assert.equal(r.headers.get('location'), '/account/bookings/CT-ABC123?uploaded=1#ed-docs');
    r = await fetch(`${base}/documents/booking/CT-ABC123/upload`, { method: 'POST', redirect: 'manual', headers: as('1'), body: fd('//evil.example/x') });
    assert.equal(r.headers.get('location'), '/documents/booking/CT-ABC123?uploaded=1#ed-docs');
    r = await fetch(`${base}/documents/booking/CT-ZZZ999/upload`, { method: 'POST', redirect: 'manual', headers: as('1'), body: fd('/account') });
    assert.equal(r.headers.get('location'), '/documents');
    assert.equal(env.db.prepare('SELECT count(*) n FROM pet_documents WHERE booking_id = 2').get().n, 0);

    // Files follow the same rule.
    const id = env.db.prepare('SELECT id FROM pet_documents LIMIT 1').get().id;
    assert.equal((await fetch(`${base}/documents/file/${id}`, { headers: as('1') })).status, 200);
    assert.equal((await fetch(`${base}/documents/file/${id}`, { headers: as('2') })).status, 404);
  } finally { env.server.close(); }
});

test('renderDocumentsPanel gives the account page the checklist and an upload form that returns to it', async () => {
  const env = await setup({ travelDirection: () => 'to_gb' });
  try {
    const router = createRouter({ db: env.db, uploadDir: env.uploadDir, secret: 's', travelDirection: () => 'to_gb', notify() {} });
    const booking = env.db.prepare('SELECT * FROM bookings WHERE id = 1').get();
    const html = router.renderDocumentsPanel(booking, { returnTo: '/account/bookings/CT-ABC123' });
    assert.match(html, /<h3>Biscuit<\/h3>/); assert.match(html, /Signed declaration/);
    assert.match(html, /action="\/documents\/booking\/CT-ABC123\/upload"/);
    assert.match(html, /name="returnTo" value="\/account\/bookings\/CT-ABC123"/);
    assert.doesNotMatch(html, /<html/);
    assert.doesNotMatch(router.renderDocumentsPanel(booking, { returnTo: 'https://evil.example' }), /returnTo/);
    assert.equal(router.documentsUrl(booking), '/documents/booking/CT-ABC123');
  } finally { env.server.close(); }
});

test('each checklist row has its own Upload button; the upload counts for that row', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bookings (id INTEGER PRIMARY KEY, reference TEXT UNIQUE, customer_name TEXT, customer_email TEXT, status TEXT);
    CREATE TABLE booking_dogs (id INTEGER PRIMARY KEY, booking_id INTEGER, name TEXT, species TEXT);
    INSERT INTO bookings VALUES (1,'CT-ROW001','Al','al@example.com','paid');
    INSERT INTO booking_dogs VALUES (1,1,'Rex','dog'),(2,1,'Mittens','cat');`);
  const app = express();
  app.use(createRouter({ db, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ed-')), secret: 's', adminPassword: 'pw', travelDirection: () => 'to_gb', notify() {} }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const c = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-ROW001', email: 'al@example.com' }));
    const pageHtml = async () => (await fetch(`${base}/documents/booking/CT-ROW001`, { headers: { cookie: c } })).text();
    let html = await pageHtml();
    assert.doesNotMatch(html.split('<details')[0], /name="doc_type"/); // no type dropdown in the checklist
    const rex = () => html.split('<h3>Rex</h3>')[1].split('</ul>')[0];
    assert.equal((rex().match(/class="upload-btn">Upload/g) || []).length, 5);
    assert.match(rex(), /Upload a photo or scan of the microchip record/);
    assert.match(rex(), /accept="[^"]*image\/\*/); assert.doesNotMatch(rex(), /capture=/);
    assert.equal(rowStatus(rex(), 'Microchip'), 'missing'); assert.match(rex(), /No file yet/); assert.match(rex(), />Needed</);

    const rowUpload = (requirement, pet, name = 'chip.jpg') => {
      const f = new FormData(); f.append('requirement', requirement); f.append('booking_dog_id', String(pet));
      f.append('file', new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])]), name);
      return fetch(`${base}/documents/booking/CT-ROW001/upload`, { method: 'POST', redirect: 'manual', headers: { cookie: c }, body: f });
    };
    let r = await rowUpload('microchip', 1);
    assert.equal(r.status, 303); assert.equal(r.headers.get('location'), '/documents/booking/CT-ROW001?uploaded=1#req-1-microchip');
    const doc = db.prepare('SELECT * FROM pet_documents').get();
    assert.equal(doc.requirement_key, 'microchip'); assert.equal(doc.doc_type, 'microchip_record'); assert.equal(doc.booking_dog_id, 1);
    html = await pageHtml();
    assert.equal(rowStatus(rex(), 'Microchip'), 'pending'); assert.match(rex(), />Pending review</); assert.match(rex(), /chip\.jpg/);
    assert.match(rex().split('<li class="req-row"').find((x) => x.includes('<strong>Microchip</strong>')), />Replace</);
    assert.equal(rowStatus(rex(), 'Rabies vaccination'), 'missing'); // a microchip record only counts for its row
    assert.equal(rowStatus(html.split('<h3>Mittens</h3>')[1], 'Microchip'), 'missing'); // and only for that pet

    // Rows the pet doesn't need, unknown rows and other pets are refused.
    assert.equal((await rowUpload('tapeworm', 2)).status, 400); // cats don't need tapeworm
    assert.equal((await rowUpload('nonsense', 1)).status, 400);
    assert.equal((await rowUpload('microchip', 99)).status, 400);

    // Admin sees which row the upload was for.
    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw' }));
    assert.match(await (await fetch(`${base}/admin/documents`, { headers: { cookie: admin } })).text(), />Microchip</);
    await post(`${base}/admin/documents/${doc.id}/review`, { decision: 'rejected', review_note: 'Number not readable' }, admin);
    html = await pageHtml();
    assert.match(rex(), />Please re-upload</); assert.match(rex(), /Number not readable/);
  } finally { server.close(); }
});

test('document store: encrypted, indexed by travel day, old files moved, tampering caught', async () => {
  const { DatabaseSync: DB } = require('node:sqlite');
  const db = new DB(':memory:');
  db.exec(`CREATE TABLE bookings (id INTEGER PRIMARY KEY, reference TEXT UNIQUE, trip_id INTEGER, customer_name TEXT, customer_email TEXT, status TEXT, from_stop TEXT, to_stop TEXT);
    CREATE TABLE booking_dogs (id INTEGER PRIMARY KEY, booking_id INTEGER, name TEXT, species TEXT, size TEXT);
    INSERT INTO bookings VALUES (1,'CT-AAA111',1,'Ann Lee','ann@example.com','paid','Valencia','Maidstone'),(2,'CT-BBB222',2,'Bo Ray','bo@example.com','paid','Malaga','Calais');
    INSERT INTO booking_dogs VALUES (1,1,'Luna','cat','small'),(2,2,'Rex','dog','large');`);
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-'));
  const days = { 1: '2027-06-01', 2: '2027-06-08' };
  const travelInfo = (b) => ({ trip_code: `TRIP-${b.trip_id}`, travel_date: days[b.trip_id], from_stop: b.from_stop, to_stop: b.to_stop });
  // An upload from before encryption: plain file with a random name at the top of the folder.
  require('../enquiries-docs/db').migrate(db);
  fs.writeFileSync(path.join(uploadDir, 'old-uuid.pdf'), PDF);
  const sha = require('node:crypto').createHash('sha256').update(PDF).digest('hex');
  db.prepare(`INSERT INTO pet_documents (booking_id, booking_dog_id, doc_type, original_name, stored_name, mime_type, size_bytes, sha256, requirement_key, uploaded_at)
    VALUES (2, 2, 'rabies_vaccination', 'scan.pdf', 'old-uuid.pdf', 'application/pdf', ?, ?, 'rabies', '2026-12-01 10:00:00')`).run(PDF.length, sha);

  const key = 'k'.repeat(40);
  const app = express();
  const router = createRouter({ db, uploadDir, secret: 's', adminPassword: 'pw', documentKey: key, travelInfo, travelDirection: () => 'to_gb', notify() {} });
  app.use(router);
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Old file encrypted and refiled; index filled in.
    const old = db.prepare('SELECT * FROM pet_documents WHERE id = 1').get();
    assert.equal(old.encrypted, 1); assert.match(old.stored_name, /^bookings\/CT-BBB222\/pet-2-rex\/2026-12-01_rabies_[0-9a-f]{8}\.pdf\.enc$/);
    assert.ok(!fs.existsSync(path.join(uploadDir, 'old-uuid.pdf')));
    assert.equal(old.travel_date, '2027-06-08'); assert.equal(old.trip_code, 'TRIP-2'); assert.equal(old.pet_name, 'Rex'); assert.equal(old.pet_species, 'dog');
    assert.equal(old.customer_email, 'bo@example.com'); assert.equal(old.direction, 'to_gb'); assert.equal(old.from_stop, 'Malaga');

    // A new upload for the other booking.
    const cust = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-AAA111', email: 'ann@example.com' }));
    const r = await uploadDoc(base, cust, { requirement: 'microchip', booking_dog_id: '1' }, PDF, 'chip.pdf', 'CT-AAA111');
    assert.equal(r.status, 303);
    const doc = db.prepare('SELECT * FROM pet_documents WHERE booking_id = 1').get();
    assert.equal(doc.travel_date, '2027-06-01'); assert.equal(doc.pet_name, 'Luna'); assert.match(doc.stored_name, /^bookings\/CT-AAA111\/pet-1-luna\/.*_microchip_/);

    // Admin index: grouped by travel day, filterable by day, type and search.
    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw' }));
    const get = async (qs) => (await fetch(`${base}/admin/documents?${qs}`, { headers: { cookie: admin } })).text();
    const all = await get('status=all');
    assert.ok(all.indexOf('1 Jun 2027') < all.indexOf('8 Jun 2027')); assert.match(all, /Luna/); assert.match(all, /Rex/);
    assert.match(all, /<option value="2027-06-01">/);
    let f = await get('status=all&day=2027-06-08'); assert.match(f, /Rex/); assert.doesNotMatch(f, /Luna<\/td>/);
    f = await get('status=all&q=ann%40example'); assert.match(f, /Luna/); assert.doesNotMatch(f, /Rex<\/td>/);
    f = await get('status=all&type=rabies_vaccination'); assert.match(f, /Rex/); assert.doesNotMatch(f, /Luna<\/td>/);
    const detail = await (await fetch(`${base}/admin/documents/${doc.id}`, { headers: { cookie: admin } })).text();
    assert.match(detail, /2027-06-01 · Valencia to Maidstone · TRIP-1/); assert.match(detail, /stored encrypted/);

    // Backups: list and verify.
    assert.deepEqual(router.documentStore.listFiles(), [old.stored_name, doc.stored_name].sort());
    assert.ok(router.documentStore.verify().every((v) => v.ok));

    // A tampered file is refused, not served.
    const file = path.join(uploadDir, doc.stored_name);
    const buf = fs.readFileSync(file); buf[buf.length - 1] ^= 1; fs.writeFileSync(file, buf);
    assert.equal((await fetch(`${base}/admin/documents/${doc.id}/file`, { headers: { cookie: admin } })).status, 500);
    assert.equal(router.documentStore.verify().find((v) => v.id === doc.id).ok, false);

    // The wrong key cannot open the files.
    const wrong = createRouter({ db, uploadDir, secret: 's', documentKey: 'z'.repeat(40), notify() {} });
    assert.equal(wrong.documentStore.verify().find((v) => v.id === old.id).ok, false);
  } finally { server.close(); }
});

test('document store: key rules', () => {
  const { keyFrom, loadKey } = require('../enquiries-docs/storage');
  assert.equal(keyFrom('a'.repeat(64)).length, 32);
  assert.throws(() => keyFrom('short'), /at least 32/);
  assert.throws(() => loadKey({ uploadDir: '/tmp/x', production: true }), /DOCUMENT_KEY must be set/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-'));
  const k1 = loadKey({ uploadDir: path.join(dir, 'uploads') });
  assert.deepEqual(loadKey({ uploadDir: path.join(dir, 'uploads') }), k1); // the local key is kept
  assert.equal(fs.statSync(path.join(dir, 'document.key')).mode & 0o777, 0o600);
});

test('a new upload on a checklist row replaces the older file', async () => {
  const { base, db, server } = await setup({ travelDirection: () => 'to_gb' });
  try {
    const cust = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-ABC123', email: 'jo@example.com' }));
    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw' }));
    await uploadDoc(base, cust, { requirement: 'rabies', booking_dog_id: '1' }, PDF, 'old-rabies.pdf');
    const first = db.prepare('SELECT * FROM pet_documents ORDER BY id DESC').get();
    await post(`${base}/admin/documents/${first.id}/review`, { decision: 'approved' }, admin);
    // Another pet's rabies row and an extra vet letter are not touched.
    await uploadDoc(base, cust, { requirement: 'rabies', booking_dog_id: '2' }, PDF, 'pepper.pdf');
    await uploadDoc(base, cust, { doc_type: 'vet_letter', booking_dog_id: '1' }, PDF, 'letter.pdf');
    await uploadDoc(base, cust, { requirement: 'rabies', booking_dog_id: '1' }, PDF, 'new-rabies.pdf');
    const rows = db.prepare('SELECT id, original_name, superseded_by FROM pet_documents ORDER BY id').all();
    const newest = rows.find((r) => r.original_name === 'new-rabies.pdf');
    assert.equal(rows.find((r) => r.original_name === 'old-rabies.pdf').superseded_by, newest.id);
    assert.equal(rows.find((r) => r.original_name === 'pepper.pdf').superseded_by, null);
    assert.equal(rows.find((r) => r.original_name === 'letter.pdf').superseded_by, null);
    // The newer file now decides the row, even though the old one was approved.
    const page = await (await fetch(`${base}/documents/booking`, { headers: { cookie: cust } })).text();
    const biscuit = page.split('<h3>')[1];
    assert.equal(rowStatus(biscuit, 'Rabies vaccination'), 'pending'); assert.match(biscuit, /new-rabies\.pdf/);
    assert.match(page, /badge replaced">Replaced/);
    // Out of the review queue, shown as replaced, and can't be reviewed.
    const queue = await (await fetch(`${base}/admin/documents`, { headers: { cookie: admin } })).text();
    assert.match(queue, /new-rabies|Rabies/); assert.doesNotMatch(queue, new RegExp(`/admin/documents/${first.id}"`));
    const detail = await (await fetch(`${base}/admin/documents/${first.id}`, { headers: { cookie: admin } })).text();
    assert.match(detail, /newer file has replaced/); assert.doesNotMatch(detail, /name="decision"/);
    assert.equal((await post(`${base}/admin/documents/${first.id}/review`, { decision: 'approved' }, admin)).status, 409);
    assert.ok(db.prepare(`SELECT 1 FROM pet_document_events WHERE document_id = ? AND action = 'replaced'`).get(first.id));
  } finally { server.close(); }
});

test('admin can replace a customer file and change a decision', async () => {
  const { base, db, server, events } = await setup({ travelDirection: () => 'to_gb' });
  try {
    const cust = cookieOf(await post(`${base}/documents/lookup`, { reference: 'CT-ABC123', email: 'jo@example.com' }));
    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw' }));
    await uploadDoc(base, cust, { requirement: 'microchip', booking_dog_id: '1' }, PDF, 'blurry.pdf');
    const orig = db.prepare('SELECT * FROM pet_documents').get();

    // Change a decision: reject, then approve, then back to pending.
    let r = await post(`${base}/admin/documents/${orig.id}/review`, { decision: 'rejected', review_note: 'Too blurry' }, admin);
    assert.equal(r.status, 303);
    let detail = await (await fetch(`${base}/admin/documents/${orig.id}`, { headers: { cookie: admin } })).text();
    assert.match(detail, /Change decision/); assert.match(detail, /value="approved"/); assert.match(detail, /value="pending"/); assert.doesNotMatch(detail, /value="rejected"/);
    r = await post(`${base}/admin/documents/${orig.id}/review`, { decision: 'approved' }, admin);
    assert.equal(r.headers.get('location'), `/admin/documents/${orig.id}?done=approved`);
    assert.equal(db.prepare('SELECT status FROM pet_documents WHERE id = ?').get(orig.id).status, 'approved');
    await post(`${base}/admin/documents/${orig.id}/review`, { decision: 'pending' }, admin);
    assert.equal(db.prepare('SELECT status, reviewed_at FROM pet_documents WHERE id = ?').get(orig.id).status, 'pending');
    assert.ok(db.prepare(`SELECT 1 FROM pet_document_events WHERE document_id = ? AND action = 'changed from rejected to approved'`).get(orig.id));

    // Staff replace it with their own file, approved straight away.
    const fd = new FormData();
    fd.append('approve', '1'); fd.append('note', 'Clear scan emailed by Jo');
    fd.append('file', new Blob([PDF]), 'clear-scan.pdf');
    r = await fetch(`${base}/admin/documents/${orig.id}/replace`, { method: 'POST', redirect: 'manual', headers: { cookie: admin }, body: fd });
    assert.equal(r.status, 303);
    const repl = db.prepare('SELECT * FROM pet_documents WHERE id <> ?').get(orig.id);
    assert.equal(repl.uploaded_by, 'admin'); assert.equal(repl.status, 'approved'); assert.equal(repl.requirement_key, 'microchip'); assert.equal(repl.booking_dog_id, 1);
    assert.equal(repl.encrypted, 1); assert.match(repl.stored_name, /^bookings\/CT-ABC123\/pet-1-biscuit\/.*_microchip_/);
    assert.equal(db.prepare('SELECT superseded_by FROM pet_documents WHERE id = ?').get(orig.id).superseded_by, repl.id);
    assert.equal(r.headers.get('location'), `/admin/documents/${repl.id}?done=replaced`);
    detail = await (await fetch(`${base}${r.headers.get('location')}`, { headers: { cookie: admin } })).text();
    assert.match(detail, /replaced the customer/); assert.match(detail, /Companion Travel staff/);
    assert.ok(events.some(([e, d]) => e === 'document.approved' && d.id === repl.id));
    // The customer's row now shows the staff file as approved.
    const page = await (await fetch(`${base}/documents/booking`, { headers: { cookie: cust } })).text();
    assert.equal(rowStatus(page.split('<h3>')[1], 'Microchip'), 'approved'); assert.match(page, /added by Companion Travel/);
    // The replaced file can't be replaced again.
    const fd2 = new FormData(); fd2.append('file', new Blob([PDF]), 'x.pdf');
    assert.equal((await fetch(`${base}/admin/documents/${orig.id}/replace`, { method: 'POST', redirect: 'manual', headers: { cookie: admin }, body: fd2 })).status, 400);
    // Customers can't use it.
    const fd3 = new FormData(); fd3.append('file', new Blob([PDF]), 'x.pdf');
    assert.equal((await fetch(`${base}/admin/documents/${repl.id}/replace`, { method: 'POST', redirect: 'manual', headers: { cookie: cust }, body: fd3 })).status, 303);
    assert.equal(db.prepare('SELECT count(*) n FROM pet_documents').get().n, 2);
  } finally { server.close(); }
});

// A stand-in for the bookings@ IMAP/SMTP mailbox (mailbox.js).
function fakeMailbox() {
  const box = { address: 'bookings@companiontravel.co.uk', sent: [], folders: { inbox: [], sent: [] }, n: 0 };
  box.send = async (m) => { const messageId = `<out-${++box.n}@test>`; box.sent.push({ ...m, messageId }); return { messageId }; };
  box.fetchFolder = async (folder, { lastUid }) => {
    const list = box.folders[folder].filter((m) => m.uid > lastUid);
    return { uidValidity: '1', lastUid: Math.max(lastUid, ...list.map((m) => m.uid)), messages: list };
  };
  let clock = Date.now();
  box.deliver = (folder, m) => box.folders[folder].push({ uid: box.folders[folder].length + 1, date: new Date(clock += 60e3).toISOString(), cc: '', inReplyTo: null, ...m });
  return box;
}

test('emails: enquiry reference in the subject files the conversation, Outlook replies included', async () => {
  const mailbox = fakeMailbox();
  const { base, db, server } = await setup({ mailbox });
  try {
    // A wrong booking reference for this email is refused; the right one links the enquiry to the booking.
    let r = await post(`${base}/enquire`, { name: 'Jo', email: 'jo@example.com', topic: 'booking', message: 'Can Biscuit sit with me?', booking_ref: 'CT-ZZZ999' });
    assert.equal(r.status, 400);
    r = await post(`${base}/enquire`, { name: 'Jo', email: 'jo@example.com', topic: 'booking', message: 'Can Biscuit sit with me?', booking_ref: 'ct-abc123' });
    assert.equal(r.status, 303); assert.match(r.headers.get('location'), /ref=CT-ABC123/);
    r = await post(`${base}/enquire`, { name: 'Ann', email: 'ann@example.com', topic: 'coaching', message: 'Do you coach nervous cats?' });
    const ann = db.prepare("SELECT * FROM enquiries WHERE email = 'ann@example.com'").get();
    assert.match(ann.reference, /^EQ-[A-Z2-9]{6}$/);
    await new Promise((ok) => setTimeout(ok, 20));
    // Each enquiry: an acknowledgement to the customer and an alert to bookings@, both with the reference.
    assert.equal(mailbox.sent.length, 4);
    const ack = mailbox.sent.find((m) => m.to === 'ann@example.com');
    assert.ok(ack.subject.includes(ann.reference)); assert.match(ack.text, new RegExp(ann.reference));
    const alert = mailbox.sent.find((m) => m.to === mailbox.address && m.replyTo === 'ann@example.com');
    assert.ok(alert);

    const emails = require('../enquiries-docs/emails');
    assert.equal(emails.findReference('Re: Your enquiry eq-' + ann.reference.slice(3).toLowerCase()), ann.reference);

    // Andrew replies in Outlook (Sent folder), the customer answers (Inbox), plus a stray email and our own alert coming back.
    mailbox.deliver('sent', { messageId: '<o1@outlook>', from: { address: mailbox.address, name: 'Andrew' }, to: 'ann@example.com', subject: `RE: ${ack.subject}`, text: 'Yes we do!' });
    mailbox.deliver('inbox', { messageId: '<c1@mail>', from: { address: 'ann@example.com', name: 'Ann' }, to: mailbox.address, subject: `Re: ${ack.subject}`, text: 'Great, thanks.\n\nOn Mon, Andrew wrote:\n> Yes we do!' });
    mailbox.deliver('inbox', { messageId: alert.messageId, from: { address: mailbox.address }, to: mailbox.address, subject: alert.subject, text: alert.text });
    mailbox.deliver('inbox', { messageId: '<x1@mail>', from: { address: 'someone@example.com', name: 'Someone' }, to: mailbox.address, subject: 'Hello', text: 'Do you go to Lyon?' });
    // A customer writes about their booking with the reference: filed on the existing booking enquiry.
    mailbox.deliver('inbox', { messageId: '<c2@mail>', from: { address: 'sam@example.com', name: 'Sam' }, to: mailbox.address, subject: 'Question about CT-ZZZ999', text: 'Is Rex ok on the top deck?' });

    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw', next: '/admin/enquiries' }));
    r = await post(`${base}/admin/emails/check`, { back: '/admin/enquiries' }, admin);
    assert.match(decodeURIComponent(r.headers.get('location')), /4 new emails filed/);
    const rows = db.prepare('SELECT * FROM email_messages WHERE enquiry_id = ? AND internal = 0 ORDER BY sent_at, id').all(ann.id);
    assert.deepEqual(rows.map((m) => m.direction), ['out', 'out', 'in']); // acknowledgement, Outlook reply, customer reply
    assert.equal(db.prepare('SELECT status FROM enquiries WHERE id = ?').get(ann.id).status, 'new'); // the customer replied last
    const sam = db.prepare("SELECT * FROM enquiries WHERE reference = 'CT-ZZZ999'").get();
    assert.equal(sam.booking_id, 2); assert.equal(sam.topic, 'email');
    // Checking again files nothing twice.
    r = await post(`${base}/admin/emails/check`, { back: '/admin/enquiries' }, admin);
    assert.match(decodeURIComponent(r.headers.get('location')), /0 new emails/);

    const page = await (await fetch(`${base}/admin/enquiries/${ann.id}`, { headers: { cookie: admin } })).text();
    assert.match(page, /Yes we do!/); assert.match(page, /Great, thanks\./); assert.match(page, /Earlier messages quoted/);
    assert.match(page, new RegExp(`mailto:ann%40example.com\\?subject=[^"]*${ann.reference}`));

    // Reply from the console: sent from bookings@, threaded, filed, status Replied.
    r = await post(`${base}/admin/emails/send`, { ref: ann.reference, to: 'ann@example.com', subject: 'Re: hello', text: 'See you in June.', back: `/admin/enquiries/${ann.id}` }, admin);
    const last = mailbox.sent[mailbox.sent.length - 1];
    assert.ok(last.subject.includes(ann.reference)); assert.equal(last.inReplyTo, '<c1@mail>');
    assert.equal(db.prepare('SELECT status FROM enquiries WHERE id = ?').get(ann.id).status, 'in_progress');

    // The stray email waits in Unmatched until staff file it.
    const stray = db.prepare("SELECT id FROM email_messages WHERE message_id = '<x1@mail>'").get();
    assert.match(await (await fetch(`${base}/admin/enquiries?status=unmatched`, { headers: { cookie: admin } })).text(), /Do you go to Lyon/);
    r = await post(`${base}/admin/emails/${stray.id}/enquiry`, {}, admin);
    assert.match(r.headers.get('location'), /^\/admin\/enquiries\/\d+/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM enquiries WHERE email = 'someone@example.com'").get().n, 1);
  } finally { server.close(); }
});

test('emails: without a mailbox nothing is sent, and staff are told to reply in Outlook', async () => {
  const { base, db, server } = await setup();
  try {
    await post(`${base}/enquire`, { name: 'Ann', email: 'ann@example.com', topic: 'coaching', message: 'Do you coach nervous cats?' });
    const e = db.prepare('SELECT * FROM enquiries').get();
    const admin = cookieOf(await post(`${base}/admin/login`, { password: 'pw', next: '/admin/enquiries' }));
    const html = await (await fetch(`${base}/admin/enquiries/${e.id}`, { headers: { cookie: admin } })).text();
    assert.match(html, /isn't connected yet/); assert.match(html, /Reply in Outlook/); assert.doesNotMatch(html, /action="\/admin\/emails\/send"/);
    assert.match(html, /Do you coach nervous cats/);
  } finally { server.close(); }
});
