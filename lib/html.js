'use strict';
// Tiny HTML helpers for server-rendered pages. Pages reuse the marketing site's
// /css/site.css so they match, plus /css/booking.css for the seat map and tables.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Tagged template that escapes interpolations unless wrapped with raw(). */
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) {
      const v = values[i];
      if (v instanceof Raw) out += v.s;
      else if (Array.isArray(v)) out += v.map(x => (x instanceof Raw ? x.s : esc(x))).join('');
      else if (v === null || v === undefined || v === false) out += '';
      else out += esc(v);
    }
  });
  return raw(out);
}

// Public pages share the marketing site's header and footer (public/index.html, css/site.css).
const SITE_HEADER = `<header class="site-header">
  <div class="container header-inner">
    <a href="/" class="logo"><img src="/img/favicon.svg" alt="">Companion Travel</a>
    <nav aria-label="Main">
      <input type="checkbox" id="nav-toggle" class="nav-toggle">
      <label for="nav-toggle" class="nav-toggle-label" aria-label="Menu"><span></span></label>
      <ul class="nav-list">
        <li><a href="/how-it-works.html">How it works</a></li>
        <li><a href="/the-coach.html">The coach</a></li>
        <li><a href="/routes.html">Routes &amp; prices</a></li>
        <li><a href="/trips">Book a seat</a></li>
        <li><a href="/booking">My booking</a></li>
        <li><a href="/enquire" class="btn btn-small">Enquire</a></li>
      </ul>
    </nav>
  </div>
</header>`;
const SITE_FOOTER = `<footer class="site-footer">
  <div class="container footer-grid">
    <div>
      <p class="footer-brand">Companion Travel</p>
      <p>Pets and their people, travelling together on one coach between Spain and the UK.</p>
    </div>
    <div>
      <p class="footer-heading">Explore</p>
      <ul>
        <li><a href="/how-it-works.html">How it works</a></li>
        <li><a href="/the-coach.html">The coach</a></li>
        <li><a href="/routes.html">Routes &amp; prices</a></li>
        <li><a href="/faq.html">FAQ</a></li>
      </ul>
    </div>
    <div>
      <p class="footer-heading">Your trip</p>
      <ul>
        <li><a href="/trips">Book a seat</a></li>
        <li><a href="/booking">Manage my booking</a></li>
        <li><a href="/documents">Upload pet documents</a></li>
        <li><a href="/enquire">Send an enquiry</a></li>
      </ul>
    </div>
  </div>
  <div class="container footer-small">© ${new Date().getFullYear()} Companion Travel. All rights reserved.</div>
</footer>`;

function layout({ title, body, admin = false }) {
  const header = admin
    ? `<header class="bk-header"><div class="container bk-header-inner">
  <a class="bk-brand" href="/admin">Companion Travel · Admin</a>
  <nav class="bk-nav">${html`<a href="/admin">Bookings</a><a href="/admin/trips">Trips</a><a href="/admin/trips/new">Add trip</a><a href="/admin/enquiries">Enquiries</a><a href="/admin/documents">Documents</a><a href="/">Public site</a>`}</nav>
</div></header>`
    : SITE_HEADER;
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Companion Travel</title>
<link rel="icon" href="/img/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/site.css">
<link rel="stylesheet" href="/css/booking.css">
${admin ? '<meta name="robots" content="noindex">' : ''}
</head>
<body class="${admin ? 'is-admin' : 'is-booking'}">
${header}
<main class="container bk-main">
${body}
</main>
${admin ? '<script src="/js/admin.js" defer></script>' : SITE_FOOTER}
</body>
</html>`;
}

function fmtDate(iso, opts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleDateString('en-GB', opts);
}
function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
function fmtDateTime(iso) {
  return iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : '';
}

module.exports = { esc, html, raw, layout, fmtDate, fmtTime, fmtDateTime };
