const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(title, body, { admin = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Companion Travel</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=Inter:wght@400;500;600&display=swap">
<link rel="stylesheet" href="/enquiries-docs/static/style.css">
</head><body><header class="top"><a href="/" class="brand">Companion Travel</a>
<nav>${admin
    ? '<a href="/admin/documents">Documents</a><a href="/admin/enquiries">Enquiries</a><form method="post" action="/admin/logout"><button class="link">Sign out</button></form>'
    : '<a href="/enquire">Enquire</a><a href="/documents">Upload documents</a>'}</nav></header>
<main>${body}</main></body></html>`;
}

const options = (map, selected) => Object.entries(map)
  .map(([k, v]) => `<option value="${esc(k)}"${k === selected ? ' selected' : ''}>${esc(typeof v === 'string' ? v : v.label)}</option>`).join('');

const errors = (list) => list && list.length
  ? `<div class="alert error" role="alert"><ul>${list.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '';

const badge = (status) => `<span class="badge ${esc(status)}">${esc(status.replace('_', ' '))}</span>`;

module.exports = { esc, page, options, errors, badge };
