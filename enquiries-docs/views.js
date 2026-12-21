const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Public pages reuse the marketing site's header, footer and /css/site.css so
// they match (links are absolute because these pages live under /documents/...).
// Keep in step with public/index.html.
const SITE_HEADER = `<header class="site-header">
  <div class="container header-inner">
    <a href="/" class="logo">Companion Travel</a>
    <nav aria-label="Main">
      <input type="checkbox" id="nav-toggle" class="nav-toggle">
      <label for="nav-toggle" class="nav-toggle-label" aria-label="Menu"><span></span></label>
      <ul class="nav-list">
        <li><a href="/how-it-works.html">How it works</a></li>
        <li><a href="/the-coach.html">The coach</a></li>
        <li><a href="/routes.html">Routes &amp; prices</a></li>
        <li><a href="/faq.html">FAQ</a></li>
        <li><a href="/contact.html">Contact</a></li>
        <li class="nav-cta"><a href="/account" class="btn btn-small btn-outline">My account</a></li>
        <li class="nav-cta"><a href="/book" class="btn btn-small">Book a journey</a></li>
      </ul>
    </nav>
  </div>
</header>`;

const SITE_FOOTER = `<footer class="site-footer">
  <div class="container footer-grid">
    <div>
      <p class="footer-brand">Companion Travel</p>
      <p>Pets and their people, travelling together on one coach. First journey 1 June 2027.</p>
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
      <p class="footer-heading">Get in touch</p>
      <ul>
        <li><a href="/enquire">Send an enquiry</a></li>
        <li><a href="/documents">Upload pet documents</a></li>
        <li><a href="mailto:bookings@companiontravel.co.uk">bookings@companiontravel.co.uk</a></li>
        <li>+44 0000 000000</li>
      </ul>
    </div>
  </div>
  <div class="container footer-small">© 2026 Companion Travel. All rights reserved.</div>
</footer>`;

// Staff pages share the admin console header (lib/adminNav.js); this
// module's own simple header is only used if that file is missing.
const ADMIN_HEADER = (() => {
  try { return require('../lib/adminNav').adminHeader(); } catch {
    return `<header class="top"><a href="/admin" class="brand">Companion Travel · Admin</a>
<nav><a href="/admin/documents">Documents</a><a href="/admin/enquiries">Enquiries</a><form method="post" action="/admin/logout"><button class="link">Sign out</button></form></nav></header>`;
  }
})();

function page(title, body, { admin = false } = {}) {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Companion Travel</title>
<link rel="icon" href="/img/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:ital,wght@0,500;0,600;0,700;1,600;1,700&family=Inter:wght@400;500;600&family=Playfair+Display:wght@600;700&display=swap">
<link rel="stylesheet" href="/css/site.css?v=20261218b">
<link rel="stylesheet" href="/enquiries-docs/static/style.css">
${admin ? '<link rel="stylesheet" href="/css/admin.css?v=20261221r">\n<meta name="robots" content="noindex">' : ''}
</head><body class="ed ${admin ? 'ed-admin adm-plain' : 'ed-public'}">
${admin ? ADMIN_HEADER : SITE_HEADER}
<main class="ed-main">${body}</main>
${admin ? '<script src="/js/admin.js?v=2" defer></script>' : SITE_FOOTER}
</body></html>`;
}

const options = (map, selected) => Object.entries(map)
  .map(([k, v]) => `<option value="${esc(k)}"${k === selected ? ' selected' : ''}>${esc(typeof v === 'string' ? v : v.label)}</option>`).join('');

const errors = (list) => list && list.length
  ? `<div class="alert error" role="alert"><ul>${list.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '';

const badge = (status) => `<span class="badge ${esc(status)}">${esc(status.replace('_', ' '))}</span>`;

module.exports = { esc, page, options, errors, badge };
