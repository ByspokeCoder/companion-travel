'use strict';
// Customer accounts and the "My account" area.
//   GET  /account                         my bookings (or sign-in / guest options)
//   GET  /account/signin, POST            sign in (?next=)
//   GET  /account/register, POST          create an account (?next=)
//   POST /account/signout
//   POST /account/find                    open a booking as a guest (reference + email)
//   GET  /account/bookings/:ref           one booking: payment, documents, boarding passes
//   GET  /account/bookings/:ref/boarding-pass.pdf
//
// session() runs for every request and sets req.customer (signed-in account) and
// req.guestIds (bookings this browser made or opened as a guest).

const express = require('express');
const A = require('../lib/accounts');
const B = require('../lib/booking');
const payments = require('../lib/payments');
const itin = require('../lib/itinerary');
const { renderBoardingPasses } = require('../lib/boardingPass');
const { documentStatus } = require('../lib/documentsGate');
const { html, raw, layout, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');
const views = require('./views');

const direction = (b) => itin.legDirection(b.trip, b.from_stop, b.to_stop);

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore bad cookie */ } }
  }
  return out;
}

/** Only same-site paths, so ?next= can't send people to another website. */
function safeNext(next, fallback = '/account') {
  const s = String(next || '');
  return /^\/(?![/\\])[^\s]*$/.test(s) ? s : fallback;
}

