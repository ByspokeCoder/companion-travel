'use strict';
// Companion Travel web server: marketing pages (public/), seat booking and
// boarding passes (routes/booking.js, routes/admin.js), enquiries and pet
// document uploads (enquiries-docs/). One SQLite database shared by all.

const path = require('node:path');
const express = require('express');
const { openDb, seedDemoTrips } = require('./lib/db');

function createApp({ db = openDb(), baseUrl = process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL, seed = process.env.SEED_DEMO_TRIPS !== 'false',
  weekly = process.env.WEEKLY_TRIPS !== 'false', reminders = process.env.REMINDER_EMAILS !== 'false' && process.env.NODE_ENV !== 'test', ...opts } = {}) {
  if (seed) seedDemoTrips(db);
  // Weekly timetable (lib/weekly.js): keeps a year of weekly journeys bookable, checked hourly.
  const W = require('./lib/weekly');
  W.ensureTable(db);
  let toppedUp = 0;
  const topUp = () => { if (weekly && Date.now() - toppedUp > 3600e3) { toppedUp = Date.now(); W.topUp(db); } };
  topUp();
  const app = express();
  app.disable('x-powered-by');
  // Behind a hosting proxy (Render etc.): a number means "trust that many hops", otherwise a list of IPs.
  const tp = process.env.TRUST_PROXY;
  if (tp) app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp);
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    next();
  });

  app.use((req, res, next) => { topUp(); next(); });

  // Requirements checklist (lib/requirements.js): boarding passes are issued automatically, and the
  // customer emailed, as soon as a booking's last requirement is met. Any change (a payment, a
  // document decision, a staff tick) arrives as a form post, so check after each one; reminders hourly.
  const REQ = require('./lib/requirements');
  const { getBooking } = require('./lib/booking');
  const mail = () => enquiriesDocs?.emails || null;
  let issuing = null;
  const issue = () => (issuing = (issuing || Promise.resolve()).then(() => REQ.issueReady(db, { getBooking, emails: mail(), baseUrl }))
    .catch((e) => console.error('[requirements]', e.message)));
  app.use((req, res, next) => { if (req.method === 'POST') res.on('finish', issue); next(); });
  if (reminders) {
    const hourly = () => issue().then(() => REQ.sendReminders(db, { getBooking, emails: mail(), baseUrl })).catch((e) => console.error('[reminders]', e.message));
    setTimeout(hourly, 60e3).unref();
    setInterval(hourly, 3600e3).unref();
  }
  app.locals.issuePasses = issue;
  app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '1h' }));

  // Customer accounts, sign-in and guest sessions: sets req.customer for every page.
  let enquiriesDocs = null;
  const account = require('./routes/account')({ db, baseUrl, docs: () => enquiriesDocs });
  app.use(account.session);

  // Enquiries + documents (enquiries-docs/) also provide the shared admin sign-in at /admin/login.
  let requireAdmin = basicAuthAdmin(opts.adminPassword ?? process.env.ADMIN_PASSWORD);
  if (hasModule('./enquiries-docs')) {
    enquiriesDocs = require('./enquiries-docs')({
      db,
      // My account owns sign-in; the documents pages accept any booking it lists.
      currentBookings: account.currentBookings,
      accountUrl: (ref) => `/account/bookings/${ref}`,
      // 'to_gb', 'to_eu', 'eu_internal' or 'domestic' for the booking's own leg: decides which pet documents are required.
      travelDirection: (booking) => {
        const t = db.prepare('SELECT origin, destination, travel_direction FROM trips WHERE id = ?').get(booking.trip_id);
        return t ? require('./lib/itinerary').legDirection(t, booking.from_stop, booking.to_stop) : 'domestic';
      },
      // The document index: which coach, and the day this booking boards it (its own joining stop).
      travelInfo: (booking) => {
        const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(booking.trip_id);
        if (!t) return {};
        const pts = require('./lib/itinerary').datedPoints(t);
        const from = booking.from_stop || pts[0]?.location;
        const to = booking.to_stop || pts[pts.length - 1]?.location;
        return { trip_code: t.code, travel_date: pts.find((p) => p.location === from)?.date || String(t.depart_at).slice(0, 10), from_stop: from, to_stop: to };
      },
      // Passengers who upload a passport or ID photo: everyone whose journey checks ID (lib/requirements.js).
      passengersNeedingId: (booking) => require('./lib/requirements').passengersNeedingId(db, booking),
      ...opts.enquiriesDocs,
    });
    app.use(enquiriesDocs);
    requireAdmin = enquiriesDocs.requireAdmin;
  }

  app.use(account.router);
  app.use(require('./routes/booking')({ db, baseUrl, account }));
  app.use(require('./routes/adminConsole')({ db, requireAdmin, ...(opts.enquiriesDocs && opts.enquiriesDocs.uploadDir ? { uploadDir: opts.enquiriesDocs.uploadDir } : {}), ...(opts.backupDir ? { backupDir: opts.backupDir } : {}) }));
  app.use(require('./routes/admin')({ db, requireAdmin, baseUrl, emailsPanel: (b) => enquiriesDocs?.emails?.bookingPanel(b), emails: () => enquiriesDocs?.emails || null, afterChange: issue }));

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html'), (err) => err && res.send('Page not found')));
  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    res.status(500).send('Sorry, something went wrong. Please try again.');
  });
  return app;
}

function hasModule(id) {
  try { require.resolve(id); return true; } catch { return false; }
}

/** Fallback admin sign-in (HTTP Basic, any username) used only if enquiries-docs/ is absent. */
function basicAuthAdmin(password) {
  const crypto = require('node:crypto');
  return (req, res, next) => {
    const [, b64] = /^Basic (.+)$/.exec(req.get('authorization') || '') || [];
    const given = b64 ? Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':') : '';
    const ok = password && given.length === password.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(password));
    if (ok) return next();
    res.set('WWW-Authenticate', 'Basic realm="Companion Travel admin"').status(401).send('Sign in required');
  };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, () => console.log(`Companion Travel on http://localhost:${port}`));
}

module.exports = { createApp };
