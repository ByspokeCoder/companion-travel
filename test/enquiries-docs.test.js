const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const createRouter = require('../enquiries-docs');

// Stub of the booking module's tables, matching its agreed schema.
function setup({ travelDirection, currentBookings } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bookings (id INTEGER PRIMARY KEY, reference TEXT UNIQUE, trip_id INTEGER, customer_name TEXT, customer_email TEXT,
      customer_phone TEXT, status TEXT, payment_mode TEXT, total_pence INTEGER, created_at TEXT, hold_expires_at TEXT, paid_at TEXT);
    CREATE TABLE booking_dogs (id INTEGER PRIMARY KEY, booking_id INTEGER, passenger_id INTEGER, name TEXT, breed TEXT, size TEXT);
    INSERT INTO bookings (id, reference, customer_name, customer_email, status) VALUES (1,'CT-ABC123','Jo Bloggs','jo@example.com','paid'),(2,'CT-ZZZ999','Sam','sam@example.com','paid');
    INSERT INTO booking_dogs (id, booking_id, name) VALUES (1,1,'Biscuit'),(2,1,'Pepper'),(3,2,'Rex');`);
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-'));
  const events = [];
  const app = express();
  app.use(createRouter({ db, uploadDir, secret: 'test-secret', adminPassword: 'pw', travelDirection, currentBookings, notify: (e, d) => events.push([e, d]) }));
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
    assert.deepEqual(fs.readdirSync(uploadDir), [doc.stored_name]);
    assert.equal(events.at(-1)[0], 'document.uploaded');

    page = await (await fetch(`${base}/documents/booking`, { headers: { cookie: cust } })).text();
    assert.match(page, /badge pending/);

    // owner can fetch their file with safe headers; another booking cannot
    r = await fetch(`${base}/documents/file/${doc.id}`, { headers: { cookie: cust } });
    assert.equal(r.status, 200); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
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
    assert.deepEqual(actions, ['uploaded', 'rejected', 'approved']);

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
