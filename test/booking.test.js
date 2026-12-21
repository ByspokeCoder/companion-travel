'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.PAYMENT_PROVIDER = 'demo';
const { openDb, seedDemoTrips } = require('../lib/db');
const B = require('../lib/booking');
const itin = require('../lib/itinerary');
const { createApp } = require('../server');

const TRIP = 'MAL-MAI-2027-06-01'; // flat fares, euros: person 200 / 300 / 400; pet 1–19 kg 300 / 500 / 700; pet 20–50 kg 500 / 700 / 900
const req = (over = {}) => ({
  customer: { name: 'Sam Walker', email: 'Sam@Example.com', phone: '07700 900000' },
  payment_mode: 'pay_now',
  passengers: [
    { name: 'Sam Walker', seat: '1A', dogs: [{ name: 'Biscuit', breed: 'Labrador', size: 'large', weight_kg: '32' }, { name: 'Pip', size: 'small', weight_kg: 6 }] },
    { name: 'Alex Walker', seat: '1B' },
  ],
  ...over,
});
// Traveller ID the booking form asks for (Andrew, 9 Dec 2026).
const ID0 = { terms_ack: 'yes', p0_id_country: 'United Kingdom', p0_id_type: 'passport', p0_id_number: '123456789', p0_id_expiry: '2031-01-01',
  // Overnight hotels on the Malaga to Maidstone coach: Castellón de la Plana (stop 4) and Clermont-Ferrand (stop 8).
  hotel_4: 'nh-mindoro', hotel_8: 'kyriad-eco-estaing' };
function freshDb() { const db = openDb(':memory:'); seedDemoTrips(db); return db; }

test('creates a booking with the right price and a CT- reference', () => {
  const db = freshDb();
  const b = B.createBooking(db, TRIP, req());
  assert.match(b.reference, /^CT-[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(b.status, 'reserved');
  assert.equal(b.customer_email, 'sam@example.com');
  assert.equal(b.customer_phone, '+44 7700900000'); // no code sent: UK, trunk 0 dropped
  assert.equal(b.total_cents, 2 * 40000 + 90000 + 70000); // 2 people, a pet over 20 kg and a pet up to 20 kg
  assert.equal(b.journey, 'full');
  assert.equal(b.from_stop, 'Malaga');
  assert.equal(b.to_stop, 'Maidstone');
  assert.equal(b.passengers.length, 2);
  assert.deepEqual(b.passengers[0].dogs.map(d => [d.name, d.kennel_label, d.weight_kg]), [['Biscuit', 'Bay 1', 32], ['Pip', 'Bay 16', 6]]);
  assert.equal(b.passengers[1].dogs.length, 0);
  assert.equal(b.dogs[0].species, 'dog');
  const cat = B.createBooking(db, TRIP, req({ passengers: [{ name: 'Mo', seat: '7A', dogs: [{ name: 'Tom', species: 'cat', size: 'small', weight_kg: 4 }] }] }));
  assert.equal(cat.dogs[0].species, 'cat');
  assert.equal(cat.total_cents, 40000 + 70000); // person + pet up to 20 kg
});

test('upper deck is 2+1 with 22 seats, no 6B and no 6C (stairs)', () => {
  const db = freshDb();
  const trip = B.getTripByCode(db, TRIP);
  const seats = B.allSeatLabels(trip);
  assert.equal(seats.length, 22);
  assert.deepEqual(seats.slice(0, 3), ['1A', '1B', '1C']);
  assert.ok(!seats.includes('6B') && !seats.includes('6C') && !seats.includes('1D'));
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'Jo', seat: '6C' }] })));
  assert.equal(B.seatMap(db, trip).rows[5].cells.filter(c => c.stairs).length, 1);
});

test('stops double booking of a seat', () => {
  const db = freshDb();
  B.createBooking(db, TRIP, req());
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'Jo', seat: '1B' }] })), /has just been taken/);
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'Jo', seat: '5C' }, { name: 'Kim', seat: '5C' }] })), /chosen twice/);
});

test('bays (Andrew, 10 Dec 2026): 1–19 kg pets medium, 20–50 kg large, else the other size, small bays last', () => {
  const db = freshDb();
  const seats = B.allSeatLabels(B.getTripByCode(db, TRIP));
  let next = 0;
  // Books pets two to a passenger, each on a new seat.
  const book = (pets) => B.createBooking(db, TRIP, req({ passengers: Array.from({ length: Math.ceil(pets.length / 2) }, (_, i) => ({ name: `P${next}`, seat: seats[next++], dogs: pets.slice(i * 2, i * 2 + 2) })) }));
  const pets = (n, size, tag) => Array.from({ length: n }, (_, i) => ({ name: `${tag}${i}`, size }));
  const first = book([{ name: 'Rex', size: 'large' }, { name: 'Pip', size: 'medium' }]);
  assert.deepEqual(first.dogs.map(d => [d.name, d.kennel_label, d.kennel_size]), [['Rex', 'Bay 1', 'large'], ['Pip', 'Bay 16', 'medium']]);
  // Large bays 2 to 9 fill up, then a 20–50 kg pet gets a medium bay.
  book(pets(8, 'large', 'L'));
  assert.equal(book(pets(1, 'large', 'X')).dogs[0].kennel_label, 'Bay 17');
  // Medium bays 18 to 24 fill up; with large full too, a 1–19 kg pet gets a small bay as a last resort.
  book(pets(6, 'medium', 'M'));
  assert.equal(book(pets(1, 'medium', 'Y')).dogs[0].kennel_label, 'Bay 24');
  assert.equal(book(pets(1, 'medium', 'Z')).dogs[0].kennel_label, 'Bay 10');
  // A 20–50 kg pet never goes in a small bay.
  assert.throws(() => book(pets(1, 'large', 'W')), /no pet bays left on this trip that suit W0/);
});

test('bays: a 1–19 kg pet moves up to a large bay when the medium bays are full', () => {
  const db = freshDb();
  const seats = B.allSeatLabels(B.getTripByCode(db, TRIP));
  const ms = Array.from({ length: 9 }, (_, i) => ({ name: `M${i}`, size: 'medium' }));
  B.createBooking(db, TRIP, req({ passengers: [0, 1, 2, 3, 4].map(i => ({ name: `P${i}`, seat: seats[i], dogs: ms.slice(i * 2, i * 2 + 2) })) }));
  const up = B.createBooking(db, TRIP, req({ passengers: [{ name: 'Jo', seat: seats[6], dogs: [{ name: 'Tiny', size: 'medium' }] }] }));
  assert.equal(up.dogs[0].kennel_size, 'large');
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'C', seat: '7C', dogs: [{ name: 'a', size: 'small', weight_kg: 6 }, { name: 'b', size: 'small', weight_kg: 6 }, { name: 'c', size: 'small', weight_kg: 6 }] }] })), /up to 2 pets/);
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'C', seat: '7C', dogs: [{ name: 'a', weight_kg: 5 }] }] })), /weight: 1–19 kg or 20–50 kg/);
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'C', seat: '7C', dogs: [{ name: 'a', species: 'other', size: 'small' }] }] })), /what kind of animal/);
  assert.equal(B.passengerFare(B.fares(B.getTripByCode(db, TRIP), 'full'), [{ size: 'medium' }]), 110000); // 1–19 kg pet fare
  assert.equal(B.passengerFare(B.fares(B.getTripByCode(db, TRIP), 'full'), [{ size: 'large' }]), 130000);
});

test('pet bays: the customer can choose a free bay that suits the pet, else automatic', () => {
  const db = freshDb();
  const one = (dogs, seat = '4A') => req({ passengers: [{ name: 'Jo', seat, dogs }] });
  const b = B.createBooking(db, TRIP, one([{ name: 'Rex', size: 'large', bay: 'bay 5' }, { name: 'Pip', size: 'small', weight_kg: 6, bay: '' }]));
  assert.deepEqual(b.dogs.map(d => [d.name, d.kennel_label]), [['Rex', 'Bay 5'], ['Pip', 'Bay 16']]);
  assert.equal(B.seatMap(db, B.getTripByCode(db, TRIP)).kennels.find(k => k.label === 'Bay 5').available, false);
  assert.throws(() => B.createBooking(db, TRIP, one([{ name: 'Max', size: 'large', bay: 'Bay 5' }], '4B')), /Bay 5 has just been taken/);
  assert.throws(() => B.createBooking(db, TRIP, one([{ name: 'Max', size: 'large', bay: 'Bay 12' }], '4B')), /too small for Max/);
  assert.throws(() => B.createBooking(db, TRIP, one([{ name: 'Max', size: 'large', bay: 'Bay 20' }], '4B')), /kept for medium pets while large bays are free/);
  assert.throws(() => B.createBooking(db, TRIP, one([{ name: 'Tiny', size: 'medium', bay: 'Bay 2' }], '4B')), /kept for large pets while medium bays are free/);
  assert.throws(() => B.createBooking(db, TRIP, one([{ name: 'Fig', size: 'medium', bay: 'Bay 10' }], '4B')), /kept for small pets while medium bays are free/);
  assert.throws(() => B.createBooking(db, TRIP, one([{ name: 'A', size: 'large', bay: 'Bay 3' }, { name: 'B', size: 'large', bay: 'Bay 3' }], '4B')), /chosen twice/);
  assert.throws(() => B.createBooking(db, TRIP, one([{ name: 'A', size: 'large', bay: 'Bay 99' }], '4B')), /does not exist/);
  const ok = B.createBooking(db, TRIP, one([{ name: 'Fig', size: 'medium', bay: 'Bay 20' }], '4B'));
  assert.equal(ok.dogs[0].kennel_label, 'Bay 20');
});

