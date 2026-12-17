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
| `/trips/:code` | Seat map (upper deck), pet bay map (lower deck), prices, booking form |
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

## Trips and itinerary
The database starts with the real route, as two example trips: **Malaga to Maidstone** and **Maidstone to Malaga**. Each is 3 days, departing 08:00 each day, with animal welfare stops at 10:00 and 15:30, lunch at 12:30, and overnight stays at 18:00 in Castellón de la Plana and Clermont-Ferrand. The return runs the same stops in reverse. Customers can join and leave at any stop on the itinerary; anything other than end to end is a half journey. Each trip's itinerary is shown on its trip page and on the boarding pass, and you can edit it in admin as plain text:

```
Day 1
08:00 | Depart | Malaga
10:00-10:30 | Animal welfare stop | Almeria
```

Each trip also has a border crossing setting: `to_gb` for Spain to UK, `to_eu` for UK to Spain. This decides which pet documents the documents module asks for, and adds the UK tapeworm reminder.

## Assumptions to confirm
These follow the coach and routes pages. All the numbers are per-trip settings in the admin.
- **Coach layout:** owners on the upper deck, 8 rows of A B | C, 2+1 (22 seats: no 6C, where the stairs arrive, and no 6B, too tight beside them). Pets on the lower deck in 24 numbered bays from the coach plan: bays 1 to 9 are large, 16 to 24 medium and 10 to 15 small (the cat bays). Bay rule (Andrew, 10 Dec 2026): a 1 to 19 kg pet goes in a medium bay and a 20 to 50 kg pet in a large bay; if that size is full on the trip, the pet gets the other size. Small bays are a last resort for 1 to 19 kg pets once medium and large are both full. The bay number is confirmed with the seat on the booking, My account and the boarding pass.
- **Pet weight:** the form asks for one of two categories (Andrew, 9 Dec 2026): 1–19 kg (stored as size 'medium'; 1–19 kg fare, medium bay) or 20–50 kg (size 'large'; 20–50 kg fare, large bay). Older bookings may have size 'small', treated as 1–19 kg. Animal is Dog, Cat or Other; for Other the breed box asks "What animal?" and is required.
- **Pet bays (Andrew, 8 Dec 2026):** the booking page shows a bay map laid out like Sheet 2 (bay elevations) of the coach drawing: left and right side, upper and floor tier, rear to front, with taken bays greyed out. The customer can click a free bay for each pet, or pick it from the pet's Bay list, or leave it on Automatic. Only bays of the size the pet would get now can be chosen (see the bay rule above). Automatic does the same, at no extra cost. Bays are held for the whole trip, like seats.
- **Per booking:** 1 to 6 passengers, up to 2 pets each.
- **Prices (Andrew, 9 Dec 2026, in euros), flat fares in three bands by stops travelled (1 to 6, 7 to 8, 9 to 12 stops):** each person €200 / €300 / €400; each pet 1–19 kg €300 / €500 / €700; each pet 20–50 kg €500 / €700 / €900. A passenger pays the person fare plus a fare for each of their pets, priced by that pet's own weight; there is no extra pet price. In admin, the 9 to 12 stop and 1 to 6 stop fares are set per trip, and the middle band is halfway between them. A pet of exactly 20 kg is in the 20–50 kg fare. Pet weight is required at booking. Kennel size doesn't change the price. Bookings made before the change keep the total they were sold at.
- **Joining and leaving:** at any stop on the journey planner (Andrew, 29 Nov 2026), from welfare and lunch stops to the overnight towns. An overnight town is one stop: you arrive there at 18:00, or board there the next morning at 08:00. The fare depends on how many stops you travel (see Prices). Seats and kennels are held for the whole trip either way, so they aren't resold for the rest of the route. The pet documents follow the leg: Spain to France needs only the EU pet passport rules, and same-country legs need none.
- **Dates:** 1 June 2027 (launch) and the first return on 5 June 2027 are placeholders (the coach runs both directions every week: out Tuesday to Thursday, back Saturday to Monday).
- **Overnight stays:** pet-friendly hotels in Castellón de la Plana and Clermont-Ferrand, with your pet in your room. Shown on the itinerary and boarding pass. Whether the hotel is included in the fare is still to confirm; the booking does not book rooms.
- **Times:** local times at each stop (Spain and France are one hour ahead of the UK).
- **Payments:** no provider is connected. `demo` shows a clearly labelled test checkout that marks the booking paid. `manual` treats "Pay now" as a reservation and you mark it paid in the admin after a bank transfer or card over the phone. Stripe Checkout is the natural next step and slots into `lib/payments.js`.
- **Payment options (Andrew, 8 Dec 2026):** "Pay the full price now", or "Pay a 20% reservation deposit now" with the full payment due by 5pm UK local time (Europe/London), 5 days before the customer's departure date (from their joining stop). The deposit option is not offered when the journey starts within 5 days. The deposit is refundable if the booking is cancelled up to 14 days before the journey (shown to customers; refunds are handled by hand). Unpaid bookings hold seats and kennels for 48 hours, then release them; once the deposit is paid the seats stay held, and admin shows an overdue balance. Settings: `DEPOSIT_PERCENT` (default 20).
- **Price summary:** itemised with the ticket and band names from the Fares page (public/charges.html), e.g. "2x Person, Band 3 (9–12 stops)", "1x Pet 1–19 kg, Band 3 (9–12 stops)", "1x Pet 20–50 kg, Band 3 (9–12 stops)", then the total (Andrew, 8 and 9 Dec 2026).
- **Boarding passes:** issued once a booking is paid **and** every pet's documents are approved (Andrew's How it works wording: "mandatory before a ticket can be issued"). The required documents come from the documents module, per pet and direction of travel: into the UK, microchip, rabies vaccination, EU pet passport or AHC, a signed fit-to-travel declaration, and tapeworm treatment for dogs; from the UK to Spain or France, microchip, rabies vaccination and an AHC issued within 10 days; between Spain and France (half journeys such as Malaga to Clermont-Ferrand), an EU pet passport showing the microchip and rabies vaccination. The rules follow each booking's own joining and leaving stops, not just the trip. Trips within one country and passengers without a pet need none. Until then the booking page lists what is outstanding and links to the upload page. Admin sees the same list on the booking page, gets a warning on the check-in screen, and can still download a paid booking's passes (for example when documents were checked in person). Set `BOARDING_PASS_REQUIRES_DOCS=false` to switch the check off.
- **Not built yet:** confirmation emails, customer self-cancellation and refunds, return trips.