module.exports = function accountRoutes({ db, docs = null, baseUrl }) {
  A.migrate(db);
  // docs may be passed as a function, because the documents module is created after this one.
  const getDocs = typeof docs === 'function' ? docs : () => docs;
  const secureCookies = process.env.NODE_ENV === 'production';
  const setCookie = (res, name, value, maxAgeSec) => {
    res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureCookies ? '; Secure' : ''}`);
  };

  // ---------- Session helpers (also used by the booking routes) ----------
  function session(req, res, next) {
    const c = parseCookies(req.get('cookie'));
    req.sessionToken = c[A.SESSION_COOKIE] || null;
    req.customer = A.sessionCustomer(db, req.sessionToken);
    req.guestIds = A.decodeGuest(c[A.GUEST_COOKIE]);
    next();
  }
  function signIn(req, res, customer) {
    const token = A.createSession(db, customer.id);
    setCookie(res, A.SESSION_COOKIE, token, A.SESSION_DAYS * 86400);
    // Bookings this browser made as a guest now belong to the account.
    for (const id of req.guestIds || []) A.linkBooking(db, id, customer.id);
    setCookie(res, A.GUEST_COOKIE, '', 0);
    req.customer = customer; req.guestIds = [];
  }
  /** After booking or opening a booking with proof: keep it in this browser's account area. */
  function remember(req, res, booking) {
    if (req.customer) return A.linkBooking(db, booking.id, req.customer.id);
    if (!req.guestIds.includes(booking.id)) {
      req.guestIds = [...req.guestIds, booking.id];
      setCookie(res, A.GUEST_COOKIE, A.encodeGuest(req.guestIds), 180 * 86400);
    }
  }
  const currentBookings = (req) => A.bookingsFor(db, { customerId: req.customer?.id, guestIds: req.guestIds || [] });
  const owns = (req, bookingId) => currentBookings(req).some(b => b.id === bookingId);

  const r = express.Router();
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  // Forms here change who is signed in, so refuse posts from other websites.
  r.use('/account', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const origin = req.get('origin');
    if (req.method === 'POST' && origin && origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).send('Cross-site request blocked.');
    next();
  });
  const page = (title, body) => layout({ title, body });

  // ---------- Sign in / register ----------
  function signInPage(res, { next = '/account', error, values = {}, status = 200 } = {}) {
    res.status(status).send(page('Sign in', html`
      <h1>My account</h1>
      <p class="lead">Sign in to see your bookings, upload your pet's documents and print your boarding passes.</p>
      ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
      <div class="account-options">
        <form method="post" action="/account/signin" class="card">
          <h2>Sign in</h2>
          <input type="hidden" name="next" value="${next}">
          <label>Email<input type="email" name="email" value="${values.email || ''}" autocomplete="email" required></label>
          <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
          <button class="btn" type="submit">Sign in</button>
          <p class="hint">New here? <a href="/account/register?next=${encodeURIComponent(next)}">Create an account</a></p>
        </form>
        <form method="post" action="/account/find" class="card">
          <h2>Booked as a guest?</h2>
          <p class="hint">Open your booking with the reference from your confirmation and the email you booked with.</p>
          <label>Booking reference<input name="reference" placeholder="CT-XXXXXX" value="${values.reference || ''}" autocapitalize="characters" required></label>
          <label>Email used to book<input type="email" name="email" value="${values.email || ''}" required></label>
          <button class="btn btn-light" type="submit">Open booking</button>
        </form>
      </div>`));
  }

  function registerPage(res, { next = '/account', error, values = {}, status = 200 } = {}) {
    res.status(status).send(page('Create an account', html`
      <h1>Create an account</h1>
      <p class="lead">Keep all your bookings in one place, upload documents and print boarding passes whenever you need them.</p>
      <form method="post" action="/account/register" class="card narrow">
        ${error ? html`<div class="alert" role="alert">${error}</div>` : ''}
        <input type="hidden" name="next" value="${next}">
        <label>Full name<input name="name" value="${values.name || ''}" autocomplete="name" required></label>
        <label>Email<input type="email" name="email" value="${values.email || ''}" autocomplete="email" required></label>
        <label>Phone <small>optional</small><input type="tel" name="phone" value="${values.phone || ''}" autocomplete="tel"></label>
        <label>Password <small>at least ${A.MIN_PASSWORD} characters</small><input type="password" name="password" minlength="${A.MIN_PASSWORD}" autocomplete="new-password" required></label>
        <button class="btn" type="submit">Create account</button>
        <p class="hint">Already have one? <a href="/account/signin?next=${encodeURIComponent(next)}">Sign in</a></p>
      </form>`));
  }

  r.get('/account/signin', (req, res) => {
    if (req.customer) return res.redirect(303, safeNext(req.query.next));
    signInPage(res, { next: safeNext(req.query.next) });
  });
  r.post('/account/signin', form, (req, res) => {
    const next = safeNext(req.body.next);
    const c = A.authenticate(db, req.body.email, req.body.password);
    if (!c) return signInPage(res, { next, error: 'That email and password don\'t match an account.', values: { email: req.body.email }, status: 401 });
    signIn(req, res, c);
    res.redirect(303, next);
  });
  r.get('/account/register', (req, res) => {
    if (req.customer) return res.redirect(303, safeNext(req.query.next));
    registerPage(res, { next: safeNext(req.query.next) });
  });
  r.post('/account/register', form, (req, res) => {
    const next = safeNext(req.body.next);
    try {
      signIn(req, res, A.createCustomer(db, req.body));
      res.redirect(303, next);
    } catch (err) {
      if (!(err instanceof A.AccountError)) throw err;
      registerPage(res, { next, error: err.message, values: req.body, status: err.status });
    }
  });
  r.post('/account/signout', (req, res) => {
    A.destroySession(db, req.sessionToken);
    setCookie(res, A.SESSION_COOKIE, '', 0);
    res.redirect(303, '/account');
  });
  r.post('/account/find', form, (req, res) => {
    const b = B.findBookingForCustomer(db, req.body.reference, req.body.email);
    if (!b) return signInPage(res, { error: 'We couldn\'t find a booking with that reference and email.', values: req.body, status: 404 });
    remember(req, res, b);
    res.redirect(303, `/account/bookings/${b.reference}`);
  });

  // ---------- My bookings ----------
  r.get('/account', (req, res) => {
    const list = currentBookings(req);
    if (!req.customer && !list.length) return signInPage(res);
    const rows = list.map(row => {
      const b = B.getBooking(db, row.id);
      return { b, docs: documentStatus(db, b, direction(b)) };
    });
    const upcoming = rows.filter(x => x.b.status !== 'cancelled'), past = rows.filter(x => x.b.status === 'cancelled');
    res.send(page('My account', html`
      <div class="account-head">
        <div>
          <h1>My account</h1>
          <p class="lead">${req.customer ? html`Signed in as <strong>${req.customer.name}</strong> (${req.customer.email})` : 'You are using a guest booking on this device.'}</p>
        </div>
        ${req.customer ? html`<form method="post" action="/account/signout"><button class="btn btn-light" type="submit">Sign out</button></form>` : ''}
      </div>
      ${!req.customer ? html`<div class="card guest-prompt">
        <p><strong>Save your bookings to an account</strong> so you can sign in from any device. <a class="btn btn-small" href="/account/register">Create an account</a> or <a href="/account/signin">sign in</a>.</p>
      </div>` : ''}
      <h2>Your bookings</h2>
      ${upcoming.length ? html`<div class="trip-list">${upcoming.map(({ b, docs }) => views.bookingCardHtml(b, docs))}</div>`
        : html`<div class="card"><p>No bookings yet. <a class="btn btn-small" href="/book">Book a journey</a></p></div>`}
      ${past.length ? html`<h2>Cancelled</h2><div class="trip-list">${past.map(({ b, docs }) => views.bookingCardHtml(b, docs))}</div>` : ''}
      <details class="card add-booking"><summary>Add a booking made with a different email or on another device</summary>
        <form method="post" action="/account/find" class="grid2">
          <label>Booking reference<input name="reference" placeholder="CT-XXXXXX" required></label>
          <label>Email used to book<input type="email" name="email" required></label>
          <button class="btn btn-light" type="submit">Add booking</button>
        </form>
      </details>`));
  });

  const ownBooking = (req, res, next) => {
    const b = B.getBookingByReference(db, req.params.ref);
    if (!b || !owns(req, b.id)) {
      return res.redirect(303, `/account/signin?next=${encodeURIComponent(req.originalUrl)}`);
    }
    req.booking = b; next();
  };

  r.get('/account/bookings/:ref', ownBooking, (req, res) => {
    const b = req.booking;
    const st = documentStatus(db, b, direction(b));
    const pay = b.status === 'reserved' ? payments.checkoutUrl(b) : null;
    const here = `/account/bookings/${b.reference}`;
    const docs = getDocs();
    const panel = docs && typeof docs.renderDocumentsPanel === 'function' && b.status !== 'cancelled'
      ? raw(`<link rel="stylesheet" href="/enquiries-docs/static/style.css"><div class="ed">${docs.renderDocumentsPanel(b, { returnTo: here }) || ''}</div>`) : null;
    const ticketsReady = b.status === 'paid' && st.ok;
    res.send(page(`Booking ${b.reference}`, html`
      <p><a href="/account">← My account</a></p>
      <h1>Booking ${b.reference}</h1>
      <p>${views.statusBadge(b)}</p>
      ${b.status !== 'cancelled' ? html`<ol class="progress-steps">
        <li class="${b.status === 'paid' ? 'done' : 'now'}"><span>1</span> Payment</li>
        <li class="${!st.ok ? 'now' : 'done'}"><span>2</span> Documents approved</li>
        <li class="${ticketsReady ? 'done' : ''}"><span>3</span> Print boarding passes</li>
      </ol>` : ''}
      ${req.query.uploaded ? html`<div class="alert alert-ok" role="status">Thanks, your document is uploaded and waiting for review. We'll check it as soon as we can.</div>` : ''}
      ${views.bookingSummaryHtml(b)}
      ${b.status === 'reserved' ? html`<div class="card">
        <h2>Payment</h2>
        <p>Your seats are held until <strong>${fmtDateTime(b.hold_expires_at)}</strong>.</p>
        ${pay ? html`<a class="btn" href="${pay}">Pay ${B.formatMoney(b.total_cents)} now</a>`
          : html`<p>We'll be in touch to take payment. Questions? <a href="/enquire?topic=booking">Send us a message</a> quoting ${b.reference}.</p>`}
      </div>` : ''}
      ${b.status !== 'cancelled' ? (panel || views.documentsCardHtml(st, views.uploadButtonHtml(b))) : ''}
      ${b.status !== 'cancelled' ? html`<div class="card">
        <h2>Boarding passes</h2>
        ${ticketsReady ? html`<p>One pass per passenger, showing your seat and pet bay numbers. Print them or save the PDF to your phone.</p>
          <a class="btn" href="${here}/boarding-pass.pdf" target="_blank" rel="noopener">Print boarding passes (PDF)</a>`
          : html`<p>Your boarding passes appear here once ${b.status !== 'paid' ? 'your booking is paid and ' : ''}${st.enforced && st.pets.length ? 'all your pet documents are approved' : 'everything is confirmed'}.</p>`}
      </div>` : html`<div class="card"><p>This booking was cancelled${b.cancel_reason ? `: ${b.cancel_reason}` : ''}. <a href="/book">Book again</a></p></div>`}
    `));
  });

  r.get('/account/bookings/:ref/boarding-pass.pdf', ownBooking, async (req, res) => {
    const b = req.booking;
    if (b.status !== 'paid' || !documentStatus(db, b, direction(b)).ok) return res.redirect(303, `/account/bookings/${b.reference}`);
    const pdf = await renderBoardingPasses(b, { baseUrl: baseUrl || `${req.protocol}://${req.get('host')}` });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="boarding-pass-${b.reference}.pdf"` });
    res.send(pdf);
  });

  return { router: r, session, signIn, remember, currentBookings };
};
module.exports.safeNext = safeNext;
module.exports.parseCookies = parseCookies;