test('part journeys: any stop, priced by stops travelled', () => {
  const db = freshDb();
  const one = (over) => req({ passengers: [{ name: 'Jo', seat: '5A', dogs: [{ name: 'Rex', size: 'medium', weight_kg: 15 }] }], ...over });
  const h = B.createBooking(db, TRIP, one({ from_stop: 'castellon de la plana', to_stop: 'Maidstone' }));
  assert.equal(h.journey, 'half');
  assert.equal(h.from_stop, 'Castellón de la Plana');
  assert.equal(h.total_cents, 30000 + 50000); // 8 stops (band 2), person + pet up to 20 kg (15 kg)
  const h2 = B.createBooking(db, TRIP, req({ from_stop: 'Malaga', to_stop: 'Clermont-Ferrand', passengers: [{ name: 'Al', seat: '5B' }] }));
  assert.equal(h2.total_cents, 30000); // 8 stops, no pet
  assert.throws(() => B.createBooking(db, TRIP, one({ from_stop: 'Maidstone', to_stop: 'Malaga' })), /not a stop where you can join/);
  assert.throws(() => B.createBooking(db, TRIP, one({ from_stop: 'Clermont-Ferrand', to_stop: 'Castellón de la Plana' })), /after your joining stop/);
  assert.throws(() => B.createBooking(db, TRIP, one({ from_stop: 'Paris' })), /not a stop/);
  const pts = B.boardingPoints(B.getTripByCode(db, TRIP));
  assert.deepEqual(pts.map(p => p.location), ['Malaga', 'Almeria', 'Murcia', 'Valencia', 'Castellón de la Plana', 'Barcelona', 'Perpignan', 'La Canourgue', 'Clermont-Ferrand', 'Bourges', 'Versailles', 'Calais', 'Maidstone']);
  // An overnight stop: arrive day 1 at 18:00, board again day 2 at 08:00
  assert.deepEqual(pts[4], { location: 'Castellón de la Plana', day: 2, time: '08:00', arriveDay: 1, arriveTime: '18:00' });
  // A break stop: the coach arrives in Almeria at 10:00 and leaves at 10:30, so you board at 10:30
  assert.deepEqual([pts[1].day, pts[1].time, pts[1].arriveTime], [1, '10:30', '10:00']);
  // Any listed stop works, e.g. Valencia to Perpignan (Spain to France) as a half journey
  const vp = B.createBooking(db, TRIP, one({ from_stop: 'Valencia', to_stop: 'Perpignan', passengers: [{ name: 'Vi', seat: '7C', dogs: [{ name: 'Mo', size: 'small', weight_kg: 5 }] }] }));
  assert.equal(vp.journey, 'half');
  assert.equal(vp.total_cents, 20000 + 30000); // 3 stops (band 1), person + pet up to 20 kg
  // Andrew's flat fares by band: 1 to 6, 7 to 8 and 9 to 12 stops
  const steps = B.fareSteps(vp.trip);
  assert.equal(steps.length, 12);
  assert.deepEqual(steps.map(f => f.petLarge / 100), [500, 500, 500, 500, 500, 500, 700, 700, 900, 900, 900, 900]);
  assert.deepEqual(B.fareBands(vp.trip).map(b => [b.label, b.fares]), [
    ['1 to 6 stops', { person: 20000, petSmall: 30000, petLarge: 50000 }],
    ['7 to 8 stops', { person: 30000, petSmall: 50000, petLarge: 70000 }],
    ['9 to 12 stops', { person: 40000, petSmall: 70000, petLarge: 90000 }],
  ]);
  assert.equal(itin.legDirection(vp.trip, vp.from_stop, vp.to_stop), 'eu_internal');
  assert.throws(() => B.createBooking(db, TRIP, one({ from_stop: 'Maidstone', to_stop: 'Malaga' })), /not a stop where you can join/);
});

test('person fare plus each pet priced by its own weight', () => {
  const f = B.fares(B.getTripByCode(freshDb(), TRIP), 'full');
  assert.equal(B.passengerFare(f, []), 40000);
  assert.equal(B.passengerFare(f, [{ weight_kg: 20 }]), 130000); // exactly 20 kg is in the 20–50 kg fare
  assert.equal(B.passengerFare(f, [{ weight_kg: 19.5 }]), 110000);
  assert.equal(B.passengerFare(f, [{ weight_kg: 20.5 }]), 130000);
  assert.equal(B.passengerFare(f, [{ weight_kg: 8 }, { weight_kg: 28 }]), 40000 + 70000 + 90000);
  assert.equal(B.passengerFare(f, [{ weight_kg: 8 }, { weight_kg: 9 }]), 40000 + 70000 + 70000);
});

test('validates input', () => {
  const db = freshDb();
  assert.throws(() => B.createBooking(db, TRIP, req({ customer: { name: 'x', email: 'nope' } })), /valid email/);
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [] })), /at least one/);
  assert.throws(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'Jo', seat: '99Z' }] })), /does not exist/);
  assert.throws(() => B.createBooking(db, 'NOPE', req()), /Trip not found/);
  assert.throws(() => B.createBooking(db, TRIP, req({ customer: { name: 'x', email: 'a@b.co', phone: '12', phone_cc: '+34' } })), /mobile number/);
  assert.throws(() => B.createBooking(db, TRIP, req({ customer: { name: 'x', email: 'a@b.co', phone: '612345678', phone_cc: '+999' } })), /country code/);
  const es = B.createBooking(db, TRIP, req({ customer: { name: 'x', email: 'a@b.co', phone: '612 34 56 78', phone_cc: '+34' }, passengers: [{ name: 'x', seat: '8A' }] }));
  assert.equal(es.customer_phone, '+34 612345678');
});

test('cancelling releases seats; expired holds are released', () => {
  const db = freshDb();
  const b = B.createBooking(db, TRIP, req());
  B.cancelBooking(db, b.id, 'test');
  assert.doesNotThrow(() => B.createBooking(db, TRIP, req({ passengers: [{ name: 'Jo', seat: '1A' }] })));

  const past = new Date(Date.now() - 72 * 3600e3);
  const old = B.createBooking(db, TRIP, req({ passengers: [{ name: 'Old', seat: '7C' }] }), past);
  assert.equal(B.releaseExpiredHolds(db), 1);
  assert.equal(B.getBooking(db, old.id).status, 'cancelled');
  assert.throws(() => B.markPaid(db, old.id), /cancelled/);
});

test('customer lookup needs matching reference and email', () => {
  const db = freshDb();
  const b = B.createBooking(db, TRIP, req());
  assert.ok(B.findBookingForCustomer(db, b.reference.toLowerCase(), 'SAM@example.com'));
  assert.equal(B.findBookingForCustomer(db, b.reference, 'other@example.com'), null);
  assert.ok(B.findBookingByToken(db, b.reference, b.access_token));
  assert.equal(B.findBookingByToken(db, b.reference, 'wrong'), null);
});

