# Companion Travel

Website for Companion Travel: dogs and owners travel together on a converted double-deck coach, with a climate-controlled kennel area on the lower deck. First journeys Q1 2027.

## What's here
- `public/` – the marketing pages as plain HTML and CSS (no build step): home, how it works, the coach, routes & prices, FAQ, contact.
- `public/css/site.css` – shared styles. Palette and fonts are listed at the top and in `docs/brand.md`.
- `.github/workflows/pages.yml` – publishes `public/` to GitHub Pages on every push to `main`.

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

## Placeholders
Every guess is wrapped in `<mark class="guess">` and shows highlighted on the site, with a banner explaining it. Find them all with:

```sh
grep -o '<mark class="guess"[^>]*>[^<]*' public/*.html | sed 's/<mark[^>]*>//'
```

See `docs/placeholders.md` for the list to confirm. When something is confirmed, remove the `<mark>` wrapper. When nothing is left, delete the `.draft-banner` line from each page.

## Preview locally
```sh
cd public && python3 -m http.server 8080
```
