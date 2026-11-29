# Seat booking, boarding passes and admin

Node 22.5+ and Express 5, with the built-in `node:sqlite` database (`data/companion.db`, not committed).

## Run it
```sh
npm install
ADMIN_PASSWORD=choose-one npm start      # http://localhost:3000
npm test
```

| Page | What it does |
|---|---|
| `/trips` | Upcoming trips with seats and kennels left |
| `/trips/:code` | Seat map (upper deck), kennel sizes and prices (lower deck), booking form |
| `/booking` | Find a booking by reference (CT-XXXXXX) and email |
| `/booking/:ref?t=…` | Private "manage booking" link: status, pay, print boarding passes |
| `/booking/:ref/boarding-pass.pdf?t=…` | A4 PDF, one page per passenger, with a signed QR code |
| `/admin` | Bookings with filters, totals and CSV export |
| `/admin/trips` | Add and edit trips, fares and coach layout |
| `/admin/trips/:code/manifest` | Printable passenger and kennel list with check-in and document status |
| `/admin/checkin/:token` | Opens when staff scan a boarding pass QR code; one tap checks the passenger in |
| `/api/trips`, `/api/trips/:code`, `POST /api/bookings` | JSON versions for later use |

Admin uses the shared sign-in from `enquiries-docs/` (`/admin/login`). If that module isn't present, admin falls back to a browser password prompt using `ADMIN_PASSWORD`.

## Settings (environment variables)
| Name | Default | Notes |
|---|---|---|
| `ADMIN_PASSWORD` | none | Required for admin |
| `APP_SECRET` | random | Signs boarding pass QR codes. Set it in production, or passes stop scanning after a restart |
| `BASE_URL` | from request | Full site address, used in QR codes, e.g. `https://companiontravel.co.uk` |
| `PAYMENT_PROVIDER` | `demo` (dev), `manual` (production) | See payments below |
| `RESERVE_HOLD_HOURS` | 48 | How long an unpaid reservation holds seats and kennels |
| `SEED_DEMO_TRIPS` | true | Adds three example trips to an empty database |
| `DB_PATH`, `PORT`, `TRUST_PROXY` | | Hosting settings |

## Assumptions to confirm
These follow the coach and routes pages. All the numbers are per-trip settings in the admin.
- **Coach layout:** owners on the upper deck, 8 rows of A B | C D (32 seats). Dogs on the lower deck in 16 kennels: 6 small, 6 medium, 4 large.
- **Dog sizes:** small under 10 kg, medium 10 to 25 kg, large over 25 kg. The form suggests a size from the weight.
- **Kennels:** assigned automatically. If a size is sold out, the dog gets the next size up at its own size's price.
- **Per booking:** 1 to 6 passengers, up to 2 dogs each.
- **Prices:** seat fare plus a kennel fare by size, one way. The seed trips use the "from" prices on the routes page; medium and large kennel prices are guesses. Return fares (10% off) are not built yet.
- **Payments:** no provider is connected. `demo` shows a clearly labelled test checkout that marks the booking paid. `manual` treats "Pay now" as a reservation and you mark it paid in the admin after a bank transfer or card over the phone. Stripe Checkout is the natural next step and slots into `lib/payments.js`.
- **Reservations:** "Reserve now, pay later" holds seats and kennels for 48 hours, then releases them.
- **Boarding passes:** available once a booking is paid. The how-it-works page says once documents are approved; the manifest and check-in screen show each dog's document status so staff can check at boarding.
- **Not built yet:** confirmation emails, customer self-cancellation and refunds, return trips.