// ---------- HTTP, end to end ----------
async function startServer({ weekly = false } = {}) {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-up-'));
  const db = openDb(':memory:');
  const app = createApp({ db, weekly, baseUrl: 'http://pass.test', adminPassword: 'pw', enquiriesDocs: { uploadDir, secret: 's', adminPassword: 'pw' } });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  return { db, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
const adminHeaders = (cookie) => (cookie ? { cookie } : { authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}` });
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });

test('book, pay (demo), print boarding pass, admin check-in', async (t) => {
  const { db, base, close } = await startServer();
  t.after(close);
  const hasDocs = fs.existsSync(path.join(__dirname, '..', 'enquiries-docs'));

  let res = await fetch(`${base}/trips`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Malaga/);
  res = await fetch(`${base}/trips/${TRIP}`);
  assert.match(await res.text(), /data-seat="1A"/);

  // Book via the form
  res = await post(`${base}/trips/${TRIP}/book`, { ...ID0,
    p0_name: 'Sam Walker', p0_seat: '2C', p0_d0_name: 'Biscuit', p0_d0_species: 'dog', p0_d0_size: 'medium', p0_d0_breed: 'Spaniel', 
    customer_email: 'sam@example.com', payment_mode: 'pay_now', docs_ack: 'yes',
  });
  assert.equal(res.status, 303);
  const payUrl = res.headers.get('location');
  assert.match(payUrl, /^\/pay\/CT-/);
  const [, ref, token] = /\/pay\/(CT-\w+)\?t=(.+)$/.exec(payUrl);

  // Boarding pass is locked until paid
  res = await fetch(`${base}/booking/${ref}/boarding-pass.pdf?t=${token}`);
  assert.equal(res.status, 403);

  // Test card checkout: real-looking numbers are refused, the decline card is declined
  res = await post(`${base}${payUrl}`, { card_name: 'Sam', card_number: '5555 5555 5555 4444', card_expiry: '12/30', card_cvc: '123' });
  assert.equal(res.status, 402);
  assert.match(await res.text(), /test card 4242/);
  res = await post(`${base}${payUrl}`, { card_name: 'Sam', card_number: '4000 0000 0000 0002', card_expiry: '12/30', card_cvc: '123' });
  assert.equal(res.status, 402);
  assert.match(await res.text(), /declined/);
  res = await post(`${base}${payUrl}`, { card_name: 'Sam', card_number: '4242 4242 4242 4242', card_expiry: '12/30', card_cvc: '123' });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /\/confirmed\?t=/);
  res = await fetch(`${base}${res.headers.get('location')}`);
  assert.match(await res.text(), /Booking confirmed/);
  res = await fetch(`${base}/booking/${ref}?t=${token}`);
  const paidPage = await res.text();
  assert.match(paidPage, /Paid and confirmed/);

  if (hasDocs) {
    // Paid, but the pass stays locked until every pet document is approved
    assert.match(paidPage, /Pet documents/);
    assert.doesNotMatch(paidPage, /Print boarding passes/);
    res = await fetch(`${base}/booking/${ref}/boarding-pass.pdf?t=${token}`);
    assert.equal(res.status, 403);
    assert.match(await res.text(), /everything on your checklist is done/);
    // Approve a full set for Biscuit (a dog going to the UK, so tapeworm too)
    const { id: bid } = db.prepare('SELECT id FROM bookings WHERE reference = ?').get(ref);
    const ins = db.prepare(`INSERT INTO pet_documents (booking_id, doc_type, original_name, stored_name, mime_type, size_bytes, sha256, status)
      VALUES (?, ?, 'x.pdf', ?, 'application/pdf', 1, 'x', 'approved')`);
    for (const type of ['pet_passport', 'rabies_vaccination', 'microchip_record', 'health_certificate', 'declaration', 'tapeworm_treatment']) ins.run(bid, type, `${ref}-${type}`);
    // Pet documents approved, but the passport photo still has to be uploaded and approved, and the hotels booked
    let c0 = require('../lib/requirements').bookingChecklist(db, require('../lib/booking').getBooking(db, bid));
    assert.ok(c0.customerTodo.some(i => i.key.startsWith('id_check:')), 'passport photo needed');
    for (const p of db.prepare('SELECT id FROM booking_passengers WHERE booking_id = ?').all(bid)) {
      db.prepare(`INSERT INTO pet_documents (booking_id, passenger_id, requirement_key, doc_type, original_name, stored_name, mime_type, size_bytes, sha256, status)
        VALUES (?, ?, 'passenger_id', 'passenger_id', 'p.jpg', ?, 'image/jpeg', 1, 'x', 'approved')`).run(bid, p.id, `${ref}-pax-${p.id}`);
    }
    const REQ = require('../lib/requirements');
    const B = require('../lib/booking');
    let c = REQ.bookingChecklist(db, B.getBooking(db, bid));
    assert.equal(c.ready, false);
    assert.ok(c.staffTodo.every(i => i.key.startsWith('hotel:')));
    assert.equal(c.customerTodo.length, 0);
    for (const i of c.staffTodo) assert.ok(REQ.setCheck(db, B.getBooking(db, bid), i.key, true, 'ok'));
    assert.equal(REQ.setCheck(db, B.getBooking(db, bid), 'payment', true), false, 'only staff items can be ticked');
    c = REQ.bookingChecklist(db, B.getBooking(db, bid));
    assert.equal(c.ready, true);
    res = await fetch(`${base}/booking/${ref}?t=${token}`);
    assert.match(await res.text(), /Print boarding passes/);
  }

  res = await fetch(`${base}/booking/${ref}/boarding-pass.pdf?t=${token}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  const pdf = Buffer.from(await res.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');

  // Seat now shows as taken, and a clash is reported nicely
  res = await post(`${base}/trips/${TRIP}/book`, { ...ID0, p0_name: 'Jo', p0_seat: '2C', customer_email: 'jo@example.com' });
  assert.equal(res.status, 409);
  assert.match(await res.text(), /has just been taken/);

  // Find booking by reference + email
  res = await post(`${base}/booking/find`, { reference: ref, email: 'SAM@example.com' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), `/booking/${ref}?t=${token}`);

  // Admin is behind the shared sign-in
  res = await fetch(`${base}/admin`, { redirect: 'manual' });
  let cookie;
  if (hasDocs) {
    // Shared sign-in from the enquiries/documents module
    assert.match(res.headers.get('location'), /^\/admin\/login/);
    res = await post(`${base}/admin/login`, { password: 'pw', next: '/admin' });
    cookie = res.headers.get('set-cookie').split(';')[0];
  } else {
    // Fallback HTTP Basic sign-in when that module isn't installed
    assert.equal(res.status, 401);
    cookie = '';
  }
  res = await fetch(`${base}/admin`, { headers: adminHeaders(cookie) });
  assert.equal(res.status, 200);
  const dash = await res.text();
  assert.match(dash, new RegExp(ref));
  res = await fetch(`${base}/admin/bookings.csv`, { headers: adminHeaders(cookie) });
  assert.match(await res.text(), /Sam Walker/);
  res = await fetch(`${base}/admin/trips/${TRIP}/manifest`, { headers: adminHeaders(cookie) });
  const manifest = await res.text();
  assert.match(manifest, /Biscuit/);
  assert.match(manifest, /Bay 16/);

  // QR check-in: build the token the PDF encodes
  const B2 = require('../lib/security');
  const bookingPage = await (await fetch(`${base}/admin/bookings/${ref}`, { headers: adminHeaders(cookie) })).text();
  assert.match(bookingPage, /Sam Walker/);
  const api = await (await fetch(`${base}/api/trips/${TRIP}`)).json();
  assert.equal(api.seats_available, api.seats_total - 1);
  // passenger ids start at 1 in a fresh database
  const qr = B2.passengerToken(1, ref);
  res = await fetch(`${base}/admin/checkin/${qr}`, { headers: adminHeaders(cookie) });
  const checkin = await res.text();
  assert.match(checkin, /Check in/);
  assert.match(checkin, /<strong>Bay 16/);
  res = await fetch(`${base}/admin/checkin/${qr}`, { method: 'POST', headers: adminHeaders(cookie), redirect: 'manual' });
  assert.equal(res.status, 303);
  res = await fetch(`${base}/admin/checkin/${qr}`, { headers: adminHeaders(cookie) });
  assert.match(await res.text(), /Already checked in/);
  res = await fetch(`${base}/admin/checkin/1.forged`, { headers: adminHeaders(cookie) });
  assert.equal(res.status, 404);
});

// A tiny cookie jar, so a test can act as one browser.
function browser(base) {
  const jar = new Map();
  const keep = (res) => { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); const v = kv.slice(i + 1); if (v) jar.set(kv.slice(0, i), v); else jar.delete(kv.slice(0, i)); } return res; };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  return {
    jar,
    get: async (url) => keep(await fetch(base + url, { redirect: 'manual', headers: { cookie: cookie() } })),
    post: async (url, body, headers = {}) => keep(await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie(), ...headers }, body: new URLSearchParams(body) })),
  };
}
const approveAll = (db, ref) => {
  const { id } = db.prepare('SELECT id FROM bookings WHERE reference = ?').get(ref);
  const ins = db.prepare(`INSERT INTO pet_documents (booking_id, doc_type, original_name, stored_name, mime_type, size_bytes, sha256, status)
    VALUES (?, ?, 'x.pdf', ?, 'application/pdf', 1, 'x', 'approved')`);
  for (const type of ['pet_passport', 'rabies_vaccination', 'microchip_record', 'health_certificate', 'declaration', 'tapeworm_treatment']) ins.run(id, type, `${ref}-${type}-${Math.random()}`);
  // the passengers' passport photos
  for (const p of db.prepare('SELECT id FROM booking_passengers WHERE booking_id = ?').all(id)) {
    db.prepare(`INSERT INTO pet_documents (booking_id, passenger_id, requirement_key, doc_type, original_name, stored_name, mime_type, size_bytes, sha256, status)
      VALUES (?, ?, 'passenger_id', 'passenger_id', 'p.jpg', ?, 'image/jpeg', 1, 'x', 'approved')`).run(id, p.id, `${ref}-pax-${p.id}-${Math.random()}`);
  }
  // and the staff items on the requirements checklist (passport checked, hotels booked)
  const REQ = require('../lib/requirements'), B = require('../lib/booking');
  for (const i of REQ.bookingChecklist(db, B.getBooking(db, id)).staffTodo) REQ.setCheck(db, B.getBooking(db, id), i.key, true);
};
const card = { card_name: 'Test', card_number: '4242424242424242', card_expiry: '12/30', card_cvc: '123' };

