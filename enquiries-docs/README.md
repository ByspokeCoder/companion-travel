# Enquiries and pet document uploads

Express router for the enquiry form, booking-linked pet document uploads, and admin review.

```js
app.use(require('./enquiries-docs')({
  db,                                        // shared DatabaseSync (bookings, booking_dogs tables; optional booking_dogs.species = dog | cat | other)
  travelDirection: (booking) => 'to_gb', // or 'to_eu', 'eu_internal' (Spain <-> France), 'domestic'
}));
```

My account: pass `currentBookings: (req) => bookings` (the signed-in account's or guest session's bookings) and `accountUrl: (ref) => '/account/bookings/' + ref`. Those customers reach `/documents/booking/:reference` without reference + email. Embed `router.renderDocumentsPanel(booking, { returnTo })` on the account booking page; uploads return to `returnTo` (same-site paths only).

Needs `express@^5` and `multer@^2` in `package.json`. Tests: `node --test test/enquiries-docs.test.js`.

| Path | Who | What |
|---|---|---|
| `/enquire` | Public | Enquiry form (honeypot + rate limit against spam) |
| `/documents` | Customer | Sign in with booking reference + email, see checklist per pet, upload files |
| `/admin/login` | Andrew | Password sign-in (`ADMIN_PASSWORD`) |
| `/admin/documents` | Andrew | Review queue: preview, approve, or reject with a note to the customer |
| `/admin/enquiries` | Andrew | Enquiry inbox with status and private notes |

The router exposes `router.requireAdmin` so other modules can share the same admin sign-in.

## Environment
- `ADMIN_PASSWORD` (required for admin), `SESSION_SECRET` (required in production), `UPLOAD_DIR` (default `data/uploads`).

## Storage and security
- Files are stored on the server disk in `UPLOAD_DIR` under random names, never in `public/` and never in git (`data/uploads/` must stay in `.gitignore`).
- File type is checked from the file's contents (PDF, JPG, PNG, HEIC only), 10 MB max.
- Customers only ever see their own booking's files. Files are served with `nosniff` and a sandbox CSP.
- Every upload, view by admin, approval and rejection is logged in `pet_document_events`.

## Assumptions to confirm with Andrew
- Required documents (see `config.js`), as set by Andrew. Into the UK: microchip, rabies vaccination (21 days to 3 years old), EU pet passport or AHC, tapeworm treatment for dogs 1 to 5 days before arrival, and a signed declaration that the pet is not for sale or transfer of ownership, is healthy and fit to travel, and was born and bred in captivity. UK to Spain or France: microchip, rabies vaccination, and an AHC from an official UK vet issued no more than 10 days before entering the EU. Spain <-> France: EU pet passport (issued in the EU), microchip, and a rabies vaccination recorded in the passport. Trips within one country, or bookings without pets, need none.
- Boarding passes: `router.documentStatus(booking)` returns `{ cleared, outstanding }`; a booking is cleared only when every requirement for every pet has an approved document.
- Local disk storage. On a host without a persistent disk, switch to private object storage (e.g. S3 or Cloudflare R2).
- Email notifications are a stub (`notify` option logs to console) until an email provider is chosen.
