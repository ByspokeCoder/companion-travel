// Companion Travel booking, simulated entirely in the browser for the static site
// (GitHub Pages has no server). Mirrors the real booking server's rules: route and
// stops, flat person and pet fares by stops travelled, seats and kennels, pet document rules,
// accounts or guest, test card payment, My account and boarding passes.
// Everything is stored in this browser's localStorage; nothing is sent anywhere.
(function () {
  'use strict';

  // ---------- Helpers ----------
  const app = document.getElementById('app');
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (cents) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }).format(cents / 100).replace(/\.00$/, '');
  const key = (s) => String(s || '').trim().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const fmtDate = (iso, opts) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', opts || { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  // Re-render even when the address doesn't change (e.g. signing out on My account).
  const go = (path) => { if (location.hash === '#' + path) route(); else location.hash = '#' + path; };

  // ---------- The route and weekly timetable (timetable.js, shared with the home page search) ----------
  const { SOUTH_DAYS, NORTH_DAYS, weeklySettings, saveWeekly, weeklyTopUp, addWeekTrip, otherEnd, points } = window.CTTimetable;
  const loadTrips = window.CTTimetable.load;
  let TRIPS = loadTrips();
  const saveTrips = () => window.CTTimetable.save(TRIPS);
  const tripBy = (code) => TRIPS.find((t) => t.code === code);
  const openTrips = () => TRIPS.filter((t) => (t.status || 'open') === 'open').sort((a, b) => a.date.localeCompare(b.date));
  const overnightsOf = (t) => t.days.slice(0, -1).map((d) => d.stops[d.stops.length - 1].location);
  const tripStart = (t) => t.days[0].stops[0].time;

  /** The journey picker's data: each open coach's stops with the dates it calls there. */
  const journeyData = () => window.CTTimetable.journeyData(openTrips());
  const pickerFields = (names, fromOpts, toOpts, date) => `<div class="jp-fields">
      <label>Departure<select name="${names.from}" id="${names.fromId}" class="jp-from" required>${fromOpts}</select></label>
      <div class="jp-date-field"><label for="jp_date">Departure date</label><input type="date" name="${names.date}" id="jp_date" class="jp-date" value="${date || ''}"></div>
      <label>Destination<select name="${names.to}" id="${names.toId}" class="jp-to" required>${toOpts}</select></label>
    </div><p class="hint jp-hint" aria-live="polite"></p>`;
  const dayDate = (trip, n) => fmtDate(addDays(trip.date, n - 1), { weekday: 'short', day: 'numeric', month: 'short' });
  // ---------- Payment options (Andrew, 8 Dec 2026) ----------
  // Pay in full now, or a 20% deposit now and the balance 5 days before the journey (not offered
  // within 5 days of it). The deposit is refundable on cancellation up to 14 days before.
  const DEPOSIT_PERCENT = 20, BALANCE_DAYS = 5, REFUND_DAYS = 14;
  function legStart(trip, stop) {
    const p = points(trip).find((x) => x.location === stop) || points(trip)[0];
    return new Date(`${addDays(trip.date, (p.day || 1) - 1)}T${p.time || '08:00'}:00`);
  }
  const daysBefore = (d, n) => new Date(d.getTime() - n * 86400e3);
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const depositOk = (trip, stop) => ukFivePm(balanceDayFor(trip, stop)) > new Date();
  const depositFor = (total) => Math.round(total * DEPOSIT_PERCENT / 100 / 100) * 100;
  function amountDue(b) {
    if (b.status === 'reserved') return b.mode === 'deposit' && b.deposit ? { kind: 'deposit', cents: b.deposit } : { kind: 'full', cents: b.total };
    if (b.status === 'deposit_paid') return { kind: 'balance', cents: b.total - b.deposit };
    return null;
  }
  const payLabel = (b) => { const d = amountDue(b); return d ? `Pay ${money(d.cents)}${d.kind === 'full' ? '' : ' ' + d.kind}` : ''; };
  // Full payment is due by 5pm UK local time, 5 days before the departure date (Andrew, 8 Dec 2026).
  const dueDay = (b) => `5pm UK local time on ${fmtDate(b.balanceDue)}`;
  function ukFivePm(isoDay) {
    const guess = new Date(`${isoDay}T17:00:00Z`);
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(guess));
    return new Date(guess.getTime() - (h - 17) * 3600e3);
  }
  const balanceDayFor = (trip, stop) => { const p = points(trip).find((x) => x.location === stop) || points(trip)[0]; return addDays(trip.date, (p.day || 1) - 1 - BALANCE_DAYS); };
  function refundNote(b) {
    const by = daysBefore(legStart(tripBy(b.trip), b.from), REFUND_DAYS);
    return by > new Date() ? `The deposit is refundable if you cancel by ${fmtDate(isoDay(by))} (${REFUND_DAYS} days before your journey).` : '';
  }
  function dueText(b) {
    const d = amountDue(b);
    if (!d) return '';
    if (d.kind === 'deposit') return `<strong>Pay the ${money(d.cents)} deposit within 48 hours</strong> to keep your seats. The balance of ${money(b.total - b.deposit)} is due by ${dueDay(b)}. ${refundNote(b)}`;
    if (d.kind === 'balance') return `<strong>Pay the balance of ${money(d.cents)} by ${dueDay(b)}</strong>. Your deposit is paid and your seats are held. ${refundNote(b)}`;
    return `<strong>Pay ${money(d.cents)} within 48 hours</strong> to keep your seats.`;
  }
  const canonStop = (trip, v) => (points(trip).find((p) => key(p.location) === key(v)) || {}).location;
  const allStops = () => { const s = []; openTrips().forEach((t) => points(t).forEach((p) => { if (!s.includes(p.location)) s.push(p.location); })); return s; };

  // ---------- Fares (cents): three bands by stops travelled ----------
  // Flat fares (Andrew, 9 Dec 2026): one per person and one per pet by weight, for
  // 1 to 6, 7 to 8 and 9 to 12 stops. Same as lib/booking.js and lib/weekly.js.
  const BANDS = [
    { max: 6, person: 20000, petSmall: 30000, petLarge: 50000 },
    { max: 8, person: 30000, petSmall: 50000, petLarge: 70000 },
    { max: Infinity, person: 40000, petSmall: 70000, petLarge: 90000 },
  ];
  function faresFor(stops, total) {
    const b = stops >= total ? BANDS[2] : BANDS.find((x) => stops <= x.max);
    return { person: b.person, petSmall: b.petSmall, petLarge: b.petLarge };
  }
  // Each person pays the person fare, and each pet its own fare: 1 to 19 kg, or 20 to 50 kg.
  const passengerFare = (f, pets) => f.person + pets.reduce((s, p) => s + (p.size === 'large' ? f.petLarge : f.petSmall), 0);
  // Itemised price, one line per fare as named on the Fares page (charges.html), e.g.
  // "2x Person, Band 1 (1–6 stops)", "1x Pet 1–19 kg, Band 1 (1–6 stops)".
  const bandLabel = (stops, total) => stops >= total || stops > 8 ? 'Band 3 (9–12 stops)' : stops > 6 ? 'Band 2 (7–8 stops)' : 'Band 1 (1–6 stops)';
  function fareLines(f, band, passengers) {
    const items = [['person', 'Person', f.person], ['small', 'Pet 1–19 kg', f.petSmall], ['large', 'Pet 20–50 kg', f.petLarge]];
    const n = { person: 0, small: 0, large: 0 };
    passengers.forEach((p) => {
      n.person++;
      p.pets.forEach((d) => { n[d.size === 'large' ? 'large' : 'small']++; });
    });
    return items.filter(([k]) => n[k]).map(([k, label, unit]) => ({ qty: n[k], label: `${label}, ${band}`, unit, amount: n[k] * unit }));
  }
  const fareRows = (lines) => lines.map((l) => `<tr><td>${l.qty ? l.qty + 'x ' : ''}${esc(l.label)}${l.qty > 1 ? ` (${money(l.unit)} each)` : ''}</td><td class="num">${money(l.amount)}</td></tr>`).join('');
  const fareTable = (lines, totalHtml) => `<table class="fare-lines"><tbody>${fareRows(lines)}</tbody><tfoot><tr><th scope="row">Total</th><td class="num"><strong>${totalHtml}</strong></td></tr></tfoot></table>`;
  function bookingBreakdown(b) {
    const last = points(tripBy(b.trip)).length - 1;
    const extra = b.deposit && b.status !== 'cancelled' ? `<tr class="sub"><td>Deposit (${DEPOSIT_PERCENT}%)${b.status === 'reserved' ? ', due now' : ', paid'}</td><td class="num">${money(b.deposit)}</td></tr>
      <tr class="sub"><td>Balance${b.status === 'paid' ? ', paid' : `, due by ${dueDay(b)}`}</td><td class="num">${money(b.total - b.deposit)}</td></tr>` : '';
    // Hotel rooms for the overnight stays (public/js/hotels.js) follow the fares.
    return fareTable(fareLines(faresFor(b.stops, last), bandLabel(b.stops, last), b.passengers).concat(CTHotels.savedLines(b.hotels)), money(b.total)).replace('</tfoot>', extra + '</tfoot>');
  }

  // ---------- Coach: seats upstairs, kennels downstairs ----------
  // Upper deck 2+1 (A B | C), 8 rows. No seat at 6C (the stairs arrive there) or 6B (too tight beside them). 22 seats.
  const ROWS = 8, LETTERS = ['A', 'B', '-', 'C'], NO_SEAT = new Set(['6B', '6C']), STAIRS = '6C';
  const ALL_SEATS = []; for (let r = 1; r <= ROWS; r++) LETTERS.forEach((L) => { if (L !== '-' && !NO_SEAT.has(r + L)) ALL_SEATS.push(r + L); });
  // Lower deck pet bays, from the coach plan: 1-9 floor tier for pets 20 to 50 kg, 10-15 the 50 cm
  // cat bays (a last resort) and 16-24 upper tier for pets 1 to 19 kg.
  const bay = (from, to, size) => Array.from({ length: to - from + 1 }, (_, i) => ({ label: 'Bay ' + (from + i), size }));
  const KENNELS = [].concat(bay(1, 9, 'large'), bay(10, 15, 'small'), bay(16, 24, 'medium'));
  const SIZES = ['small', 'medium', 'large'];
  const SIZE_SHORT = { small: 'S', medium: 'M', large: 'L' };
  const SIZE_LABEL = { large: 'Large, pets 20 to 50 kg', medium: 'Medium, pets 1 to 19 kg', small: 'Small, pets 1 to 19 kg' };
  // Where each bay sits, from Sheet 2 (bay elevations) of the coach drawing: both sides seen from the
  // aisle, rear on the left, front on the right, widths in cm. Same as BAY_ELEVATION in lib/booking.js.
  const run = (from, to, w) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => ({ bay: from + (to > from ? i : -i), w }));
  const ELEVATION = [
    { side: 'Left side', rows: [{ tier: 'upper', cells: run(10, 15, 50).concat(run(16, 18, 100)) }, { tier: 'floor', cells: run(1, 4, 111).concat([{ bay: 5, w: 156 }]) }] },
    { side: 'Right side', rows: [{ tier: 'upper', cells: run(24, 19, 100) }, { tier: 'floor', cells: run(9, 6, 111).concat([{ fixed: 'Kit locker', w: 156 }]) }] },
  ];
  // Two weight choices (Andrew, 9 Dec 2026).
  const WEIGHTS = [['medium', '1–19 kg'], ['large', '20–50 kg']];
  // Same as bayTiers in lib/booking.js (Andrew, 10 Dec 2026): 1-19 kg medium, else large, else small; 20-50 kg large, else medium.
  const tiers = (size) => (size === 'large' ? [['large'], ['medium']] : [['medium'], ['large'], ['small']]);
  const suits = (size, fits) => !!fits && fits.split(' or ').includes(size);
  // The bay sizes a pet can have right now, e.g. 'small or medium', given the bays still free.
  const fitsFor = (size, isFree) => { const t = tiers(size).find((tier) => tier.some((sz) => KENNELS.some((k) => k.size === sz && isFree(k)))); return t ? t.join(' or ') : null; };
  // A few seats already sold, so the demo coach looks like a real one.
  const PRESOLD = { 'MAL-MAI-2027-06-01': { seats: ['1A', '1B', '2C', '5A', '7C'], kennels: ['Bay 1', 'Bay 10', 'Bay 16'] }, 'MAI-MAL-2027-06-05': { seats: ['3A', '3B', '8C'], kennels: ['Bay 2', 'Bay 17'] } };

  // ---------- Pet document rules (same as the documents module) ----------
  const COUNTRY = { malaga: 'ES', almeria: 'ES', murcia: 'ES', valencia: 'ES', 'castellon de la plana': 'ES', barcelona: 'ES', perpignan: 'FR', 'la canourgue': 'FR', 'clermont-ferrand': 'FR', bourges: 'FR', versailles: 'FR', calais: 'FR', maidstone: 'GB' };
  function legDirection(from, to) {
    const a = COUNTRY[key(from)], b = COUNTRY[key(to)];
    if (!a || !b || a === b) return 'domestic';
    return b === 'GB' ? 'to_gb' : a === 'GB' ? 'to_eu' : 'eu_internal';
  }
  const BOTH = ['to_gb', 'to_eu'];
  // One row per requirement per pet; each upload is tagged with its row (`req`). An EU pet passport
  // uploaded for the passport row also covers microchip and rabies. Same rules and wording as
  // enquiries-docs/config.js REQUIREMENTS (copied: GitHub Pages can't load it).
  const REQS = [
    { key: 'eu_passport', label: 'EU pet passport', proof: 'Upload a photo of the passport pages showing your pet\'s details, microchip and rabies vaccination.', hint: 'Must be issued in an EU country.', dirs: ['eu_internal'], accepts: ['pet_passport'], type: 'pet_passport' },
    { key: 'microchip', label: 'Microchip', proof: 'Upload a photo or scan of the microchip record, or the passport page that shows the microchip number.', hint: 'Implanted before the rabies vaccination. You will need to have the code available when providing evidence.', dirs: BOTH.concat('eu_internal'), accepts: ['microchip_record', 'pet_passport', 'health_certificate'], type: 'microchip_record' },
    { key: 'rabies_eu', label: 'Rabies vaccination', proof: 'Upload a photo of the passport page with the rabies vaccination.', hint: 'Valid, and recorded in the EU pet passport.', dirs: ['eu_internal'], accepts: ['pet_passport'], type: 'pet_passport' },
    { key: 'rabies', label: 'Rabies vaccination', proof: 'Upload a photo or scan of the rabies vaccination record, or the passport page that shows it.', hint: 'Given at least 21 days before entry, and no more than 3 years ago.', dirs: BOTH, accepts: ['rabies_vaccination', 'pet_passport', 'health_certificate'], type: 'rabies_vaccination' },
    { key: 'passport_or_ahc', label: 'EU pet passport or Animal Health Certificate', proof: 'Upload a photo of the passport\'s details pages, or a scan of the Animal Health Certificate.', hint: 'Pets that live in Great Britain use an Animal Health Certificate instead.', dirs: ['to_gb'], accepts: ['pet_passport', 'health_certificate'], type: 'pet_passport' },
    { key: 'ahc', label: 'Animal Health Certificate (AHC)', proof: 'Upload a scan or photo of every page of the Animal Health Certificate.', hint: 'From an official UK vet, issued no more than 10 days before your pet enters the EU.', dirs: ['to_eu'], accepts: ['health_certificate'], type: 'health_certificate' },
    { key: 'tapeworm', label: 'Tapeworm treatment', proof: 'Upload a photo of the vet-signed tapeworm entry in the passport or certificate.', hint: 'Dogs only. A vet must give and record it 1 to 5 days before arrival in the UK.', dirs: ['to_gb'], species: ['dog'], accepts: ['tapeworm_treatment'], type: 'tapeworm_treatment' },
    { key: 'declaration', label: 'Signed declaration', proof: 'Upload a photo or scan of the signed declaration.', hint: 'Confirms your pet is not for sale or transfer of ownership, is healthy and fit to travel, and was born and bred in captivity. Your host will give you the form.', dirs: ['to_gb'], accepts: ['declaration'], type: 'declaration' },
  ];
  const reqsFor = (dir, species) => REQS.filter((r) => r.dirs.includes(dir) && (!r.species || r.species.includes(species || 'dog')));
  const RANK = { approved: 3, pending: 2, rejected: 1 };
  const STATUS_LABEL = { approved: 'Approved', pending: 'Pending review', rejected: 'Please re-upload', missing: 'Needed' };
  const PASSPORT_COVERS = ['microchip', 'rabies', 'rabies_eu'];

  function docStatus(b) {
    const dir = legDirection(b.from, b.to), pets = allPets(b);
    const lists = pets.map((pet) => ({
      pet,
      items: reqsFor(dir, pet.species).map((r) => {
        // A file replaced by a newer upload on the same row no longer counts.
        const forPet = b.docs.filter((d) => !d.replacedBy && (d.pet == null || d.pet === pet.id));
        // Its own uploads (older demo uploads have no row: match those by document type).
        const own = forPet.filter((d) => d.req ? d.req === r.key : r.accepts.includes(d.type));
        const viaPassport = PASSPORT_COVERS.includes(r.key) ? forPet.filter((d) => d.req === 'eu_passport' && d.status === 'approved') : [];
        const best = own.concat(viaPassport).sort((x, y) => (RANK[y.status] || 0) - (RANK[x.status] || 0))[0];
        const latest = own[own.length - 1];
        return { key: r.key, label: r.label, proof: r.proof, hint: r.hint, type: r.type, pet: pet.id, status: best ? best.status : 'missing',
          file: latest ? latest.file : best ? 'Covered by the EU pet passport' : '', note: best && best.status === 'rejected' ? best.note || '' : '' };
      }),
    }));
    const missing = [].concat.apply([], lists.map((l) => l.items.filter((i) => i.status !== 'approved')));
    return { dir, lists, ok: missing.length === 0, needed: missing.filter((i) => i.status !== 'pending').length };
  }
  const allPets = (b) => [].concat.apply([], b.passengers.map((p) => p.pets));

  // ---------- Requirements checklist per booking (same rules as lib/requirements.js) ----------
  // Payment; passport or ID per person where the journey checks it (details valid, then checked by
  // staff); each pet's documents approved; each overnight hotel booked by staff. Staff ticks are kept
  // in b.checks. When everything is done the boarding passes are issued (b.passesIssuedAt) and the
  // customer is emailed (demo: added to the booking's emails, nothing is sent).
  const REMINDER_FROM_DAYS = 30, REMINDER_EVERY_DAYS = 7, REMINDER_LAST_WEEK_EVERY_DAYS = 2;
  const shortDay = (iso) => iso ? fmtDate(iso, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  // Passport or ID photos (same as the server's passenger_id uploads): one row per passenger whose journey checks ID.
  const ID_REQ = { key: 'passenger_id', label: 'Passport or ID card', proof: 'Upload a clear photo of the page with the photo and details.', hint: 'The same document as the details you gave when booking.', type: 'passenger_id' };
  function idPhoto(b, n) {
    const own = (b.docs || []).filter((d) => !d.replacedBy && d.req === 'passenger_id' && d.pax === n);
    const best = own.slice().sort((x, y) => (RANK[y.status] || 0) - (RANK[x.status] || 0))[0], latest = own[own.length - 1];
    return { status: best ? best.status : 'missing', file: latest ? latest.file : '', note: best && best.status === 'rejected' ? best.note || '' : '' };
  }
  const paxNeedingId = (b) => b.passengers.map((p, n) => ({ p, n })).filter(({ p }) => CTCountries.idRule(p.id_country, p.id_type, legDirection(b.from, b.to)).required);
  function checklist(b) {
    const { t, from, to } = legOf(b), dir = legDirection(b.from, b.to), ticks = b.checks || {};
    const start = addDays(t.date, ((from && from.day) || 1) - 1), arrive = addDays(t.date, ((to && (to.arriveDay || to.day)) || 1) - 1);
    const manual = (key, label, detail) => ({ key, label, who: 'staff', manual: true, done: !!ticks[key], status: ticks[key] ? 'done' : 'needed', detail: ticks[key] ? ((ticks[key] || {}).note ? `Ref ${ticks[key].note}` : '') : detail, note: (ticks[key] || {}).note || '', doneAt: (ticks[key] || {}).at || null });
    const groups = [];
    const due = amountDue(b);
    groups.push({ title: 'Payment', items: [{ key: 'payment', label: 'Paid in full', who: 'customer', done: b.status === 'paid', status: b.status === 'paid' ? 'done' : 'needed',
      detail: b.status === 'paid' || !due ? '' : due.kind === 'balance' ? `Balance of ${money(due.cents)} due by ${shortDay(b.balanceDue)}` : `${money(due.cents)} to pay` }] });
    b.passengers.forEach((p, n) => {
      const rule = CTCountries.idRule(p.id_country, p.id_type, dir);
      if (!rule.required) return;
      const kind = p.id_type ? CTCountries.idLabel(p.id_type) : 'Passport or ID';
      let problem = '';
      if (!p.id_type || !p.id_number || !p.id_expiry || !p.id_country) problem = 'Details missing';
      else if (!CTCountries.allowedTypes(p.id_country, dir).includes(p.id_type)) problem = `A ${kind.toLowerCase()} can't be used on this journey: a passport is needed`;
      else if (p.id_expiry < CTCountries.mustExpireAfter(arrive)) problem = `Expires ${shortDay(p.id_expiry)}: must be valid until at least ${shortDay(CTCountries.mustExpireAfter(arrive))}`;
      groups.push({ title: p.name, items: [
        { key: `id_details:${n}`, label: `${kind} details valid for the journey`, who: 'customer', done: !problem, status: problem ? 'needed' : 'done',
          detail: problem || [p.id_number, p.id_country, `expires ${shortDay(p.id_expiry)}`].join(', ') },
        (() => { const st = idPhoto(b, n).status; return { key: `id_check:${n}`, label: `${kind} photo checked`, done: st === 'approved', who: st === 'pending' ? 'staff' : 'customer',
          status: st === 'approved' ? 'done' : st === 'missing' ? 'needed' : st, detail: { approved: 'Approved', pending: 'Uploaded', rejected: 'Not accepted, please upload again', missing: 'Not uploaded' }[st] }; })(),
      ] });
    });
    docStatus(b).lists.forEach((l) => groups.push({ title: `${l.pet.name} (${l.pet.species && l.pet.species !== 'other' ? l.pet.species : 'pet'}${l.pet.size === 'large' ? ', 20 kg or more' : ''})`, items: l.items.map((i) => ({
      key: `doc:${l.pet.id}:${i.key}`, label: i.label, done: i.status === 'approved', who: i.status === 'pending' ? 'staff' : 'customer',
      status: i.status === 'approved' ? 'done' : i.status === 'missing' ? 'needed' : i.status,
      detail: { approved: 'Approved', pending: 'Uploaded', rejected: 'Not accepted, please upload again', missing: 'Not uploaded' }[i.status] || '',
    })) }));
    if ((b.hotels || []).length) groups.push({ title: 'Hotels', items: b.hotels.map((h, n) => manual(`hotel:${h.i != null ? h.i : n}`, `${h.hotel_name}, ${h.stop}, night of ${shortDay(h.date)} booked`, 'Mark it in Hotels')) });
    // Notes are kept, each with when it was saved (older demo data had one note per row).
    if (b.notes && !b.noteLog) { b.noteLog = {}; Object.keys(b.notes).forEach((k) => { b.noteLog[k] = [b.notes[k]]; }); }
    const notes = b.noteLog || {};
    if (b.status === 'paid') groups[0].items[0].doneAt = b.paidAt || null;
    groups.forEach((g) => g.items.forEach((i) => { i.notes = notes[i.key] || []; }));
    const items = [].concat.apply([], groups.map((g) => g.items.map((i) => Object.assign({ group: g.title }, i))));
    const outstanding = items.filter((i) => !i.done);
    return { ready: b.status === 'paid' && !outstanding.length, issuedAt: b.passesIssuedAt || null, travelDate: start, groups, items, outstanding,
      customerTodo: outstanding.filter((i) => i.who === 'customer'), staffTodo: outstanding.filter((i) => i.who === 'staff') };
  }
  // Activity log (same as lib/activity.js): booking dates, uploads and refunds, plus b.log for
  // document decisions, staff ticks, reminders and boarding passes.
  const logEvent = (b, text, who) => { (b.log = b.log || []).push({ at: new Date().toISOString(), who: who || 'Automatic', text }); };
  function activity(b) {
    const out = [], add = (at, who, text) => at && out.push({ at, who, text });
    const pets = allPets(b), petName = (id) => (pets.find((p) => p.id === id) || {}).name;
    add(b.created, 'Customer', `Booking received: ${b.passengers.length} ${b.passengers.length === 1 ? 'person' : 'people'}${pets.length ? `, ${pets.length} pet${pets.length === 1 ? '' : 's'}` : ''}, ${b.from} to ${b.to}, ${money(b.total)}, ${b.mode === 'deposit' ? 'deposit option' : 'pay in full'}`);
    if (b.depositPaidAt) add(b.depositPaidAt, 'Customer', `Deposit received: ${money(b.deposit || 0)}`);
    if (b.paidAt) add(b.paidAt, 'Customer', b.depositPaidAt ? `Balance received, paid in full (${money(b.total)})` : `Full payment received: ${money(b.total)}`);
    if (b.cancelledAt) add(b.cancelledAt, 'Staff', `Booking cancelled${b.cancelReason ? `: ${b.cancelReason}` : ''}`);
    (b.docs || []).forEach((d) => {
      add(d.uploaded, d.by === 'admin' ? 'Staff' : 'Customer', `${d.by === 'admin' ? 'Staff uploaded' : 'Uploaded'} ${docLogLabel(b, d)} (${d.file})`);
    });
    (b.refunds || []).forEach((r) => { add(r.created, 'Staff', `Refund of ${money(r.amount)} recorded${r.reason ? `: ${r.reason}` : ''}`); if (r.processed) add(r.processed, 'Staff', `Refund of ${money(r.amount)} ${r.status === 'withdrawn' ? 'withdrawn' : 'paid back'}`); });
    (b.log || []).forEach((e) => add(e.at, e.who, e.text));
    return out.sort((x, y) => String(x.at).localeCompare(String(y.at)));
  }
  const docLogLabel = (b, d) => {
    if (d.req === 'passenger_id') return `Passport or ID card for ${(b.passengers[d.pax] || {}).name || 'passenger'}`;
    const r = REQS.find((x) => x.key === d.req); const p = allPets(b).find((x) => x.id === d.pet); return `${r ? r.label : String(d.type || 'document').replace(/_/g, ' ')}${p ? ` for ${p.name}` : ''}`;
  };
  const MAILBOX = 'bookings@companiontravel.co.uk';
  const demoEmail = (m) => { db.emails = db.emails || []; db.emails.push(Object.assign({ id: Date.now() + Math.random(), dir: 'out', from: MAILBOX, at: new Date().toISOString(), auto: true }, m)); };
  const itemLine = (i) => `- ${i.group === 'Payment' ? '' : i.group + ': '}${i.label}${i.detail && i.status !== 'done' ? ` (${i.detail})` : ''}`;
  /** Issues or withdraws the passes to match the checklist. Returns the checklist. */
  function issuePasses(b) {
    const c = checklist(b);
    if (b.status === 'cancelled') return c;
    if (c.ready && !b.passesIssuedAt) {
      b.passesIssuedAt = new Date().toISOString(); c.issuedAt = b.passesIssuedAt;
      logEvent(b, 'Everything on the checklist done: boarding passes issued and emailed to the customer');
      demoEmail({ ref: b.ref, to: b.email, subject: `Your boarding passes are ready [${b.ref}]`,
        body: `Hello ${b.name},\n\nEverything for booking ${b.ref} is complete, so your boarding passes are ready.\n\nPrint them or save them to your phone from My account.\n\nSee you on board,\nCompanion Travel` });
      save();
    } else if (!c.ready && b.passesIssuedAt) {
      b.passesIssuedAt = null; c.issuedAt = null;
      logEvent(b, `Boarding passes withdrawn: ${c.outstanding.map((i) => `${i.group}: ${i.label}`).join('; ')} no longer done`); save();
    }
    return c;
  }
  function sendReminder(b, manual) {
    const c = checklist(b);
    if (!c.customerTodo.length) return false;
    demoEmail({ ref: b.ref, to: b.email, subject: `Reminder: what we still need before you travel [${b.ref}]`,
      body: `Hello ${b.name},\n\nYou travel with us on ${shortDay(c.travelDate)} (booking ${b.ref}). Before we can issue your boarding passes, we still need:\n\n${c.customerTodo.map(itemLine).join('\n')}\n\nYou can do all of this in My account.\n\nIf you have any questions, just reply to this email.\n\nCompanion Travel` });
    b.lastReminderAt = new Date().toISOString();
    logEvent(b, `Reminder emailed: ${c.customerTodo.length} item${c.customerTodo.length === 1 ? '' : 's'} still needed`, manual ? 'Staff' : 'Automatic'); save();
    return true;
  }
  /** Automatic reminders: from 30 days before travel, weekly, then every 2 days in the last week. */
  function remindersDue() {
    const now = Date.now();
    db.bookings.forEach((b) => {
      if (b.status === 'cancelled' || !tripBy(b.trip)) return;
      const c = checklist(b), left = (new Date(c.travelDate + 'T00:00:00') - now) / 864e5;
      if (!c.customerTodo.length || left < 0 || left > REMINDER_FROM_DAYS) return;
      const gap = left <= 7 ? REMINDER_LAST_WEEK_EVERY_DAYS : REMINDER_EVERY_DAYS;
      if (!b.lastReminderAt || (now - Date.parse(b.lastReminderAt)) / 864e5 >= gap) sendReminder(b);
    });
  }
  const CHECK_BADGE = { done: ['approved', 'Done'], needed: ['pending', 'Needed'], pending: ['pending', 'Being checked'], rejected: ['rejected', 'Please re-upload'] };
  function checklistCard(c) {
    const left = c.outstanding.length;
    return `<div class="card checklist-card"><h2>Your checklist</h2>
      <p>${c.ready ? 'Everything is done. Your boarding passes are ready.' : `Your boarding passes are issued automatically once every item below is done. ${left} item${left === 1 ? '' : 's'} to go${c.customerTodo.length ? `, <strong>${c.customerTodo.length} for you</strong>` : ', all with us'}.`}</p>
      ${c.groups.map((g) => `<h3>${esc(g.title)}</h3><ul class="doc-list">${g.items.map((i) => {
        const st = i.done ? 'done' : i.who === 'staff' && i.status === 'needed' ? 'pending' : i.status;
        const [cls, text] = CHECK_BADGE[st] || CHECK_BADGE.needed;
        return `<li><span>${esc(i.label)}${!i.done && i.detail && i.who === 'customer' ? `<br><small>${esc(i.detail)}</small>` : ''}</span> <span class="badge badge-${cls}">${i.who === 'staff' && !i.done ? 'With us' : text}</span></li>`;
      }).join('')}</ul>`).join('')}</div>`;
  }

  // ---------- Storage ----------
  const STORE = 'ct_demo_v2';
  function load() {
    try { return Object.assign({ bookings: [], accounts: [], session: null, guest: [] }, JSON.parse(localStorage.getItem(STORE) || '{}')); }
    catch (e) { return { bookings: [], accounts: [], session: null, guest: [] }; }
  }
  let db = load();
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(db)); } catch (e) { /* private mode: keeps working for this visit */ } };
  // Flat fares (9 Dec 2026): reprice demo bookings made under the old combined tickets, so their
  // totals match the new itemised lines. Paid amounts are only simulated here.
  if (!db.flatFares) {
    db.bookings.forEach((b) => {
      const t = tripBy(b.trip); if (!t) return;
      b.total = b.passengers.reduce((s, p) => s + passengerFare(faresFor(b.stops, points(t).length - 1), p.pets), 0);
      if (b.deposit) b.deposit = depositFor(b.total);
    });
    db.flatFares = 1; save();
  }
  const me = () => db.accounts.find((a) => a.email === db.session) || null;
  const myBookings = () => db.bookings.filter((b) => (db.session && b.account === db.session) || (!b.account && db.guest.includes(b.ref)));
  const owns = (b) => myBookings().includes(b);
  const bookingBy = (ref) => db.bookings.find((b) => b.ref === String(ref || '').toUpperCase());
  function takenFor(code) {
    // Once the demo admin console has added its sample bookings, they stand in for these pre-sold seats.
    const pre = (!db.samples && PRESOLD[code]) || { seats: [], kennels: [] };
    const live = db.bookings.filter((b) => b.trip === code && b.status !== 'cancelled');
    return {
      seats: new Set(pre.seats.concat([].concat.apply([], live.map((b) => b.passengers.map((p) => p.seat))))),
      kennels: new Set(pre.kennels.concat([].concat.apply([], live.map((b) => allPets(b).map((p) => p.kennel))))),
    };
  }
  async function hash(text) {
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ct-demo:' + text));
      return Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { return 'plain:' + text; } // crypto.subtle needs https; fine for a demo
  }
  function newRef() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let r;
    do { r = 'CT-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => A[x % A.length]).join(''); } while (bookingBy(r));
    return r;
  }

  // ---------- Shared fragments ----------
  const STEPS = ['Choose your coach', 'Travellers, pets and hotel', 'Payment', 'Confirmation']; // same as routes/views.js
  const MAX_PAX = 6;
  const steps = (n) => `<ol class="progress-steps" aria-label="Booking steps">${STEPS.map((s, i) => `<li class="${i + 1 < n ? 'done' : i + 1 === n ? 'now' : ''}"><span>${i + 1}</span> ${s}</li>`).join('')}</ol>`;
  const badge = (b) => `<span class="badge badge-${b.status}">${{ reserved: 'Reserved, awaiting payment', deposit_paid: 'Deposit paid, balance due', paid: 'Paid and confirmed', cancelled: 'Cancelled' }[b.status]}</span>`;
  const legOf = (b) => { const t = tripBy(b.trip), pts = points(t); return { t, from: pts.find((p) => p.location === b.from), to: pts.find((p) => p.location === b.to) }; };
  function summary(b) {
    const { t, from, to } = legOf(b);
    return `<div class="card"><h2>${esc(b.from)} → ${esc(b.to)}</h2>
      ${b.journey === 'part' ? `<p><span class="badge">${b.stops} stop${b.stops === 1 ? '' : 's'}</span> on the ${esc(t.origin)} to ${esc(t.destination)} coach</p>` : ''}
      <p>Departs ${dayDate(t, from.day)} at ${from.time}<br>Arrives ${dayDate(t, to.arriveDay)} around ${to.arriveTime}</p>
      <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Passenger</th><th>Seat</th><th>Pets and bays</th></tr></thead><tbody>
      ${b.passengers.map((p) => `<tr><td data-label="Passenger">${esc(p.name)}</td><td data-label="Seat">${p.seat}</td><td data-label="Pets">${p.pets.length ? p.pets.map((d) => `<div>${esc(d.name)}${d.breed ? ` (${esc(d.breed)})` : ''}: <strong>${d.kennel}</strong> (${d.kennelSize})</div>`).join('') : '-'}</td></tr>`).join('')}
      </tbody></table></div>${bookingBreakdown(b)}</div>`;
  }
  const page = (title, html) => { document.title = title + ' · Companion Travel'; app.innerHTML = html; window.scrollTo(0, 0); };

  // ---------- Step 1: search and results (Andrew, 17 Dec 2026: like a coach booking site) ----------
  // A search bar (From ⇄ To, a calendar of the days the coach runs, Search), then a list of every
  // coach for that journey from the chosen date on, each with its times, stops, seats and pet bays
  // left, a fold-out list of stops and a Book button. The same markup as routes/booking.js.
  const STOP_LABEL = { Malaga: 'Málaga', Almeria: 'Almería', 'Castellon de la Plana': 'Castellón de la Plana' };
  function searchBar(q) {
    const opts = (ph) => `<option value="">${ph}</option>` + allStops().map((s) => `<option value="${esc(s)}">${esc(STOP_LABEL[s] || s)}</option>`).join('');
    return `<form class="searchbar" id="book-search" data-manual method="get" action="#/book">
      <div class="book-fields">
        <label class="bf-stop">From<select name="from" class="jp-from" required>${opts('Departure stop')}</select></label>
        <label class="bf-stop">To<select name="to" class="jp-to" required>${opts('Destination stop')}</select></label>
        <div class="jp-date-field"><label for="book-date">Departure date</label><input type="date" name="date" id="book-date" class="jp-date" value="${esc(q.date || '')}"></div>
        <button class="btn book-submit" type="submit">Search</button>
      </div><p class="book-msg" role="status" hidden></p></form>`;
  }
  function mountSearch(q) {
    const f = document.getElementById('book-search');
    if (f && window.CTBookSearch) window.CTBookSearch.mount(f, { trips: journeyData(), from: q.from || '', to: q.to || '', date: q.date || '', base: '#/book' });
  }
  /** One coach in the results list: times, places, stops, seats and pet bays left, fares, Book. */
  function resultCard(r, chosen) {
    const pts = points(r.t), i = pts.indexOf(r.a), j = pts.indexOf(r.b), via = pts.slice(i, j + 1);
    const depDate = addDays(r.t.date, r.a.day - 1), arrDate = addDays(r.t.date, r.b.arriveDay - 1);
    const nights = r.b.arriveDay - r.a.day, bays = KENNELS.length - takenFor(r.t.code).kennels.size;
    const short = (iso) => fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short' });
    const href = `#/trip/${r.t.code}?from=${encodeURIComponent(r.a.location)}&to=${encodeURIComponent(r.b.location)}`;
    return `<article class="result${chosen ? ' chosen' : ''}">
      <header class="res-when"><strong>${fmtDate(depDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</strong>${chosen ? '<span class="res-tag">Your date</span>' : ''}</header>
      <div class="res-body">
        <ol class="res-line">
          <li class="res-dep"><time>${r.a.time}</time><span><b>${esc(r.a.location)}</b><small>${short(depDate)}</small></span></li>
          <li class="res-mid">${r.stops} stop${r.stops === 1 ? '' : 's'}${nights ? ` · ${nights} overnight stay${nights === 1 ? '' : 's'}` : ''}</li>
          <li class="res-arr"><time>${r.b.arriveTime}</time><span><b>${esc(r.b.location)}</b><small>${short(arrDate)}</small></span></li>
        </ol>
        <ul class="res-meta"><li>${esc(r.t.origin)} to ${esc(r.t.destination)} coach</li><li>${r.left ? `${r.left} seats left` : 'Fully booked'}</li><li>${bays} pet bays left</li></ul>
        <div class="res-buy"><p class="res-price"><b>${money(r.f.person)}</b> <small>a person</small></p>
          <p class="res-pets">Pets from ${money(r.f.petSmall)}</p>
          ${r.left ? `<a class="btn" href="${href}">Book</a>` : '<span class="btn btn-outline" aria-disabled="true">Fully booked</span>'}</div>
      </div>
      <details class="res-details"><summary>Journey details</summary>
        <ol class="res-stops">${via.map((p, k) => `<li class="${k === 0 || k === via.length - 1 ? 'end' : ''}"><time>${k === 0 ? p.time : p.arriveTime}</time><span><b>${esc(p.location)}</b><small>${k === 0 ? `Board ${short(addDays(r.t.date, p.day - 1))}` : k === via.length - 1 ? `Arrive ${short(addDays(r.t.date, p.arriveDay - 1))}` : p.day !== p.arriveDay ? `Overnight stay, leaves ${short(addDays(r.t.date, p.day - 1))} ${p.time}` : `Leaves ${p.time}`}</small></span></li>`).join('')}</ol>
      </details>
    </article>`;
  }
  function resultsAside(from, to, f, band) {
    return `<aside class="res-aside">
      <div class="card"><h3>Fares for this journey</h3><p class="hint">${esc(band)}</p>
        <dl class="res-fares"><dt>Person</dt><dd>${money(f.person)}</dd><dt>Pet 1–19 kg</dt><dd>${money(f.petSmall)}</dd><dt>Pet 20–50 kg</dt><dd>${money(f.petLarge)}</dd></dl>
        <p class="hint">Flat fares, each pet priced on its own. <a href="../charges.html">All fares</a></p></div>
      <div class="card"><h3>Good to know</h3><ul class="res-notes">
        <li>Pay in full, or reserve with a ${DEPOSIT_PERCENT}% deposit and pay the rest ${BALANCE_DAYS} days before you travel.</li>
        <li>Upload each pet's travel documents in My account after booking. Boarding passes are issued once they're approved.</li>
        <li>You can join or leave the coach at any stop.</li></ul></div>
    </aside>`;
  }
  function viewBook(q) {
    const stops = allStops();
    const from = stops.find((s) => key(s) === key(q.from)) || '', to = stops.find((s) => key(s) === key(q.to)) || '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : '';
    const results = [];
    if (from && to) openTrips().forEach((t) => {
      const pts = points(t), i = pts.findIndex((p) => p.location === from), j = pts.findIndex((p) => p.location === to);
      if (i < 0 || j <= i) return;
      results.push({ t, a: pts[i], b: pts[j], stops: j - i, f: faresFor(j - i, pts.length - 1), band: bandLabel(j - i, pts.length - 1), left: ALL_SEATS.length - takenFor(t.code).seats.size });
    });
    // Nothing chosen yet: a blank search (Andrew, 8 Dec 2026).
    if ((!from || !to) && !q.list) return viewStart();
    if (from && to) {
      // One coach at a time (Andrew, 18 Dec 2026): the first coach on or after the date, with
      // "Earlier coach" above and "Later coach" below it to step a week at a time, like a scroll wheel.
      const legStart = (r) => addDays(r.t.date, r.a.day - 1);
      let at = date ? results.findIndex((r) => legStart(r) >= date) : 0;
      const cur = results[at], prev = at > 0 ? results[at - 1] : (at < 0 && results.length ? results[results.length - 1] : null), next = at >= 0 ? results[at + 1] : null;
      const chosenDate = date && cur && legStart(cur) === date;
      const link = (r) => `#/book?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${legStart(r)}`;
      const stepper = (r, label, cls) => r
        ? `<p class="res-step ${cls}"><a href="${link(r)}">${label} <small>${fmtDate(legStart(r))}</small></a></p>`
        : `<p class="res-step ${cls} none">${cls === 'up' ? 'No earlier coach' : 'No later coach open yet'}</p>`;
      page(`${from} to ${to}`, `${steps(1)}
        ${searchBar({ from, to, date })}
        <div class="res-head"><h1>Coaches from ${esc(from)} to ${esc(to)}</h1>
          <p class="lead">${results.length ? `${chosenDate ? 'Your coach' : cur ? `The next coach${date ? ` from ${fmtDate(date)}` : ''}` : 'Earlier coaches'} below. Use Earlier coach and Later coach to see other weeks, then press Book. Next you add everyone travelling, your pets and your hotel rooms.` : ''}</p></div>
        ${results.length ? `<div class="res-grid"><div class="res-list res-one">
            ${stepper(prev, '‹ Earlier coach', 'up')}
            ${cur ? resultCard(cur, chosenDate) : `<div class="card"><p>No coach runs from ${esc(from)} to ${esc(to)} on or after ${fmtDate(date)} yet.</p></div>`}
            ${stepper(next, 'Later coach ›', 'down')}</div>
            ${resultsAside(from, to, (cur || prev).f, (cur || prev).band)}</div>`
          : `<div class="card"><p>No coach runs from ${esc(from)} to ${esc(to)}${date ? ` on or after ${fmtDate(date)}` : ''}. The coach runs Malaga to Maidstone and back, so check the direction, or <a href="#/book?list=1">see all coaches</a>.</p></div>`}`);
      return mountSearch({ from, to, date });
    }
    page('Book a journey', `${steps(1)}
      <h1>Book a journey</h1>
      <h2>Upcoming coaches</h2><div class="trip-list">${openTrips().map((t) => `<a class="card trip-card" href="#/book?from=${encodeURIComponent(t.origin)}&to=${encodeURIComponent(t.destination)}">
          <div class="trip-route">${esc(t.origin)} <span>→</span> ${esc(t.destination)}</div>
          <div class="trip-meta">${fmtDate(t.date)} · departs ${tripStart(t)} · ${t.days.length} days${overnightsOf(t).length ? `, overnight in ${overnightsOf(t).map(esc).join(' and ')}` : ''}</div></a>`).join('')}</div>`);
  }

  function viewStart() {
    const data = journeyData();
    page('Book a journey', `${steps(1)}
      <div class="res-head"><h1>Book a journey</h1>
      <p class="lead">Choose where you join the coach and where you get off, then the day you travel.</p></div>
      ${data.length ? searchBar({}) : '<div class="card"><p>There are no coaches open for booking right now.</p></div>'}
      ${data.length ? `<div class="start-tiles">
        <a class="card start-tile" href="#/book?from=Malaga&to=Maidstone"><b>Málaga → Maidstone</b><small>Tuesdays 08:00, arrives Thursday 18:00</small></a>
        <a class="card start-tile" href="#/book?from=Maidstone&to=Malaga"><b>Maidstone → Málaga</b><small>Saturdays 08:00, arrives Monday 18:00</small></a>
        <a class="card start-tile" href="#/book?list=1"><b>See all coaches</b><small>Every open coach, both directions</small></a></div>` : ''}`);
    mountSearch({});
  }

  // ---------- Step 2: tickets, seats, pets, details ----------
  // One step of the step-by-step booking form (public/js/checkout-steps.js), same markup as routes/booking.js.
  function ckStep(name, n, title, body, last) {
    return `<section class="ck-step" data-step="${name}" id="step-${name}">
      <div class="ck-head"><span class="ck-num" aria-hidden="true">${n}</span>
        <div class="ck-titles"><span class="ck-where"></span><h2>${esc(title)}</h2><p class="ck-sum"></p></div>
        <button type="button" class="link ck-edit" hidden>Edit</button></div>
      <div class="ck-body">${body}</div>
      ${last ? '' : '<div class="ck-actions" hidden><p class="ck-error" role="alert"></p><button type="button" class="btn ck-next">Continue</button></div>'}
    </section>`;
  }
  function viewTrip(code, q, error, values) {
    const t = tripBy(code);
    if (!t) return go('/book');
    const pts = points(t), last = pts.length - 1, taken = takenFor(code), user = me();
    const v = values || {};
    const fromSel = v.from || canonStop(t, q.from) || pts[0].location, toSel = v.to || canonStop(t, q.to) || pts[last].location;
    const seatBtns = (r) => LETTERS.map((L) => L === '-' ? '<span class="aisle"></span>' : r + L === STAIRS ? '<span class="seat-stairs" title="Stairs">Stairs</span>' : NO_SEAT.has(r + L) ? '<span class="seat-none" title="No seat"></span>' : `<button type="button" class="seat${taken.seats.has(r + L) ? ' taken' : ''}" data-seat="${r + L}" ${taken.seats.has(r + L) ? 'disabled' : ''}>${r + L}</button>`).join('');
    const kLeft = (s) => KENNELS.filter((k) => k.size === s && !taken.kennels.has(k.label)).length;
    const kTotal = (s) => KENNELS.filter((k) => k.size === s).length;
    const bayBtn = (label, w) => {
      const k = KENNELS.find((x) => x.label === label), off = taken.kennels.has(label);
      return `<button type="button" class="bay k-${k.size}${off ? ' taken' : ''}" data-bay="${label}" data-size="${k.size}" style="flex:${w} 1 0" ${off ? 'disabled' : ''} title="${label}${off ? ' (taken)' : ''}" aria-label="${label}, ${k.size}${off ? ', taken' : ''}"><b>${label.slice(4)}</b><small>${SIZE_SHORT[k.size]}</small></button>`;
    };
    const bayMap = `<div class="baymap" id="baymap" aria-label="Pet bay map"><p class="bay-status" id="bay-status" aria-live="polite">Add a pet to a passenger to choose its bay.</p>
      <p class="hint bay-swipe">Swipe sideways to see every bay.</p><div class="bay-scroll"><div class="bay-deck"><div class="bay-ends"><span>Rear</span><span>Front</span></div>
      ${ELEVATION.map((sd) => `<div class="bay-side"><div class="bay-side-head">${sd.side}</div>${sd.rows.map((r) => `<div class="bay-tier ${r.tier}">${r.cells.map((c) => c.fixed ? `<span class="bay-fixed" style="flex:${c.w} 1 0">${c.fixed}</span>` : bayBtn('Bay ' + c.bay, c.w)).join('')}</div>`).join('')}</div>`).join('')}
      </div></div>
      <ul class="bay-sizes">${['large', 'medium', 'small'].map((sz) => `<li><b>${SIZE_SHORT[sz]}</b> ${SIZE_LABEL[sz]}: ${kLeft(sz)} of ${kTotal(sz)} free</li>`).join('')}</ul>
      <div class="seat-legend"><span><i class="bay demo"></i> Free</span><span><i class="bay demo taken"></i> Taken</span><span><i class="bay demo mine"></i> Your choice</span><span><i class="bay demo off"></i> Not for this pet</span></div></div>`;
    const freeSeats = ALL_SEATS.filter((x) => !taken.seats.has(x));
    const pax = (i) => {
      const g = (k) => esc(v[`p${i}_${k}`] || '');
      const pet = (j) => `<div class="dog-fields pet-slot" data-pet="${j}" ${v[`p${i}_d${j}_name`] || v[`p${i}_d${j}_size`] ? '' : 'hidden'}>
        <div class="slot-head"><p class="dog-title">Pet ${j + 1}</p><button type="button" class="link remove-pet">Remove</button></div><div class="grid4">
        <label>Name<input name="p${i}_d${j}_name" value="${g(`d${j}_name`)}"></label>
        <label>Animal<select name="p${i}_d${j}_species">${[['dog', 'Dog'], ['cat', 'Cat'], ['other', 'Other']].map(([val, l]) => `<option value="${val}" ${(v[`p${i}_d${j}_species`] || 'dog') === val ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label><span class="breed-label">${v[`p${i}_d${j}_species`] === 'other' ? 'What animal?' : 'Breed'}</span><input name="p${i}_d${j}_breed" value="${g(`d${j}_breed`)}" placeholder="${v[`p${i}_d${j}_species`] === 'other' ? 'e.g. rabbit' : 'optional'}"></label>
        <label>Weight<select name="p${i}_d${j}_size" class="dog-size"><option value="">Choose</option>${WEIGHTS.map(([val, l]) => `<option value="${val}" ${v[`p${i}_d${j}_size`] === val ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
        <label class="bay-pick">Bay<select name="p${i}_d${j}_bay" class="bay-select"><option value="">Automatic: best free bay for its weight</option>${KENNELS.filter((k) => !taken.kennels.has(k.label)).map((k) => `<option value="${k.label}" data-size="${k.size}" ${v[`p${i}_d${j}_bay`] === k.label ? 'selected' : ''}>${k.label} (${k.size})</option>`).join('')}</select></label></div>`;
      // First name + last name (Andrew, 9 Dec 2026); a signed-in customer's name fills passenger 1.
      const full = i === 0 && user && v.p0_first === undefined ? String(user.name || '').trim() : '', cut = full.indexOf(' ');
      const nm = v[`p${i}_first`] !== undefined || v[`p${i}_last`] !== undefined ? { first: v[`p${i}_first`] || '', last: v[`p${i}_last`] || '' }
        : cut < 0 ? { first: full, last: '' } : { first: full.slice(0, cut), last: full.slice(cut + 1) };
      const shown = i === 0 || nm.first || nm.last || v[`p${i}_seat`] || v[`p${i}_d0_name`];
      return `<fieldset class="card passenger${i === 0 ? ' active' : ''}" data-i="${i}" ${shown ? '' : 'hidden'}><legend>${i === 0 ? 'Passenger 1 (you)' : `Passenger ${i + 1}`}</legend>
        ${i > 0 ? '<button type="button" class="link remove-pax">Remove passenger</button>' : ''}
        <div class="grid3 pax-names"><label>First name<input name="p${i}_first" value="${esc(nm.first)}" autocomplete="${i === 0 ? 'given-name' : 'off'}" ${i === 0 ? 'required' : ''}></label>
        <label>Last name<input name="p${i}_last" value="${esc(nm.last)}" autocomplete="${i === 0 ? 'family-name' : 'off'}" ${i === 0 ? 'required' : ''}></label>
        <label>Seat<select name="p${i}_seat" class="seat-select"><option value="">Random seat</option>${freeSeats.map((s) => `<option ${v[`p${i}_seat`] === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
        ${CTCountries.idFieldsHtml(i, v)}
        ${pet(0)}${pet(1)}<button type="button" class="btn btn-light btn-small add-pet">+ Add a pet</button></fieldset>`;
    };
    const mode = v.account_mode || 'guest';
    // Overnight stays on this coach, for the hotel step (Andrew, 18 Dec 2026).
    const nightsAll = CTHotels.overnights(pts.map((p) => ({ location: p.location, date: p.day ? addDays(t.date, p.day - 1) : null, arriveDate: p.arriveDay ? addDays(t.date, p.arriveDay - 1) : null })));
    page(`${t.origin} to ${t.destination}`, `${steps(2)}<h1 class="sr-only">Book your journey</h1>
      ${(t.status || 'open') !== 'open' ? '<div class="card"><p>This coach is not open for booking. <a href="#/book">Choose another journey</a>.</p></div>' : ''}
      ${error ? `<div class="alert" role="alert">${esc(error)}</div>` : ''}
      <form id="book" novalidate data-overnights="${esc(JSON.stringify(nightsAll))}" data-arrive="${esc(JSON.stringify(Object.fromEntries(pts.map((p) => [p.location, p.arriveDay ? addDays(t.date, p.arriveDay - 1) : null]))))}" data-legs="${esc(JSON.stringify(Object.fromEntries(pts.flatMap((a, x) => pts.slice(x + 1).map((b2) => [`${a.location}|${b2.location}`, legDirection(a.location, b2.location)])))))}">
        ${ckStep('journey', 1, 'Your journey', `
        <fieldset class="card journey-pick" id="journey"><legend class="sr-only">Your journey</legend>
          ${pickerFields({ from: 'from', fromId: 'from_stop', date: 'trip_date', to: 'to', toId: 'to_stop' },
            pts.slice(0, -1).map((p, k) => `<option value="${esc(p.location)}" data-i="${k}" ${p.location === fromSel ? 'selected' : ''}>${esc(p.location)}</option>`).join(''),
            pts.slice(1).map((p, k) => `<option value="${esc(p.location)}" data-i="${k + 1}" ${p.location === toSel ? 'selected' : ''}>${esc(p.location)}</option>`).join(''),
            addDays(t.date, ((pts.find((p) => p.location === fromSel) || pts[0]).day || 1) - 1))}
          <p class="hint" id="journey-kind"></p></fieldset>
`)}
        ${ckStep('quote', 2, "Who's travelling", `<div class="ck-quote" id="ck-quote" data-max-people="${MAX_PAX}" data-max-pets="2"></div>`)}
        ${ckStep('hotels', 3, 'Your hotel', '<div class="card ck-hotels" id="ck-hotels"></div>')}
        ${ckStep('passengers', 4, 'Traveller details', `<div class="book-grid"><div class="book-form">
          ${Array.from({ length: MAX_PAX }, (_, i) => pax(i)).join('')}
          <button type="button" class="btn btn-light add-pax" id="add-pax">+ Add another passenger</button>
          <p class="hint pax-limit">Up to ${MAX_PAX} passengers, each with up to 2 pets.</p>
        </div><div class="book-map">
          <h3>Choose seats</h3><p class="hint">Owners sit on the upper deck. Click a seat to give it to the highlighted passenger. If you don't choose a seat, one will be given to you at random.</p>
          <div class="seatmap"><div class="seatmap-front">Upper deck · front of coach</div>
            ${Array.from({ length: ROWS }, (_, k) => `<div class="seat-row"><span class="row-no">${k + 1}</span>${seatBtns(k + 1)}</div>`).join('')}
            <div class="seat-legend"><span><i class="seat demo"></i> Available</span><span><i class="seat demo taken"></i> Taken</span><span><i class="seat demo mine"></i> Your choice</span></div></div>
        </div></div>`)}
        ${ckStep('pets', 5, 'Pet documents and bays', `
          <div class="card pet-docs" id="pet-docs" hidden><h3>Your pet's travel documents</h3><div id="pet-docs-list"></div>
            <label class="check docs-ack"><input type="checkbox" name="docs_ack" value="yes" id="docs_ack" ${v.docs_ack === 'yes' ? 'checked' : ''}>
              <span>I understand that each pet above must have these documents, that I upload them in My account after booking, and that boarding passes are only issued once every document is approved. A pet without the right documents cannot travel.</span></label></div>
          <h3 class="bay-head">Choose pet bays</h3>
          <div class="ck-pets" id="ck-pets" aria-label="Choose which pet to pick a bay for"></div>
          <p class="hint">Pets travel on the lower deck, each in its own bay sized by weight. Pick a pet above, then choose Random allocation and we'll give it the best free bay, or click a free bay on the map.</p>
          ${bayMap}
`)}
        ${ckStep('details', 6, user ? 'Your details' : 'Register, sign in or continue as a guest', `
        ${user ? `<div class="card account-top signed-in"><p>Booking as <strong>${esc(user.name)}</strong> (${esc(user.email)}). It will appear in <a href="#/account">My account</a>.</p>
            ${v.phone !== undefined ? CTPhone.fieldHtml({ name: 'phone', cc: v.phone_cc, number: v.phone }) : CTPhone.fieldHtml({ name: 'phone', stored: user.phone })}</div>`
          : `<fieldset class="card account-pick account-top"><legend class="sr-only">Register, sign in or continue as a guest</legend>
            <div class="account-choices">
              <label class="choice"><input type="radio" name="account_mode" value="create" ${mode === 'create' ? 'checked' : ''}> Register</label>
              <a class="choice" href="#/signin?next=${encodeURIComponent(location.hash.slice(1))}">Sign in</a>
              <label class="choice"><input type="radio" name="account_mode" value="guest" ${mode === 'guest' ? 'checked' : ''}> Continue as guest</label>
            </div>
            <div class="grid2"><label>Email<input type="email" name="email" value="${esc(v.email || '')}" required></label>
            ${CTPhone.fieldHtml({ name: 'phone', cc: v.phone_cc, number: v.phone })}</div>
            <label class="account-password">Choose a password <small>at least 8 characters</small><input type="password" name="password" minlength="8"></label>
            <p class="hint account-hint">Registering keeps your bookings, documents and boarding passes together in My account.</p></fieldset>`}
`)}
        ${ckStep('payment', 7, 'Payment', `
          <fieldset class="card"><legend class="sr-only">Payment</legend>
            <label class="radio"><input type="radio" name="mode" value="pay_now" ${v.mode !== 'deposit' ? 'checked' : ''}> Pay the full price now</label>
            <label class="radio" id="deposit-option"><input type="radio" name="mode" value="deposit" ${v.mode === 'deposit' ? 'checked' : ''}>
              <span>Pay a ${DEPOSIT_PERCENT}% reservation deposit now (full payment must be made latest ${BALANCE_DAYS} days before departure date) <small class="hint" id="deposit-note"></small></span></label>
            <h3 class="fare-head">Price summary</h3>
            <table class="fare-lines"><tbody id="fare-lines"><tr><td class="hint">Add a passenger to see the price.</td><td></td></tr></tbody>
              <tfoot><tr><th scope="row">Total</th><td class="num"><strong id="total">€0</strong></td></tr>
                <tr id="deposit-row" hidden><td>Deposit to pay now (${DEPOSIT_PERCENT}%)</td><td class="num" id="deposit-amount"></td></tr></tfoot></table>
            ${CTTerms.html(v.terms_ack === 'yes')}
            <button class="btn" type="submit">Continue to payment</button></fieldset>
`, true)}
        <div class="mobile-total" aria-hidden="true"><span>Total <strong id="total-m">€0</strong></span><button class="btn" type="submit" tabindex="-1">Continue</button></div>
      </form>`);

    const form = document.getElementById('book'), fromEl = form.from, toEl = form.to;
    let active = 0;
    const sets = Array.from(form.querySelectorAll('fieldset.passenger'));
    sets.forEach((fs, i) => fs.addEventListener('focusin', () => { active = i; sets.forEach((s, k) => s.classList.toggle('active', k === i)); }));
    form.querySelectorAll('button.seat[data-seat]').forEach((btn) => btn.addEventListener('click', () => {
      const s = btn.dataset.seat;
      sets.forEach((fs, k) => { const sel = fs.querySelector('.seat-select'); if (k !== active && sel.value === s) sel.value = ''; });
      sets[active].querySelector('.seat-select').value = s;
      // Move on to the next traveller still without a seat.
      const free = (fs, k) => k !== active && !fs.hidden && !fs.querySelector('.seat-select').value;
      let next = sets.findIndex((fs, k) => k > active && free(fs, k));
      if (next < 0) next = sets.findIndex(free);
      if (next > -1) setActive(next);
      refresh();
    }));
    function current() {
      const a = Number(fromEl.selectedOptions[0].dataset.i), b = Number(toEl.selectedOptions[0].dataset.i);
      return { a, b, ok: b > a, stops: b - a };
    }
    function refresh() {
      if (form.classList.contains('journey-pending')) return;
      const j = current(), f = faresFor(Math.max(1, j.stops), last);
      let total = 0; const mine = new Set(), pax = [];
      sets.forEach((fs, i) => {
        const name = [form[`p${i}_first`].value.trim(), form[`p${i}_last`].value.trim()].filter(Boolean).join(' '), seat = form[`p${i}_seat`].value;
        if (seat) mine.add(seat);
        // Every traveller shown counts (the quote step sets how many), and every pet shown with a weight.
        if (fs.hidden && !name && !seat) return;
        const pets = [0, 1].map((k) => ({ name: form[`p${i}_d${k}_name`].value.trim(), size: form[`p${i}_d${k}_size`].value, shown: !fs.querySelectorAll('.pet-slot')[k].hidden }))
          .filter((p) => p.name || (p.shown && p.size));
        total += passengerFare(f, pets);
        pax.push({ pets });
      });
      const hotelLines = CTHotels.formLines(form);
      hotelLines.forEach((l) => { total += l.amount; });
      const allLines = (pax.length ? fareLines(f, bandLabel(Math.max(1, j.stops), last), pax) : []).concat(hotelLines);
      document.getElementById('fare-lines').innerHTML = allLines.length ? fareRows(allLines)
        : '<tr><td class="hint">Add a passenger to see the price.</td><td></td></tr>';
      form.querySelectorAll('button.seat[data-seat]').forEach((btn) => btn.classList.toggle('mine', mine.has(btn.dataset.seat)));
      refreshBays();
      document.getElementById('total').textContent = money(total);
      document.getElementById('total-m').textContent = money(total);
      const depBox = form.querySelector('input[name="mode"][value="deposit"]'), ok = depositOk(t, fromEl.value);
      depBox.disabled = !ok;
      if (!ok && depBox.checked) { depBox.checked = false; form.querySelector('input[name="mode"][value="pay_now"]').checked = true; }
      document.getElementById('deposit-note').textContent = ok
        ? `Full payment due by 5pm UK local time on ${fmtDate(balanceDayFor(t, fromEl.value))}. The deposit is refundable if you cancel up to ${REFUND_DAYS} days before your journey.`
        : `Not available when your journey starts within ${BALANCE_DAYS} days.`;
      document.getElementById('deposit-row').hidden = !(depBox.checked && total > 0);
      document.getElementById('deposit-amount').textContent = money(depositFor(total));
      document.getElementById('journey-kind').textContent = !j.ok ? 'Please choose a leaving stop after your joining stop.'
        : j.stops === last ? 'Full journey, the whole way' : `${fromEl.value} to ${toEl.value}: ${j.stops} stop${j.stops === 1 ? '' : 's'}`;
      // Pet documents (Andrew, 8 Dec 2026): shown once a pet is added on a cross-border journey,
      // each pet's own requirements, with a required acknowledgement tick.
      const dir = legDirection(fromEl.value, toEl.value), where = { to_gb: 'into the UK', to_eu: 'from the UK into Spain or France', eu_internal: 'between Spain and France' }[dir];
      const named = [];
      sets.forEach((fs, i) => { if (fs.hidden) return; [0, 1].forEach((k) => {
        const n = form[`p${i}_d${k}_name`].value.trim(), sp = form[`p${i}_d${k}_species`].value;
        if (n) named.push({ name: n, species: sp, what: sp === 'other' ? form[`p${i}_d${k}_breed`].value.trim() || 'pet' : sp });
      }); });
      const showDocs = !!where && named.some((p) => reqsFor(dir, p.species).length);
      document.getElementById('pet-docs').hidden = !showDocs;
      document.getElementById('docs_ack').required = showDocs;
      if (showDocs) document.getElementById('pet-docs-list').innerHTML = `<p>This journey travels ${where}. Each pet needs the documents below, approved by us before we issue your boarding passes.</p>` +
        named.map((p) => `<div class="pet-docs-pet"><h3>${esc(p.name)} <small>(${esc(p.what)})</small></h3><ul>${reqsFor(dir, p.species).map((r) => `<li><strong>${esc(r.label)}</strong>${r.hint ? ': ' + esc(r.hint.replace(/^Dogs only\.\s*/, '')) : ''}</li>`).join('')}</ul></div>`).join('');
    }
    // ---------- Pet bays: click a bay to give it to the highlighted pet (same rules as public/js/booking.js) ----------
    const bayBtns = Array.from(form.querySelectorAll('.bay[data-bay]'));
    let activePet = null;
    const slots = () => Array.from(form.querySelectorAll('.pet-slot')).filter((x) => !x.hidden && !x.closest('fieldset').hidden);
    const petSize = (x) => x.querySelector('.dog-size').value;
    const petName = (x) => x.querySelector('input[name$="_name"]').value.trim() || `Pet ${Number(x.dataset.pet) + 1} of passenger ${Number(x.closest('fieldset').dataset.i) + 1}`;
    const bayOf = (x) => x.querySelector('.bay-select').value;
    const setBay = (x, label) => { x.querySelector('.bay-select').value = label; };
    const sizeOfBay = (label) => (KENNELS.find((k) => k.label === label) || {}).size;
    const chosenBays = (except) => { const out = {}; slots().forEach((x) => { if (x !== except && bayOf(x)) out[bayOf(x)] = x; }); return out; };
    function fitsSize(x) {
      const size = petSize(x); if (!size) return null;
      const others = chosenBays(x);
      return fitsFor(size, (k) => !taken.kennels.has(k.label) && !others[k.label]);
    }
    function setActivePet(x) { activePet = x; form.querySelectorAll('.pet-slot').forEach((y) => y.classList.toggle('active-pet', y === x)); }
    function refreshBays() {
      if (activePet && !slots().includes(activePet)) setActivePet(slots()[0] || null);
      slots().forEach((x) => {
        const fits = fitsSize(x), others = chosenBays(x);
        if (bayOf(x) && (others[bayOf(x)] || !suits(sizeOfBay(bayOf(x)), fits))) setBay(x, '');
        Array.from(x.querySelector('.bay-select').options).forEach((o) => { if (o.value) o.disabled = !!others[o.value] || !suits(o.dataset.size, fits); });
      });
      const mine = chosenBays(null), fits = activePet && fitsSize(activePet);
      bayBtns.forEach((b) => {
        const tk = b.classList.contains('taken');
        b.classList.toggle('mine', !!mine[b.dataset.bay]);
        b.classList.toggle('current', !!activePet && mine[b.dataset.bay] === activePet);
        b.classList.toggle('off', !tk && !mine[b.dataset.bay] && (!activePet || !suits(b.dataset.size, fits)));
      });
      const st = document.getElementById('bay-status');
      st.textContent = !activePet ? 'Add a pet to a passenger to choose its bay.'
        : !petSize(activePet) ? `Choose ${petName(activePet)}'s weight to see which bays suit it.`
        : !fits ? `Sorry, there are no bays left that suit ${petName(activePet)}.`
        : `Choosing for ${petName(activePet)}: ${bayOf(activePet) ? bayOf(activePet) : `random allocation, or click a ${fits} bay`}.`;
    }
    bayBtns.forEach((btn) => { if (!btn.disabled) btn.addEventListener('click', () => {
      const label = btn.dataset.bay, owner = chosenBays(null)[label];
      if (owner) { if (owner === activePet) setBay(owner, ''); else { setActivePet(owner); setActive(sets.indexOf(owner.closest('fieldset'))); } refresh(); return; }
      if (!activePet) return refresh();
      const fits = fitsSize(activePet);
      if (!petSize(activePet) || !suits(btn.dataset.size, fits)) {
        refresh();
        if (petSize(activePet) && fits) document.getElementById('bay-status').textContent = `${label} is a ${btn.dataset.size} bay. ${petName(activePet)} needs a ${fits} bay.`;
        return;
      }
      setBay(activePet, label);
      const next = slots().find((x) => !bayOf(x) && petSize(x));
      if (next) { setActivePet(next); setActive(sets.indexOf(next.closest('fieldset'))); }
      refresh();
    }); });
    form.addEventListener('focusin', (e) => { const x = e.target.closest('.pet-slot'); if (x) setActivePet(x); });
    form.addEventListener('click', (e) => { const x = e.target.closest('.pet-slot'); if (x && !e.target.classList.contains('remove-pet')) setActivePet(x); });
    const setActive = (i) => { active = i; sets.forEach((s, k) => s.classList.toggle('active', k === i)); };
    const clear = (el) => el.querySelectorAll('input, select').forEach((x) => { if (x.tagName === 'SELECT') x.selectedIndex = 0; else x.value = ''; });
    function syncButtons() {
      document.getElementById('add-pax').hidden = sets.every((fs) => !fs.hidden);
      sets.forEach((fs) => {
        const slots = Array.from(fs.querySelectorAll('.pet-slot')), open = slots.filter((x) => !x.hidden).length, add = fs.querySelector('.add-pet');
        add.hidden = open >= slots.length; add.textContent = open ? '+ Add another pet' : '+ Add a pet';
      });
    }
    document.getElementById('add-pax').addEventListener('click', () => {
      const next = sets.find((fs) => fs.hidden);
      if (!next) return;
      next.hidden = false; setActive(sets.indexOf(next)); next.querySelector('input').focus(); syncButtons();
    });
    form.addEventListener('click', (e) => {
      const el = e.target;
      if (el.classList.contains('add-pet')) {
        const slot = el.closest('fieldset').querySelector('.pet-slot[hidden]');
        if (slot) { slot.hidden = false; setActivePet(slot); slot.querySelector('input').focus(); }
      } else if (el.classList.contains('remove-pet')) {
        const ps = el.closest('.pet-slot'); clear(ps); ps.hidden = true;
      } else if (el.classList.contains('remove-pax')) {
        const fs = el.closest('fieldset'); clear(fs); fs.querySelectorAll('.pet-slot').forEach((x) => { x.hidden = true; }); fs.hidden = true; setActive(0);
      } else return;
      syncButtons(); refresh();
    });
    form.addEventListener('change', (e) => {
      if (!/_species$/.test(e.target.name || '')) return;
      const slot = e.target.closest('.pet-slot'), other = e.target.value === 'other', box = slot.querySelector('[name$="_breed"]');
      slot.querySelector('.breed-label').textContent = other ? 'What animal?' : 'Breed';
      box.placeholder = other ? 'e.g. rabbit' : 'optional';
      if (other) box.focus();
    });
    // Journey picker: departure, then a calendar date, then destination. The rest of the form
    // waits until all three are chosen; another date's coach opens its own page.
    const jdata = journeyData();
    if (!jdata.some((x) => x.code === t.code)) jdata.unshift({ code: t.code, points: points(t).map((p) => ({ l: p.location, d: addDays(t.date, p.day - 1), t: p.time, ad: p.arriveDay ? addDays(t.date, p.arriveDay - 1) : null, at: p.arriveTime })) });
    let pickerReady = false;
    window.CTJourney.mount(document.getElementById('journey'), {
      trips: jdata, from: fromSel, date: document.getElementById('jp_date').value, to: toSel,
      onChange: (st) => {
        if (st.complete && st.code !== t.code) return go(`/trip/${st.code}?from=${encodeURIComponent(st.from)}&to=${encodeURIComponent(st.to)}`);
        form.classList.toggle('journey-pending', !st.complete);
        if (pickerReady && st.complete) refresh();
      },
    });
    pickerReady = true;
    form.addEventListener('input', refresh); form.addEventListener('change', refresh); setActivePet(slots()[0] || null); syncButtons(); refresh();
    // Hotel choices for the overnight stays, before the steps so the hotel step knows its nights.
    CTHotels.mount(form, { imgBase: '../', chosen: Object.fromEntries(Object.keys(v).filter((k) => /^hotel_\d+$/.test(k)).map((k) => [k.slice(6), v[k]])),
      rooms: v.rooms_single != null ? { single: Number(v.rooms_single), double: Number(v.rooms_double), twin: Number(v.rooms_twin || 0), together: v.rooms_together === 'yes' } : null });
    refresh();
    // One step at a time (public/js/checkout-steps.js).
    if (window.CTSteps) window.CTSteps.mount(form);
    if (window.CTSeatPicker) window.CTSeatPicker.mount(form);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      const fail = (msg) => viewTrip(code, q, msg, data);
      const j = current();
      if (!j.ok) return fail('Please choose a leaving stop after your joining stop.');
      const passengers = [];
      for (let i = 0; i < MAX_PAX; i++) {
        const first = (data[`p${i}_first`] || '').trim(), last = (data[`p${i}_last`] || '').trim();
        const name = [first, last].filter(Boolean).join(' '), seat = data[`p${i}_seat`] || '';
        if (!first !== !last) return fail(`Please enter both a first name and a last name for passenger ${i + 1}.`);
        const pets = [];
        for (let k = 0; k < 2; k++) {
          const pn = (data[`p${i}_d${k}_name`] || '').trim();
          if (!pn) continue;
          const size = data[`p${i}_d${k}_size`], species = data[`p${i}_d${k}_species`], breed = (data[`p${i}_d${k}_breed`] || '').trim();
          if (!SIZES.includes(size)) return fail(`Please choose ${pn}'s weight: 1–19 kg or 20–50 kg. It sets the price and the size of the bay.`);
          if (species === 'other' && !breed) return fail(`Please tell us what kind of animal ${pn} is.`);
          pets.push({ name: pn, species, breed, size, bay: data[`p${i}_d${k}_bay`] || '' });
        }
        if (!name && !seat && !pets.length) continue;
        if (!name) return fail(`Please enter a name for passenger ${i + 1}.`);
        // Identification (Andrew, 9 Dec 2026): where it is needed depends on the issuing country and the journey.
        const idr = CTCountries.checkId(name, data[`p${i}_id_type`], data[`p${i}_id_number`], data[`p${i}_id_expiry`], data[`p${i}_id_country`],
          addDays(t.date, ((pts.find((p) => p.location === fromEl.value) || pts[0]).day || 1) - 1), legDirection(fromEl.value, toEl.value),
          (() => { const a = pts.find((p) => p.location === toEl.value); return a && a.arriveDay ? addDays(t.date, a.arriveDay - 1) : ''; })());
        if (!idr.ok) return fail(idr.error);
        passengers.push({ name, seat, pets, ...idr.value });
      }
      if (!passengers.length) return fail('Please add at least one passenger.');
      // Rooms for everyone travelling, and a hotel for each night on the journey.
      const hot = CTHotels.choose(CTHotels.nightsFor(nightsAll, j.a, j.b), Object.fromEntries(Object.keys(data).filter((k) => /^hotel_\d+$/.test(k)).map((k) => [k.slice(6), data[k]])), true,
        data.rooms_single != null ? { single: data.rooms_single, double: data.rooms_double, twin: data.rooms_twin, together: data.rooms_together } : null, passengers.length);
      if (!hot.ok) return fail(hot.error);
      const petDir = legDirection(fromEl.value, toEl.value);
      if (data.terms_ack !== 'yes') return fail(CTTerms.ERROR);
      if (data.docs_ack !== 'yes' && passengers.some((p) => p.pets.some((d) => reqsFor(petDir, d.species).length))) {
        return fail('Please read your pet\'s travel document requirements and tick the box to confirm you understand them.');
      }
      const seats = passengers.map((p) => p.seat).filter(Boolean);
      if (new Set(seats).size !== seats.length) return fail('Each passenger needs their own seat.');
      const taken2 = takenFor(code);
      const clash = seats.filter((s) => taken2.seats.has(s));
      if (clash.length) return fail(`Sorry, seat ${clash.join(', ')} has just been taken. Please choose another.`);
      // No seat chosen: a random free one (Andrew, 10 Dec 2026).
      const freeNow = ALL_SEATS.filter((x) => !taken2.seats.has(x) && !seats.includes(x));
      for (const p of passengers.filter((x) => !x.seat)) {
        if (!freeNow.length) return fail('Sorry, there are no seats left on this coach.');
        p.seat = freeNow.splice(Math.floor(Math.random() * freeNow.length), 1)[0];
      }
      // Pet bays: a bay chosen on the map if it is still free and of the size the pet would get now (tiers);
      // the rest get their preferred size, else the next one in tiers.
      const used = new Set(taken2.kennels);
      const petsNow = [].concat.apply([], passengers.map((p) => p.pets));
      const chosen = petsNow.filter((p) => p.bay);
      if (new Set(chosen.map((p) => p.bay)).size !== chosen.length) return fail('Each pet needs its own bay.');
      const own = (pet) => suits(sizeOfBay(pet.bay), tiers(pet.size)[0].join(' or '));
      chosen.sort((a, b) => own(b) - own(a));
      for (const pet of chosen) {
        const k = KENNELS.find((x) => x.label === pet.bay);
        if (!k) return fail(`${pet.bay} does not exist on this coach.`);
        if (used.has(k.label)) return fail(`Sorry, ${k.label} has just been taken. Please choose another bay for ${pet.name}, or choose Random allocation.`);
        const fits = fitsFor(pet.size, (x) => !used.has(x.label));
        if (!suits(k.size, fits)) return fail(`${k.label} doesn't suit ${pet.name}. Please choose a ${fits} bay, or choose Random allocation.`);
        used.add(k.label); pet.kennel = k.label; pet.kennelSize = k.size;
      }
      const allPetsNow = petsNow.filter((p) => !p.bay).sort((a, b) => SIZES.indexOf(b.size) - SIZES.indexOf(a.size));
      for (const pet of allPetsNow) {
        const want = pet.size;
        // 1 to 19 kg: medium, else large, else small; 20 to 50 kg: large, else medium.
        const k = tiers(want).map((tier) => [...tier].reverse().map((sz) => KENNELS.find((x) => x.size === sz && !used.has(x.label))).find(Boolean)).find(Boolean);
        if (!k) return fail(`Sorry, there are no pet bays left on this trip that suit ${pet.name}.`);
        used.add(k.label); pet.kennel = k.label; pet.kennelSize = k.size;
      }
      let user2 = me();
      const email = user2 ? user2.email : String(data.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Please enter a valid email address.');
      const tel = CTPhone.normalize(data.phone_cc, data.phone);
      if (!tel.ok) return fail(tel.error);
      if (!user2 && data.account_mode === 'create') {
        if (String(data.password || '').length < 8) return fail('Please choose a password of at least 8 characters, or continue as a guest.');
        if (db.accounts.some((a) => a.email === email)) return fail('An account already uses this email. Please sign in first, or continue as a guest.');
        user2 = { email, name: passengers[0].name, phone: tel.value, hash: await hash(data.password) };
        db.accounts.push(user2); db.session = email;
      }
      if (data.mode === 'deposit' && !depositOk(tripBy(code), fromEl.value)) return fail(`A deposit isn't available when the journey starts within ${BALANCE_DAYS} days. Please choose to pay the full price now.`);
      const f = faresFor(j.stops, last);
      let id = 0;
      passengers.forEach((p) => p.pets.forEach((pet) => { pet.id = ++id; }));
      const b = {
        ref: newRef(), trip: code, from: fromEl.value, to: toEl.value, stops: j.stops, journey: j.stops === last ? 'full' : 'part',
        name: user2 ? user2.name : passengers[0].name, email, phone: tel.value, account: user2 ? user2.email : null,
        passengers, hotels: hot.value, total: passengers.reduce((s, p) => s + passengerFare(f, p.pets), 0) + hot.value.reduce((s, x) => s + x.cents, 0),
        status: 'reserved', mode: data.mode === 'deposit' ? 'deposit' : 'pay_now', created: new Date().toISOString(), holdUntil: new Date(Date.now() + 48 * 3600e3).toISOString(), docs: [],
      };
      if (b.mode === 'deposit') { b.deposit = depositFor(b.total); b.balanceDue = balanceDayFor(tripBy(code), b.from); }
      db.bookings.push(b);
      if (!b.account) db.guest.push(b.ref);
      save();
      go(`/pay/${b.ref}`);
    });
  }

  // ---------- Step 3: test card payment ----------
  function viewPay(ref, error) {
    const b = bookingBy(ref);
    if (!b || !owns(b)) return go('/account');
    if (!amountDue(b)) return go(`/confirmed/${b.ref}`);
    const { t, from } = legOf(b);
    page('Payment', `${steps(3)}<h1>Payment</h1><div class="pay-grid">
      <form class="card pay-card" id="pay" autocomplete="off">
        <div class="alert alert-info"><strong>Test payment.</strong> No money is taken. Use card number <strong>4242 4242 4242 4242</strong>, any future expiry date and any 3-digit security code. <span class="hint">4000 0000 0000 0002 shows a declined card.</span></div>
        ${error ? `<div class="alert" role="alert">${esc(error)}</div>` : ''}
        <label>Name on card<input name="name" value="${esc(b.name)}" required></label>
        <label>Card number<input name="number" inputmode="numeric" placeholder="4242 4242 4242 4242" maxlength="23" required></label>
        <div class="grid2"><label>Expiry (MM/YY)<input name="exp" placeholder="MM/YY" maxlength="5" inputmode="numeric" autocomplete="cc-exp" data-card-expiry required></label>
        <label>Security code<input name="cvc" inputmode="numeric" placeholder="123" maxlength="4" required></label></div>
        <button class="btn btn-big" type="submit">${payLabel(b)}</button>
        <p class="hint">Or <a href="#/confirmed/${b.ref}">pay later</a>: ${b.status === 'deposit_paid' ? `full payment is due by ${dueDay(b)}` : 'your seats are held for 48 hours'}.</p>
      </form>
      <div class="card"><h2>Order summary</h2><p>${esc(b.from)} → ${esc(b.to)}<br>Departs ${dayDate(t, from.day)} at ${from.time}</p>
        <ul class="plain">${b.passengers.map((p) => `<li>${esc(p.name)}, seat ${p.seat}${p.pets.length ? ` with ${p.pets.map((d) => `${esc(d.name)} (${d.kennel})`).join(' and ')}` : ''}</li>`).join('')}</ul>
        ${bookingBreakdown(b)}${b.deposit && b.status !== 'paid' && refundNote(b) ? `<p class="hint">${refundNote(b)}</p>` : ''}<p class="hint">Booking ${b.ref}</p></div></div>`);
    document.getElementById('pay').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target), num = String(f.get('number')).replace(/[\s-]/g, '');
      const [mm, yy] = String(f.get('exp')).split('/').map(Number);
      const exp = mm >= 1 && mm <= 12 && yy >= 0 ? new Date(2000 + yy, mm, 1) : null;
      if (num !== '4242424242424242' && num !== '4000000000000002') return viewPay(ref, 'This is a test payment page. Please use the test card 4242 4242 4242 4242.');
      if (!exp || exp <= new Date()) return viewPay(ref, 'Please enter an expiry date in the future, as MM/YY.');
      if (!/^\d{3,4}$/.test(String(f.get('cvc')))) return viewPay(ref, 'Please enter the 3-digit security code.');
      if (num === '4000000000000002') return viewPay(ref, 'Your card was declined. Please try another card.');
      if (amountDue(b).kind === 'deposit') { b.status = 'deposit_paid'; b.depositPaidAt = new Date().toISOString(); }
      else { b.status = 'paid'; b.paidAt = new Date().toISOString(); }
      save();
      go(`/confirmed/${b.ref}`);
    });
  }

  // ---------- Step 4: confirmation ----------
  function viewConfirmed(ref) {
    const b = bookingBy(ref);
    if (!b || !owns(b)) return go('/account');
    const st = docStatus(b), needsDocs = st.lists.length && !st.ok;
    page(`Booking ${b.ref}`, `${steps(4)}
      <div class="card confirm-hero"><h1>${{ paid: 'Booking confirmed', deposit_paid: 'Deposit paid, seats reserved' }[b.status] || 'Seats reserved'}</h1>
        <p class="lead">Your booking reference is <strong class="ref">${b.ref}</strong>. Keep it safe: you'll need it with ${esc(b.email)} to find your booking.</p><p>${badge(b)}</p></div>
      ${summary(b)}
      <div class="card"><h2>What happens next</h2><ol class="next-steps">
        ${amountDue(b) ? `<li>${dueText(b)} <a href="#/pay/${b.ref}">Pay now</a></li>` : ''}
        ${needsDocs ? `<li><strong>Upload your pet's documents.</strong> This is required before we can issue your boarding passes, and we check every document.</li>` : ''}
        <li><strong>Print your boarding passes</strong> from My account once ${b.status !== 'paid' ? 'you have paid and ' : ''}${needsDocs ? 'your documents are approved' : 'everything is confirmed'}.</li>
        <li><strong>Arrive 30 minutes before departure</strong> so we can check your pet in.</li></ol>
        <a class="btn" href="#/booking/${b.ref}">Go to My account</a>
        <p class="hint">Questions about your booking? Email <a href="mailto:bookings@companiontravel.co.uk">bookings@companiontravel.co.uk</a> with your booking reference.</p></div>
      ${!me() ? `<form class="card narrow" id="save-acct"><h2>Save this booking to an account</h2><p class="hint">Optional. Sign in later to upload documents and print your passes.</p>
        <label>Choose a password <small>at least 8 characters</small><input type="password" name="password" minlength="8" required></label>
        <button class="btn btn-light" type="submit">Create account</button></form>` : ''}`);
    const sf = document.getElementById('save-acct');
    if (sf) sf.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = new FormData(sf).get('password');
      if (String(pw).length < 8) return;
      if (db.accounts.some((a) => a.email === b.email)) { alert('An account already uses this email. Please sign in.'); return go(`/signin?next=/booking/${b.ref}`); }
      db.accounts.push({ email: b.email, name: b.name, phone: b.phone, hash: await hash(pw) });
      signIn(b.email); go(`/booking/${b.ref}`);
    });
  }

  // ---------- Accounts ----------
  function signIn(email) {
    db.session = email;
    db.bookings.forEach((b) => { if (!b.account && db.guest.includes(b.ref)) b.account = email; });
    db.guest = []; save();
  }
  const safeNext = (n) => (/^\/[\w/?=&%.-]*$/.test(n || '') ? n : '/account');
  function viewSignin(q, error) {
    const next = safeNext(q.next);
    page('Sign in', `<h1>My account</h1><p class="lead">Sign in to see your bookings, upload your pet's documents and print your boarding passes.</p>
      ${error ? `<div class="alert" role="alert">${esc(error)}</div>` : ''}
      <div class="account-options">
        <form class="card" id="signin"><h2>Sign in</h2>
          <label>Email<input type="email" name="email" autocomplete="email" required></label>
          <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
          <button class="btn" type="submit">Sign in</button>
          <p class="hint">New here? <a href="#/register?next=${encodeURIComponent(next)}">Create an account</a></p></form>
        <form class="card" id="find"><h2>Booked as a guest?</h2><p class="hint">Open your booking with the reference from your confirmation and the email you booked with.</p>
          <label>Booking reference<input name="ref" placeholder="CT-XXXXXX" required></label>
          <label>Email used to book<input type="email" name="email" required></label>
          <button class="btn btn-light" type="submit">Open booking</button></form></div>`);
    document.getElementById('signin').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target), email = String(f.get('email')).trim().toLowerCase();
      const a = db.accounts.find((x) => x.email === email);
      if (!a || a.hash !== await hash(f.get('password'))) return viewSignin(q, 'That email and password don\'t match an account.');
      signIn(email); go(next);
    });
    document.getElementById('find').addEventListener('submit', findBooking);
  }
  function findBooking(e) {
    e.preventDefault();
    const f = new FormData(e.target), b = bookingBy(String(f.get('ref')).trim());
    if (!b || b.email !== String(f.get('email')).trim().toLowerCase()) return viewSignin({}, 'We couldn\'t find a booking with that reference and email.');
    if (me()) { if (!b.account) b.account = db.session; } else if (!db.guest.includes(b.ref)) db.guest.push(b.ref);
    save(); go(`/booking/${b.ref}`);
  }
  function viewRegister(q, error, v) {
    const next = safeNext(q.next); v = v || {};
    page('Create an account', `<h1>Create an account</h1><p class="lead">Keep all your bookings in one place, upload documents and print boarding passes whenever you need them.</p>
      <form class="card narrow" id="reg">${error ? `<div class="alert" role="alert">${esc(error)}</div>` : ''}
        <label>Full name<input name="name" value="${esc(v.name)}" required></label>
        <label>Email<input type="email" name="email" value="${esc(v.email)}" required></label>
        ${CTPhone.fieldHtml({ name: 'phone', cc: v.phone_cc, number: v.phone })}
        <label>Password <small>at least 8 characters</small><input type="password" name="password" minlength="8" required></label>
        <button class="btn" type="submit">Create account</button>
        <p class="hint">Already have one? <a href="#/signin?next=${encodeURIComponent(next)}">Sign in</a></p></form>`);
    document.getElementById('reg').addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target).entries()), email = String(d.email).trim().toLowerCase();
      if (!d.name.trim()) return viewRegister(q, 'Please enter your name.', d);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return viewRegister(q, 'Please enter a valid email address.', d);
      const tel = CTPhone.normalize(d.phone_cc, d.phone);
      if (!tel.ok) return viewRegister(q, tel.error, d);
      if (String(d.password).length < 8) return viewRegister(q, 'Please choose a password of at least 8 characters.', d);
      if (db.accounts.some((a) => a.email === email)) return viewRegister(q, 'An account already uses this email. Please sign in instead.', d);
      db.accounts.push({ email, name: d.name.trim(), phone: tel.value, hash: await hash(d.password) });
      signIn(email); go(next);
    });
  }

  // ---------- My account ----------
  function viewAccount() {
    const user = me(), list = myBookings();
    if (!user && !list.length) return viewSignin({});
    const card = (b) => {
      const st = docStatus(b);
      const d = !st.lists.length ? '' : st.ok ? 'Documents approved' : st.needed ? `${st.needed} document${st.needed === 1 ? '' : 's'} needed` : 'Documents being checked';
      return `<a class="card trip-card booking-card" href="#/booking/${b.ref}"><div class="trip-route">${esc(b.from)} <span>→</span> ${esc(b.to)}</div>
        <div class="trip-meta">${fmtDate(tripBy(b.trip).date)} · ${b.ref} · ${b.passengers.length} passenger${b.passengers.length === 1 ? '' : 's'}${allPets(b).length ? `, ${allPets(b).length} pet${allPets(b).length === 1 ? '' : 's'}` : ''}</div>
        <div class="booking-card-status">${badge(b)}${b.status === 'cancelled' ? '' : (() => { const c = issuePasses(b); return c.ready ? ' <span class="badge badge-paid">Boarding passes ready</span>' : ` <span class="badge badge-pending">${c.customerTodo.length ? `${c.customerTodo.length} to do` : 'Being checked'}</span>`; })()}</div></a>`;
    };
    page('My account', `<div class="account-head"><div><h1>My account</h1>
        <p class="lead">${user ? `Signed in as <strong>${esc(user.name)}</strong> (${esc(user.email)})` : 'You are using a guest booking on this device.'}</p></div>
        ${user ? '<button class="btn btn-light" id="signout">Sign out</button>' : ''}</div>
      ${!user ? '<div class="card guest-prompt"><p><strong>Save your bookings to an account</strong> so you can sign in again later. <a class="btn btn-small" href="#/register">Create an account</a> or <a href="#/signin">sign in</a>.</p></div>' : ''}
      <h2>Your bookings</h2>
      ${list.length ? `<div class="trip-list">${list.map(card).join('')}</div>` : '<div class="card"><p>No bookings yet. <a class="btn btn-small" href="#/book">Book a journey</a></p></div>'}
      <details class="card add-booking"><summary>Add a booking made with a different email</summary>
        <form id="find" class="grid2"><label>Booking reference<input name="ref" placeholder="CT-XXXXXX" required></label>
        <label>Email used to book<input type="email" name="email" required></label><button class="btn btn-light" type="submit">Add booking</button></form></details>`);
    const so = document.getElementById('signout');
    if (so) so.addEventListener('click', () => { db.session = null; save(); go('/account'); });
    document.getElementById('find').addEventListener('submit', findBooking);
  }

  function viewBooking(ref, notice) {
    const b = bookingBy(ref);
    if (!b || !owns(b)) return go(`/signin?next=/booking/${encodeURIComponent(ref)}`);
    const st = docStatus(b), c = issuePasses(b), ready = c.ready, pets = allPets(b);
    page(`Booking ${b.ref}`, `<p><a href="#/account">← My account</a></p><h1>Booking ${b.ref}</h1><p>${badge(b)}</p>
      <ol class="progress-steps"><li class="${b.status === 'paid' ? 'done' : 'now'}"><span>1</span> Payment</li>
        <li class="${ready ? 'done' : b.status === 'paid' ? 'now' : ''}"><span>2</span> Checklist complete</li><li class="${ready ? 'done' : ''}"><span>3</span> Print boarding passes</li></ol>
      ${notice ? `<div class="alert alert-ok" role="status">${esc(notice)}</div>` : ''}
      ${summary(b)}
      ${amountDue(b) ? `<div class="card"><h2>Payment</h2><p>${dueText(b)}</p><a class="btn" href="#/pay/${b.ref}">${payLabel(b)} now</a></div>` : ''}
      ${b.status !== 'cancelled' ? checklistCard(c) : ''}
      ${b.status !== 'cancelled' && paxNeedingId(b).length ? `<div class="card"><h2>Passports and ID</h2><ul class="doc-rows">${paxNeedingId(b).map(({ p, n }) => { const i = idPhoto(b, n); return `<li class="doc-row">
          <div class="doc-what"><strong>${esc(p.name)}: ${esc(ID_REQ.label)}</strong><span class="doc-proof">${esc(ID_REQ.proof)}</span><span class="hint">${esc(ID_REQ.hint)}</span></div>
          <div class="doc-file"><label class="btn btn-small${i.file ? ' btn-light' : ''}">${i.file ? 'Replace' : 'Upload'}<input type="file" class="doc-input" accept="image/*,application/pdf" data-req="passenger_id" data-type="passenger_id" data-pax="${n}" hidden></label>
            <span class="doc-name">${i.file ? esc(i.file) : 'No file yet'}</span></div>
          <div class="doc-state"><span class="badge badge-${i.status === 'missing' ? 'pending' : i.status}">${STATUS_LABEL[i.status]}</span>${i.note ? `<small class="doc-note">${esc(i.note)}</small>` : ''}</div>
        </li>`; }).join('')}</ul></div>` : ''}
      ${pets.length && st.lists[0] && st.lists[0].items.length ? `<div class="card"><h2>Pet documents</h2>
        <p>${st.ok ? 'All documents are approved.' : 'We check every document before the journey. Your boarding passes are issued once everything below is approved.'}</p>
        ${st.lists.map((l) => `<h3>${esc(l.pet.name)}</h3><ul class="doc-rows">${l.items.map((i) => `<li class="doc-row">
          <div class="doc-what"><strong>${esc(i.label)}</strong><span class="doc-proof">${esc(i.proof)}</span><span class="hint">${esc(i.hint)}</span></div>
          <div class="doc-file">${i.status === 'approved' && !i.file ? '' : `<label class="btn btn-small${i.file ? ' btn-light' : ''}">${i.file && i.file !== 'Covered by the EU pet passport' ? 'Replace' : 'Upload'}<input type="file" class="doc-input" accept="image/*,application/pdf" data-req="${i.key}" data-type="${i.type}" data-pet="${i.pet}" hidden></label>`}
            <span class="doc-name">${i.file ? esc(i.file) : 'No file yet'}</span></div>
          <div class="doc-state"><span class="badge badge-${i.status === 'missing' ? 'pending' : i.status}">${STATUS_LABEL[i.status]}</span>${i.note ? `<small class="doc-note">${esc(i.note)}</small>` : ''}</div>
        </li>`).join('')}</ul>`).join('')}
        <p class="hint">PDF or photo. On a phone you can take a picture or choose a file.</p>
      </div>` : ''}
      ${b.docs.some((d) => d.status === 'pending' && !d.replacedBy) ? `<div class="card demo-admin"><h2>Demo only: our document check</h2>
        <p class="hint">In the real service, Companion Travel checks each document and approves it. Here you can play that part.</p>
        <button class="btn btn-light" id="approve">Approve the uploaded documents</button></div>` : ''}
      <div class="card"><h2>Boarding passes</h2>
        ${ready ? `<p>One pass per passenger, showing your seat and pet bay numbers. Print them or save them as a PDF.</p><a class="btn" href="#/pass/${b.ref}">Show boarding passes</a>`
          : `<p>Your boarding passes appear here automatically, and we email you, once everything on your checklist is done.</p>
            ${c.staffTodo.some((i) => i.manual) ? `<div class="demo-admin"><p class="hint">Demo only: hotel bookings are marked by staff in the <a href="#/admin/booking/${b.ref}">admin console</a>.</p></div>` : ''}`}</div>`);
    app.querySelectorAll('.doc-input').forEach((inp) => inp.addEventListener('change', () => {
      const file = inp.files && inp.files[0];
      if (!file) return;
      // Only the file's name is kept: the demo doesn't store your documents.
      const doc = inp.dataset.pax != null
        ? { id: Date.now(), req: 'passenger_id', type: 'passenger_id', pax: Number(inp.dataset.pax), file: file.name, status: 'pending', uploaded: new Date().toISOString() }
        : { id: Date.now(), req: inp.dataset.req, type: inp.dataset.type, pet: Number(inp.dataset.pet), file: file.name, status: 'pending', uploaded: new Date().toISOString() };
      // The new file replaces earlier ones on the same row for the same pet or passenger (kept, marked replaced).
      b.docs.forEach((d) => { if (!d.replacedBy && d.req === doc.req && d.pet === doc.pet && d.pax === doc.pax) d.replacedBy = doc.id; });
      b.docs.push(doc);
      save(); viewBooking(ref, 'Thanks, your document is uploaded and waiting for review.');
    }));
    const ap = document.getElementById('approve');
    if (ap) ap.addEventListener('click', () => { b.docs.forEach((d) => { if (d.status === 'pending' && !d.replacedBy) { d.status = 'approved'; logEvent(b, `Approved ${docLogLabel(b, d)}`, 'Staff'); } }); save(); viewBooking(ref, 'Documents approved.'); });
  }

  // ---------- Boarding passes ----------
  function viewPass(ref) {
    const b = bookingBy(ref);
    if (!b || !owns(b)) return go('/account');
    if (!issuePasses(b).ready) return go(`/booking/${b.ref}`);
    const { t, from, to } = legOf(b);
    page(`Boarding passes ${b.ref}`, `<p class="print-hide"><a href="#/booking/${b.ref}">← Back to your booking</a></p>
      <h1 class="print-hide">Boarding passes</h1>
      <p class="print-hide"><button class="btn" id="print">Print or save as PDF</button></p>
      <div class="passes">${b.passengers.map((p, i) => `<section class="pass">
        <div class="pass-head"><div><b>Companion Travel</b><br><small>BOARDING PASS</small></div><span class="ref">${b.ref}</span></div>
        <div class="pass-body">
          <div class="pass-route">${esc(b.from)} <span>→</span> ${esc(b.to)}</div>
          <div class="pass-field"><small>Passenger</small><strong>${esc(p.name)}</strong></div>
          <div class="pass-field"><small>Seat (upper deck)</small><strong>${p.seat}</strong></div>
          <div class="pass-qr"><div id="qr-${i}"></div>Show this code at boarding</div>
          <div class="pass-field"><small>Departs</small><strong>${dayDate(t, from.day)}, ${from.time}</strong></div>
          <div class="pass-field"><small>Arrives</small><strong>${dayDate(t, to.arriveDay)}, ${to.arriveTime}</strong></div>
          <div class="pass-field"><small>Pick-up point</small><strong>${esc(b.from)}</strong></div>
          <div class="pass-field"><small>${p.pets.length > 1 ? 'Pets and bays' : 'Pet and bay'}</small><strong>${p.pets.length ? p.pets.map((d) => `${esc(d.name)}: ${d.kennel}`).join('<br>') : 'No pet'}</strong></div>
        </div>
        <div class="pass-foot">Arrive 30 minutes before departure so a Kennel Host can check your pet in. Bring the originals of your approved documents. Passenger ${i + 1} of ${b.passengers.length}.</div>
      </section>`).join('')}</div>`);
    document.getElementById('print').addEventListener('click', () => window.print());
    b.passengers.forEach((p, i) => {
      const el = document.getElementById('qr-' + i);
      if (window.QRCode) new window.QRCode(el, { text: `CT|${b.ref}|${p.seat}|${p.name}`, width: 140, height: 140 });
      else el.textContent = b.ref + ' ' + p.seat;
    });
  }

  // ---------- Admin: coach schedule (same screens as /admin/schedule on the server) ----------
  const ISO = /^\d{4}-\d{2}-\d{2}$/, HM = /^([01]?\d|2[0-3]):?([0-5]\d)$/;
  const normTime = (v) => { const m = HM.exec(String(v || '').trim()); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null; };
  const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400e3);
  const longDay = (iso) => fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const tripRows = (t) => [].concat.apply([], t.days.map((d) => d.stops.map((s) => ({ date: addDays(t.date, d.day - 1), time: s.time, until: s.until || '', location: s.location, activity: s.activity }))));
  /** Reads the editor's rows (same rules as lib/itinerary.js fromRows). Throws Error with a readable message. */
  function rowsToTrip(rows) {
    const stops = [];
    rows.forEach((r, n) => {
      if (!['time', 'until', 'location'].some((k) => String(r[k] || '').trim())) return;
      const row = `Row ${n + 1}`, time = normTime(r.time), until = String(r.until || '').trim() ? normTime(r.until) : null, location = String(r.location || '').trim().slice(0, 80);
      if (!ISO.test(r.date || '')) throw new Error(`${row}: choose a date`);
      if (!time) throw new Error(`${row}: the time should look like 08:00`);
      if (String(r.until || '').trim() && (!until || until <= time)) throw new Error(`${row}: "until" should be a time after ${time}, or left empty`);
      if (!location) throw new Error(`${row}: add the place`);
      stops.push({ date: r.date, time, until, location, activity: String(r.activity || '').trim().slice(0, 60) || 'Stop' });
    });
    if (stops.length < 2) throw new Error('A trip needs at least two stops');
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1], b = stops[i];
      if (`${b.date}T${b.time}` <= `${a.date}T${a.until || a.time}`) throw new Error(`Row ${i + 1} (${b.location}) is not after row ${i} (${a.location}). List the stops in the order the coach calls there.`);
    }
    const days = [];
    stops.forEach((x) => {
      const day = daysBetween(stops[0].date, x.date) + 1;
      let d = days[days.length - 1];
      if (!d || d.day !== day) { d = { day, stops: [] }; days.push(d); }
      d.stops.push({ time: x.time, until: x.until, activity: x.activity, location: x.location });
    });
    return { date: stops[0].date, days, origin: stops[0].location, destination: stops[stops.length - 1].location };
  }
  const adminShell = (title, body) => (window.CTDemoAdmin && window.CTDemoAdmin.shell ? window.CTDemoAdmin.shell('schedule', title, body) : page(`${title} · Admin`, body));
  const liveBookings = (code) => db.bookings.filter((b) => b.trip === code && b.status !== 'cancelled');

  // ---------- Admin: calendar, out of service and single departures (Andrew, 21 Dec 2026; same as the server) ----------
  const REASONS = { repairs: 'Annual repairs or servicing', private_hire: 'Private hire', other: 'Other' };
  const breakLabel = (b) => [REASONS[b.reason] || b.reason, b.note].filter(Boolean).join(': ');
  const tripEnd = window.CTTimetable.tripEnd, breakOn = window.CTTimetable.breakOn;
  const shortRoute = (t) => `${esc(t.origin)} → ${esc(t.destination)}`;
  const monthName = (ym) => fmtDate(`${ym}-01`, { month: 'long', year: 'numeric' });
  const addMonths = (ym, n) => { const d = new Date(`${ym}-15T12:00:00`); d.setMonth(d.getMonth() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  /** Live bookings on these trips, with what staff need to contact the customer. */
  const bookingsOn = (trips) => [].concat.apply([], trips.map((t) => liveBookings(t.code).map((b) => ({ b, t }))));
  const tripsBetween = (from, to) => TRIPS.filter((t) => t.status !== 'cancelled' && t.date <= to && tripEnd(t) >= from);
  function affectedTable(list) {
    return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Booking</th><th>Departure</th><th>Customer</th><th>Email</th><th>Phone</th><th>Their journey</th><th>Status</th></tr></thead><tbody>
      ${list.map(({ b, t }) => `<tr><td><a href="#/admin/bookings/${b.ref}">${b.ref}</a></td><td>${fmtDate(t.date)} <small>${t.code}</small></td><td>${esc(b.name)}</td>
        <td><a href="mailto:${esc(b.email)}">${esc(b.email)}</a></td><td>${esc(b.phone || '-')}</td><td>${esc(b.from)} to ${esc(b.to)}</td><td>${badge(b)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  /** Asks before changing booked dates, listing the customers. `yes` runs the change. */
  function confirmBooked({ title, intro, list, back, yesLabel, yes }) {
    adminShell(title, `<p><a href="#${back}">← Back</a></p><h1>${title}</h1>
      <div class="alert" role="alert">${intro}</div>
      <h2>Customers affected (${list.length})</h2>${affectedTable(list)}
      <p class="hint">Their bookings are not changed or refunded automatically. Contact each customer, then move, cancel or refund the booking from its page.</p>
      <p><button class="btn btn-danger" type="button" id="yes">${yesLabel}</button> <a class="btn btn-light" href="#${back}">Don't change anything</a></p>`);
    document.getElementById('yes').addEventListener('click', yes);
    window.scrollTo(0, 0);
  }
  function calendarHtml(ym) {
    const first = `${ym}-01`, dow = (new Date(`${first}T12:00:00`).getDay() + 6) % 7, start = addDays(first, -dow);
    const brks = weeklySettings().breaks || [], today = isoDay(new Date()), weeks = [];
    for (let w = 0; w < 6; w++) {
      const days = [];
      for (let d = 0; d < 7; d++) days.push(addDays(start, w * 7 + d));
      if (w > 3 && days[0].slice(0, 7) !== ym) break;
      weeks.push(days);
    }
    return `<div class="card" id="calendar"><h2>Calendar</h2>
      <p class="cal-nav"><a href="#/admin/schedule?month=${addMonths(ym, -1)}">← ${monthName(addMonths(ym, -1))}</a> <strong>${monthName(ym)}</strong> <a href="#/admin/schedule?month=${addMonths(ym, 1)}">${monthName(addMonths(ym, 1))} →</a></p>
      <p class="hint">Each departure shows where it starts and how many bookings it has. Click a day to cancel or reopen a departure, add an extra one, or take the coach out of service.</p>
      <div class="tbl-wrap"><table class="tbl cal"><thead><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<th>${d}</th>`).join('')}</tr></thead><tbody>
      ${weeks.map((days) => `<tr>${days.map((day) => {
        const off = brks.find((b) => b.from <= day && b.to >= day);
        const here = TRIPS.filter((t) => t.date === day);
        return `<td class="cal-day${day.slice(0, 7) !== ym ? ' cal-other' : ''}${off ? ' cal-off' : ''}${day === today ? ' cal-today' : ''}">
          <a class="cal-num" href="#/admin/schedule/day/${day}">${Number(day.slice(8))}</a>
          ${off && (off.from === day || day === days[0]) ? `<div class="cal-offnote">Out of service: ${esc(breakLabel(off))}</div>` : ''}
          ${here.map((t) => { const n = liveBookings(t.code).length, st = t.status || 'open'; return `<div class="cal-trip cal-${st}"><a href="#/admin/schedule/day/${day}">${esc(t.origin)} →</a> ${st !== 'open' ? `<span class="badge badge-${st}">${st}</span>` : ''}<br><small>${n} booking${n === 1 ? '' : 's'}</small></div>`; }).join('')}
        </td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  }
  function breaksHtml() {
    const list = (weeklySettings().breaks || []).filter((b) => b.to >= isoDay(new Date()));
    return `<div class="card" id="breaks"><h2>Out of service</h2>
      ${list.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>From</th><th>To</th><th>Why</th><th>Departures cancelled</th><th></th></tr></thead><tbody>
        ${list.map((b) => `<tr><td>${longDay(b.from)}</td><td>${longDay(b.to)}</td><td>${esc(breakLabel(b))}</td><td>${TRIPS.filter((t) => t.breakId === b.id).length}</td>
          <td><button class="btn btn-small btn-light" type="button" data-unbreak="${b.id}">Put back in service</button></td></tr>`).join('')}</tbody></table></div>`
        : '<p class="hint">None planned. To add one, click the first day on the calendar.</p>'}</div>`;
  }
  function wireBreaks() {
    document.querySelectorAll('[data-unbreak]').forEach((btn) => btn.addEventListener('click', () => {
      if (!window.confirm('Put the coach back in service for these dates? The departures cancelled for this reopen for booking.')) return;
      const id = Number(btn.getAttribute('data-unbreak')), w = weeklySettings();
      w.breaks = (w.breaks || []).filter((b) => b.id !== id);
      saveWeekly(w);
      let n = 0;
      TRIPS.forEach((t) => { if (t.breakId === id) { t.status = 'open'; delete t.breakId; delete t.note; n++; } });
      n += weeklyTopUp(TRIPS).length;
      saveTrips();
      go(`/admin/schedule?back=${n}`);
    }));
  }
  function addBreak(from, to, reason, note) {
    const w = weeklySettings();
    w.breaks = w.breaks || [];
    const id = w.breaks.reduce((m, b) => Math.max(m, b.id), 0) + 1, b = { id, from, to, reason, note };
    w.breaks.push(b);
    saveWeekly(w);
    const hit = tripsBetween(from, to);
    hit.forEach((t) => { t.status = 'cancelled'; t.breakId = id; t.note = breakLabel(b); });
    saveTrips();
    go(`/admin/schedule?month=${from.slice(0, 7)}&off=${hit.length}`);
  }
  function viewAdminDay(day, q, st) {
    if (!ISO.test(day || '')) return go('/admin/schedule');
    st = st || {};
    const trips = TRIPS.filter((t) => t.date === day), off = breakOn(weeklySettings(), day);
    const onRoad = TRIPS.filter((t) => t.date < day && t.status !== 'cancelled' && tripEnd(t) >= day);
    const back = `/admin/schedule/day/${day}`;
    adminShell(`Schedule ${day}`, `<p><a href="#/admin/schedule?month=${day.slice(0, 7)}">← Calendar</a></p>
      <h1>${longDay(day)}</h1>
      ${st.done ? `<div class="alert alert-ok">${st.done}</div>` : ''}${st.error ? `<div class="alert" role="alert">${esc(st.error)}</div>` : ''}
      ${off ? `<div class="alert">Out of service ${longDay(off.from)} to ${longDay(off.to)}: ${esc(breakLabel(off))}. <a href="#/admin/schedule">See out of service dates</a></div>` : ''}
      <h2>Departures this day</h2>
      ${trips.length ? '' : `<p>No departure starts this day.${onRoad.length ? ` The coach is on the road: ${onRoad.map((t) => `<a href="#/admin/schedule/day/${t.date}">${shortRoute(t)} from ${fmtDate(t.date)}</a>`).join(', ')}.` : ''}</p>`}
      ${trips.map((t) => { const list = bookingsOn([t]), stt = t.status || 'open'; return `<div class="card">
        <h3>${shortRoute(t)} <span class="badge badge-${stt}">${stt}</span></h3>
        <p>${longDay(t.date)} ${t.days[0].stops[0].time} to ${longDay(tripEnd(t))} · <small>${t.code}</small>${t.note ? `<br>Reason: ${esc(t.note)}` : ''}</p>
        <p>${list.length} booking${list.length === 1 ? '' : 's'}. <a href="#/admin/schedule/${t.code}">Add or remove stops, change times</a> · <a href="#/admin/bookings?trip=${t.code}">Bookings</a></p>
        ${stt === 'cancelled' ? `${list.length ? `<p><strong>Customers to contact:</strong> this departure is cancelled but these bookings are still live.</p>${affectedTable(list)}` : ''}
          <button class="btn btn-small" type="button" data-reopen="${t.code}">Reopen this departure</button>`
        : `<form class="inline" data-cancel="${t.code}"><label>Reason <input name="reason" placeholder="e.g. private hire" maxlength="200"></label>
          <button class="btn btn-small btn-danger" type="submit">Cancel this departure</button></form>`}</div>`; }).join('')}
      <details class="card" ${trips.length ? '' : 'open'}><summary><strong>Add an extra departure on this day</strong></summary>
        <form id="day-add"><p class="hint">Starts with the stops and times of the latest departure from the same place. You can change them on the next page.</p>
          <div class="grid2"><label>Route<select name="route"><option value="south">Malaga to Maidstone (3 days)</option><option value="north">Maidstone to Malaga (3 days)</option></select></label>
          <label>Status<select name="status"><option value="open">Open for booking</option><option value="closed">Closed (not bookable yet)</option></select></label></div>
          <button class="btn" type="submit">Add departure</button></form></details>
      <details class="card"><summary><strong>Take the coach out of service</strong> <small>repairs, private hire and so on</small></summary>
        <form id="day-off"><p class="hint">Every departure on the road during these days is cancelled and hidden from customers, and the weekly timetable won't add any. If any have bookings you'll see the customers first.</p>
          <div class="grid2"><label>First day<input type="date" name="from" value="${day}" required></label>
          <label>Last day<input type="date" name="to" value="${addDays(day, 6)}" required></label>
          <label>Why<select name="reason">${Object.keys(REASONS).map((k) => `<option value="${k}">${REASONS[k]}</option>`).join('')}</select></label>
          <label>Note <small>optional, for staff</small><input name="note" maxlength="200" placeholder="e.g. MOT and annual service"></label></div>
          <button class="btn" type="submit">Take out of service</button></form></details>`);
    document.querySelectorAll('[data-cancel]').forEach((f) => f.addEventListener('submit', (e) => {
      e.preventDefault();
      const t = tripBy(f.getAttribute('data-cancel')), reason = f.reason.value.trim().slice(0, 200), list = bookingsOn([t]);
      const doIt = () => { t.status = 'cancelled'; t.note = reason || ''; saveTrips(); viewAdminDay(day, {}, { done: `${shortRoute(t)} cancelled.${list.length ? ' Contact the customers listed below.' : ''}` }); };
      if (!list.length) return doIt();
      confirmBooked({ title: 'This departure has bookings', back, list, yesLabel: 'Cancel the departure anyway', yes: doIt,
        intro: `Cancelling ${shortRoute(t)} on ${longDay(t.date)} hides it from customers. ${list.length} booking${list.length === 1 ? ' is' : 's are'} on it.` });
    }));
    document.querySelectorAll('[data-reopen]').forEach((btn) => btn.addEventListener('click', () => {
      const t = tripBy(btn.getAttribute('data-reopen')), b = breakOn(weeklySettings(), t.date, tripEnd(t));
      if (b) return viewAdminDay(day, {}, { error: `The coach is out of service then (${breakLabel(b)}, ${b.from} to ${b.to}). Put it back in service first.` });
      t.status = 'open'; delete t.breakId; delete t.note; saveTrips();
      viewAdminDay(day, {}, { done: `${shortRoute(t)} is open for booking again.` });
    }));
    document.getElementById('day-add').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target, b = breakOn(weeklySettings(), day, addDays(day, 2));
      if (b) return viewAdminDay(day, {}, { error: `The coach is out of service then (${breakLabel(b)}). Put it back in service first.` });
      const code = addWeekTrip(TRIPS, f.route.value === 'south' ? 'Malaga' : 'Maidstone', day, f.status.value === 'closed' ? 'closed' : 'open');
      saveTrips();
      go(`/admin/schedule/${code}?added=1`);
    });
    document.getElementById('day-off').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target, from = f.from.value, to = f.to.value, reason = f.reason.value, note = f.note.value.trim().slice(0, 200);
      if (!ISO.test(from) || !ISO.test(to)) return viewAdminDay(day, {}, { error: 'Choose the first and last day out of service' });
      if (to < from) return viewAdminDay(day, {}, { error: 'The last day out of service must be on or after the first' });
      if (reason === 'other' && !note) return viewAdminDay(day, {}, { error: 'Add a note saying why the coach is out of service' });
      const list = bookingsOn(tripsBetween(from, to));
      if (!list.length) return addBreak(from, to, reason, note);
      confirmBooked({ title: 'These dates have bookings', back, list, yesLabel: 'Take out of service anyway', yes: () => addBreak(from, to, reason, note),
        intro: `Taking the coach out of service from ${longDay(from)} to ${longDay(to)} cancels departures that customers have booked.` });
    });
  }

  function viewAdminSchedule(q) {
    if (window.CTDemoAdmin && window.CTDemoAdmin.seed) window.CTDemoAdmin.seed();
    const today = isoDay(new Date()), past = q && q.past === '1';
    const end = (t) => addDays(t.date, t.days[t.days.length - 1].day - 1);
    const list = TRIPS.slice().sort((a, b) => a.date.localeCompare(b.date)).filter((t) => (end(t) < today) === past);
    if (past) list.reverse();
    const table = (t) => {
      const rows = tripRows(t), groups = [];
      rows.forEach((r) => { const g = groups[groups.length - 1]; if (g && g.date === r.date) g.rows.push(r); else groups.push({ date: r.date, rows: [r] }); });
      return `<div class="tbl-wrap"><table class="tbl sched-table"><thead><tr><th>Time</th><th>Place</th><th>What happens</th></tr></thead>
        ${groups.map((g) => `<tbody><tr class="sched-day"><th colspan="3">${longDay(g.date)}</th></tr>${g.rows.map((r) => `<tr><td>${r.time}${r.until ? '–' + r.until : ''}</td><td>${esc(r.location)}</td><td>${esc(r.activity)}</td></tr>`).join('')}</tbody>`).join('')}</table></div>`;
    };
    const w = weeklySettings();
    let notice = q && q.added !== undefined ? `Weekly timetable saved. ${Number(q.added) ? `${q.added} new trip${q.added === '1' ? '' : 's'} added.` : 'No trips were missing.'}` : '';
    if (q && q.off !== undefined) notice = `Out of service saved. ${Number(q.off)} departure${q.off === '1' ? '' : 's'} cancelled.`;
    if (q && q.back !== undefined) notice = `Back in service. ${Number(q.back)} departure${q.back === '1' ? '' : 's'} open for booking again.`;
    const next = TRIPS.filter((t) => t.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
    const ym = q && /^\d{4}-\d{2}$/.test(q.month || '') ? q.month : (next ? next.date.slice(0, 7) : today.slice(0, 7));
    adminShell('Schedule', `<h1>Coach schedule</h1>
      <p class="lead">The days and times the coach calls at each place. Customers can only book the dates listed here: they choose a departure, then one of these dates, then a destination.</p>
      <div id="sched-err"></div>${notice ? `<div class="alert alert-ok">${notice}</div>` : ''}
      ${past ? '' : calendarHtml(ym) + breaksHtml()}
      <form class="card" id="weekly"><h2>Weekly timetable</h2>
        <p class="hint">Both directions every week: ${esc(w.firstOrigin)} to ${esc(otherEnd(w.firstOrigin))} leaves on the weekday of the first journey, then after a rest day the coach comes back. New trips copy the stops and times of the latest trip from the same place. You can still change or cancel any single trip below.</p>
        <div class="grid2"><label class="check"><input type="checkbox" name="enabled" value="1" ${w.enabled ? 'checked' : ''}> <span>Repeat every week</span></label><span></span>
          <label>First weekly journey<input type="date" name="first_date" value="${w.firstDate}" required></label>
          <label>It starts from<select name="first_origin">${['Malaga', 'Maidstone'].map((o) => `<option ${w.firstOrigin === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
          <label>The return leaves<select name="return_days">${[[4, '4 days later (one rest day, e.g. Saturday)'], [3, '3 days later (no rest day, e.g. Friday)']].map(([d, l]) => `<option value="${d}" ${w.returnDays === d ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label>Keep this many weeks bookable ahead<input type="number" name="weeks_ahead" min="1" max="104" value="${w.weeksAhead}"></label></div>
        <button class="btn" type="submit">Save and add missing weeks</button></form>
      <details class="card" id="add"><summary><strong>Add an extra trip</strong> <small>outside the weekly timetable</small></summary>
      <form id="add-trip">
        <p class="hint">Starts from the stops and times of the latest trip from the same place. You can change any stop, date or time on the next page.</p>
        <div class="grid3"><label>Route<select name="route"><option value="south">Malaga to Maidstone (3 days)</option><option value="north">Maidstone to Malaga (3 days)</option></select></label>
          <label>First day<input type="date" name="start" required min="${today}"></label>
          <label>Status<select name="status"><option value="open">Open for booking</option><option value="closed">Closed (not bookable yet)</option></select></label></div>
        <button class="btn" type="submit">Add trip</button></form></details>
      <h2>${past ? 'Past trips' : 'Upcoming trips'} <small>(${list.length})</small></h2>
      <p>${past ? '<a href="#/admin/schedule">← Upcoming trips</a>' : '<a href="#/admin/schedule?past=1">Past trips</a>'}</p>
      ${list.length ? '' : `<div class="card"><p>No ${past ? 'past' : 'upcoming'} trips.</p></div>`}
      <div class="sched-list">${list.map((t, n) => `<details class="card sched-trip" id="trip-${t.code}" ${n === 0 && !past ? 'open' : ''}>
        <summary><span class="sched-when">${fmtDate(t.date)}</span><span class="sched-route">${esc(t.origin)} → ${esc(t.destination)}</span> <span class="badge badge-${t.status || 'open'}">${t.status || 'open'}</span>
          <small>${takenFor(t.code).seats.size} of ${ALL_SEATS.length} seats sold</small></summary>
        <p>${longDay(t.date)} to ${longDay(end(t))} · <small>${t.code}</small></p>
        <p><a class="btn btn-small" href="#/admin/schedule/${t.code}">Edit dates and times</a></p>${table(t)}</details>`).join('')}</div>`);
    wireBreaks();
    document.getElementById('weekly').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target), cur = weeklySettings();
      if (!ISO.test(f.get('first_date') || '')) { document.getElementById('sched-err').innerHTML = '<div class="alert">Choose the date of the first weekly journey.</div>'; return; }
      saveWeekly(Object.assign(cur, { enabled: f.get('enabled') === '1', firstDate: f.get('first_date'), firstOrigin: f.get('first_origin') === 'Maidstone' ? 'Maidstone' : 'Malaga',
        weeksAhead: Math.max(1, Math.min(104, parseInt(f.get('weeks_ahead'), 10) || 52)), returnDays: f.get('return_days') === '3' ? 3 : 4 }));
      const added = weeklyTopUp(TRIPS);
      saveTrips();
      go(`/admin/schedule?added=${added.length}`);
    });
    document.getElementById('add-trip').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target), start = f.get('start'), south = f.get('route') === 'south';
      if (!ISO.test(start || '')) { document.getElementById('sched-err').innerHTML = '<div class="alert">Choose the first day.</div>'; return; }
      const off = breakOn(weeklySettings(), start, addDays(start, 2));
      if (off) { document.getElementById('sched-err').innerHTML = `<div class="alert">The coach is out of service then (${esc(breakLabel(off))}). Put it back in service first.</div>`; return; }
      const code = addWeekTrip(TRIPS, south ? 'Malaga' : 'Maidstone', start, f.get('status') === 'closed' ? 'closed' : 'open');
      saveTrips();
      go(`/admin/schedule/${code}?added=1`);
    });
  }

  function viewAdminTrip(code, q, state) {
    const t = tripBy(code);
    if (!t) return go('/admin/schedule');
    const st = state || {};
    const rows = st.rows || tripRows(t), blank = { date: '', time: '', until: '', location: '', activity: '' };
    const booked = liveBookings(code);
    const places = SOUTH_DAYS.reduce((a, d) => a.concat(d.stops.map((x) => x.location)), []).filter((x, i, a) => a.indexOf(x) === i);
    const rowHtml = (r) => `<tr><td class="c-date" data-label="Date"><input type="date" name="date" value="${esc(r.date)}" aria-label="Date"></td>
      <td class="c-time" data-label="Time"><input type="time" name="time" value="${esc(r.time)}" aria-label="Time"></td>
      <td class="c-time" data-label="Until"><input type="time" name="until" value="${esc(r.until || '')}" aria-label="Until"></td>
      <td class="c-place" data-label="Place"><input name="location" value="${esc(r.location)}" list="places" aria-label="Place"></td>
      <td class="c-act" data-label="What happens"><input name="activity" value="${esc(r.activity)}" list="activities" aria-label="What happens"></td>
      <td class="c-rm" data-label=""><button type="button" class="btn btn-light btn-small sched-rm">Remove</button></td></tr>`;
    const status = t.status || 'open';
    adminShell(`Schedule ${code}`, `<p><a href="#/admin/schedule/day/${t.date}">← ${longDay(t.date)}</a> · <a href="#/admin/schedule?month=${t.date.slice(0, 7)}">Calendar</a></p>
      <h1>${esc(t.origin)} → ${esc(t.destination)} <span class="badge badge-${status}">${status}</span></h1>
      <p class="hint">${code}${booked.length ? ` · ${booked.length} booking${booked.length === 1 ? '' : 's'} on this trip: if you change a time, let those customers know.` : ''}</p>
      ${st.notice || (q && q.added) ? `<div class="alert alert-ok">${st.notice || 'Trip added with the standard times. Check the dates and times, then save.'}</div>` : ''}
      ${st.error ? `<div class="alert" role="alert">${esc(st.error)}</div>` : ''}
      ${st.affected && st.affected.length ? `<h2>Customers affected (${st.affected.length})</h2>${affectedTable(st.affected)}
        <p class="hint">Nothing was saved. These customers join or leave at a stop you took out. Contact them and move or cancel their bookings first, or keep that stop on this departure. You can still remove it from later weeks with no bookings: edit one of those and tick the box at the bottom.</p>` : ''}
      ${st.skipped && st.skipped.length ? `<div class="alert">Not changed because they already have bookings: ${st.skipped.map((x) => `<a href="#/admin/schedule/${x.code}">${fmtDate(x.date)}</a>`).join(', ')}. Edit those one at a time if their customers aren't affected.</div>` : ''}
      <form class="card" id="sched-form">
        <p class="hint">One line per stop, in the order the coach calls. "Time" is when the coach arrives (or departs, for the first stop of a day); "Until" is when it leaves after a break. An overnight stay is two lines: arriving in the evening, then departing from the same place next morning. Customers can join and leave at any stop. Use "+ Add a stop" to add one and "Remove" to take one out.</p>
        <div class="tbl-wrap"><table class="tbl sched-edit"><thead><tr><th>Date</th><th>Time</th><th>Until</th><th>Place</th><th>What happens</th><th></th></tr></thead>
          <tbody id="sched-rows">${rows.concat([blank, blank, blank]).map(rowHtml).join('')}</tbody></table></div>
        <datalist id="places">${places.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        <datalist id="activities">${['Depart', 'Animal welfare stop', 'Lunch', 'Overnight stay, pet-friendly hotel', 'Arrive'].map((a) => `<option value="${a}">`).join('')}</datalist>
        <p><button type="button" class="btn btn-light btn-small" id="add-stop">+ Add a stop</button></p>
        <div class="grid2"><label>Move the whole trip so it starts on <small>optional: keeps every time and the gaps between days</small><input type="date" name="move_to"></label>
          <label>Status<select name="status">${[['open', 'Open for booking'], ['closed', 'Closed (not bookable)'], ['cancelled', 'Cancelled']].map(([v, l]) => `<option value="${v}" ${status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
        <label class="check"><input type="checkbox" name="apply_later" value="1"> <span>Also use these stops and times for every later week from ${esc(t.origin)}, and for new weeks the timetable adds (each keeps its own date). Weeks that already have bookings are not changed.</span></label>
        <button class="btn" type="submit">Save schedule</button></form>`);
    const body = document.getElementById('sched-rows'), form = document.getElementById('sched-form');
    document.getElementById('add-stop').addEventListener('click', () => {
      const all = body.querySelectorAll('tr'), row = all[all.length - 1].cloneNode(true);
      row.querySelectorAll('input').forEach((i) => { i.value = ''; });
      const filled = Array.from(all).filter((r) => r.querySelector('[name="date"]').value);
      if (filled.length) row.querySelector('[name="date"]').value = filled[filled.length - 1].querySelector('[name="date"]').value;
      body.appendChild(row); row.querySelector('[name="time"]').focus();
    });
    body.addEventListener('click', (e) => {
      const btn = e.target.closest('.sched-rm');
      if (!btn) return;
      const row = btn.closest('tr');
      if (body.querySelectorAll('tr').length > 1) row.remove(); else row.querySelectorAll('input').forEach((i) => { i.value = ''; });
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      let next = Array.from(body.querySelectorAll('tr')).map((tr) => Object.fromEntries(['date', 'time', 'until', 'location', 'activity'].map((k) => [k, tr.querySelector(`[name="${k}"]`).value])));
      const moveTo = form.move_to.value;
      if (ISO.test(moveTo)) {
        const first = next.find((r) => ISO.test(r.date));
        if (first) { const shift = daysBetween(first.date, moveTo); next = next.map((r) => (ISO.test(r.date) ? Object.assign({}, r, { date: addDays(r.date, shift) }) : r)); }
      }
      const kept = next.filter((r) => ['time', 'until', 'location'].some((k) => String(r[k]).trim()));
      try {
        const sch = rowsToTrip(next);
        // Every booked passenger's stops must still be on the trip, in the same order.
        const pts = points({ days: sch.days }).map((p) => p.location);
        const broken = liveBookings(code).filter((b) => { const i = pts.indexOf(b.from), j = pts.lastIndexOf(b.to); return i < 0 || j <= i; });
        if (broken.length) {
          viewAdminTrip(code, {}, { rows: kept, error: `This change takes out or reorders a stop that customers have booked: ${broken.map((b) => `${b.ref} (${b.from} to ${b.to})`).join(', ')}.`, affected: broken.map((b) => ({ b, t })) });
          return window.scrollTo(0, 0);
        }
        Object.assign(t, sch, { status: form.status.value });
        let later = '', skipped = [];
        if (form.apply_later.checked) {
          const rest = TRIPS.filter((x) => x !== t && x.origin === t.origin && x.date > t.date && x.status !== 'cancelled').sort((a, b) => a.date.localeCompare(b.date));
          const upd = rest.filter((x) => !liveBookings(x.code).length);
          skipped = rest.filter((x) => liveBookings(x.code).length);
          upd.forEach((x) => { x.days = JSON.parse(JSON.stringify(t.days)); x.destination = t.destination; });
          later = ` ${upd.length} later week${upd.length === 1 ? '' : 's'} updated to match.`;
        }
        saveTrips();
        viewAdminTrip(code, {}, { skipped, notice: `Schedule saved.${later} The booking calendar now uses these dates and times.` });
      } catch (err) {
        viewAdminTrip(code, {}, { rows: kept, error: err.message });
      }
      window.scrollTo(0, 0);
    });
  }

  // ---------- Router ----------
  function route() {
    db = load();
    TRIPS = loadTrips();
    const h = location.hash.replace(/^#/, '') || '/book';
    const [path, qs] = h.split('?');
    const q = Object.fromEntries(new URLSearchParams(qs || ''));
    const parts = path.split('/').filter(Boolean);
    document.getElementById('nav-toggle').checked = false;
    document.body.classList.toggle('adm-plain', parts[0] === 'admin'); // plain staff look (css/admin.css)
    switch (parts[0]) {
      case 'trip': return viewTrip(parts[1], q);
      case 'pay': return viewPay(parts[1]);
      case 'confirmed': return viewConfirmed(parts[1]);
      case 'account': return viewAccount();
      case 'signin': return viewSignin(q);
      case 'register': return viewRegister(q);
      case 'booking': return viewBooking(parts[1]);
      case 'pass': return viewPass(parts[1]);
      case 'admin': // Demo admin console (admin.js); its Schedule screen lives in this file.
        if (parts[1] === 'schedule') return parts[2] === 'day' ? viewAdminDay(parts[3], q) : parts[2] ? viewAdminTrip(parts[2], q) : viewAdminSchedule(q);
        if (window.CTDemoAdmin) return window.CTDemoAdmin(parts.slice(1), q);
        break;
      default: return viewBook(q);
    }
  }
  // For the demo admin console (admin.js): read and change the same browser-only data.
  window.CTDemo = {
    get db() { return db; }, save, go, page, esc, money, fmtDate, addDays, dayDate, trips: () => TRIPS, saveTrips, tripBy, points, allPets, takenFor,
    seats: ALL_SEATS, kennels: KENNELS, docStatus, amountDue, legStart, depositFor, faresFor, passengerFare, newRef, presold: PRESOLD,
    DEPOSIT_PERCENT, REFUND_DAYS, docLabel: STATUS_LABEL, checklist, issuePasses, sendReminder, remindersDue, activity, logEvent, docLogLabel,
    REMINDER_FROM_DAYS, REMINDER_LAST_WEEK_EVERY_DAYS,
  };
  window.addEventListener('hashchange', route);
  route();
})();