test('search, book with a new account, pay by test card, My account', async (t) => {
  const { db, base, close } = await startServer();
  t.after(close);
  const hasDocs = fs.existsSync(path.join(__dirname, '..', 'enquiries-docs'));
  const me = browser(base);

  // Step 1: search by stops and date (Andrew, 17 Dec 2026): a results list of coaches, each with a Book link
  let res = await me.get('/book?from=Castell%C3%B3n%20de%20la%20Plana&to=Maidstone&date=2027-06-02');
  let text = await res.text();
  assert.match(text, /Coaches from Castellón de la Plana to Maidstone/);
  assert.match(text, /class="result chosen"/);
  assert.match(text, /href="\/trips\/[^"?]+\?from=Castell%C3%B3n%20de%20la%20Plana&amp;to=Maidstone">Book<\/a>/);
  assert.match(text, /Journey details/);
  assert.match(text, /id="book-search"/);
  res = await me.get('/book?from=malaga&to=Castellon de la Plana');
  assert.match(await res.text(), /Coaches from Malaga to Castellón de la Plana/);
  // Book journey starts blank: the search bar, From, To, then a calendar date.
  res = await me.get('/book');
  text = await res.text();
  assert.doesNotMatch(text, /id="book-form"/);
  assert.match(text, /id="book-search"/);
  assert.match(text, /<option value="">Departure stop<\/option>/);
  assert.match(text, /journey-picker\.js/);
  res = await me.get('/book?from=Maidstone&to=Malaga');
  assert.match(await res.text(), /href="\/trips\/MAI-MAL-2027-06-05\?from=Maidstone&amp;to=Malaga">Book/);
  res = await me.get('/book?from=Maidstone&to=Malaga&date=2027-07-01');
  text = await res.text();
  assert.match(text, /No coach runs from Maidstone to Malaga on or after/);
  assert.match(text, /Earlier coach/);
  // Book opens that coach's booking form with the stops filled in
  res = await me.get(`/trips/${TRIP}?from=Castell%C3%B3n%20de%20la%20Plana&to=Maidstone`);
  text = await res.text();
  assert.match(text, /<option value="Castellón de la Plana" data-i="4" selected>/);
  assert.match(text, /<option value="Maidstone" data-i="12" selected>/);
  assert.match(text, /\+ Add another passenger/);
  assert.match(text, /\+ Add a pet/);
  assert.match(text, /<select name="customer_phone_cc" aria-label="Country code"/);
  assert.match(text, /<option value="\+33">France \+33<\/option>/);

  // Step 2: tickets and seats, creating an account on the way
  const form = { ...ID0, p0_name: 'Kim Lee', p0_seat: '4A', p0_d0_name: 'Luna', p0_d0_species: 'dog', p0_d0_size: 'small', 
    from_stop: 'Castellón de la Plana', to_stop: 'Maidstone', customer_email: 'kim@example.com', payment_mode: 'pay_now', account_mode: 'create', docs_ack: 'yes',
    customer_phone: '06 12 34 56 78', customer_phone_cc: '+33' };
  res = await me.post(`/trips/${TRIP}/book`, { ...form, account_password: 'short' });
  assert.equal(res.status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 0, 'no booking left behind by a bad password');
  text = await res.text();
  assert.match(text, /<option value="\+33" selected>/, 'the chosen country code is kept when the form comes back');
  res = await me.post(`/trips/${TRIP}/book`, { ...form, customer_phone: 'call me', account_password: 'correct horse' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /check the mobile number/);
  res = await me.post(`/trips/${TRIP}/book`, { ...form, account_password: 'correct horse' });
  assert.equal(res.status, 303);
  assert.ok(me.jar.has('ct_account'));
  const payUrl = res.headers.get('location');
  const [, ref] = /\/pay\/(CT-\w+)\?/.exec(payUrl);
  assert.equal(db.prepare('SELECT total_cents FROM bookings WHERE reference = ?').get(ref).total_cents, 85400); // 8 stops, person + pet up to 20 kg, plus a summer night at the Kyriad ECO (€54)
  assert.equal(db.prepare('SELECT customer_phone FROM bookings WHERE reference = ?').get(ref).customer_phone, '+33 612345678');
  assert.equal(db.prepare('SELECT phone FROM customers WHERE email = ?').get('kim@example.com').phone, '+33 612345678');
  res = await me.get(`/trips/${TRIP}`);
  assert.match(await res.text(), /<option value="\+33" selected>[\s\S]*name="customer_phone" value="612345678"/, 'signed in: saved number filled in');

  // Step 3: test card; step 4: confirmation
  res = await me.post(payUrl, card);
  assert.equal(res.status, 303);
  res = await me.get(res.headers.get('location'));
  text = await res.text();
  assert.match(text, /Booking confirmed/);
  assert.doesNotMatch(text, /Save this booking to an account/); // already signed in

  // My account lists it, with documents still needed
  res = await me.get('/account');
  text = await res.text();
  assert.match(text, /Signed in as <strong>Kim Lee<\/strong>/);
  assert.match(text, new RegExp(ref));
  res = await me.get(`/account/bookings/${ref}`);
  text = await res.text();
  assert.match(text, /Boarding passes/);
  if (hasDocs) {
    assert.doesNotMatch(text, /boarding-pass\.pdf/);
    res = await me.get(`/account/bookings/${ref}/boarding-pass.pdf`);
    assert.equal(res.status, 303);
    approveAll(db, ref);
    res = await me.get(`/account/bookings/${ref}`);
    assert.match(await res.text(), /boarding-pass\.pdf/);
  }
  res = await me.get(`/account/bookings/${ref}/boarding-pass.pdf`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');

  // Sign out, then back in (wrong password first); ?next can't leave the site
  res = await me.post('/account/signout', {});
  assert.equal(res.status, 303);
  res = await me.get(`/account/bookings/${ref}`);
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /^\/account\/signin\?next=/);
  res = await me.post('/account/signin', { email: 'KIM@example.com', password: 'wrong password', next: '/account' });
  assert.equal(res.status, 401);
  res = await me.post('/account/signin', { email: 'KIM@example.com', password: 'correct horse', next: '//evil.example/x' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/account');
  const ana = browser(base);
  res = await ana.get('/account/register');
  assert.match(await res.text(), /<select name="phone_cc"/);
  res = await ana.post('/account/register', { name: 'Ana', email: 'ana@example.com', phone: '123', phone_cc: '+34', password: 'another one' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /<option value="\+34" selected>/);
  res = await me.post('/account/register', { name: 'Kim', email: 'kim@example.com', password: 'another one' });
  assert.equal(res.status, 409);

  // Another website can't post to the account forms
  res = await me.post('/account/signout', {}, { origin: 'http://evil.example' });
  assert.equal(res.status, 403);
});

test('guest booking shows in My account on the same device only, and can be saved to an account', async (t) => {
  const { db, base, close } = await startServer();
  t.after(close);
  const guest = browser(base), other = browser(base);
  let res = await guest.post(`/trips/${TRIP}/book`, { ...ID0, p0_name: 'Ana Ruiz', p0_seat: '6A', customer_email: 'ana@example.com', payment_mode: 'deposit', account_mode: 'guest' });
  assert.equal(res.status, 303);
  // Both payment options go to the payment page; "pay later" there leads to the confirmation.
  const [, ref, tok] = /\/pay\/(CT-\w+)\?t=(.+)$/.exec(res.headers.get('location'));
  assert.ok(guest.jar.has('ct_guest'));
  assert.ok(!guest.jar.has('ct_account'));
  res = await guest.get(`/booking/${ref}/confirmed?t=${tok}`);
  let text = await res.text();
  assert.match(text, /Seats reserved/);
  assert.match(text, /Save this booking to an account/);

  res = await guest.get('/account');
  text = await res.text();
  assert.match(text, /guest booking on this device/);
  assert.match(text, new RegExp(ref));
  res = await guest.get(`/account/bookings/${ref}`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Pay €105 deposit now/); // 20% of €524 (one person, no pet, €400, plus summer nights at NH Castellón Mindoro €70 and Kyriad ECO €54), to the euro

  // A different browser can't see it without the reference and email
  res = await other.get(`/account/bookings/${ref}`);
  assert.equal(res.status, 303);
  res = await other.post('/account/find', { reference: ref, email: 'wrong@example.com' });
  assert.equal(res.status, 404);
  res = await other.post('/account/find', { reference: ref.toLowerCase(), email: 'ANA@example.com' });
  assert.equal(res.status, 303);
  res = await other.get(`/account/bookings/${ref}`);
  assert.equal(res.status, 200);

  // Saving to an account links the guest booking
  res = await guest.post('/account/register', { name: 'Ana Ruiz', email: 'ana@example.com', password: 'ana password', next: `/account/bookings/${ref}` });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), `/account/bookings/${ref}`);
  const row = db.prepare('SELECT b.customer_id, c.email FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.reference = ?').get(ref);
  assert.equal(row.email, 'ana@example.com');
});

test('JSON API creates bookings', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  let res = await fetch(`${base}/api/bookings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: TRIP, ...req({ payment_mode: 'deposit' }) }) });
  assert.equal(res.status, 201);
  const b = await res.json();
  assert.equal(b.status, 'reserved');
  assert.equal(b.payment_mode, 'deposit');
  assert.equal(b.passengers[0].dogs[0].kennel, 'Bay 1');
  assert.match(b.checkout_url, /\/pay\/CT-/);
  res = await fetch(`${base}/api/bookings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip: TRIP, ...req() }) });
  assert.equal(res.status, 409);
});

