# Companion Travel

Website for Companion Travel: pets and owners travel together on a converted double-deck coach, with a climate-controlled kennel area on the lower deck. First journey 1 June 2027.

## Try it

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/ByspokeCoder/companion-travel?quickstart=1)

Runs the full site with test payments in your browser. See [docs/try-it.md](docs/try-it.md) for a walkthrough.

## What's here
- `public/` – the marketing pages as plain HTML and CSS (no build step): home, how it works, the coach, routes & prices, FAQ, contact.
- `public/css/site.css` – shared styles. Palette and fonts are listed at the top and in `docs/brand.md`.
- `.github/workflows/pages.yml` – publishes `public/` to GitHub Pages on every push to `main`, served at https://www.companiontravel.co.uk (the custom domain is set in `public/CNAME` and in the repo's Settings > Pages).

The booking, enquiry and document-upload features are being added as a Node 22 + Express server that serves `public/` and adds:
- `/trips`, `/booking/*` – seat booking and boarding passes
- `/enquire` – enquiry form
- `/documents` – pet document uploads
- `/admin` – staff area

On GitHub Pages only the static pages work; those links need the Node server, which needs a Node host.

### Run the full site with the server
```sh
npm install
ADMIN_PASSWORD=choose-one npm start   # http://localhost:3000
npm test
```
Booking details, settings and assumptions: `docs/booking.md`.
Putting it live (Render): `docs/hosting.md`.
Enquiry emails filed by booking or enquiry reference (bookings@ mailbox over IMAP/SMTP): `docs/email.md`.

## Placeholders
Some details on the site (fares, contact details, some coach features and FAQ answers) were written as placeholders. They are not highlighted on the site; `docs/placeholders.md` lists them so they can be confirmed or replaced.

## Preview locally
```sh
cd public && python3 -m http.server 8080
```