## Booking flow and accounts

1. **Journey** (`/book`): choose where you join and leave and a date. Matching coaches are listed with the price for that leg.
2. **Tickets and seats** (`/trips/:code`): seats, pets, and your details. Signed-in customers book under their account. Others can create an account on the same form or continue as a guest.
3. **Payment** (`/pay/:ref`): while no payment provider is connected (`PAYMENT_PROVIDER=demo`), this is a test card page. Only the test card 4242 4242 4242 4242 is accepted (4000 0000 0000 0002 is declined), so nobody types in a real card. Card details are never stored. With a deposit, the first payment is the deposit and the next is the balance; "pay later" on this page leads to the confirmation.
4. **Confirmation** (`/booking/:ref/confirmed`): reference, summary, what happens next, and an optional "save to an account" for guests.

**My account** (`/account`) lists the customer's bookings with payment, document and boarding pass status. Each booking page shows the pet document checklist with uploads, and the boarding pass PDF once it's paid and approved.

- Accounts use an email and password (stored as a scrypt hash), with a 30-day sign-in cookie.
- Guests: the browser they booked on remembers their bookings in a signed cookie. On another device they open a booking with its reference and email.
- A booking is never added to an account just because the email matches, because email addresses aren't verified. It needs the booking link, or the reference and email.
- Email confirmations aren't sent yet, because no email service is connected.

The old `/trips` and `/booking` pages redirect to `/book` and `/account`.