test('document rules follow the booking leg', () => {
  const trip = { origin: 'Malaga', destination: 'Maidstone', travel_direction: 'to_gb' };
  assert.equal(itin.legDirection(trip), 'to_gb');
  assert.equal(itin.legDirection(trip, 'Castellon de la Plana', 'Clermont-Ferrand'), 'eu_internal');
  assert.equal(itin.legDirection(trip, 'Malaga', 'Castellón de la Plana'), 'domestic');
  assert.equal(itin.legDirection(trip, 'Clermont-Ferrand', 'Maidstone'), 'to_gb');
  assert.equal(itin.legDirection({ origin: 'Maidstone', destination: 'Malaga' }, 'Maidstone', 'Clermont-Ferrand'), 'to_eu');
  assert.equal(itin.legDirection({ origin: 'Edinburgh', destination: 'London', travel_direction: null }), 'domestic');
});

test('itinerary: real route, reverse, and admin text format', async (t) => {
  const out = itin.MALAGA_TO_MAIDSTONE, back = itin.MAIDSTONE_TO_MALAGA;
  assert.equal(out.length, 3);
  assert.deepEqual(out[0].stops.map(s => s.location), ['Malaga', 'Almeria', 'Murcia', 'Valencia', 'Castellón de la Plana']);
  assert.deepEqual(itin.overnights(out), ['Castellón de la Plana', 'Clermont-Ferrand']);
  assert.deepEqual(back[0].stops.map(s => s.location), ['Maidstone', 'Calais', 'Versailles', 'Bourges', 'Clermont-Ferrand']);
  assert.equal(back[0].stops[0].time, '08:00');
  assert.deepEqual(itin.overnights(back), ['Clermont-Ferrand', 'Castellón de la Plana']);
  assert.deepEqual(itin.fromText(itin.toText(out)), out);
  assert.throws(() => itin.fromText('Day 1\n8am | Depart | Malaga'), /time should look like/);
  assert.throws(() => itin.fromText('Day 1\n08:00 Depart Malaga'), /time \| activity \| place/);

  const { base, close } = await startServer();
  t.after(close);
  const page = await (await fetch(`${base}/trips/${TRIP}`)).text();
  assert.match(page, /Clermont-Ferrand/);
  assert.match(page, /Animal welfare stop/);
  // Step-by-step form (Andrew, 9 Dec 2026): register / sign in / guest comes just before Payment.
  const order = ['journey', 'passengers', 'pets', 'details', 'payment'].map(s => page.indexOf(`data-step="${s}"`));
  assert.ok(order.every((n, i) => n > -1 && (i === 0 || n > order[i - 1])), `steps out of order: ${order}`);
  assert.ok(page.indexOf('Register, sign in or continue as a guest') > order[3] && page.indexOf('Register, sign in or continue as a guest') < order[4]);
  const list = await (await fetch(`${base}/book?list=1`)).text();
  assert.match(list, /3 days, overnight in Castellón de la Plana and Clermont-Ferrand/);
});

test('itemises the fare with the Fares page tickets and bands', () => {
  const db = freshDb();
  const b = B.createBooking(db, TRIP, req());
  assert.deepEqual(B.bookingFareLines(b).map(l => [l.qty, l.label, l.amount]), [
    [2, 'Person, Band 3 (9–12 stops)', 80000],
    [1, 'Pet 1–19 kg, Band 3 (9–12 stops)', 70000],
    [1, 'Pet 20–50 kg, Band 3 (9–12 stops)', 90000],
  ]);
  const part = B.createBooking(db, TRIP, req({ from_stop: 'Malaga', to_stop: 'Valencia',
    passengers: [{ name: 'Jo', seat: '3A', dogs: [{ name: 'Tom', species: 'cat', size: 'small', weight_kg: 4 }] }] }));
  const lines = B.bookingFareLines(part);
  assert.deepEqual(lines.map(l => [l.qty, l.label, l.amount]), [[1, 'Person, Band 1 (1–6 stops)', 20000], [1, 'Pet 1–19 kg, Band 1 (1–6 stops)', 30000]]);
  assert.equal(lines.reduce((s, l) => s + l.amount, 0), part.total_cents);
});

test('deposit option: 20% now, balance 5 days before, then paid in full; not offered within 5 days', () => {
  const db = freshDb();
  const trip = B.getTripByCode(db, TRIP);
  const b = B.createBooking(db, TRIP, req({ payment_mode: 'deposit' }), new Date('2027-01-10T10:00:00Z'));
  assert.equal(b.payment_mode, 'deposit');
  assert.equal(b.deposit_cents, Math.round(b.total_cents * 0.2));
  const start = B.legDeparture(trip, 'Malaga');
  assert.equal(b.balance_due_at, '2027-05-27T16:00:00.000Z'); // 5pm UK summer time (BST), 5 days before 1 June
  assert.equal(B.ukTime('2027-01-10', 17).toISOString(), '2027-01-10T17:00:00.000Z'); // GMT in winter
  assert.deepEqual(B.amountDue(b), { kind: 'deposit', cents: b.deposit_cents });
  const dep = B.markPaid(db, b.id, 'test_dep');
  assert.equal(dep.status, 'deposit_paid');
  assert.equal(dep.hold_expires_at, null);
  assert.deepEqual(B.amountDue(dep), { kind: 'balance', cents: b.total_cents - b.deposit_cents });
  assert.equal(B.releaseExpiredHolds(db, new Date('2027-05-01T00:00:00Z')), 0); // a paid deposit keeps the seats
  assert.equal(B.markPaid(db, b.id, 'test_bal').status, 'paid');
  // Four days before departure the deposit isn't available.
  assert.equal(B.depositAvailable(trip, 'Malaga', new Date('2027-05-27T15:59:00Z')), true);
  assert.equal(B.depositAvailable(trip, 'Malaga', new Date('2027-05-27T16:01:00Z')), false);
  const late = new Date(start.getTime() - 4 * 86400e3);
  assert.equal(B.depositAvailable(trip, 'Malaga', late), false);
  assert.throws(() => B.createBooking(db, TRIP, req({ payment_mode: 'deposit', passengers: [{ name: 'Lee', seat: '5A' }] }), late), /within 5 days/);
  // Joining later on the route moves the due date with the customer's own departure.
  assert.ok(B.legDeparture(trip, 'Valencia') > start);
});

