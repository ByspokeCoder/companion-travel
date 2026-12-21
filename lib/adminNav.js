'use strict';
// One admin console header for every staff page: bookings and schedule
// (routes/admin.js, lib/html.js) and documents and enquiries (enquiries-docs/).
// public/js/admin.js marks the current section; public/css/admin.css styles it.

const ADMIN_NAV = [
  ['dashboard', '/admin', 'Dashboard'],
  ['bookings', '/admin/bookings', 'Bookings'],
  ['outstanding', '/admin/outstanding', 'Outstanding'],
  ['schedule', '/admin/schedule', 'Schedule'],
  ['documents', '/admin/documents', 'Documents'],
  ['enquiries', '/admin/enquiries', 'Enquiries'],
  ['refunds', '/admin/refunds', 'Refunds'],
  ['data', '/admin/data', 'Export and backup'],
];

/** Which section a path belongs to, e.g. /admin/trips/x/manifest -> schedule. */
function adminSection(path) {
  const p = String(path || '').replace(/\/+$/, '') || '/admin';
  if (p === '/admin') return 'dashboard';
  if (/^\/admin\/(trips|schedule|checkin)/.test(p)) return 'schedule';
  const hit = ADMIN_NAV.find(([, href]) => href !== '/admin' && p.startsWith(href));
  return hit ? hit[0] : '';
}

function adminHeader() {
  return `<header class="adm-header">
  <div class="adm-header-inner">
    <a class="adm-brand" href="/admin">Companion Travel <span>Admin</span></a>
    <div class="adm-tools"><a href="/" target="_blank" rel="noopener">Public site</a><form method="post" action="/admin/logout"><button type="submit" class="adm-link">Sign out</button></form></div>
  </div>
  <nav class="adm-nav" aria-label="Admin">${ADMIN_NAV.map(([key, href, label]) => `<a href="${href}" data-section="${key}">${label}</a>`).join('')}</nav>
</header>`;
}

module.exports = { ADMIN_NAV, adminSection, adminHeader };
