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

function layout({ title, body, admin = false }) {
  const nav = admin
    ? html`<a href="/admin">Bookings</a><a href="/admin/trips">Trips</a><a href="/admin/trips/new">Add trip</a><a href="/">Public site</a>`
    : html`<a href="/">Home</a><a href="/trips">Book a seat</a><a href="/booking">Manage booking</a><a href="/enquire">Enquire</a><a href="/documents">Upload documents</a>`;
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Companion Travel</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/site.css">
<link rel="stylesheet" href="/css/booking.css">
${admin ? '<meta name="robots" content="noindex">' : ''}
</head>
<body class="${admin ? 'is-admin' : ''}">
<header class="bk-header"><div class="container bk-header-inner">
  <a class="bk-brand" href="${admin ? '/admin' : '/'}">Companion Travel${admin ? ' · Admin' : ''}</a>
  <nav class="bk-nav">${nav}</nav>
</div></header>
<main class="container bk-main">
${body}
</main>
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