test('booking a pet across a border needs the documents acknowledgement; no pet, no tick', async (t) => {
  const { db, base, close } = await startServer();
  t.after(close);
  const page = await (await fetch(`${base}/trips/${TRIP}`)).text();
  assert.match(page, /id="pet-docs" hidden/);
  assert.match(page, /name="docs_ack"/);
  const pet = { ...ID0, p0_name: 'Sam', p0_seat: '3A', p0_d0_name: 'Tom', p0_d0_species: 'cat', p0_d0_size: 'small', customer_email: 'sam@example.com', payment_mode: 'pay_now' };
  let res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams(pet) });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /tick the box/);
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...pet, docs_ack: 'yes' }) });
  assert.equal(res.status, 303);
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, p0_name: 'Lee', p0_seat: '3B', customer_email: 'lee@example.com', payment_mode: 'pay_now' }) });
  assert.equal(res.status, 303);
  // First and last name fields (Andrew, 9 Dec 2026): both needed, stored as one name.
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, p0_first: 'Ada', p0_last: '', p0_seat: '4B', customer_email: 'ada@example.com', payment_mode: 'pay_now' }) });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /first name and a last name/);
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ p0_first: 'Ada', p0_last: 'Lovelace', p0_seat: '4B', customer_email: 'ada@example.com', payment_mode: 'pay_now' }) });
  assert.equal(res.status, 400, 'the form needs each traveller\'s ID');
  // ID (Andrew, 9 Dec 2026): from the UK into the EU a UK passport needs its number and expiry; an expired one is refused.
  const back = 'MAI-MAL-2027-06-05';
  res = await fetch(`${base}/trips/${back}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ terms_ack: 'yes', p0_first: 'Ada', p0_last: 'Lovelace', p0_seat: '4B', customer_email: 'ada@example.com', payment_mode: 'pay_now', p0_id_country: 'United Kingdom', p0_id_type: 'passport' }) });
  assert.match(await res.text(), /ID number/);
  res = await fetch(`${base}/trips/${back}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, p0_id_expiry: '2027-01-01', p0_first: 'Ada', p0_last: 'Lovelace', p0_seat: '4B', customer_email: 'ada@example.com', payment_mode: 'pay_now' }) });
  assert.match(await res.text(), /expires before the journey/);
  // Andrew, 10 Dec 2026: valid more than 3 months after arrival (Malaga 7 Jun 2027), and passports only into the UK.
  res = await fetch(`${base}/trips/${back}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, p0_id_expiry: '2027-09-06', p0_first: 'Ada', p0_last: 'Lovelace', p0_seat: '4B', customer_email: 'ada@example.com', payment_mode: 'pay_now' }) });
  assert.match(await res.text(), /valid until at least 7 Sept 2027/);
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, p0_id_country: 'Spain', p0_id_type: 'national_id', p0_first: 'Ada', p0_last: 'Lovelace', p0_seat: '4B', customer_email: 'ada@example.com', payment_mode: 'pay_now' }) });
  assert.match(await res.text(), /needs a passport for this journey/);
  // Within one country (Malaga to Murcia, Andrew 10 Dec 2026): no border, so an expired ID card is fine.
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ terms_ack: 'yes', p0_first: 'Lola', p0_last: 'Ruiz', p0_seat: '5C', from_stop: 'Malaga', to_stop: 'Murcia', customer_email: 'lola@example.com', payment_mode: 'pay_now', p0_id_country: 'Spain', p0_id_type: 'national_id', p0_id_number: '12345678Z', p0_id_expiry: '2020-01-01' }) });
  assert.equal(res.status, 303);
  // Within the EU (Barcelona to Perpignan) a Spanish ID card needs no number.
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ terms_ack: 'yes', p0_first: 'Pau', p0_last: 'Vidal', p0_seat: '5B', from_stop: 'Barcelona', to_stop: 'Perpignan', customer_email: 'pau@example.com', payment_mode: 'pay_now', p0_id_country: 'Spain', p0_id_type: 'national_id' }) });
  assert.equal(res.status, 303);
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, p0_first: 'Ada', p0_last: 'Lovelace', p0_seat: '4B', customer_email: 'ada@example.com', payment_mode: 'pay_now' }) });
  assert.equal(res.status, 303);
  const stored = db.prepare("SELECT * FROM booking_passengers WHERE name = 'Ada Lovelace'").get();
  assert.equal(stored.id_number, '123456789'); assert.equal(stored.id_country, 'United Kingdom'); assert.equal(stored.id_type, 'passport');
  const conf = await (await fetch(new URL(res.headers.get('location'), base))).text();
  assert.match(conf, /Ada Lovelace/);
  // Terms and conditions must be ticked (Andrew, 11 Dec 2026).
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, terms_ack: '', p0_first: 'No', p0_last: 'Terms', customer_email: 'n@example.com', payment_mode: 'pay_now' }) });
  assert.match(await res.text(), /tick the box to agree to them/);
  // No seat chosen: a random free seat (Andrew, 10 Dec 2026).
  res = await fetch(`${base}/trips/${TRIP}/book`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...ID0, p0_first: 'Rand', p0_last: 'Om', customer_email: 'r@example.com', payment_mode: 'pay_now' }) });
  assert.equal(res.status, 303);
  assert.match(db.prepare("SELECT seat_label FROM booking_passengers WHERE name = 'Rand Om'").get().seat_label, /^\d[A-C]$/);
});

test('admin schedule: add a trip, edit its dates and times, and booking follows it', async (t) => {
  const { db, base, close } = await startServer();
  t.after(close);
  const login = await post(`${base}/admin/login`, { password: 'pw', next: '/admin' });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const H = adminHeaders(cookie);

  // Admin only
  let res = await fetch(`${base}/admin/schedule`, { redirect: 'manual' });
  assert.notEqual(res.status, 200);
  res = await fetch(`${base}/admin/schedule`, { headers: H });
  let text = await res.text();
  assert.match(text, /Coach schedule/);
  assert.match(text, /Tuesday, 1 June 2027/);

  // Add a trip on the standard route; prices are copied from the earlier trip
  res = await post(`${base}/admin/schedule/new`, { route: 'south', start: '2027-07-06', status: 'open' }, H);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/admin/schedule/MAL-MAI-2027-07-06?added=1');
  const added = B.getTripByCode(db, 'MAL-MAI-2027-07-06');
  assert.equal(added.depart_at, '2027-07-06T08:00');
  assert.equal(added.arrive_at, '2027-07-08T18:00');
  assert.equal(added.fare_full_pet_large_cents, 90000);

  // Edit: Valencia moves to 15:45 and the whole trip moves a day later
  const rows = itin.toRows(added);
  rows[3].time = '15:45';
  const body = [];
  for (const r of rows) for (const k of ['date', 'time', 'until', 'location', 'activity']) body.push([k, r[k] || '']);
  for (const k of ['date', 'time', 'until', 'location', 'activity']) body.push([k, '']); // a blank line is ignored
  body.push(['move_to', '2027-07-07'], ['status', 'open']);
  res = await post(`${base}/admin/schedule/MAL-MAI-2027-07-06`, body, H);
  assert.equal(res.status, 303);
  const moved = B.getTripByCode(db, 'MAL-MAI-2027-07-06');
  assert.equal(moved.depart_at, '2027-07-07T08:00');
  assert.equal(itin.toRows(moved)[3].time, '15:45');
  assert.equal(itin.toRows(moved)[3].date, '2027-07-07');

  // Out of order stops are refused with a readable message
  const bad = body.map(([k, v]) => [k, v]);
  bad[1] = ['time', '23:00'];
  res = await post(`${base}/admin/schedule/MAL-MAI-2027-07-06`, bad.filter(([k]) => k !== 'move_to'), H);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /is not after row 1/);

  // The journey picker offers the new date from Malaga
  const journeys = await (await fetch(`${base}/api/journeys`)).json();
  const mal = journeys.flatMap(j => j.points.slice(0, -1).filter(p => p.l === 'Malaga').map(p => p.d));
  assert.deepEqual(mal.sort(), ['2027-06-01', '2027-07-07']);
  const back = journeys.find(j => j.code === 'MAI-MAL-2027-06-05');
  assert.equal(back.points.find(p => p.l === 'Valencia').d, '2027-06-07');

  // A stop a customer has booked can't be removed
  B.createBooking(db, 'MAL-MAI-2027-06-01', req({ from_stop: 'Malaga', to_stop: 'Valencia', passengers: [{ name: 'Jo', seat: '3A', dogs: [] }] }));
  const seed = B.getTripByCode(db, 'MAL-MAI-2027-06-01');
  const keep = itin.toRows(seed).filter(r => r.location !== 'Valencia');
  const kb = [];
  for (const r of keep) for (const k of ['date', 'time', 'until', 'location', 'activity']) kb.push([k, r[k] || '']);
  res = await post(`${base}/admin/schedule/MAL-MAI-2027-06-01`, kb, H);
  assert.equal(res.status, 409);
  text = await res.text();
  assert.match(text, /Malaga to Valencia/);
  assert.match(text, /Customers affected \(1\)/);

  // Trip settings no longer edit route and times; saving keeps them
  text = await (await fetch(`${base}/admin/trips/MAL-MAI-2027-06-01`, { headers: H })).text();
  assert.doesNotMatch(text, /name="itinerary_text"/);
  assert.match(text, /Edit the stops, dates and times on the schedule/);
});

test('weekly timetable: both directions every week, back after a rest day in the UK', async (t) => {
  const W = require('../lib/weekly');
  const db = freshDb();
  const added = W.topUp(db, new Date('2026-12-08T12:00:00Z'));
  const trips = db.prepare('SELECT code, origin, destination, depart_at, arrive_at FROM trips ORDER BY depart_at').all();
  // 1 June 2027 to 52 weeks after: 53 Tuesdays out, 52 Saturdays back; the two seeded trips are kept.
  assert.equal(trips.length, 105);
  assert.equal(added.length, 103);
  assert.deepEqual(trips.slice(0, 4).map(x => [x.depart_at, x.arrive_at, x.origin, x.destination]), [
    ['2027-06-01T08:00', '2027-06-03T18:00', 'Malaga', 'Maidstone'], ['2027-06-05T08:00', '2027-06-07T18:00', 'Maidstone', 'Malaga'],
    ['2027-06-08T08:00', '2027-06-10T18:00', 'Malaga', 'Maidstone'], ['2027-06-12T08:00', '2027-06-14T18:00', 'Maidstone', 'Malaga']]);
  assert.equal(trips[2].code, 'MAL-MAI-2027-06-08');
  const day = (x) => new Date(x.depart_at.slice(0, 10) + 'T12:00:00Z').getUTCDay();
  assert.ok(trips.filter(x => x.origin === 'Malaga').every(x => day(x) === 2), 'out every Tuesday');
  assert.ok(trips.filter(x => x.origin === 'Maidstone').every(x => day(x) === 6), 'back every Saturday');
  // The coach is always back before it leaves again
  for (let i = 1; i < trips.length; i++) assert.ok(trips[i].depart_at > trips[i - 1].arrive_at, trips[i].code);

  // A cancelled or deleted trip isn't added again
  db.prepare("UPDATE trips SET status = 'cancelled' WHERE code = 'MAL-MAI-2027-06-15'").run();
  db.prepare("DELETE FROM trips WHERE code = 'MAI-MAL-2027-06-19'").run();
  assert.deepEqual(W.topUp(db, new Date('2026-12-08T12:00:00Z')), []);

  // A time change can be copied to later weeks from the same place, except weeks with bookings
  B.createBooking(db, 'MAL-MAI-2027-07-13', req());
  const first = B.getTripByCode(db, 'MAL-MAI-2027-06-01');
  const days = itin.parse(first.itinerary); days[0].stops[0].time = '07:30';
  db.prepare('UPDATE trips SET itinerary = ?, depart_at = ? WHERE id = ?').run(JSON.stringify(days), '2027-06-01T07:30', first.id);
  const changed = W.applyToLaterWeeks(db, B.getTripByCode(db, 'MAL-MAI-2027-06-01'));
  assert.ok(changed.includes('MAL-MAI-2027-06-29'));
  assert.ok(!changed.includes('MAL-MAI-2027-07-13'), 'booked week left alone');
  assert.ok(!changed.includes('MAL-MAI-2027-06-15'), 'cancelled week left alone');
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-06-29').depart_at, '2027-06-29T07:30');
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-07-13').depart_at, '2027-07-13T08:00');

  // Admin settings: switch it off, then on with fewer weeks ahead
  const { db: db2, base, close } = await startServer({ weekly: true });
  t.after(close);
  assert.ok(db2.prepare('SELECT COUNT(*) AS n FROM trips').get().n > 50);
  const login = await post(`${base}/admin/login`, { password: 'pw', next: '/admin' });
  const H = adminHeaders((login.headers.get('set-cookie') || '').split(';')[0]);
  const page = await (await fetch(`${base}/admin/schedule`, { headers: H })).text();
  assert.match(page, /Weekly timetable/);
  assert.match(page, /name="enabled" value="1" checked/);
  let res = await post(`${base}/admin/schedule/weekly`, { first_date: '2027-06-01', first_origin: 'Malaga', weeks_ahead: '10' }, H);
  assert.equal(res.headers.get('location'), '/admin/schedule?added=0');
  assert.equal(W.settings(db2).enabled, false);
  res = await post(`${base}/admin/schedule/weekly`, { enabled: '1', first_date: '2027-06-01', first_origin: 'Malaga', weeks_ahead: '10', return_days: '4' }, H);
  assert.equal(res.headers.get('location'), '/admin/schedule?added=0');
  assert.equal(W.settings(db2).returnDays, 4);
  // The booking calendar offers every week from Malaga
  const journeys = await (await fetch(`${base}/api/journeys`)).json();
  const mal = journeys.filter(j => j.points[0].l === 'Malaga').map(j => j.points[0].d);
  assert.deepEqual(mal.slice(0, 3), ['2027-06-01', '2027-06-08', '2027-06-15']);
  const mai = journeys.filter(j => j.points[0].l === 'Maidstone').map(j => j.points[0].d);
  assert.deepEqual(mai.slice(0, 3), ['2027-06-05', '2027-06-12', '2027-06-19']);
});

// Calendar, out of service and single departures (Andrew, 21 Dec 2026).
test('schedule calendar: cancel a departure, out of service dates, and stops for later weeks', async (t) => {
  const W = require('../lib/weekly');
  const { db, base, close } = await startServer({ weekly: true });
  t.after(close);
  const login = await post(`${base}/admin/login`, { password: 'pw', next: '/admin' });
  const H = adminHeaders((login.headers.get('set-cookie') || '').split(';')[0]);
  const bookable = async () => (await (await fetch(`${base}/api/journeys`)).json()).map(j => j.code);

  // The calendar shows the month of the first departure, with links to each day
  let text = await (await fetch(`${base}/admin/schedule?month=2027-06`, { headers: H })).text();
  assert.match(text, /June 2027/);
  assert.match(text, /href="\/admin\/schedule\/day\/2027-06-08"/);
  text = await (await fetch(`${base}/admin/schedule/day/2027-06-08`, { headers: H })).text();
  assert.match(text, /Cancel this departure/);
  assert.match(text, /Take the coach out of service/);

  // Cancelling a booked departure asks first and lists the customer; the booking is left alone
  const bk = B.createBooking(db, 'MAL-MAI-2027-06-08', req({ customer: { name: 'Ana Ruiz', email: 'ana@example.com', phone: '07700 900001' } }));
  let res = await post(`${base}/admin/schedule/MAL-MAI-2027-06-08/cancel`, { reason: 'Private hire' }, H);
  assert.equal(res.status, 409);
  text = await res.text();
  assert.match(text, /ana@example.com/);
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-06-08').status, 'open');
  res = await post(`${base}/admin/schedule/MAL-MAI-2027-06-08/cancel`, { reason: 'Private hire', confirm: '1' }, H);
  assert.equal(res.status, 303);
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-06-08').status, 'cancelled');
  assert.notEqual(db.prepare('SELECT status FROM bookings WHERE reference = ?').get(bk.reference).status, 'cancelled');
  assert.ok(!(await bookable()).includes('MAL-MAI-2027-06-08'));
  text = await (await fetch(`${base}/admin/schedule/day/2027-06-08`, { headers: H })).text();
  assert.match(text, /Customers to contact/);
  res = await post(`${base}/admin/schedule/MAL-MAI-2027-06-08/reopen`, {}, H);
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-06-08').status, 'open');

  // Out of service for a week: both departures go, and topping up never adds them back
  res = await post(`${base}/admin/schedule/breaks`, { from: '2027-06-15', to: '2027-06-21', reason: 'repairs', note: 'Annual service' }, H);
  assert.equal(res.status, 303);
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-06-15').status, 'cancelled');
  assert.equal(B.getTripByCode(db, 'MAI-MAL-2027-06-19').status, 'cancelled');
  assert.ok(!(await bookable()).includes('MAL-MAI-2027-06-15'));
  // Booked dates need confirming
  B.createBooking(db, 'MAL-MAI-2027-06-22', req({ customer: { name: 'Ben Hall', email: 'ben@example.com', phone: '07700 900002' } }));
  res = await post(`${base}/admin/schedule/breaks`, { from: '2027-06-22', to: '2027-06-22', reason: 'private_hire' }, H);
  assert.equal(res.status, 409);
  assert.match(await res.text(), /ben@example.com/);
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-06-22').status, 'open');
  // Extra departures can't go in an out of service week
  res = await post(`${base}/admin/schedule/new`, { route: 'south', start: '2027-06-16', status: 'open' }, H);
  assert.match(decodeURIComponent(res.headers.get('location')), /out of service/);
  // Weekly timetable keeps them out, even for weeks not yet added
  const far = W.addBreak(db, { from: '2028-12-01', to: '2028-12-31', reason: 'other', note: 'Winter' });
  W.topUp(db, new Date('2028-01-15T12:00:00Z'));
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM trips WHERE substr(depart_at, 1, 7) = '2028-12'`).get().n, 0);
  text = await (await fetch(`${base}/admin/schedule`, { headers: H })).text();
  assert.match(text, /Annual repairs or servicing: Annual service/);
  // Back in service: cancelled departures reopen, missing weeks are added
  const brk = W.breaks(db).find(b => b.from_date === '2027-06-15');
  res = await post(`${base}/admin/schedule/breaks/${brk.id}/remove`, {}, H);
  assert.equal(B.getTripByCode(db, 'MAL-MAI-2027-06-15').status, 'open');
  W.removeBreak(db, far.id, new Date('2028-01-15T12:00:00Z'));
  assert.ok(db.prepare(`SELECT COUNT(*) AS n FROM trips WHERE substr(depart_at, 1, 7) = '2028-12'`).get().n > 0);

  // Remove a stop (Barcelona) for later weeks: booked weeks are skipped and reported
  const trip = B.getTripByCode(db, 'MAL-MAI-2027-06-29');
  const rows = itin.toRows(trip).filter(r => r.location !== 'Barcelona');
  const body = [];
  for (const r of rows) for (const k of ['date', 'time', 'until', 'location', 'activity']) body.push([k, r[k] || '']);
  body.push(['status', 'open'], ['apply_later', '1']);
  B.createBooking(db, 'MAL-MAI-2027-07-06', req());
  res = await post(`${base}/admin/schedule/MAL-MAI-2027-06-29`, body, H);
  assert.equal(res.status, 303);
  const at = (code) => itin.toRows(B.getTripByCode(db, code)).map(r => r.location);
  assert.ok(!at('MAL-MAI-2027-06-29').includes('Barcelona'));
  assert.ok(!at('MAL-MAI-2027-07-13').includes('Barcelona'));
  assert.ok(at('MAL-MAI-2027-07-06').includes('Barcelona'), 'booked week left alone');
  assert.ok(at('MAL-MAI-2027-06-22').includes('Barcelona'), 'earlier week left alone');
  text = await (await fetch(`${base}${res.headers.get('location')}`, { headers: H })).text();
  assert.match(text, /Not changed because they already have bookings/);
  assert.match(text, /href="\/admin\/schedule\/MAL-MAI-2027-07-06"/);
});

