// Enquiries + pet travel document uploads + admin review.
// Usage (from server.js):  app.use(require('./enquiries-docs')({ db }))
const express = require('express');
const multer = require('multer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { migrate } = require('./db');
const { createDocumentStore, loadKey } = require('./storage');
const { checklist, documentStatus } = require('./checklist');
const { DOC_TYPES, REQUIREMENTS, PASSENGER_REQUIREMENT, SPECIES, requirementsFor, ENQUIRY_TOPICS, ALLOWED_TYPES, MAX_FILE_BYTES } = require('./config');
const sec = require('./security');
const { esc, page, options, errors, badge } = require('./views');
const P = require('../lib/phone');
const { createEmails, ENQUIRY_STATUS, EMAIL_TOPIC } = require('./emails');
const { mailboxFromEnv } = require('./mailbox');

// What a document is for: the checklist row it was uploaded on, else its type.
const docLabel = (d) => (d.requirement_key === PASSENGER_REQUIREMENT.key ? PASSENGER_REQUIREMENT.label : null) || REQUIREMENTS.find((r) => r.key === d.requirement_key)?.label || DOC_TYPES[d.doc_type]?.label || d.doc_type;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const trim = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const today = () => new Date().toISOString().slice(0, 10);

module.exports = function createEnquiriesDocsRouter({
  db,
  uploadDir = process.env.UPLOAD_DIR || path.join(process.cwd(), 'data', 'uploads'),
  secret = process.env.SESSION_SECRET,
  adminPassword = process.env.ADMIN_PASSWORD,
  secureCookies = process.env.NODE_ENV === 'production',
  notify = (event, data) => console.log(`[enquiries-docs] ${event}`, data),
  // (booking) => 'to_gb' (into the UK), 'to_eu' (UK to Spain/France), 'eu_internal'
  // (Spain <-> France) or 'domestic'. The booking
  // module knows the trip; anything else shows the fuller Spain-to-UK list.
  travelDirection = () => null,
  // My account integration (owned by the booking module): (req) => bookings
  // the signed-in account or guest session owns. Customers without a session
  // can still reach a booking with its reference + email.
  currentBookings = () => [],
  accountHome = '/account',
  accountUrl = () => accountHome, // (reference) => that booking's My account page
  // (booking) => { trip_code, travel_date, from_stop, to_stop }: the booking module
  // knows the trip; this fills the document index's travel day.
  travelInfo = () => ({}),
  // (booking) => [{ id, name }]: passengers who must upload a passport or ID photo for this journey.
  passengersNeedingId = () => [],
  documentKey = process.env.DOCUMENT_KEY, // encrypts every uploaded file (storage.js)
  // The bookings@ mailbox (mailbox.js): read for replies, used to send. null = not connected.
  mailbox = mailboxFromEnv(),
  mailPollMinutes = Number(process.env.MAIL_POLL_MINUTES || 2),
} = {}) {
  if (!db) throw new Error('createEnquiriesDocsRouter needs { db }');
  if (!secret) {
    if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET must be set in production');
    secret = crypto.randomBytes(32).toString('hex');
    console.warn('[enquiries-docs] SESSION_SECRET not set; using a random one (sessions reset on restart)');
  }
  migrate(db);
  const emails = createEmails({ db, mailbox });
  // Enquiries from before references existed get one now.
  for (const e of db.prepare('SELECT id FROM enquiries WHERE reference IS NULL').all()) {
    db.prepare('UPDATE enquiries SET reference = ? WHERE id = ?').run(emails.newEnquiryReference(), e.id);
  }
  emails.start(mailPollMinutes);
  const topicLabel = (t) => (t === 'email' ? EMAIL_TOPIC : ENQUIRY_TOPICS[t] || t);
  const store = createDocumentStore({ uploadDir, key: loadKey({ documentKey, uploadDir, production: process.env.NODE_ENV === 'production' }) });

  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '50kb' });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 10 } });
  const slow = sec.rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });

  router.use('/enquiries-docs/static', express.static(path.join(__dirname, 'static'), { maxAge: '1h' }));
  router.use(sec.sameOrigin);

  // Passport and ID uploads name the passenger (booking module's table; absent when this module runs alone).
  const hasPassengers = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'booking_passengers'").get();
  const PAX_JOIN = hasPassengers ? 'LEFT JOIN booking_passengers bp ON bp.id = d.passenger_id' : '';
  const PAX_NAME = hasPassengers ? 'bp.name' : 'NULL';
  const q = {
    insertEnquiry: db.prepare(`INSERT INTO enquiries (name,email,phone,pet_name,pet_species,pet_breed,pet_weight_kg,origin,destination,travel_date,topic,message,reference,booking_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    findBooking: db.prepare(`SELECT * FROM bookings WHERE reference = ? COLLATE NOCASE AND lower(customer_email) = lower(?)`),
    bookingById: db.prepare(`SELECT * FROM bookings WHERE id = ?`),
    bookingByRef: db.prepare(`SELECT * FROM bookings WHERE reference = ? COLLATE NOCASE`),
    // Skip dogs removed from a booking (the booking module sets active = 0).
    dogs: db.prepare(`SELECT * FROM booking_dogs WHERE booking_id = ?${
      db.prepare(`SELECT 1 FROM pragma_table_info('booking_dogs') WHERE name = 'active'`).get() ? ' AND active = 1' : ''} ORDER BY id`),
    docsForBooking: db.prepare(`SELECT * FROM pet_documents WHERE booking_id = ? ORDER BY uploaded_at DESC, id DESC`),
    insertDoc: db.prepare(`INSERT INTO pet_documents (booking_id,booking_dog_id,doc_type,original_name,stored_name,mime_type,size_bytes,sha256,expires_on,customer_note,requirement_key,passenger_id,encrypted)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)`),
    doc: db.prepare(`SELECT d.*, b.reference, b.customer_name, b.customer_email, g.name AS dog_name, ${PAX_NAME} AS passenger_name
      FROM pet_documents d JOIN bookings b ON b.id = d.booking_id LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id
      ${PAX_JOIN} WHERE d.id = ?`),
    event: db.prepare(`INSERT INTO pet_document_events (document_id, actor, action, note) VALUES (?,?,?,?)`),
    events: db.prepare(`SELECT * FROM pet_document_events WHERE document_id = ? ORDER BY id`),
    review: db.prepare(`UPDATE pet_documents SET status = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?`),
    enquiries: db.prepare(`SELECT * FROM enquiries WHERE (? = 'all' OR status = ?) ORDER BY created_at DESC, id DESC LIMIT 200`),
    enquiry: db.prepare(`SELECT * FROM enquiries WHERE id = ?`),
    updateEnquiry: db.prepare(`UPDATE enquiries SET status = ?, admin_note = ?, updated_at = datetime('now') WHERE id = ?`),
    // pet_name in the index is who the file is for: the pet, or the passenger for a passport or ID.
    indexRows: db.prepare(`SELECT d.id, d.booking_id, b.customer_name, b.customer_email, coalesce(g.name, ${PAX_NAME}) AS pet_name, ${
      db.prepare(`SELECT 1 FROM pragma_table_info('booking_dogs') WHERE name = 'species'`).get() ? 'g.species' : 'NULL'} AS pet_species
      FROM pet_documents d JOIN bookings b ON b.id = d.booking_id
      LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id ${PAX_JOIN} WHERE (? IS NULL OR d.booking_id = ?)`),
    setIndex: db.prepare(`UPDATE pet_documents SET customer_name = ?, customer_email = ?, pet_name = ?, pet_species = ?, trip_code = ?, travel_date = ?,
      from_stop = ?, to_stop = ?, direction = ? WHERE id = ?`),
  };

  // ---------- Document index ----------
  // Copies who, which pet and which travel day onto each document row, so staff
  // can find every file by customer, pet or day. Run at start-up, after each
  // upload and before the admin list (bookings can move to another coach).
  function refreshIndex(bookingId = null) {
    const bookings = new Map();
    for (const r of q.indexRows.all(bookingId, bookingId)) {
      if (!bookings.has(r.booking_id)) {
        const b = q.bookingById.get(r.booking_id);
        let info = {}, dir = null;
        try { info = travelInfo(b) || {}; dir = travelDirection(b); } catch (e) { console.warn('[enquiries-docs] travel info failed', e.message); }
        bookings.set(r.booking_id, { info, dir });
      }
      const { info, dir } = bookings.get(r.booking_id);
      q.setIndex.run(r.customer_name ?? null, r.customer_email ?? null, r.pet_name ?? null, r.pet_species ?? null, info.trip_code ?? null, info.travel_date ?? null,
        info.from_stop ?? null, info.to_stop ?? null, dir ?? null, r.id);
    }
  }

  // Files uploaded before encryption: encrypt them and file them by booking and pet.
  function encryptOldFiles() {
    const old = db.prepare(`SELECT d.*, b.reference, g.name AS pet_name_now FROM pet_documents d JOIN bookings b ON b.id = d.booking_id
      LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id WHERE d.encrypted = 0`).all();
    for (const d of old) {
      try {
        const buf = store.read(d);
        if (!buf) { console.warn(`[enquiries-docs] document ${d.id}: file ${d.stored_name} is missing`); continue; }
        const rel = store.save(buf, { reference: d.reference, petId: d.booking_dog_id, petName: d.pet_name_now, docType: d.requirement_key || d.doc_type, ext: ALLOWED_TYPES[d.mime_type] || 'bin', when: new Date(`${d.uploaded_at}Z`) });
        db.prepare('UPDATE pet_documents SET stored_name = ?, encrypted = 1 WHERE id = ?').run(rel, d.id);
        fs.rmSync(store.abs(d.stored_name), { force: true });
        q.event.run(d.id, 'system', 'encrypted', `moved to ${rel}`);
      } catch (e) { console.warn(`[enquiries-docs] could not encrypt document ${d.id}: ${e.message}`); }
    }
  }
  encryptOldFiles();
  refreshIndex();

  // A name that says what the file is, for downloads: 2027-06-01 CT-ABC123 Bella - Rabies vaccination.pdf
  const friendlyName = (d) => [d.travel_date, d.reference, d.pet_name || d.dog_name || d.passenger_name || 'All pets'].filter(Boolean).join(' ')
    + ` - ${docLabel(d).split(':')[0]}.${ALLOWED_TYPES[d.mime_type] || 'bin'}`;

  // ---------- Enquiries ----------

  const enquiryForm = (v = {}, errs = []) => page('Enquire', `
    <h1>Make an enquiry</h1>
    <p class="lead">Tell us about your pet and your trip. We usually reply within one working day.</p>
    ${errors(errs)}
    <form method="post" action="/enquire" class="card">
      <fieldset><legend>About you</legend>
        <label>Your name *<input name="name" required maxlength="120" value="${esc(v.name)}" autocomplete="name"></label>
        <label>Email *<input type="email" name="email" required maxlength="200" value="${esc(v.email)}" autocomplete="email"></label>
        ${P.fieldHtml({ name: 'phone', cc: v.phone_cc, number: v.phone })}
      </fieldset>
      <fieldset><legend>About your pet</legend>
        <label>Pet's name<input name="pet_name" maxlength="80" value="${esc(v.pet_name)}"></label>
        <label>Type of animal<select name="pet_species"><option value="">Choose</option>${options(SPECIES, v.pet_species)}</select></label>
        <label>Breed<input name="pet_breed" maxlength="80" value="${esc(v.pet_breed)}"></label>
        <label>Weight (kg)<input type="number" name="pet_weight_kg" min="0" max="120" step="0.1" value="${esc(v.pet_weight_kg)}"></label>
      </fieldset>
      <fieldset><legend>Your trip</legend>
        <label>Travelling from<input name="origin" maxlength="120" value="${esc(v.origin)}"></label>
        <label>Travelling to<input name="destination" maxlength="120" value="${esc(v.destination)}"></label>
        <label>Approximate date<input type="date" name="travel_date" value="${esc(v.travel_date)}"></label>
      </fieldset>
      <label>What's it about? *<select name="topic" required>${options(ENQUIRY_TOPICS, v.topic)}</select></label>
      <label>Booking reference, if you've already booked<input name="booking_ref" maxlength="12" placeholder="CT-ABC123" value="${esc(v.booking_ref)}" autocapitalize="characters"></label>
      <label>Your message *<textarea name="message" required maxlength="4000" rows="6">${esc(v.message)}</textarea></label>
      <label class="hp" aria-hidden="true">Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label>
      <button type="submit">Send enquiry</button>
    </form>`);

  router.get('/enquire', (req, res) => res.send(enquiryForm({ topic: req.query.topic, booking_ref: trim(req.query.ref, 12).toUpperCase() })));

  router.post('/enquire', slow, form, (req, res) => {
    const b = req.body || {};
    if (b.website) return res.redirect(303, '/enquire/thanks'); // honeypot: silently drop bots
    const v = {
      name: trim(b.name, 120), email: trim(b.email, 200).toLowerCase(), phone: trim(b.phone, 40), phone_cc: trim(b.phone_cc, 5),
      pet_name: trim(b.pet_name, 80), pet_species: SPECIES[trim(b.pet_species, 10)] ? trim(b.pet_species, 10) : '', pet_breed: trim(b.pet_breed, 80), pet_weight_kg: trim(b.pet_weight_kg, 10),
      origin: trim(b.origin, 120), destination: trim(b.destination, 120), travel_date: trim(b.travel_date, 10),
      topic: trim(b.topic, 20), message: trim(b.message, 4000), booking_ref: trim(b.booking_ref, 12).toUpperCase(),
    };
    const errs = [];
    const tel = P.normalize(v.phone_cc, v.phone);
    if (!tel.ok) errs.push(tel.error);
    if (!v.name) errs.push('Please enter your name.');
    if (!EMAIL_RE.test(v.email)) errs.push('Please enter a valid email address.');
    if (!ENQUIRY_TOPICS[v.topic]) errs.push('Please choose what your enquiry is about.');
    if (v.message.length < 10) errs.push('Please write a message of at least 10 characters.');
    if (v.travel_date && !DATE_RE.test(v.travel_date)) errs.push('Please enter the date as YYYY-MM-DD.');
    const weight = v.pet_weight_kg === '' ? null : Number(v.pet_weight_kg);
    if (weight !== null && !(weight >= 0 && weight <= 120)) errs.push('Please enter a weight between 0 and 120 kg.');
    // A booking reference that matches the customer's email becomes the enquiry's reference,
    // so the conversation is filed on the booking too. Otherwise the enquiry gets its own.
    const booking = v.booking_ref ? q.findBooking.get(v.booking_ref, v.email) : null;
    if (v.booking_ref && !booking) errs.push(`We couldn't find booking ${v.booking_ref} for ${v.email}. Please check the reference, use the email you booked with, or leave the reference empty.`);
    if (errs.length) return res.status(400).send(enquiryForm(v, errs));
    const reference = booking ? booking.reference : emails.newEnquiryReference();
    const r = q.insertEnquiry.run(v.name, v.email, tel.value || null, v.pet_name || null, v.pet_species || null, v.pet_breed || null, weight,
      v.origin || null, v.destination || null, v.travel_date || null, v.topic, v.message, reference, booking ? booking.id : null);
    const id = Number(r.lastInsertRowid);
    notify('enquiry.created', { id, reference, email: v.email, topic: v.topic });
    emails.enquiryReceived(q.enquiry.get(id), ENQUIRY_TOPICS[v.topic]).catch((e) => console.warn('[enquiries-docs]', e.message));
    res.redirect(303, `/enquire/thanks?ref=${encodeURIComponent(reference)}`);
  });

  router.get('/enquire/thanks', (req, res) => {
    const ref = emails.findReference(req.query.ref);
    res.send(page('Thank you', `
    <h1>Thank you</h1><p class="lead">We've received your enquiry and will be in touch soon.</p>
    ${ref ? `<p>Your reference is <strong>${esc(ref)}</strong>.${emails.mailbox ? " We've emailed you a copy." : ''} If you write to us about it, please keep ${esc(ref)} in the subject line.</p>` : ''}
    <p><a href="/">Back to the home page</a></p>`));
  });

  // ---------- Customer document uploads ----------

  // Booking unlocked with reference + email on this device (cookie).
  const lookupBooking = (req) => {
    const t = sec.verify(secret, sec.parseCookies(req.headers.cookie).ct_docs);
    return t && t.kind === 'booking' ? q.bookingById.get(t.bid) : null;
  };
  const sessionBookings = (req) => { try { return currentBookings(req) || []; } catch { return []; } };
  const viaAccount = (req, booking) => sessionBookings(req).some((b) => b.id === booking.id);
  const canAccess = (req, booking) => Boolean(booking) && (viaAccount(req, booking) || lookupBooking(req)?.id === booking.id);
  const byReference = (ref) => q.bookingByRef.get(String(ref || '').toUpperCase());
  const bookingUrl = (booking) => `/documents/booking/${encodeURIComponent(booking.reference)}`;
  // Only same-site paths, so returnTo can't send people to another website.
  const safeReturn = (v) => (typeof v === 'string' && /^\/(?!\/)[\w\-/?=&.%#]*$/.test(v) ? v : null);

  const lookupForm = (v = {}, errs = []) => page('Upload documents', `
    <h1>Upload your pet's travel documents</h1>
    <p class="lead">Enter your booking reference and the email you booked with.</p>
    ${errors(errs)}
    <form method="post" action="/documents/lookup" class="card narrow">
      <label>Booking reference<input name="reference" required maxlength="20" placeholder="CT-XXXXXX" value="${esc(v.reference)}" autocapitalize="characters"></label>
      <label>Email<input type="email" name="email" required maxlength="200" value="${esc(v.email)}" autocomplete="email"></label>
      <button type="submit">Continue</button>
    </form>`);

  router.get('/documents', (req, res) => {
    const mine = sessionBookings(req).filter((b) => b.status !== 'cancelled');
    if (mine.length === 1) return res.redirect(303, bookingUrl(mine[0]));
    if (mine.length > 1) {
      return res.set('Cache-Control', 'no-store').send(page('Upload documents', `
        <h1>Upload your pet's travel documents</h1><p class="lead">Choose a booking.</p>
        <ul class="booking-list">${mine.map((b) => `<li><a class="card" href="${bookingUrl(b)}"><strong>${esc(b.reference)}</strong></a></li>`).join('')}</ul>
        <p><a href="${esc(accountHome)}">Back to My account</a></p>`));
    }
    const cookieBooking = lookupBooking(req);
    if (cookieBooking) return res.redirect(303, bookingUrl(cookieBooking));
    res.send(lookupForm());
  });

  router.post('/documents/lookup', slow, form, (req, res) => {
    const reference = trim(req.body?.reference, 20).toUpperCase();
    const email = trim(req.body?.email, 200);
    const booking = reference && email ? q.findBooking.get(reference, email) : null;
    if (!booking || booking.status === 'cancelled') {
      return res.status(404).send(lookupForm({ reference, email }, ["We couldn't find an active booking with that reference and email."]));
    }
    res.set('Set-Cookie', sec.cookie('ct_docs', sec.sign(secret, { kind: 'booking', bid: booking.id }, 2 * 3600), { maxAge: 2 * 3600, secure: secureCookies }));
    res.redirect(303, bookingUrl(booking));
  });

  router.post('/documents/signout', (req, res) => {
    res.set('Set-Cookie', sec.cookie('ct_docs', '', { maxAge: 0, secure: secureCookies }));
    res.redirect(303, '/documents');
  });

  // Checklist, upload form and uploaded list as an HTML fragment, so the
  // My account booking page can embed it. returnTo: where to go after upload.
  const STATUS_TEXT = { missing: 'Needed', pending: 'Pending review', approved: 'Approved', rejected: 'Please re-upload' };
  const statusBadge = (st) => `<span class="badge ${esc(st)}">${STATUS_TEXT[st] || esc(st)}</span>`;
  const ACCEPT = '.pdf,.jpg,.jpeg,.png,.heic,application/pdf,image/*';
  const EXTRA_TYPES = Object.fromEntries(['vet_letter', 'vaccination_record', 'other'].map((k) => [k, DOC_TYPES[k]]));

  // One row per requirement per pet: what's needed and the proof to show, an
  // Upload button (picking a file sends it straight away; phones offer the
  // camera), the file on record, and its status.
  const RANK = { approved: 3, pending: 2, rejected: 1 };
  // Each passenger who must show ID on this journey, with the best file on their row (newest first).
  function passengerIdStatus(booking, docs = q.docsForBooking.all(booking.id)) {
    let people = [];
    try { people = passengersNeedingId(booking) || []; } catch (e) { console.warn('[enquiries-docs] passengers failed', e.message); }
    return people.map((passenger) => {
      const best = docs.filter((d) => d.superseded_by == null && d.passenger_id === passenger.id && d.requirement_key === PASSENGER_REQUIREMENT.key)
        .sort((a, b) => (RANK[b.status] || 0) - (RANK[a.status] || 0) || b.id - a.id)[0];
      return { passenger, item: { ...PASSENGER_REQUIREMENT, status: best ? best.status : 'missing', doc: best || null } };
    });
  }

  function documentsPanel(booking, { returnTo } = {}) {
    const dogs = q.dogs.all(booking.id);
    const docs = q.docsForBooking.all(booking.id);
    const dogName = (id) => dogs.find((d) => d.id === id)?.name || 'All pets';
    const direction = travelDirection(booking);
    const action = `${bookingUrl(booking)}/upload`;
    const ret = safeReturn(returnTo) ? `<input type="hidden" name="returnTo" value="${esc(returnTo)}">` : '';
    // who: { id, name, field } where field is booking_dog_id (a pet) or passenger_id (a traveller's passport or ID).
    const row = (pet, i, field = 'booking_dog_id') => `<li class="req-row" id="req-${field === 'passenger_id' ? 'p' : ''}${pet.id}-${esc(i.key)}">
        <div class="req-what"><strong>${esc(i.label)}</strong>
          <small class="proof">${esc(i.proof)}</small><small class="hint">${esc(i.hint)}</small></div>
        <form class="req-upload" method="post" action="${action}" enctype="multipart/form-data">${ret}
          <input type="hidden" name="requirement" value="${esc(i.key)}"><input type="hidden" name="${field}" value="${pet.id}">
          <label class="upload-btn">${i.doc ? 'Replace' : 'Upload'}<span class="visually-hidden"> ${esc(i.label)} for ${esc(pet.name)}</span>
            <input type="file" name="file" accept="${ACCEPT}" required onchange="this.form.requestSubmit ? this.form.requestSubmit() : this.form.submit()"></label>
          <noscript><button type="submit">Send</button></noscript>
          <span class="file-name">${i.doc ? `<a href="/documents/file/${i.doc.id}" target="_blank" rel="noopener">${esc(i.doc.original_name)}</a>` : '<span class="muted">No file yet</span>'}</span>
        </form>
        <div class="req-status">${statusBadge(i.status)}${i.status === 'rejected' && i.doc?.review_note ? `<div class="note">${esc(i.doc.review_note)}</div>` : ''}</div>
      </li>`;
    const lists = checklist(dogs, docs, direction).map(({ pet, items }) => `
      <div class="card pet-docs"><h3>${esc(pet.name)}</h3><ul class="req-list">${items.map((i) => row(pet, i)).join('')}</ul></div>`).join('');
    // Passports and ID cards: one row per passenger whose journey checks ID.
    const people = passengerIdStatus(booking, docs);
    const idLists = people.map(({ passenger, item }) => `
      <div class="card pet-docs"><h3>${esc(passenger.name)}</h3><ul class="req-list">${row(passenger, item, 'passenger_id')}</ul></div>`).join('');
    const intro = !dogs.length
      ? '<p class="muted">There are no pets on this booking, so no documents are needed.</p>'
      : direction === 'domestic'
        ? '<p class="muted">This trip stays within one country, so no travel documents are needed. You can still send anything you would like us to see below.</p>'
        : `<p class="muted">${{ to_eu: 'You are travelling from the UK to Spain or France.', eu_internal: 'You are travelling between Spain and France.' }[direction] || 'You are travelling from Spain or France to the UK.'}
        For each item, tap Upload and choose a photo or scan of the proof, or take a photo with your phone. Your pet's passport often shows several items,
        so the same page can count more than once. We check every document before the journey, and your boarding pass is issued once everything is approved.</p>`;
    const whoName = (d) => (d.passenger_id ? (people.find((x) => x.passenger.id === d.passenger_id)?.passenger.name || 'Passenger') : dogName(d.booking_dog_id));
    const rows = docs.map((d) => `<tr>
        <td data-label="File" class="file"><a href="/documents/file/${d.id}" target="_blank" rel="noopener">${esc(d.original_name)}</a>${d.uploaded_by === 'admin' ? ' <small class="muted">(added by Companion Travel)</small>' : ''}</td>
        <td data-label="Type">${esc(docLabel(d))}</td><td data-label="For">${esc(whoName(d))}</td>
        <td data-label="Status">${d.superseded_by ? '<span class="badge replaced">Replaced</span>' : statusBadge(d.status)}${d.review_note ? `<div class="note">${esc(d.review_note)}</div>` : ''}</td></tr>`).join('');
    return `<section class="ed-docs" id="ed-docs">
      ${idLists ? `<h2>Passports and ID</h2>${idLists}` : ''}
      ${dogs.length || !idLists ? `<h2>Pet documents</h2>
      ${intro}` : ''}
      ${dogs.length && direction !== 'domestic' ? lists : ''}
      <details class="card extra-upload"${dogs.length && direction !== 'domestic' ? '' : ' open'}><summary>Send something else (vet letter, other vaccinations)</summary>
        <form method="post" action="${action}" enctype="multipart/form-data">${ret}
          <label>What is it?<select name="doc_type" required>${options(EXTRA_TYPES)}</select></label>
          ${dogs.length > 1 ? `<label>Which pet?<select name="booking_dog_id"><option value="">All pets on this booking</option>${dogs.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></label>`
            : dogs.length === 1 ? `<input type="hidden" name="booking_dog_id" value="${dogs[0].id}">` : ''}
          <label>Note for Andrew<input name="customer_note" maxlength="500"></label>
          <label>File (PDF or photo, up to 10 MB)<input type="file" name="file" required accept="${ACCEPT}"></label>
          <button type="submit">Send</button>
        </form>
      </details>
      ${docs.length ? `<details class="all-uploads"><summary>All files you've sent (${docs.length})</summary>
        <div class="table-wrap"><table class="stack"><thead><tr><th>File</th><th>Type</th><th>For</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : ''}
      </section>`;
  }

  function bookingPage(req, booking, { errs = [], ok } = {}) {
    const back = viaAccount(req, booking)
      ? `<a href="${esc(typeof accountUrl === 'function' ? accountUrl(booking.reference) : accountUrl)}">Back to My account</a>`
      : '<form method="post" action="/documents/signout"><button class="link">Not you? Sign out</button></form>';
    return page('Your documents', `
      <div class="row"><h1>Documents for <span class="nowrap">${esc(booking.reference)}</span></h1>${back}</div>
      ${ok ? `<div class="alert ok" role="status">${esc(ok)}</div>` : ''}${errors(errs)}
      ${documentsPanel(booking)}`);
  }

  // Old link shape: go to the booking unlocked on this device.
  router.get('/documents/booking', (req, res) => {
    const booking = lookupBooking(req);
    res.redirect(303, booking ? bookingUrl(booking) : '/documents');
  });

  router.get('/documents/booking/:reference', (req, res) => {
    const booking = byReference(req.params.reference);
    if (!canAccess(req, booking)) return res.redirect(303, '/documents');
    res.set('Cache-Control', 'no-store').send(bookingPage(req, booking, { ok: req.query.uploaded ? 'Thanks, your document was uploaded and is waiting for review.' : undefined }));
  });

  router.post('/documents/booking/:reference/upload', (req, res, next) => {
    const booking = byReference(req.params.reference);
    if (!canAccess(req, booking)) return res.redirect(303, '/documents');
    upload.single('file')(req, res, (err) => {
      if (err) {
        const msg = err.code === 'LIMIT_FILE_SIZE' ? 'That file is larger than 10 MB. Please upload a smaller scan or photo.' : 'The upload failed. Please try again.';
        return res.status(400).send(bookingPage(req, booking, { errs: [msg] }));
      }
      try { handleUpload(booking, req, res); } catch (e) { next(e); }
    });
  });

  // Mark older files on the same checklist row (same booking, pet and row) as replaced by newId.
  // `also` is a specific document to replace even when it has no row (staff replacing an extra file).
  function supersede(row, newId, actor, also = null) {
    const older = row.requirement_key
      ? db.prepare(`SELECT id FROM pet_documents WHERE booking_id = ? AND booking_dog_id IS ? AND passenger_id IS ? AND requirement_key = ? AND id <> ? AND superseded_by IS NULL`)
        .all(row.booking_id, row.booking_dog_id, row.passenger_id ?? null, row.requirement_key, newId).map((o) => o.id)
      : [];
    if (also && !older.includes(also)) older.push(also);
    for (const oid of older) {
      db.prepare('UPDATE pet_documents SET superseded_by = ? WHERE id = ?').run(newId, oid);
      q.event.run(oid, actor, 'replaced', `by document ${newId}`);
    }
  }

  function handleUpload(booking, req, res) {
    const b = req.body || {};
    const errs = [];
    const expires = trim(b.expires_on, 10);
    const dogId = b.booking_dog_id ? Number(b.booking_dog_id) : null;
    const dogs = q.dogs.all(booking.id);
    const pet = dogs.find((d) => d.id === dogId);
    if (dogId !== null && !pet) errs.push('Please choose a pet on this booking.');
    const passengerId = b.passenger_id ? Number(b.passenger_id) : null;
    const passenger = passengerId !== null ? passengerIdStatus(booking).find((x) => x.passenger.id === passengerId)?.passenger : null;
    if (passengerId !== null && !passenger) errs.push('That passenger does not need to upload ID for this journey.');
    // Uploaded from a checklist row: the row decides the document type.
    let docType = trim(b.doc_type, 40);
    let requirementKey = null;
    if (b.requirement && passenger) {
      if (b.requirement !== PASSENGER_REQUIREMENT.key) errs.push('Please choose a document type.');
      else { requirementKey = PASSENGER_REQUIREMENT.key; docType = 'passenger_id'; }
    } else if (b.requirement) {
      const r = pet && requirementsFor(travelDirection(booking), pet.species).find((x) => x.key === b.requirement);
      if (!r) errs.push('That document is not needed for this pet.');
      else { requirementKey = r.key; docType = r.accepts[0]; }
    }
    if (!DOC_TYPES[docType]) errs.push('Please choose a document type.');
    if (expires && !DATE_RE.test(expires)) errs.push('Please enter the expiry date as YYYY-MM-DD.');
    else if (expires && expires < today()) errs.push('That document has already expired. Please upload a current one.');
    const file = req.file;
    const mime = file ? sec.sniffMime(file.buffer) : null;
    if (!file || !file.size) errs.push('Please choose a file to upload.');
    else if (!mime || !ALLOWED_TYPES[mime]) errs.push('Please upload a PDF, JPG, PNG or HEIC file.');
    if (errs.length) return res.status(400).send(bookingPage(req, booking, { errs }));

    // Encrypted, outside any public folder, filed by booking and pet (storage.js); never under the customer's file name.
    const stored = store.save(file.buffer, { reference: booking.reference, petId: pet?.id, petName: pet?.name, passengerId: passenger?.id, passengerName: passenger?.name, docType: requirementKey || docType, ext: ALLOWED_TYPES[mime] });
    const sha = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const original = path.basename(file.originalname || 'document').replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'document';
    const r = q.insertDoc.run(booking.id, passenger ? null : dogId, docType, original, stored, mime, file.size, sha, expires || null, trim(b.customer_note, 500) || null, requirementKey, passenger?.id ?? null);
    const id = Number(r.lastInsertRowid);
    // Uploaded on a checklist row: this file replaces earlier ones on the same row for the same pet
    // (kept for the record, marked replaced, out of the review queue). Extra files (vet letters) just add up.
    if (requirementKey) supersede({ booking_id: booking.id, booking_dog_id: passenger ? null : dogId, passenger_id: passenger?.id ?? null, requirement_key: requirementKey }, id, `customer:${booking.customer_email}`);
    refreshIndex(booking.id);
    q.event.run(id, `customer:${booking.customer_email}`, 'uploaded', null);
    notify('document.uploaded', { id, booking: booking.reference, type: docType });
    const back = safeReturn(b.returnTo);
    const anchor = requirementKey ? (passenger ? `#req-p${passenger.id}-${requirementKey}` : `#req-${dogId}-${requirementKey}`) : '#ed-docs';
    const base = back ? back.split('#')[0] : bookingUrl(booking);
    res.redirect(303, `${base}${base.includes('?') ? '&' : '?'}uploaded=1${anchor}`);
  }

  function sendFile(res, doc) {
    let buf;
    try { buf = store.read(doc); } catch (e) {
      console.error(`[enquiries-docs] ${e.message}`);
      return res.status(500).send('This file could not be opened (wrong key or damaged file).');
    }
    if (!buf) return res.status(404).send('File missing.');
    const name = friendlyName(doc);
    res.set({
      'Content-Type': doc.mime_type,
      'Content-Disposition': `${doc.mime_type === 'image/heic' ? 'attachment' : 'inline'}; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    res.send(buf);
  }

  router.get('/documents/file/:id', (req, res) => {
    const doc = q.doc.get(Number(req.params.id));
    if (!doc || !canAccess(req, q.bookingById.get(doc.booking_id))) return res.status(404).send('Not found.');
    sendFile(res, doc);
  });

  // ---------- Admin ----------

  const isAdmin = (req) => { const t = sec.verify(secret, sec.parseCookies(req.headers.cookie).ct_admin); return t && t.kind === 'admin'; };
  const requireAdmin = (req, res, next) => (isAdmin(req) ? next() : res.redirect(303, `/admin/login?next=${encodeURIComponent(req.originalUrl)}`));
  const safeNext = (n) => (typeof n === 'string' && /^\/admin\/[\w\-/?=&.%]*$/.test(n) ? n : '/admin/documents');

  const loginPage = (next, err) => page('Admin sign in', `
    <h1>Admin sign in</h1>${err ? errors([err]) : ''}
    ${adminPassword ? '' : errors(['ADMIN_PASSWORD is not set on the server, so admin sign-in is disabled.'])}
    <form method="post" action="/admin/login" class="card narrow">
      <input type="hidden" name="next" value="${esc(next)}">
      <label>Password<input type="password" name="password" required autocomplete="current-password"></label>
      <button type="submit">Sign in</button></form>`);

  router.get('/admin/login', (req, res) => res.send(loginPage(safeNext(req.query.next))));
  router.post('/admin/login', slow, form, (req, res) => {
    const next = safeNext(req.body?.next);
    if (!sec.passwordMatches(req.body?.password || '', adminPassword)) return res.status(401).send(loginPage(next, 'Incorrect password.'));
    res.set('Set-Cookie', sec.cookie('ct_admin', sec.sign(secret, { kind: 'admin' }, 8 * 3600), { maxAge: 8 * 3600, secure: secureCookies }));
    res.redirect(303, next);
  });
  router.post('/admin/logout', (req, res) => {
    res.set('Set-Cookie', sec.cookie('ct_admin', '', { maxAge: 0, secure: secureCookies }));
    res.redirect(303, '/admin/login');
  });

  const STATUS_TABS = (base, current, list) => `<nav class="tabs">${list.map((s) => `<a href="${base}?status=${s}"${s === current ? ' aria-current="page"' : ''}>${s.replace('_', ' ')}</a>`).join('')}</nav>`;

  // The document index: every file by travel day, booking, customer, pet and type.
  router.get('/admin/documents', requireAdmin, (req, res) => {
    refreshIndex();
    const status = ['pending', 'approved', 'rejected', 'all'].includes(req.query.status) ? req.query.status : 'pending';
    const day = DATE_RE.test(req.query.day || '') ? req.query.day : '';
    const type = DOC_TYPES[req.query.type] ? req.query.type : '';
    const find = trim(req.query.q, 80);
    const like = `%${find.toLowerCase()}%`;
    const rows = db.prepare(`SELECT d.*, b.reference, coalesce(d.customer_name, b.customer_name) AS customer_name, g.name AS dog_name, ${PAX_NAME} AS passenger_name FROM pet_documents d
      JOIN bookings b ON b.id = d.booking_id LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id ${PAX_JOIN}
      WHERE (? = 'all' OR (d.status = ? AND d.superseded_by IS NULL)) AND (? = '' OR d.travel_date = ?) AND (? = '' OR d.doc_type = ?)
        AND (? = '' OR lower(b.reference) LIKE ? OR lower(coalesce(d.customer_name, '')) LIKE ? OR lower(coalesce(d.customer_email, '')) LIKE ? OR lower(coalesce(d.pet_name, '')) LIKE ?)
      ORDER BY d.travel_date IS NULL, d.travel_date, b.reference, d.pet_name IS NULL, d.pet_name, d.uploaded_at, d.id LIMIT 500`)
      .all(status, status, day, day, type, type, find, like, like, like, like);
    const days = db.prepare(`SELECT travel_date, count(*) n FROM pet_documents WHERE travel_date IS NOT NULL GROUP BY travel_date ORDER BY travel_date`).all();
    const keep = (extra) => { const p = new URLSearchParams({ status, ...(day && { day }), ...(type && { type }), ...(find && { q: find }), ...extra }); return `/admin/documents?${p}`; };
    const tabs = `<nav class="tabs">${['pending', 'approved', 'rejected', 'all'].map((s) => `<a href="${esc(keep({ status: s }))}"${s === status ? ' aria-current="page"' : ''}>${s}</a>`).join('')}</nav>`;
    const niceDay = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'No travel day');
    let lastDay;
    const body = rows.map((d) => {
      const head = d.travel_date !== lastDay ? `<tr class="group"><th colspan="7" scope="colgroup">${esc(niceDay(d.travel_date))}${d.trip_code ? ` · ${esc(d.trip_code)}` : ''}</th></tr>` : '';
      lastDay = d.travel_date;
      return `${head}<tr><td data-label="Booking"><a href="/admin/documents?${esc(new URLSearchParams({ status: 'all', q: d.reference }))}">${esc(d.reference)}</a>${d.from_stop ? `<br><small>${esc(d.from_stop)} to ${esc(d.to_stop)}</small>` : ''}</td>
        <td data-label="Customer">${esc(d.customer_name)}</td><td data-label="For">${esc(d.pet_name || d.dog_name || d.passenger_name || 'All pets')}</td>
        <td data-label="Document" class="primary"><a href="/admin/documents/${d.id}">${esc(docLabel(d))}</a></td>
        <td data-label="Status">${d.superseded_by ? '<span class="badge replaced">Replaced</span>' : badge(d.status)}</td>
        <td data-label="Expires" class="${d.expires_on && d.expires_on < today() ? 'expired' : ''}">${esc(d.expires_on || '-')}</td>
        <td data-label="Uploaded">${esc(String(d.uploaded_at).slice(0, 16))}</td></tr>`;
    }).join('');
    res.set('Cache-Control', 'no-store').send(page('Documents', `
      <h1>Documents</h1>${tabs}
      <form method="get" action="/admin/documents" class="card filters">
        <input type="hidden" name="status" value="${esc(status)}">
        <label>Travel day<select name="day"><option value="">All days</option>${days.map((x) => `<option value="${x.travel_date}"${x.travel_date === day ? ' selected' : ''}>${esc(niceDay(x.travel_date))} (${x.n})</option>`).join('')}</select></label>
        <label>Document<select name="type"><option value="">All types</option>${Object.entries(DOC_TYPES).map(([k, v]) => `<option value="${k}"${k === type ? ' selected' : ''}>${esc(v.label.split(':')[0])}</option>`).join('')}</select></label>
        <label>Booking, customer, passenger or pet<input name="q" value="${esc(find)}" maxlength="80" placeholder="CT-ABC123, name, email or pet"></label>
        <div class="buttons"><button type="submit" class="btn">Filter</button>${day || type || find ? ' <a href="/admin/documents?status=' + status + '">Clear</a>' : ''}</div>
      </form>
      ${rows.length ? `<div class="table-wrap"><table class="stack tbl"><thead><tr><th>Booking</th><th>Customer</th><th>For</th><th>Document</th><th>Status</th><th>Expires</th><th>Uploaded</th></tr></thead><tbody>
      ${body}</tbody></table></div>` : '<p class="muted">Nothing here.</p>'}`, { admin: true }));
  });

  router.get('/admin/documents/:id', requireAdmin, (req, res) => {
    const d = q.doc.get(Number(req.params.id));
    if (!d) return res.status(404).send('Not found.');
    const fileUrl = `/admin/documents/${d.id}/file`;
    // Phones often can't show a PDF inside a page, so there is always an
    // "open" button, and the inline PDF preview is hidden on small screens.
    const preview = d.mime_type === 'application/pdf' ? `<p><a class="button-link" href="${fileUrl}" target="_blank" rel="noopener">Open document</a></p>
      <iframe src="${fileUrl}" title="Document preview" class="preview pdf"></iframe>`
      : d.mime_type === 'image/heic' ? '<p class="muted">HEIC images cannot be previewed in most browsers. Download to view.</p>'
        : `<img src="${fileUrl}" alt="Uploaded document" class="preview">`;
    const expired = d.expires_on && d.expires_on < today();
    res.set('Cache-Control', 'no-store').send(page('Review document', `
      <p><a href="/admin/documents">&larr; All pending</a></p>
      <h1>${esc(docLabel(d))} ${d.superseded_by ? '<span class="badge replaced">Replaced</span>' : badge(d.status)}</h1>
      ${d.superseded_by ? `<p class="notice">A newer file has replaced this one, so it no longer counts. <a href="/admin/documents/${d.superseded_by}">Open the newer file</a></p>` : ''}
      ${req.query.done ? `<p class="notice ok">${esc({ replaced: 'Your file has replaced the customer\'s one.', approved: 'Approved.', rejected: 'Rejected. The customer will be asked to upload it again.', pending: 'Moved back to pending review.' }[req.query.done] || 'Saved.')}</p>` : ''}
      <dl class="meta">
        <dt>Booking</dt><dd>${esc(d.reference)} · ${esc(d.customer_name)} · <a href="mailto:${esc(d.customer_email)}">${esc(d.customer_email)}</a></dd>
        ${d.passenger_id ? `<dt>Passenger</dt><dd>${esc(d.passenger_name || '-')}</dd>` : `<dt>Pet</dt><dd>${esc(d.dog_name || 'All pets on booking')}</dd>`}
        <dt>Travel day</dt><dd>${esc(d.travel_date || 'Not known')}${d.from_stop ? ` · ${esc(d.from_stop)} to ${esc(d.to_stop)}` : ''}${d.trip_code ? ` · ${esc(d.trip_code)}` : ''}</dd>
        <dt>File</dt><dd><a href="${fileUrl}" download="${esc(friendlyName(d))}">${esc(friendlyName(d))}</a> · ${(d.size_bytes / 1024).toFixed(0)} KB${d.encrypted ? ' · stored encrypted' : ''}<br><small class="muted">Sent as ${esc(d.original_name)} · filed at ${esc(d.stored_name)}</small></dd>
        <dt>Expires</dt><dd class="${expired ? 'expired' : ''}">${esc(d.expires_on || 'Not given')}${expired ? ' (expired)' : ''}</dd>
        <dt>Uploaded by</dt><dd>${d.uploaded_by === 'admin' ? 'Companion Travel staff' : 'The customer'} · ${esc(d.uploaded_at)}</dd>
        <dt>${d.uploaded_by === 'admin' ? 'Staff note' : 'Customer note'}</dt><dd>${esc(d.customer_note || '-')}</dd>
        <dt>SHA-256</dt><dd class="mono">${esc(d.sha256)}</dd>
      </dl>
      ${preview}
      ${d.superseded_by ? '' : `<form method="post" action="/admin/documents/${d.id}/review" class="card">
        <h2>${d.status === 'pending' ? 'Decision' : `Change decision <small class="muted">(currently ${esc(d.status)})</small>`}</h2>
        <label>Note to customer (required when rejecting)<textarea name="review_note" maxlength="1000" rows="3">${esc(d.review_note)}</textarea></label>
        <div class="buttons">${d.status !== 'approved' ? '<button name="decision" value="approved" class="btn">Approve</button>' : ''}
        ${d.status !== 'rejected' ? '<button name="decision" value="rejected" class="btn danger">Reject</button>' : ''}
        ${d.status !== 'pending' ? '<button name="decision" value="pending" class="btn">Back to pending review</button>' : ''}</div>
      </form>
      <form method="post" action="/admin/documents/${d.id}/replace" enctype="multipart/form-data" class="card">
        <h2>Replace with your own file</h2>
        <label>File (PDF, JPG, PNG or HEIC, up to 10 MB)<input type="file" name="file" required accept="${ACCEPT}"></label>
        <label>Expiry date (if it has one)<input type="date" name="expires_on" value="${esc(d.expires_on)}"></label>
        <label>Note (staff only)<input name="note" maxlength="500"></label>
        <label class="check"><input type="checkbox" name="approve" value="1" checked> Approve it straight away</label>
        <div class="buttons"><button type="submit" class="btn">Upload and replace</button></div>
      </form>`}
      <h2>History</h2><ul class="events">${q.events.all(d.id).map((e) => `<li>${esc(e.at)} · ${esc(e.actor)} · ${esc(e.action)}${e.note ? `: ${esc(e.note)}` : ''}</li>`).join('')}</ul>`, { admin: true }));
  });

  router.get('/admin/documents/:id/file', requireAdmin, (req, res) => {
    const d = q.doc.get(Number(req.params.id));
    if (!d) return res.status(404).send('Not found.');
    q.event.run(d.id, 'admin', 'viewed', null);
    sendFile(res, d);
  });

  router.post('/admin/documents/:id/review', requireAdmin, form, (req, res) => {
    const d = q.doc.get(Number(req.params.id));
    if (!d) return res.status(404).send('Not found.');
    const decision = req.body?.decision;
    const note = trim(req.body?.review_note, 1000);
    if (!['approved', 'rejected', 'pending'].includes(decision)) return res.status(400).send('Choose approve, reject or back to pending.');
    if (d.superseded_by) return res.status(409).send(page('Replaced', `${errors(['A newer file has replaced this one, so review that one instead.'])}<p><a href="/admin/documents/${d.superseded_by}">Open the newer file</a></p>`, { admin: true }));
    if (decision === 'rejected' && !note) return res.status(400).send(page('Note needed', `${errors(['Please add a note telling the customer why the document was rejected.'])}<p><a href="/admin/documents/${d.id}">Back</a></p>`, { admin: true }));
    // Any decision can be changed later (approved <-> rejected, or back to pending); the history keeps every step.
    if (decision === 'pending') db.prepare(`UPDATE pet_documents SET status = 'pending', reviewed_at = NULL WHERE id = ?`).run(d.id);
    else q.review.run(decision, note || null, d.id);
    q.event.run(d.id, 'admin', d.status === 'pending' ? decision : `changed from ${d.status} to ${decision}`, note || null);
    if (decision !== 'pending') notify(`document.${decision}`, { id: d.id, booking: d.reference, email: d.customer_email, note });
    res.redirect(303, d.status === 'pending' ? '/admin/documents' : `/admin/documents/${d.id}?done=${decision}`);
  });

  // Staff upload a file that replaces this one (e.g. a better scan sent by email).
  router.post('/admin/documents/:id/replace', requireAdmin, (req, res, next) => {
    const d = q.doc.get(Number(req.params.id));
    if (!d) return res.status(404).send('Not found.');
    const fail = (msg) => res.status(400).send(page('Not replaced', `${errors([msg])}<p><a href="/admin/documents/${d.id}">Back</a></p>`, { admin: true }));
    if (d.superseded_by) return fail('A newer file has already replaced this one. Open that one to replace it.');
    upload.single('file')(req, res, (err) => {
      if (err) return fail(err.code === 'LIMIT_FILE_SIZE' ? 'That file is larger than 10 MB.' : 'The upload failed. Please try again.');
      try {
        const file = req.file;
        const mime = file ? sec.sniffMime(file.buffer) : null;
        if (!file || !file.size) return fail('Please choose a file.');
        if (!mime || !ALLOWED_TYPES[mime]) return fail('Please upload a PDF, JPG, PNG or HEIC file.');
        const expires = trim(req.body?.expires_on, 10);
        if (expires && !DATE_RE.test(expires)) return fail('Please enter the expiry date as YYYY-MM-DD.');
        const approve = req.body?.approve === '1';
        const stored = store.save(file.buffer, { reference: d.reference, petId: d.booking_dog_id, petName: d.dog_name, passengerId: d.passenger_id, passengerName: d.passenger_name, docType: d.requirement_key || d.doc_type, ext: ALLOWED_TYPES[mime] });
        const sha = crypto.createHash('sha256').update(file.buffer).digest('hex');
        const original = path.basename(file.originalname || 'document').replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'document';
        const r = q.insertDoc.run(d.booking_id, d.booking_dog_id, d.doc_type, original, stored, mime, file.size, sha, expires || null, trim(req.body?.note, 500) || null, d.requirement_key, d.passenger_id ?? null);
        const id = Number(r.lastInsertRowid);
        db.prepare(`UPDATE pet_documents SET uploaded_by = 'admin' WHERE id = ?`).run(id);
        q.event.run(id, 'admin', 'uploaded', `replacing document ${d.id}`);
        if (approve) { q.review.run('approved', null, id); q.event.run(id, 'admin', 'approved', null); }
        supersede(d, id, 'admin', d.id);
        refreshIndex(d.booking_id);
        if (approve) notify('document.approved', { id, booking: d.reference, email: d.customer_email, note: null });
        res.redirect(303, `/admin/documents/${id}?done=replaced`);
      } catch (e) { next(e); }
    });
  });

  const ENQ_TABS = (current) => `<nav class="tabs">${[['new', ENQUIRY_STATUS.new], ['in_progress', ENQUIRY_STATUS.in_progress], ['closed', ENQUIRY_STATUS.closed], ['all', 'All'], ['unmatched', `Unmatched (${emails.unmatched().length})`]]
    .map(([k, l]) => `<a href="/admin/enquiries?status=${k}"${k === current ? ' aria-current="page"' : ''}>${esc(l)}</a>`).join('')}</nav>`;
  const done = (req) => (req.query.done ? `<div class="alert ok" role="status">${esc(String(req.query.done).slice(0, 200))}</div>` : '');
  const backTo = (v, fallback) => (/^\/admin\/[\w\-/?=&%.]*$/.test(String(v || '')) ? String(v) : fallback);
  const withDone = (url, msg) => `${url}${url.includes('?') ? '&' : '?'}done=${encodeURIComponent(msg)}`;

  router.get('/admin/enquiries', requireAdmin, (req, res) => {
    const status = ['new', 'in_progress', 'closed', 'all', 'unmatched'].includes(req.query.status) ? req.query.status : 'new';
    const back = `/admin/enquiries?status=${status}`;
    let body;
    if (status === 'unmatched') {
      const rows = emails.unmatched();
      body = `${rows.length ? `<table><thead><tr><th>Received</th><th>From</th><th>Subject and message</th><th></th></tr></thead><tbody>${rows.map((m) => `<tr>
          <td data-label="Received">${emails.when(m.sent_at)}</td><td data-label="From">${esc(m.from_name || '')}<br><a href="mailto:${esc(m.from_addr)}">${esc(m.from_addr)}</a></td>
          <td data-label="Message"><strong>${esc(m.subject)}</strong><br><span class="muted">${esc(String(m.body || '').slice(0, 300))}</span></td>
          <td data-label="">
            <form method="post" action="/admin/emails/${m.id}/file" class="inline"><input name="ref" required maxlength="12" placeholder="CT-ABC123"><button>File</button></form>
            <form method="post" action="/admin/emails/${m.id}/enquiry" class="inline"><button>New enquiry</button></form>
            <form method="post" action="/admin/emails/${m.id}/dismiss" class="inline"><button class="link">Dismiss</button></form></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing here.</p>'}`;
    } else {
      const rows = q.enquiries.all(status, status);
      body = rows.length ? `<table><thead><tr><th>Reference</th><th>From</th><th>About</th><th>Received</th><th>Last email</th><th>Status</th></tr></thead><tbody>${rows.map((e) => {
        const last = emails.lastEmail(e.id), n = emails.countFor(e.id);
        return `<tr><td data-label="Reference"><a href="/admin/enquiries/${e.id}">${esc(e.reference)}</a></td>
          <td data-label="From">${esc(e.name)}<br><small>${esc(e.email)}</small></td><td data-label="About">${esc(topicLabel(e.topic))}</td>
          <td data-label="Received">${emails.when(String(e.created_at).replace(' ', 'T') + 'Z')}</td>
          <td data-label="Last email">${last ? `${last.direction === 'in' ? 'Customer' : 'Us'}, ${emails.when(last.sent_at)} <small>(${n})</small>` : '-'}</td>
          <td data-label="Status">${esc(ENQUIRY_STATUS[e.status] || e.status)}</td></tr>`;
      }).join('')}</tbody></table>` : '<p class="muted">Nothing here.</p>';
    }
    res.set('Cache-Control', 'no-store').send(page('Enquiries', `<h1>Enquiries</h1>${done(req)}${ENQ_TABS(status)}${emails.mailboxLine(back)}${body}`, { admin: true }));
  });

  router.get('/admin/enquiries/:id', requireAdmin, (req, res) => {
    const e = q.enquiry.get(Number(req.params.id));
    if (!e) return res.status(404).send(page('Not found', '<h1>Enquiry not found</h1><p><a href="/admin/enquiries">All enquiries</a></p>', { admin: true }));
    const b = e.booking_id ? q.bookingById.get(e.booking_id) : null;
    const back = `/admin/enquiries/${e.id}`;
    res.set('Cache-Control', 'no-store').send(page(`Enquiry ${e.reference}`, `
      <p><a href="/admin/enquiries?status=${esc(e.status)}">← Enquiries</a></p>
      <h1>${esc(e.reference)} · ${esc(e.name)}</h1>${done(req)}
      <table class="kv"><tbody>
        <tr><th>Status</th><td>${esc(ENQUIRY_STATUS[e.status] || e.status)}</td></tr>
        <tr><th>About</th><td>${esc(topicLabel(e.topic))}</td></tr>
        <tr><th>Customer</th><td>${esc(e.name)} · <a href="mailto:${esc(e.email)}">${esc(e.email)}</a>${e.phone ? ` · ${esc(e.phone)}` : ''}</td></tr>
        ${b ? `<tr><th>Booking</th><td><a href="/admin/bookings/${esc(b.reference)}">${esc(b.reference)}</a> · ${esc(b.customer_name)}</td></tr>` : ''}
        ${[e.pet_name, e.pet_species && SPECIES[e.pet_species], e.pet_breed, e.pet_weight_kg != null ? `${e.pet_weight_kg} kg` : ''].filter(Boolean).length ? `<tr><th>Pet</th><td>${[e.pet_name, e.pet_species && SPECIES[e.pet_species], e.pet_breed, e.pet_weight_kg != null ? `${e.pet_weight_kg} kg` : ''].filter(Boolean).map(esc).join(' · ')}</td></tr>` : ''}
        ${e.origin || e.destination || e.travel_date ? `<tr><th>Trip</th><td>${[e.origin && `from ${e.origin}`, e.destination && `to ${e.destination}`, e.travel_date && `on ${e.travel_date}`].filter(Boolean).map(esc).join(' ')}</td></tr>` : ''}
        <tr><th>Received</th><td>${emails.when(String(e.created_at).replace(' ', 'T') + 'Z')}</td></tr>
      </tbody></table>
      <form method="post" action="/admin/enquiries/${e.id}" class="inline">
        <label>Status <select name="status">${options(ENQUIRY_STATUS, e.status)}</select></label>
        <label>Private note <input name="admin_note" maxlength="1000" value="${esc(e.admin_note)}"></label>
        <button>Save</button></form>
      ${emails.enquiryPanel(e, back)}`, { admin: true }));
  });

  router.post('/admin/enquiries/:id', requireAdmin, form, (req, res) => {
    const e = q.enquiry.get(Number(req.params.id));
    const status = req.body?.status;
    if (!e || !['new', 'in_progress', 'closed'].includes(status)) return res.status(400).send('Invalid update.');
    q.updateEnquiry.run(status, trim(req.body?.admin_note, 1000) || null, e.id);
    res.redirect(303, withDone(`/admin/enquiries/${e.id}`, 'Saved.'));
  });

  // ---------- Emails (emails.js) ----------
  router.post('/admin/emails/check', requireAdmin, form, async (req, res, next) => {
    try {
      const r = await emails.sync();
      res.redirect(303, withDone(backTo(req.body?.back, '/admin/enquiries'), r.error ? `Mailbox check failed: ${r.error}` : `Mailbox checked: ${r.added} new email${r.added === 1 ? '' : 's'} filed.`));
    } catch (e) { next(e); }
  });
  router.post('/admin/emails/send', requireAdmin, form, async (req, res, next) => {
    const back = backTo(req.body?.back, '/admin/enquiries');
    const to = trim(req.body?.to, 200), subject = trim(req.body?.subject, 250), text = String(req.body?.text || '').slice(0, 20000);
    const ref = emails.findReference(req.body?.ref);
    if (!ref || !EMAIL_RE.test(to) || !subject || !text.trim()) return res.redirect(303, withDone(back, 'Please fill in the address, subject and message.'));
    try {
      const sent = await emails.send({ to, subject, text, ref });
      res.redirect(303, withDone(back, sent ? `Sent to ${to}.` : 'Not sent: the mailbox is not connected. Use "Reply in Outlook".'));
    } catch (e) { console.warn('[emails] send failed', e.message); res.redirect(303, withDone(back, `Not sent: ${e.message}`)); }
  });
  router.post('/admin/emails/:id/file', requireAdmin, form, (req, res) => {
    const r = emails.fileUnder(Number(req.params.id), req.body?.ref);
    res.redirect(303, withDone('/admin/enquiries?status=unmatched', r ? `Filed under ${r.ref}.` : `No booking or enquiry ${trim(req.body?.ref, 12)} found.`));
  });
  router.post('/admin/emails/:id/enquiry', requireAdmin, (req, res) => {
    const e = emails.startEnquiry(Number(req.params.id));
    res.redirect(303, e ? withDone(`/admin/enquiries/${e.id}`, `Started enquiry ${e.reference}. Reply with the reference in the subject so the conversation stays together.`) : '/admin/enquiries?status=unmatched');
  });
  router.post('/admin/emails/:id/dismiss', requireAdmin, (req, res) => {
    emails.dismiss(Number(req.params.id));
    res.redirect(303, withDone('/admin/enquiries?status=unmatched', 'Dismissed.'));
  });

  router.requireAdmin = requireAdmin; // so other modules can reuse the same admin sign-in
  // Email conversations: the booking page shows router.emails.bookingPanel(booking).
  router.emails = emails;
  // { cleared, outstanding }: boarding passes are only issued once cleared.
  router.documentStatus = (booking) => documentStatus(db, booking, travelDirection(booking));
  // For the My account booking page: the same checklist and upload form.
  router.renderDocumentsPanel = (booking, opts) => documentsPanel(booking, opts);
  router.passengerIdStatus = (booking) => passengerIdStatus(booking);
  router.documentsUrl = bookingUrl;
  // For backups and checks: the encrypted file store, and a check that every indexed file is there and opens.
  router.documentStore = {
    uploadDir: store.root,
    listFiles: () => store.listFiles(),
    refreshIndex,
    verify: () => db.prepare('SELECT * FROM pet_documents ORDER BY id').all().map((d) => {
      try { const ok = !!store.read(d); return { id: d.id, stored_name: d.stored_name, ok, error: ok ? null : 'missing' }; } catch (e) { return { id: d.id, stored_name: d.stored_name, ok: false, error: e.message }; }
    }),
  };
  return router;
};
