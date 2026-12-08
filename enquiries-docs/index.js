// Enquiries + pet travel document uploads + admin review.
// Usage (from server.js):  app.use(require('./enquiries-docs')({ db }))
const express = require('express');
const multer = require('multer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { migrate } = require('./db');
const { checklist, documentStatus } = require('./checklist');
const { DOC_TYPES, REQUIREMENTS, SPECIES, requirementsFor, ENQUIRY_TOPICS, ALLOWED_TYPES, MAX_FILE_BYTES } = require('./config');
const sec = require('./security');
const { esc, page, options, errors, badge } = require('./views');
const P = require('../lib/phone');

// What a document is for: the checklist row it was uploaded on, else its type.
const docLabel = (d) => REQUIREMENTS.find((r) => r.key === d.requirement_key)?.label || DOC_TYPES[d.doc_type]?.label || d.doc_type;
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
} = {}) {
  if (!db) throw new Error('createEnquiriesDocsRouter needs { db }');
  if (!secret) {
    if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET must be set in production');
    secret = crypto.randomBytes(32).toString('hex');
    console.warn('[enquiries-docs] SESSION_SECRET not set; using a random one (sessions reset on restart)');
  }
  migrate(db);
  fs.mkdirSync(uploadDir, { recursive: true, mode: 0o700 });

  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '50kb' });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 10 } });
  const slow = sec.rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });

  router.use('/enquiries-docs/static', express.static(path.join(__dirname, 'static'), { maxAge: '1h' }));
  router.use(sec.sameOrigin);

  const q = {
    insertEnquiry: db.prepare(`INSERT INTO enquiries (name,email,phone,pet_name,pet_species,pet_breed,pet_weight_kg,origin,destination,travel_date,topic,message)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`),
    findBooking: db.prepare(`SELECT * FROM bookings WHERE reference = ? COLLATE NOCASE AND lower(customer_email) = lower(?)`),
    bookingById: db.prepare(`SELECT * FROM bookings WHERE id = ?`),
    bookingByRef: db.prepare(`SELECT * FROM bookings WHERE reference = ? COLLATE NOCASE`),
    // Skip dogs removed from a booking (the booking module sets active = 0).
    dogs: db.prepare(`SELECT * FROM booking_dogs WHERE booking_id = ?${
      db.prepare(`SELECT 1 FROM pragma_table_info('booking_dogs') WHERE name = 'active'`).get() ? ' AND active = 1' : ''} ORDER BY id`),
    docsForBooking: db.prepare(`SELECT * FROM pet_documents WHERE booking_id = ? ORDER BY uploaded_at DESC, id DESC`),
    insertDoc: db.prepare(`INSERT INTO pet_documents (booking_id,booking_dog_id,doc_type,original_name,stored_name,mime_type,size_bytes,sha256,expires_on,customer_note,requirement_key)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`),
    doc: db.prepare(`SELECT d.*, b.reference, b.customer_name, b.customer_email, g.name AS dog_name
      FROM pet_documents d JOIN bookings b ON b.id = d.booking_id LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id WHERE d.id = ?`),
    event: db.prepare(`INSERT INTO pet_document_events (document_id, actor, action, note) VALUES (?,?,?,?)`),
    events: db.prepare(`SELECT * FROM pet_document_events WHERE document_id = ? ORDER BY id`),
    review: db.prepare(`UPDATE pet_documents SET status = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?`),
    enquiries: db.prepare(`SELECT * FROM enquiries WHERE (? = 'all' OR status = ?) ORDER BY created_at DESC, id DESC LIMIT 200`),
    enquiry: db.prepare(`SELECT * FROM enquiries WHERE id = ?`),
    updateEnquiry: db.prepare(`UPDATE enquiries SET status = ?, admin_note = ?, updated_at = datetime('now') WHERE id = ?`),
  };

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
      <label>Your message *<textarea name="message" required maxlength="4000" rows="6">${esc(v.message)}</textarea></label>
      <label class="hp" aria-hidden="true">Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label>
      <button type="submit">Send enquiry</button>
    </form>`);

  router.get('/enquire', (req, res) => res.send(enquiryForm({ topic: req.query.topic })));

  router.post('/enquire', slow, form, (req, res) => {
    const b = req.body || {};
    if (b.website) return res.redirect(303, '/enquire/thanks'); // honeypot: silently drop bots
    const v = {
      name: trim(b.name, 120), email: trim(b.email, 200).toLowerCase(), phone: trim(b.phone, 40), phone_cc: trim(b.phone_cc, 5),
      pet_name: trim(b.pet_name, 80), pet_species: SPECIES[trim(b.pet_species, 10)] ? trim(b.pet_species, 10) : '', pet_breed: trim(b.pet_breed, 80), pet_weight_kg: trim(b.pet_weight_kg, 10),
      origin: trim(b.origin, 120), destination: trim(b.destination, 120), travel_date: trim(b.travel_date, 10),
      topic: trim(b.topic, 20), message: trim(b.message, 4000),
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
    if (errs.length) return res.status(400).send(enquiryForm(v, errs));
    const r = q.insertEnquiry.run(v.name, v.email, tel.value || null, v.pet_name || null, v.pet_species || null, v.pet_breed || null, weight,
      v.origin || null, v.destination || null, v.travel_date || null, v.topic, v.message);
    notify('enquiry.created', { id: Number(r.lastInsertRowid), email: v.email, topic: v.topic });
    res.redirect(303, '/enquire/thanks');
  });

  router.get('/enquire/thanks', (req, res) => res.send(page('Thank you', `
    <h1>Thank you</h1><p class="lead">We've received your enquiry and will be in touch soon.</p>
    <p><a href="/">Back to the home page</a></p>`)));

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
  function documentsPanel(booking, { returnTo } = {}) {
    const dogs = q.dogs.all(booking.id);
    const docs = q.docsForBooking.all(booking.id);
    const dogName = (id) => dogs.find((d) => d.id === id)?.name || 'All pets';
    const direction = travelDirection(booking);
    const action = `${bookingUrl(booking)}/upload`;
    const ret = safeReturn(returnTo) ? `<input type="hidden" name="returnTo" value="${esc(returnTo)}">` : '';
    const row = (pet, i) => `<li class="req-row" id="req-${pet.id}-${esc(i.key)}">
        <div class="req-what"><strong>${esc(i.label)}</strong>
          <small class="proof">${esc(i.proof)}</small><small class="hint">${esc(i.hint)}</small></div>
        <form class="req-upload" method="post" action="${action}" enctype="multipart/form-data">${ret}
          <input type="hidden" name="requirement" value="${esc(i.key)}"><input type="hidden" name="booking_dog_id" value="${pet.id}">
          <label class="upload-btn">${i.doc ? 'Replace' : 'Upload'}<span class="visually-hidden"> ${esc(i.label)} for ${esc(pet.name)}</span>
            <input type="file" name="file" accept="${ACCEPT}" required onchange="this.form.requestSubmit ? this.form.requestSubmit() : this.form.submit()"></label>
          <noscript><button type="submit">Send</button></noscript>
          <span class="file-name">${i.doc ? `<a href="/documents/file/${i.doc.id}" target="_blank" rel="noopener">${esc(i.doc.original_name)}</a>` : '<span class="muted">No file yet</span>'}</span>
        </form>
        <div class="req-status">${statusBadge(i.status)}${i.status === 'rejected' && i.doc?.review_note ? `<div class="note">${esc(i.doc.review_note)}</div>` : ''}</div>
      </li>`;
    const lists = checklist(dogs, docs, direction).map(({ pet, items }) => `
      <div class="card pet-docs"><h3>${esc(pet.name)}</h3><ul class="req-list">${items.map((i) => row(pet, i)).join('')}</ul></div>`).join('');
    const intro = !dogs.length
      ? '<p class="muted">There are no pets on this booking, so no documents are needed.</p>'
      : direction === 'domestic'
        ? '<p class="muted">This trip stays within one country, so no travel documents are needed. You can still send anything you would like us to see below.</p>'
        : `<p class="muted">${{ to_eu: 'You are travelling from the UK to Spain or France.', eu_internal: 'You are travelling between Spain and France.' }[direction] || 'You are travelling from Spain or France to the UK.'}
        For each item, tap Upload and choose a photo or scan of the proof, or take a photo with your phone. Your pet's passport often shows several items,
        so the same page can count more than once. We check every document before the journey, and your boarding pass is issued once everything is approved.</p>`;
    const rows = docs.map((d) => `<tr>
        <td data-label="File" class="file"><a href="/documents/file/${d.id}" target="_blank" rel="noopener">${esc(d.original_name)}</a></td>
        <td data-label="Type">${esc(docLabel(d))}</td><td data-label="Pet">${esc(dogName(d.booking_dog_id))}</td>
        <td data-label="Status">${statusBadge(d.status)}${d.review_note ? `<div class="note">${esc(d.review_note)}</div>` : ''}</td></tr>`).join('');
    return `<section class="ed-docs" id="ed-docs">
      <h2>Pet documents</h2>
      ${intro}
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
        <div class="table-wrap"><table class="stack"><thead><tr><th>File</th><th>Type</th><th>Pet</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : ''}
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

  function handleUpload(booking, req, res) {
    const b = req.body || {};
    const errs = [];
    const expires = trim(b.expires_on, 10);
    const dogId = b.booking_dog_id ? Number(b.booking_dog_id) : null;
    const dogs = q.dogs.all(booking.id);
    const pet = dogs.find((d) => d.id === dogId);
    if (dogId !== null && !pet) errs.push('Please choose a pet on this booking.');
    // Uploaded from a checklist row: the row decides the document type.
    let docType = trim(b.doc_type, 40);
    let requirementKey = null;
    if (b.requirement) {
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

    // Stored under a random name outside any public folder; never the user's name.
    const stored = `${crypto.randomUUID()}.${ALLOWED_TYPES[mime]}`;
    fs.writeFileSync(path.join(uploadDir, stored), file.buffer, { mode: 0o600 });
    const sha = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const original = path.basename(file.originalname || 'document').replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'document';
    const r = q.insertDoc.run(booking.id, dogId, docType, original, stored, mime, file.size, sha, expires || null, trim(b.customer_note, 500) || null, requirementKey);
    const id = Number(r.lastInsertRowid);
    q.event.run(id, `customer:${booking.customer_email}`, 'uploaded', null);
    notify('document.uploaded', { id, booking: booking.reference, type: docType });
    const back = safeReturn(b.returnTo);
    const anchor = requirementKey ? `#req-${dogId}-${requirementKey}` : '#ed-docs';
    const base = back ? back.split('#')[0] : bookingUrl(booking);
    res.redirect(303, `${base}${base.includes('?') ? '&' : '?'}uploaded=1${anchor}`);
  }

  function sendFile(res, doc) {
    const file = path.join(uploadDir, doc.stored_name);
    if (!fs.existsSync(file)) return res.status(404).send('File missing.');
    res.set({
      'Content-Type': doc.mime_type,
      'Content-Disposition': `${doc.mime_type === 'image/heic' ? 'attachment' : 'inline'}; filename="${doc.original_name.replace(/"/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    fs.createReadStream(file).pipe(res);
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

  router.get('/admin/documents', requireAdmin, (req, res) => {
    const status = ['pending', 'approved', 'rejected', 'all'].includes(req.query.status) ? req.query.status : 'pending';
    const rows = db.prepare(`SELECT d.*, b.reference, b.customer_name, g.name AS dog_name FROM pet_documents d
      JOIN bookings b ON b.id = d.booking_id LEFT JOIN booking_dogs g ON g.id = d.booking_dog_id
      WHERE (? = 'all' OR d.status = ?) ORDER BY d.uploaded_at ${status === 'pending' ? 'ASC' : 'DESC'}, d.id LIMIT 300`).all(status, status);
    res.set('Cache-Control', 'no-store').send(page('Documents', `
      <h1>Pet documents</h1>${STATUS_TABS('/admin/documents', status, ['pending', 'approved', 'rejected', 'all'])}
      ${rows.length ? `<div class="table-wrap"><table class="stack"><thead><tr><th>Type</th><th>Uploaded</th><th>Booking</th><th>Customer</th><th>Pet</th><th>Expires</th><th>Status</th></tr></thead><tbody>
      ${rows.map((d) => `<tr><td data-label="Type" class="primary"><a href="/admin/documents/${d.id}">${esc(docLabel(d))}</a></td>
        <td data-label="Uploaded">${esc(d.uploaded_at)}</td><td data-label="Booking">${esc(d.reference)}</td><td data-label="Customer">${esc(d.customer_name)}</td><td data-label="Pet">${esc(d.dog_name || 'All')}</td>
        <td data-label="Expires" class="${d.expires_on && d.expires_on < today() ? 'expired' : ''}">${esc(d.expires_on || '-')}</td><td data-label="Status">${badge(d.status)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Nothing here.</p>'}`, { admin: true }));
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
      <h1>${esc(docLabel(d))} ${badge(d.status)}</h1>
      <dl class="meta">
        <dt>Booking</dt><dd>${esc(d.reference)} · ${esc(d.customer_name)} · <a href="mailto:${esc(d.customer_email)}">${esc(d.customer_email)}</a></dd>
        <dt>Pet</dt><dd>${esc(d.dog_name || 'All pets on booking')}</dd>
        <dt>File</dt><dd><a href="${fileUrl}" download="${esc(d.original_name)}">${esc(d.original_name)}</a> · ${(d.size_bytes / 1024).toFixed(0)} KB</dd>
        <dt>Expires</dt><dd class="${expired ? 'expired' : ''}">${esc(d.expires_on || 'Not given')}${expired ? ' (expired)' : ''}</dd>
        <dt>Customer note</dt><dd>${esc(d.customer_note || '-')}</dd>
        <dt>SHA-256</dt><dd class="mono">${esc(d.sha256)}</dd>
      </dl>
      ${preview}
      <form method="post" action="/admin/documents/${d.id}/review" class="card">
        <label>Note to customer (required when rejecting)<textarea name="review_note" maxlength="1000" rows="3">${esc(d.review_note)}</textarea></label>
        <div class="buttons"><button name="decision" value="approved">Approve</button>
        <button name="decision" value="rejected" class="danger">Reject</button></div>
      </form>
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
    if (!['approved', 'rejected'].includes(decision)) return res.status(400).send('Choose approve or reject.');
    if (decision === 'rejected' && !note) return res.status(400).send(page('Note needed', `${errors(['Please add a note telling the customer why the document was rejected.'])}<p><a href="/admin/documents/${d.id}">Back</a></p>`, { admin: true }));
    q.review.run(decision, note || null, d.id);
    q.event.run(d.id, 'admin', decision, note || null);
    notify(`document.${decision}`, { id: d.id, booking: d.reference, email: d.customer_email, note });
    res.redirect(303, '/admin/documents');
  });

  router.get('/admin/enquiries', requireAdmin, (req, res) => {
    const status = ['new', 'in_progress', 'closed', 'all'].includes(req.query.status) ? req.query.status : 'new';
    const rows = q.enquiries.all(status, status);
    res.set('Cache-Control', 'no-store').send(page('Enquiries', `
      <h1>Enquiries</h1>${STATUS_TABS('/admin/enquiries', status, ['new', 'in_progress', 'closed', 'all'])}
      ${rows.length ? rows.map((e) => `<article class="card">
        <div class="row"><h3>${esc(e.name)} · ${esc(ENQUIRY_TOPICS[e.topic] || e.topic)}</h3>${badge(e.status)}</div>
        <p class="muted">${esc(e.created_at)} · <a href="mailto:${esc(e.email)}">${esc(e.email)}</a>${e.phone ? ` · ${esc(e.phone)}` : ''}</p>
        <p class="muted">${[e.pet_name, e.pet_species && SPECIES[e.pet_species], e.pet_breed, e.pet_weight_kg != null ? `${e.pet_weight_kg} kg` : '', e.origin && `from ${e.origin}`, e.destination && `to ${e.destination}`, e.travel_date && `on ${e.travel_date}`].filter(Boolean).map(esc).join(' · ')}</p>
        <p class="message">${esc(e.message)}</p>
        <form method="post" action="/admin/enquiries/${e.id}" class="inline">
          <select name="status">${options({ new: 'New', in_progress: 'In progress', closed: 'Closed' }, e.status)}</select>
          <input name="admin_note" maxlength="1000" placeholder="Private note" value="${esc(e.admin_note)}">
          <button>Save</button></form></article>`).join('') : '<p class="muted">Nothing here.</p>'}`, { admin: true }));
  });

  router.post('/admin/enquiries/:id', requireAdmin, form, (req, res) => {
    const e = q.enquiry.get(Number(req.params.id));
    const status = req.body?.status;
    if (!e || !['new', 'in_progress', 'closed'].includes(status)) return res.status(400).send('Invalid update.');
    q.updateEnquiry.run(status, trim(req.body?.admin_note, 1000) || null, e.id);
    res.redirect(303, `/admin/enquiries?status=${e.status}`);
  });

  router.requireAdmin = requireAdmin; // so other modules can reuse the same admin sign-in
  // { cleared, outstanding }: boarding passes are only issued once cleared.
  router.documentStatus = (booking) => documentStatus(db, booking, travelDirection(booking));
  // For the My account booking page: the same checklist and upload form.
  router.renderDocumentsPanel = (booking, opts) => documentsPanel(booking, opts);
  router.documentsUrl = bookingUrl;
  return router;
};