// Overnight hotels (Andrew, 17-18 Dec 2026): a hotel is chosen for each night on the journey, one room
// per booking, summer price 1 May to 31 October, winter otherwise, added to the total.
test('overnight hotels: seasons, which nights a journey includes, price and the booking form', async (t) => {
  const H = require('../public/js/hotels');
  assert.equal(H.season('2027-04-30'), 'winter');
  assert.equal(H.season('2027-05-01'), 'summer');
  assert.equal(H.season('2027-10-31'), 'summer');
  assert.equal(H.season('2027-11-01'), 'winter');
  assert.equal(H.nightPrice(H.find('Castellón de la Plana', 'silken-turcosa'), '2027-12-07'), 5500);
  // The listed price is a single room; a double or twin costs 20% more (Andrew, 18 Dec 2026).
  assert.equal(H.nightPrice(H.find('Clermont-Ferrand', 'kyriad-eco-estaing'), '2027-06-02', 'double'), 6480);
  assert.equal(H.nightPrice(H.find('Clermont-Ferrand', 'kyriad-eco-estaing'), '2027-06-02', 'twin'), 6480);
  assert.equal(H.nightPrice(H.find('castellon de la plana', 'silken-turcosa'), '2027-06-01'), 8600);

  const db = freshDb();
  const trip = B.getTripByCode(db, TRIP);
  const all = H.overnights(itin.datedPoints(trip));
  assert.deepEqual(all, [{ i: 4, location: 'Castellón de la Plana', date: '2027-06-01' }, { i: 8, location: 'Clermont-Ferrand', date: '2027-06-02' }]);
  assert.equal(H.nightsFor(all, 0, 4).length, 0, 'leaving at Castellón: no night with us');
  assert.equal(H.nightsFor(all, 4, 12).length, 1, 'joining at Castellón: only Clermont-Ferrand');

  // The library asks for hotels only when told to (the booking form always does).
  const one = { passengers: [{ name: 'Rae', seat: '2A' }] };
  assert.throws(() => B.createBooking(db, TRIP, req({ ...one, requireHotels: true })), /choose a hotel for your night in Castellón de la Plana/);
  assert.throws(() => B.createBooking(db, TRIP, req({ ...one, requireHotels: true, hotels: { 4: 'nh-mindoro', 8: 'nh-mindoro' } })), /night in Clermont-Ferrand/);
  const b = B.createBooking(db, TRIP, req({ ...one, requireHotels: true, hotels: { 4: 'silken-turcosa', 8: 'ibis-sud-herbet' } }));
  assert.equal(b.total_cents, 40000 + 8600 + 5500);
  assert.deepEqual(b.hotels.map(h => [h.stop, h.hotel_name, h.cents]), [['Castellón de la Plana', 'Silken Turcosa', 8600], ['Clermont-Ferrand', 'ibis Clermont-Ferrand Sud Herbet', 5500]]);
  assert.deepEqual(B.bookingFareLines(b).slice(-2).map(l => l.label), [
    'Silken Turcosa, Castellón de la Plana, night of Tue 1 Jun: 1 single room',
    'ibis Clermont-Ferrand Sud Herbet, Clermont-Ferrand, night of Wed 2 Jun: 1 single room']);
  // Rooms (Andrew, 18 Dec 2026): singles and doubles that sleep everyone, the same each night, each priced per night.
  const three = { passengers: [{ name: 'Al', seat: '3A' }, { name: 'Bo', seat: '3B' }, { name: 'Cy', seat: '3C' }], requireHotels: true, hotels: { 4: 'nh-mindoro', 8: 'kyriad-eco-estaing' } };
  assert.deepEqual(H.defaultRooms(3), { single: 1, double: 1, twin: 0 });
  assert.throws(() => B.createBooking(db, TRIP, req({ ...three, rooms: { single: 0, double: 1 } })), /sleep 2 but 3 people/);
  assert.throws(() => B.createBooking(db, TRIP, req({ ...three, rooms: { single: 3, double: 1 } })), /more rooms than people/);
  assert.ok(B.createBooking(db, TRIP, req({ ...three, passengers: three.passengers.map((p, k) => ({ ...p, seat: `4${'ABC'[k]}` })), rooms: { single: 1, twin: 1 } })));
  const grp = B.createBooking(db, TRIP, req({ ...three, rooms: { single: 1, double: 1 } }));
  assert.equal(grp.total_cents, 3 * 40000 + (7000 + 8400) + (5400 + 6480));
  assert.match(B.bookingFareLines(grp).at(-1).label, /: 1 double room, 1 single room$/);
  // A family can ask for their rooms together (Andrew, 18 Dec 2026): saved and shown on the booking.
  const fam = B.createBooking(db, TRIP, req({ ...three, passengers: three.passengers.map((p, k) => ({ ...p, seat: `5${'ABC'[k]}` })), rooms: { single: 1, double: 1, together: 'yes' } }));
  assert.equal(fam.hotels[0].together, true);
  assert.match(B.bookingFareLines(fam).at(-1).label, /1 double room, 1 single room, together if possible$/);
  const day = B.createBooking(db, TRIP, req({ ...one, passengers: [{ name: 'Day', seat: '2B' }], from_stop: 'Malaga', to_stop: 'Valencia', requireHotels: true }));
  assert.equal(day.hotels.length, 0, 'no overnight, no hotel');

  // The booking page has the hotel step, and the form refuses a journey with a night but no hotel.
  const { base, close } = await startServer();
  t.after(close);
  let res = await fetch(`${base}/trips/${TRIP}`);
  const page = await res.text();
  assert.match(page, /data-step="hotels"/);
  assert.match(page, /name="hotel_4" value="nh-mindoro"/);
  assert.match(page, /name="hotel_8" value="kyriad-eco-estaing"/);
  assert.match(page, /<select name="rooms_double"/);
  assert.ok(page.indexOf('data-step="quote"') < page.indexOf('data-step="hotels"'), 'the hotel step comes after Who\'s travelling');
  const { hotel_8, ...noClermont } = ID0;
  res = await post(`${base}/trips/${TRIP}/book`, { ...noClermont, p0_first: 'Noa', p0_last: 'Hill', p0_seat: '3A', customer_email: 'noa@example.com', payment_mode: 'pay_now' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Please choose a hotel for your night in Clermont-Ferrand/);
});
