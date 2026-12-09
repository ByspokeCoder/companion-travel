// Companion Travel booking, simulated entirely in the browser for the static site
// (GitHub Pages has no server). Mirrors the real booking server's rules: route and
// stops, fares scaled by stops travelled, seats and kennels, pet document rules,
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

  // ---------- The route (same as the server's seed trips) ----------
  const TIMES = ['08:00', '10:00', '12:30', '15:30', '18:00'];
  const ACTS = ['Depart', 'Animal welfare stop', 'Lunch', 'Animal welfare stop', 'Overnight stay, pet-friendly hotel'];
  const SOUTH = [
    ['Malaga', 'Almeria', 'Murcia', 'Valencia', 'Peñíscola'],
    ['Peñíscola', 'Barcelona', 'Perpignan', 'La Canourgue', 'Clermont-Ferrand'],
    ['Clermont-Ferrand', 'Bourges', 'Versailles', 'Calais', 'Maidstone'],
  ];
  const buildDays = (byDay) => byDay.map((places, i) => ({ day: i + 1, stops: places.map((location, j) => ({ time: TIMES[j], location, activity: j === places.length - 1 && i === byDay.length - 1 ? 'Arrive' : ACTS[j] })) }));
  const SOUTH_DAYS = buildDays(SOUTH), NORTH_DAYS = buildDays(SOUTH.slice().reverse().map((d) => d.slice().reverse()));
  const DEFAULT_TRIPS = () => [
    { code: 'MAL-MAI-2027-06-01', origin: 'Malaga', destination: 'Maidstone', date: '2027-06-01', status: 'open', days: buildDays(SOUTH) },
    { code: 'MAI-MAL-2027-06-05', origin: 'Maidstone', destination: 'Malaga', date: '2027-06-05', status: 'open', days: buildDays(SOUTH.slice().reverse().map((d) => d.slice().reverse())) },
  ];
  // The coach schedule: kept in this browser so the demo admin can add trips and change times.
  // v2 (9 Dec 2026): both directions every week, so earlier demo data starts afresh.
  const TRIP_STORE = 'ct_demo_trips_v2';
  function loadTrips() {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(TRIP_STORE) || 'null'); } catch (e) { /* fall back */ }
    const trips = Array.isArray(v) && v.length ? v : DEFAULT_TRIPS();
    if (weeklyTopUp(trips).length) { try { localStorage.setItem(TRIP_STORE, JSON.stringify(trips)); } catch (e) { /* private mode */ } }
    return trips;
  }
  // ---------- Weekly timetable (Andrew, 8 and 9 Dec 2026; same rules as lib/weekly.js) ----------
  // Both directions every week: out on the first journey's weekday (Tuesday), back after a rest
  // day in the UK (Saturday).
  // Missing weeks are added up to `weeksAhead` weeks ahead; a week once added (then moved,
  // cancelled or removed) is never added again.
  const WEEKLY_STORE = 'ct_demo_weekly_v2';
  function weeklySettings() {
    let v = {};
    try { v = JSON.parse(localStorage.getItem(WEEKLY_STORE) || '{}') || {}; } catch (e) { /* defaults */ }
    return Object.assign({ enabled: true, firstDate: '2027-06-01', firstOrigin: 'Malaga', weeksAhead: 52, returnDays: 4, done: [] }, v);
  }
  const saveWeekly = (w) => { try { localStorage.setItem(WEEKLY_STORE, JSON.stringify(w)); } catch (e) { /* private mode */ } };
  const otherEnd = (o) => (key(o) === 'malaga' ? 'Maidstone' : 'Malaga');
  function addWeekTrip(trips, origin, date, status) {
    const like = trips.filter((t) => t.origin === origin && t.date < date && t.status !== 'cancelled').sort((a, b) => b.date.localeCompare(a.date))[0]
      || trips.filter((t) => t.origin === origin).sort((a, b) => b.date.localeCompare(a.date))[0];
    const days = JSON.parse(JSON.stringify(like ? like.days : (key(origin) === 'malaga' ? SOUTH_DAYS : NORTH_DAYS)));
    const first = days[0].stops[0].location, last = days[days.length - 1].stops.slice(-1)[0].location;
    const prefix = key(first) === 'malaga' ? 'MAL-MAI' : key(first) === 'maidstone' ? 'MAI-MAL' : first.slice(0, 3).toUpperCase() + '-' + last.slice(0, 3).toUpperCase();
    let code = `${prefix}-${date}`;
    for (let n = 2; trips.some((t) => t.code === code); n++) code = `${prefix}-${date}-${n}`;
    trips.push({ code, origin: first, destination: last, date, status: status || 'open', days });
    return code;
  }
  function weeklyTopUp(trips) {
    const w = weeklySettings();
    if (!w.enabled) return [];
    const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const end = addDays(today > w.firstDate ? today : w.firstDate, w.weeksAhead * 7), added = [];
    for (let k = 0; k < 520; k++) {
      const date = addDays(w.firstDate, k * 7);
      if (date > end) break;
      [[date, w.firstOrigin], [addDays(date, w.returnDays === 3 ? 3 : 4), otherEnd(w.firstOrigin)]].forEach(([d2, origin]) => {
        if (d2 > end || addDays(d2, 3) < today || w.done.includes(d2)) return;
        if (!trips.some((t) => t.date === d2)) added.push(addWeekTrip(trips, origin, d2));
        w.done.push(d2);
      });
    }
    saveWeekly(w);
    return added;
  }
  let TRIPS = loadTrips();
  const saveTrips = () => { try { localStorage.setItem(TRIP_STORE, JSON.stringify(TRIPS)); } catch (e) { /* private mode */ } };
  const tripBy = (code) => TRIPS.find((t) => t.code === code);
  const openTrips = () => TRIPS.filter((t) => (t.status || 'open') === 'open').sort((a, b) => a.date.localeCompare(b.date));
  const overnightsOf = (t) => t.days.slice(0, -1).map((d) => d.stops[d.stops.length - 1].location);
  const tripStart = (t) => t.days[0].stops[0].time;

  /** Every stop; an overnight town is one stop (arrive 18:00, board again 08:00). */
  function points(trip) {
    const pts = [];
    trip.days.forEach((d) => d.stops.forEach((s, i) => {
      const prev = pts[pts.length - 1];
      if (i === 0 && prev && prev.location === s.location) { prev.day = d.day; prev.time = s.time; return; }
      pts.push({ location: s.location, day: d.day, time: s.time, arriveDay: d.day, arriveTime: s.time });
    }));
    if (pts.length) { delete pts[0].arriveDay; delete pts[0].arriveTime; }
    return pts;
  }
  /** The journey picker's data: each open coach's stops with the dates it calls there. */
  const journeyData = () => openTrips().map((t) => ({ code: t.code, points: points(t).map((p) => ({ l: p.location, d: addDays(t.date, p.day - 1), t: p.time, ad: p.arriveDay ? addDays(t.date, p.arriveDay - 1) : null, at: p.arriveTime })) }));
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
  // 1 to 6 stops, 7 to 8 stops, 9 to 12 stops: 50%, 75% and 100% of the full fare (Andrew, 29 Nov 2026).
  const FULL = { single: 50000, petLarge: 150000, petSmall: 130000, extra: 60000 };
  const BANDS = [{ max: 6, ratio: 0.5 }, { max: 8, ratio: 0.75 }, { max: Infinity, ratio: 1 }];
  function faresFor(stops, total) {
    if (stops >= total) return FULL;
    const band = BANDS.find((b) => stops <= b.max), f = {};
    Object.keys(FULL).forEach((k) => { f[k] = Math.round(FULL[k] * band.ratio / 500) * 500; });
    return f;
  }
  const passengerFare = (f, pets) => {
    if (!pets.length) return f.single;
    // Weight categories: over 20 kg pays the large animal fare; 10 to 20 kg and under 10 kg the small one.
    return (pets.some((p) => p.size === 'large') ? f.petLarge : f.petSmall) + (pets.length - 1) * f.extra;
  };
  // Itemised price, one line per ticket as named on the Fares page (charges.html), e.g.
  // "1x Passenger with a large animal, Band 1 (1–6 stops)", "1x Extra animal, Band 1 (1–6 stops)".
  const bandLabel = (stops, total) => stops >= total || stops > 8 ? 'Band 3 (9–12 stops)' : stops > 6 ? 'Band 2 (7–8 stops)' : 'Band 1 (1–6 stops)';
  function fareLines(f, band, passengers) {
    const items = [['large', 'Passenger with a large animal', f.petLarge], ['small', 'Passenger with a small animal', f.petSmall],
      ['single', 'Passenger without an animal', f.single], ['extra', 'Extra animal', f.extra]];
    const n = { single: 0, large: 0, small: 0, extra: 0 };
    passengers.forEach((p) => {
      if (!p.pets.length) { n.single++; return; }
      n[p.pets.some((d) => d.size === 'large') ? 'large' : 'small']++; n.extra += p.pets.length - 1;
    });
    return items.filter(([k]) => n[k]).map(([k, label, unit]) => ({ qty: n[k], label: `${label}, ${band}`, unit, amount: n[k] * unit }));
  }
  const fareRows = (lines) => lines.map((l) => `<tr><td>${l.qty}x ${esc(l.label)}${l.qty > 1 ? ` (${money(l.unit)} each)` : ''}</td><td class="num">${money(l.amount)}</td></tr>`).join('');
  const fareTable = (lines, totalHtml) => `<table class="fare-lines"><tbody>${fareRows(lines)}</tbody><tfoot><tr><th scope="row">Total</th><td class="num"><strong>${totalHtml}</strong></td></tr></tfoot></table>`;
  function bookingBreakdown(b) {
    const last = points(tripBy(b.trip)).length - 1;
    const extra = b.deposit && b.status !== 'cancelled' ? `<tr class="sub"><td>Deposit (${DEPOSIT_PERCENT}%)${b.status === 'reserved' ? ', due now' : ', paid'}</td><td class="num">${money(b.deposit)}</td></tr>
      <tr class="sub"><td>Balance${b.status === 'paid' ? ', paid' : `, due by ${dueDay(b)}`}</td><td class="num">${money(b.total - b.deposit)}</td></tr>` : '';
    return fareTable(fareLines(faresFor(b.stops, last), bandLabel(b.stops, last), b.passengers), money(b.total)).replace('</tfoot>', extra + '</tfoot>');
  }

  // ---------- Coach: seats upstairs, kennels downstairs ----------
  // Upper deck 2+1 (A B | C), 8 rows. No seat at 6C (the stairs arrive there) or 6B (too tight beside them). 22 seats.
  const ROWS = 8, LETTERS = ['A', 'B', '-', 'C'], NO_SEAT = new Set(['6B', '6C']), STAIRS = '6C';
  const ALL_SEATS = []; for (let r = 1; r <= ROWS; r++) LETTERS.forEach((L) => { if (L !== '-' && !NO_SEAT.has(r + L)) ALL_SEATS.push(r + L); });
  // Lower deck pet bays, from the coach plan: 1-9 floor tier for pets over 20 kg, 10-15 the 50 cm
  // cat bays for pets under 10 kg, 16-24 upper tier for pets 10 to 20 kg.
  const bay = (from, to, size) => Array.from({ length: to - from + 1 }, (_, i) => ({ label: 'Bay ' + (from + i), size }));
  const KENNELS = [].concat(bay(1, 9, 'large'), bay(10, 15, 'small'), bay(16, 24, 'medium'));
  const SIZES = ['small', 'medium', 'large'];
  const SIZE_SHORT = { small: 'S', medium: 'M', large: 'L' };
  const SIZE_LABEL = { large: 'Large, over 20 kg', medium: 'Medium, 10 to 20 kg', small: 'Small, under 10 kg' };
  // Where each bay sits, from Sheet 2 (bay elevations) of the coach drawing: both sides seen from the
  // aisle, rear on the left, front on the right, widths in cm. Same as BAY_ELEVATION in lib/booking.js.
  const run = (from, to, w) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => ({ bay: from + (to > from ? i : -i), w }));
  const ELEVATION = [
    { side: 'Left side', rows: [{ tier: 'upper', cells: run(10, 15, 50).concat(run(16, 18, 100)) }, { tier: 'floor', cells: run(1, 4, 111).concat([{ bay: 5, w: 156 }]) }] },
    { side: 'Right side', rows: [{ tier: 'upper', cells: run(24, 19, 100) }, { tier: 'floor', cells: run(9, 6, 111).concat([{ fixed: 'Kit locker', w: 156 }]) }] },
  ];
  const WEIGHTS = [['large', 'Over 20 kg'], ['medium', '10 to 20 kg'], ['small', 'Under 10 kg']];
  // A few seats already sold, so the demo coach looks like a real one.
  const PRESOLD = { 'MAL-MAI-2027-06-01': { seats: ['1A', '1B', '2C', '5A', '7C'], kennels: ['Bay 1', 'Bay 10', 'Bay 16'] }, 'MAI-MAL-2027-06-05': { seats: ['3A', '3B', '8C'], kennels: ['Bay 2', 'Bay 17'] } };

  // ---------- Pet document rules (same as the documents module) ----------
  const COUNTRY = { malaga: 'ES', almeria: 'ES', murcia: 'ES', valencia: 'ES', peniscola: 'ES', barcelona: 'ES', perpignan: 'FR', 'la canourgue': 'FR', 'clermont-ferrand': 'FR', bourges: 'FR', versailles: 'FR', calais: 'FR', maidstone: 'GB' };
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
    { key: 'microchip', label: 'Microchip', proof: 'Upload a photo or scan of the microchip record, or the passport page that shows the microchip number.', hint: 'Implanted before the rabies vaccination. Your passport or AHC shows it.', dirs: BOTH.concat('eu_internal'), accepts: ['microchip_record', 'pet_passport', 'health_certificate'], type: 'microchip_record' },
    { key: 'rabies_eu', label: 'Rabies vaccination', proof: 'Upload a photo of the passport page with the rabies vaccination.', hint: 'Valid, and recorded in the EU pet passport.', dirs: ['eu_internal'], accepts: ['pet_passport'], type: 'pet_passport' },
    { key: 'rabies', label: 'Rabies vaccination', proof: 'Upload a photo or scan of the rabies vaccination record, or the passport page that shows it.', hint: 'Given at least 21 days before entry, and no more than 3 years ago.', dirs: BOTH, accepts: ['rabies_vaccination', 'pet_passport', 'health_certificate'], type: 'rabies_vaccination' },
    { key: 'passport_or_ahc', label: 'EU pet passport or Animal Health Certificate', proof: 'Upload a photo of the passport\'s details pages, or a scan of the Animal Health Certificate.', hint: 'Pets that live in Great Britain use an Animal Health Certificate instead.', dirs: ['to_gb'], accepts: ['pet_passport', 'health_certificate'], type: 'pet_passport' },
    { key: 'ahc', label: 'Animal Health Certificate (AHC)', proof: 'Upload a scan or photo of every page of the Animal Health Certificate.', hint: 'From an official UK vet, issued no more than 10 days before your pet enters the EU.', dirs: ['to_eu'], accepts: ['health_certificate'], type: 'health_certificate' },
    { key: 'tapeworm', label: 'Tapeworm treatment', proof: 'Upload a photo of the vet-signed tapeworm entry in the passport or certificate.', hint: 'Dogs only. A vet must give and record it 1 to 5 days before arrival in the UK.', dirs: ['to_gb'], species: ['dog'], accepts: ['tapeworm_treatment'], type: 'tapeworm_treatment' },
    { key: 'declaration', label: 'Signed declaration', proof: 'Upload a photo or scan of the signed declaration.', hint: 'Confirms your pet is not for sale and is fit to travel. Your host will give you the form.', dirs: ['to_gb'], accepts: ['declaration'], type: 'declaration' },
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
        const forPet = b.docs.filter((d) => d.pet == null || d.pet === pet.id);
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

  // ---------- Storage ----------
  const STORE = 'ct_demo_v2';
  function load() {
    try { return Object.assign({ bookings: [], accounts: [], session: null, guest: [] }, JSON.parse(localStorage.getItem(STORE) || '{}')); }
    catch (e) { return { bookings: [], accounts: [], session: null, guest: [] }; }
  }
  let db = load();
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(db)); } catch (e) { /* private mode: keeps working for this visit */ } };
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
  const STEPS = ['Your booking', 'Payment', 'Confirmation'];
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

  // ---------- Step 1: search ----------
  function viewBook(q) {
    const stops = allStops();
    const from = stops.find((s) => key(s) === key(q.from)) || '', to = stops.find((s) => key(s) === key(q.to)) || '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : '';
    const results = [];
    if (from && to) openTrips().forEach((t) => {
      const pts = points(t), i = pts.findIndex((p) => p.location === from), j = pts.findIndex((p) => p.location === to);
      if (i < 0 || j <= i) return;
      if (date && addDays(t.date, pts[i].day - 1) < date) return;
      results.push({ t, a: pts[i], b: pts[j], stops: j - i, f: faresFor(j - i, pts.length - 1), left: ALL_SEATS.length - takenFor(t.code).seats.size });
    });
    // One page: a matching search (or no search) opens the booking form straight away.
    // Nothing chosen yet: a blank journey picker (Andrew, 8 Dec 2026).
    if ((!from || !to) && !q.list) return viewStart();
    if (results.length) return viewTrip(results[0].t.code, { from, to });
    const opts = (sel) => stops.map((s) => `<option ${s === sel ? 'selected' : ''}>${esc(s)}</option>`).join('');
    page('Book a journey', `${steps(1)}
      <h1>Book a journey</h1>
      <p class="lead">Choose where you're joining and leaving the coach, and when you'd like to travel.</p>
      <form class="card search-form" id="search"><div class="grid3">
        <label>From<select name="from" required><option value="">Choose</option>${opts(from)}</select></label>
        <label>To<select name="to" required><option value="">Choose</option>${opts(to)}</select></label>
        <label>Travelling on or after<input type="date" name="date" value="${date}" min="2027-06-01"></label>
      </div><button class="btn" type="submit">Find journeys</button></form>
      ${from && to ? `<h2>${results.length ? `${results.length} journey${results.length === 1 ? '' : 's'} from ${esc(from)} to ${esc(to)}` : 'No journeys found'}</h2>
        ${results.length ? `<div class="trip-list">${results.map((r) => `<div class="card trip-card">
          <div class="trip-route">${esc(r.a.location)} <span>→</span> ${esc(r.b.location)}</div>
          <div class="trip-title">${r.stops === points(r.t).length - 1 ? 'Full journey' : `${r.stops} stop${r.stops === 1 ? '' : 's'}`} on the ${esc(r.t.origin)} to ${esc(r.t.destination)} coach</div>
          <div class="trip-meta">Departs ${dayDate(r.t, r.a.day)} at ${r.a.time} · arrives ${dayDate(r.t, r.b.arriveDay)} around ${r.b.arriveTime}</div>
          <div class="trip-meta">${money(r.f.single)} per passenger, ${money(r.f.petSmall)} with a small animal, ${money(r.f.petLarge)} with a large animal</div>
          <div class="trip-seats">${r.left} seats left</div>
          <a class="btn" href="#/trip/${r.t.code}?from=${encodeURIComponent(r.a.location)}&to=${encodeURIComponent(r.b.location)}">Select</a></div>`).join('')}</div>`
        : `<div class="card"><p>No coach runs from ${esc(from)} to ${esc(to)}${date ? ` on or after ${fmtDate(date)}` : ''}. The coach runs Malaga to Maidstone and back, so check the direction.</p></div>`}`
      : `<h2>Upcoming coaches</h2><div class="trip-list">${openTrips().map((t) => `<a class="card trip-card" href="#/book?from=${encodeURIComponent(t.origin)}&to=${encodeURIComponent(t.destination)}">
          <div class="trip-route">${esc(t.origin)} <span>→</span> ${esc(t.destination)}</div>
          <div class="trip-meta">${fmtDate(t.date)} · departs ${tripStart(t)} · ${t.days.length} days${overnightsOf(t).length ? `, overnight in ${overnightsOf(t).map(esc).join(' and ')}` : ''}</div></a>`).join('')}</div>`}`);
    document.getElementById('search').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      go(`/book?from=${encodeURIComponent(f.get('from'))}&to=${encodeURIComponent(f.get('to'))}&date=${f.get('date') || ''}`);
    });
  }

  function viewStart() {
    const data = journeyData();
    page('Book a journey', `${steps(1)}
      <h1>Book a journey</h1>
      <p class="lead">Choose where you join the coach, the day you travel, then where you get off.</p>
      ${data.length ? `<form class="card journey-pick jp-start" id="journey-start">${pickerFields({ from: 'from', fromId: 'from', date: 'date', to: 'to', toId: 'to' }, '', '')}</form>`
        : '<div class="card"><p>There are no coaches open for booking right now.</p></div>'}`);
    const f = document.getElementById('journey-start');
    if (f) window.CTJourney.mount(f, { trips: data, onChange: (st) => { if (st.complete) go(`/trip/${st.code}?from=${encodeURIComponent(st.from)}&to=${encodeURIComponent(st.to)}`); } });
  }

  // ---------- Step 2: tickets, seats, pets, details ----------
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
      const shown = i === 0 || v[`p${i}_name`] || v[`p${i}_seat`] || v[`p${i}_d0_name`];
      return `<fieldset class="card passenger${i === 0 ? ' active' : ''}" data-i="${i}" ${shown ? '' : 'hidden'}><legend>${i === 0 ? 'Passenger 1 (you)' : `Passenger ${i + 1}`}</legend>
        ${i > 0 ? '<button type="button" class="link remove-pax">Remove passenger</button>' : ''}
        <div class="grid2"><label>Full name<input name="p${i}_name" value="${g('name') || (i === 0 && user ? esc(user.name) : '')}" ${i === 0 ? 'required' : ''}></label>
        <label>Seat<select name="p${i}_seat" class="seat-select"><option value="">Choose a seat</option>${freeSeats.map((s) => `<option ${v[`p${i}_seat`] === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
        ${pet(0)}${pet(1)}<button type="button" class="btn btn-light btn-small add-pet">+ Add a pet</button></fieldset>`;
    };
    const mode = v.account_mode || 'guest';
    page(`${t.origin} to ${t.destination}`, `${steps(1)}
      <h1>${esc(t.origin)} → ${esc(t.destination)}</h1>
      <p class="lead">Departs ${fmtDate(t.date)} at ${tripStart(t)}. ${t.days.length} days through Spain and France${overnightsOf(t).length ? `, with overnight stays in pet-friendly hotels in ${overnightsOf(t).map(esc).join(' and ')}` : ''}.</p>
      ${(t.status || 'open') !== 'open' ? '<div class="card"><p>This coach is not open for booking. <a href="#/book">Choose another journey</a>.</p></div>' : ''}
      ${error ? `<div class="alert" role="alert">${esc(error)}</div>` : ''}
      <form id="book" novalidate>
        ${user ? `<div class="card account-top signed-in"><p>Booking as <strong>${esc(user.name)}</strong> (${esc(user.email)}). It will appear in <a href="#/account">My account</a>.</p>
            ${v.phone !== undefined ? CTPhone.fieldHtml({ name: 'phone', cc: v.phone_cc, number: v.phone }) : CTPhone.fieldHtml({ name: 'phone', stored: user.phone })}</div>`
          : `<fieldset class="card account-pick account-top"><legend>Register, sign in or continue as a guest</legend>
            <div class="account-choices">
              <label class="choice"><input type="radio" name="account_mode" value="create" ${mode === 'create' ? 'checked' : ''}> Register</label>
              <a class="choice" href="#/signin?next=${encodeURIComponent(location.hash.slice(1))}">Sign in</a>
              <label class="choice"><input type="radio" name="account_mode" value="guest" ${mode === 'guest' ? 'checked' : ''}> Continue as guest</label>
            </div>
            <div class="grid2"><label>Email<input type="email" name="email" value="${esc(v.email || '')}" required></label>
            ${CTPhone.fieldHtml({ name: 'phone', cc: v.phone_cc, number: v.phone })}</div>
            <label class="account-password">Choose a password <small>at least 8 characters</small><input type="password" name="password" minlength="8"></label>
            <p class="hint account-hint">Registering keeps your bookings, documents and boarding passes together in My account.</p></fieldset>`}
        <fieldset class="card journey-pick" id="journey"><legend>Your journey</legend>
          ${pickerFields({ from: 'from', fromId: 'from_stop', date: 'trip_date', to: 'to', toId: 'to_stop' },
            pts.slice(0, -1).map((p, k) => `<option value="${esc(p.location)}" data-i="${k}" ${p.location === fromSel ? 'selected' : ''}>${esc(p.location)}</option>`).join(''),
            pts.slice(1).map((p, k) => `<option value="${esc(p.location)}" data-i="${k + 1}" ${p.location === toSel ? 'selected' : ''}>${esc(p.location)}</option>`).join(''),
            addDays(t.date, ((pts.find((p) => p.location === fromSel) || pts[0]).day || 1) - 1))}
          <p class="hint" id="journey-kind"></p></fieldset>
        <div class="book-grid"><div class="book-form">
          <h2>Who's travelling</h2>${Array.from({ length: MAX_PAX }, (_, i) => pax(i)).join('')}
          <button type="button" class="btn btn-light add-pax" id="add-pax">+ Add another passenger</button>
          <p class="hint">Up to ${MAX_PAX} passengers, each with up to 2 pets.</p>
          <div class="card pet-docs" id="pet-docs" hidden><h2>Your pet's travel documents</h2><div id="pet-docs-list"></div>
            <label class="check docs-ack"><input type="checkbox" name="docs_ack" value="yes" id="docs_ack" ${v.docs_ack === 'yes' ? 'checked' : ''}>
              <span>I understand that each pet above must have these documents, that I upload them in My account after booking, and that boarding passes are only issued once every document is approved. A pet without the right documents cannot travel.</span></label></div>
          <h2 class="bay-head">Choose pet bays</h2>
          <p class="hint">Pets travel on the lower deck, each in its own bay sized by weight. Click a free bay to give it to the highlighted pet, or leave it on automatic and we'll pick the best free bay.</p>
          ${bayMap}
          <fieldset class="card"><legend>Payment</legend>
            <label class="radio"><input type="radio" name="mode" value="pay_now" ${v.mode !== 'deposit' ? 'checked' : ''}> Pay the full price now</label>
            <label class="radio" id="deposit-option"><input type="radio" name="mode" value="deposit" ${v.mode === 'deposit' ? 'checked' : ''}>
              <span>Pay a ${DEPOSIT_PERCENT}% reservation deposit now (full payment must be made latest ${BALANCE_DAYS} days before departure date) <small class="hint" id="deposit-note"></small></span></label>
            <h3 class="fare-head">Price summary</h3>
            <table class="fare-lines"><tbody id="fare-lines"><tr><td class="hint">Add a passenger to see the price.</td><td></td></tr></tbody>
              <tfoot><tr><th scope="row">Total</th><td class="num"><strong id="total">€0</strong></td></tr>
                <tr id="deposit-row" hidden><td>Deposit to pay now (${DEPOSIT_PERCENT}%)</td><td class="num" id="deposit-amount"></td></tr></tfoot></table>
            <button class="btn" type="submit">Continue to payment</button></fieldset>
        </div><div class="book-map">
          <h2>Choose seats</h2><p class="hint">Owners sit on the upper deck. Click a seat to give it to the highlighted passenger.</p>
          <div class="seatmap"><div class="seatmap-front">Upper deck · front of coach</div>
            ${Array.from({ length: ROWS }, (_, k) => `<div class="seat-row"><span class="row-no">${k + 1}</span>${seatBtns(k + 1)}</div>`).join('')}
            <div class="seat-legend"><span><i class="seat demo"></i> Available</span><span><i class="seat demo taken"></i> Taken</span><span><i class="seat demo mine"></i> Your choice</span></div></div>
        </div>
        </div>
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
      if (!sets[active].querySelector('input').value && active > 0) sets[active].querySelector('input').focus();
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
        const name = form[`p${i}_name`].value.trim(), seat = form[`p${i}_seat`].value;
        if (seat) mine.add(seat);
        if (!name && !seat) return;
        const pets = [0, 1].map((k) => ({ name: form[`p${i}_d${k}_name`].value.trim(), size: form[`p${i}_d${k}_size`].value })).filter((p) => p.name);
        total += passengerFare(f, pets);
        pax.push({ pets });
      });
      document.getElementById('fare-lines').innerHTML = pax.length ? fareRows(fareLines(f, bandLabel(Math.max(1, j.stops), last), pax))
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
      return SIZES.slice(SIZES.indexOf(size)).find((sz) => KENNELS.some((k) => k.size === sz && !taken.kennels.has(k.label) && !others[k.label])) || null;
    }
    function setActivePet(x) { activePet = x; form.querySelectorAll('.pet-slot').forEach((y) => y.classList.toggle('active-pet', y === x)); }
    function refreshBays() {
      if (activePet && !slots().includes(activePet)) setActivePet(slots()[0] || null);
      slots().forEach((x) => {
        const fits = fitsSize(x), others = chosenBays(x);
        if (bayOf(x) && (others[bayOf(x)] || sizeOfBay(bayOf(x)) !== fits)) setBay(x, '');
        Array.from(x.querySelector('.bay-select').options).forEach((o) => { if (o.value) o.disabled = !!others[o.value] || o.dataset.size !== fits; });
      });
      const mine = chosenBays(null), fits = activePet && fitsSize(activePet);
      bayBtns.forEach((b) => {
        const tk = b.classList.contains('taken');
        b.classList.toggle('mine', !!mine[b.dataset.bay]);
        b.classList.toggle('current', !!activePet && mine[b.dataset.bay] === activePet);
        b.classList.toggle('off', !tk && !mine[b.dataset.bay] && (!activePet || b.dataset.size !== fits));
      });
      const st = document.getElementById('bay-status');
      st.textContent = !activePet ? 'Add a pet to a passenger to choose its bay.'
        : !petSize(activePet) ? `Choose ${petName(activePet)}'s weight to see which bays suit it.`
        : !fits ? `Sorry, there are no bays left that suit ${petName(activePet)}.`
        : `Choosing for ${petName(activePet)}: ${bayOf(activePet) || `automatic, or click a ${fits} bay`}.`;
    }
    bayBtns.forEach((btn) => { if (!btn.disabled) btn.addEventListener('click', () => {
      const label = btn.dataset.bay, owner = chosenBays(null)[label];
      if (owner) { if (owner === activePet) setBay(owner, ''); else { setActivePet(owner); setActive(sets.indexOf(owner.closest('fieldset'))); } refresh(); return; }
      if (!activePet) return refresh();
      const fits = fitsSize(activePet);
      if (!petSize(activePet) || btn.dataset.size !== fits) {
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

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      const fail = (msg) => viewTrip(code, q, msg, data);
      const j = current();
      if (!j.ok) return fail('Please choose a leaving stop after your joining stop.');
      const passengers = [];
      for (let i = 0; i < MAX_PAX; i++) {
        const name = (data[`p${i}_name`] || '').trim(), seat = data[`p${i}_seat`] || '';
        const pets = [];
        for (let k = 0; k < 2; k++) {
          const pn = (data[`p${i}_d${k}_name`] || '').trim();
          if (!pn) continue;
          const size = data[`p${i}_d${k}_size`], species = data[`p${i}_d${k}_species`], breed = (data[`p${i}_d${k}_breed`] || '').trim();
          if (!SIZES.includes(size)) return fail(`Please choose ${pn}'s weight: over 20 kg, 10 to 20 kg or under 10 kg. It sets the price and the size of the bay.`);
          if (species === 'other' && !breed) return fail(`Please tell us what kind of animal ${pn} is.`);
          pets.push({ name: pn, species, breed, size, bay: data[`p${i}_d${k}_bay`] || '' });
        }
        if (!name && !seat && !pets.length) continue;
        if (!name) return fail(`Please enter a name for passenger ${i + 1}.`);
        if (!seat) return fail(`Please choose a seat for ${name}.`);
        passengers.push({ name, seat, pets });
      }
      if (!passengers.length) return fail('Please add at least one passenger.');
      const petDir = legDirection(fromEl.value, toEl.value);
      if (data.docs_ack !== 'yes' && passengers.some((p) => p.pets.some((d) => reqsFor(petDir, d.species).length))) {
        return fail('Please read your pet\'s travel document requirements and tick the box to confirm you understand them.');
      }
      const seats = passengers.map((p) => p.seat);
      if (new Set(seats).size !== seats.length) return fail('Each passenger needs their own seat.');
      const taken2 = takenFor(code);
      const clash = seats.filter((s) => taken2.seats.has(s));
      if (clash.length) return fail(`Sorry, seat ${clash.join(', ')} has just been taken. Please choose another.`);
      // Pet bays: a bay chosen on the map if it is still free and suits the pet (its own size, or a bigger
      // one only once every smaller size that fits is sold out); the rest get their own size, else the next up.
      const used = new Set(taken2.kennels);
      const petsNow = [].concat.apply([], passengers.map((p) => p.pets));
      const chosen = petsNow.filter((p) => p.bay);
      if (new Set(chosen.map((p) => p.bay)).size !== chosen.length) return fail('Each pet needs its own bay.');
      chosen.sort((a, b) => (sizeOfBay(a.bay) !== a.size) - (sizeOfBay(b.bay) !== b.size));
      for (const pet of chosen) {
        const k = KENNELS.find((x) => x.label === pet.bay);
        if (!k) return fail(`${pet.bay} does not exist on this coach.`);
        if (used.has(k.label)) return fail(`Sorry, ${k.label} has just been taken. Please choose another bay for ${pet.name}, or leave it on automatic.`);
        const fits = SIZES.slice(SIZES.indexOf(pet.size)).find((sz) => KENNELS.some((x) => x.size === sz && !used.has(x.label)));
        if (k.size !== fits) return fail(`${k.label} doesn't suit ${pet.name}. Please choose a ${fits} bay, or leave it on automatic.`);
        used.add(k.label); pet.kennel = k.label; pet.kennelSize = k.size;
      }
      const allPetsNow = petsNow.filter((p) => !p.bay).sort((a, b) => SIZES.indexOf(b.size) - SIZES.indexOf(a.size));
      for (const pet of allPetsNow) {
        const want = pet.size;
        const k = SIZES.slice(SIZES.indexOf(want)).map((sz) => KENNELS.find((x) => x.size === sz && !used.has(x.label))).find(Boolean);
        if (!k) return fail(`Sorry, there are no ${want} pet bays left for ${pet.name}.`);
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
        passengers, total: passengers.reduce((s, p) => s + passengerFare(f, p.pets), 0),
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
    page('Payment', `${steps(2)}<h1>Payment</h1><div class="pay-grid">
      <form class="card pay-card" id="pay" autocomplete="off">
        <div class="alert alert-info"><strong>Test payment.</strong> No money is taken. Use card number <strong>4242 4242 4242 4242</strong>, any future expiry date and any 3-digit security code. <span class="hint">4000 0000 0000 0002 shows a declined card.</span></div>
        ${error ? `<div class="alert" role="alert">${esc(error)}</div>` : ''}
        <label>Name on card<input name="name" value="${esc(b.name)}" required></label>
        <label>Card number<input name="number" inputmode="numeric" placeholder="4242 4242 4242 4242" maxlength="23" required></label>
        <div class="grid2"><label>Expiry (MM/YY)<input name="exp" placeholder="12/28" maxlength="5" required></label>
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
    page(`Booking ${b.ref}`, `${steps(3)}
      <div class="card confirm-hero"><h1>${{ paid: 'Booking confirmed', deposit_paid: 'Deposit paid, seats reserved' }[b.status] || 'Seats reserved'}</h1>
        <p class="lead">Your booking reference is <strong class="ref">${b.ref}</strong>. Keep it safe: you'll need it with ${esc(b.email)} to find your booking.</p><p>${badge(b)}</p></div>
      ${summary(b)}
      <div class="card"><h2>What happens next</h2><ol class="next-steps">
        ${amountDue(b) ? `<li>${dueText(b)} <a href="#/pay/${b.ref}">Pay now</a></li>` : ''}
        ${needsDocs ? `<li><strong>Upload your pet's documents.</strong> This is required before we can issue your boarding passes, and we check every document.</li>` : ''}
        <li><strong>Print your boarding passes</strong> from My account once ${b.status !== 'paid' ? 'you have paid and ' : ''}${needsDocs ? 'your documents are approved' : 'everything is confirmed'}.</li>
        <li><strong>Arrive 30 minutes before departure</strong> so we can check your pet in.</li></ol>
        <a class="btn" href="#/booking/${b.ref}">Go to My account</a></div>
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
        <div class="booking-card-status">${badge(b)}${d ? ` <span class="badge ${st.ok ? 'badge-approved' : 'badge-pending'}">${d}</span>` : ''}${b.status === 'paid' && st.ok ? ' <span class="badge badge-paid">Boarding passes ready</span>' : ''}</div></a>`;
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
    const st = docStatus(b), ready = b.status === 'paid' && st.ok, pets = allPets(b);
    page(`Booking ${b.ref}`, `<p><a href="#/account">← My account</a></p><h1>Booking ${b.ref}</h1><p>${badge(b)}</p>
      <ol class="progress-steps"><li class="${b.status === 'paid' ? 'done' : 'now'}"><span>1</span> Payment</li>
        <li class="${st.ok ? 'done' : 'now'}"><span>2</span> Documents approved</li><li class="${ready ? 'done' : ''}"><span>3</span> Print boarding passes</li></ol>
      ${notice ? `<div class="alert alert-ok" role="status">${esc(notice)}</div>` : ''}
      ${summary(b)}
      ${amountDue(b) ? `<div class="card"><h2>Payment</h2><p>${dueText(b)}</p><a class="btn" href="#/pay/${b.ref}">${payLabel(b)} now</a></div>` : ''}
      ${pets.length && st.lists[0] && st.lists[0].items.length ? `<div class="card"><h2>Pet documents</h2>
        <p>${st.ok ? 'All documents are approved.' : 'We check every document before the journey. Your boarding passes are issued once everything below is approved.'}</p>
        ${st.lists.map((l) => `<h3>${esc(l.pet.name)}</h3><ul class="doc-rows">${l.items.map((i) => `<li class="doc-row">
          <div class="doc-what"><strong>${esc(i.label)}</strong><span class="doc-proof">${esc(i.proof)}</span><span class="hint">${esc(i.hint)}</span></div>
          <div class="doc-file">${i.status === 'approved' && !i.file ? '' : `<label class="btn btn-small${i.file ? ' btn-light' : ''}">${i.file && i.file !== 'Covered by the EU pet passport' ? 'Replace' : 'Upload'}<input type="file" class="doc-input" accept="image/*,application/pdf" data-req="${i.key}" data-type="${i.type}" data-pet="${i.pet}" hidden></label>`}
            <span class="doc-name">${i.file ? esc(i.file) : 'No file yet'}</span></div>
          <div class="doc-state"><span class="badge badge-${i.status === 'missing' ? 'pending' : i.status}">${STATUS_LABEL[i.status]}</span>${i.note ? `<small class="doc-note">${esc(i.note)}</small>` : ''}</div>
        </li>`).join('')}</ul>`).join('')}
        <p class="hint">PDF or photo. On a phone you can take a picture or choose a file.</p>
      </div>
      ${b.docs.some((d) => d.status === 'pending') ? `<div class="card demo-admin"><h2>Demo only: our document check</h2>
        <p class="hint">In the real service, Companion Travel checks each document and approves it. Here you can play that part.</p>
        <button class="btn btn-light" id="approve">Approve the uploaded documents</button></div>` : ''}` : ''}
      <div class="card"><h2>Boarding passes</h2>
        ${ready ? `<p>One pass per passenger, showing your seat and pet bay numbers. Print them or save them as a PDF.</p><a class="btn" href="#/pass/${b.ref}">Show boarding passes</a>`
          : `<p>Your boarding passes appear here once ${b.status !== 'paid' ? 'your booking is paid and ' : ''}${pets.length && !st.ok ? 'all your pet documents are approved' : 'everything is confirmed'}.</p>`}</div>`);
    app.querySelectorAll('.doc-input').forEach((inp) => inp.addEventListener('change', () => {
      const file = inp.files && inp.files[0];
      if (!file) return;
      // Only the file's name is kept: the demo doesn't store your documents.
      b.docs.push({ id: Date.now(), req: inp.dataset.req, type: inp.dataset.type, pet: Number(inp.dataset.pet), file: file.name, status: 'pending' });
      save(); viewBooking(ref, 'Thanks, your document is uploaded and waiting for review.');
    }));
    const ap = document.getElementById('approve');
    if (ap) ap.addEventListener('click', () => { b.docs.forEach((d) => { if (d.status === 'pending') d.status = 'approved'; }); save(); viewBooking(ref, 'Documents approved.'); });
  }

  // ---------- Boarding passes ----------
  function viewPass(ref) {
    const b = bookingBy(ref);
    if (!b || !owns(b)) return go('/account');
    if (b.status !== 'paid' || !docStatus(b).ok) return go(`/booking/${b.ref}`);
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
    const w = weeklySettings(), notice = q && q.added !== undefined ? `Weekly timetable saved. ${Number(q.added) ? `${q.added} new trip${q.added === '1' ? '' : 's'} added.` : 'No trips were missing.'}` : '';
    adminShell('Schedule', `<h1>Coach schedule</h1>
      <p class="lead">The days and times the coach calls at each place. Customers can only book the dates listed here: they choose a departure, then one of these dates, then a destination.</p>
      <div id="sched-err"></div>${notice ? `<div class="alert alert-ok">${notice}</div>` : ''}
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
      <td class="c-act" data-label="What happens"><input name="activity" value="${esc(r.activity)}" list="activities" aria-label="What happens"></td></tr>`;
    const status = t.status || 'open';
    adminShell(`Schedule ${code}`, `<p><a href="#/admin/schedule">← Schedule</a></p>
      <h1>${esc(t.origin)} → ${esc(t.destination)} <span class="badge badge-${status}">${status}</span></h1>
      <p class="hint">${code}${booked.length ? ` · ${booked.length} booking${booked.length === 1 ? '' : 's'} on this trip: if you change a time, let those customers know.` : ''}</p>
      ${st.notice || (q && q.added) ? `<div class="alert alert-ok">${st.notice || 'Trip added with the standard times. Check the dates and times, then save.'}</div>` : ''}
      ${st.error ? `<div class="alert" role="alert">${esc(st.error)}</div>` : ''}
      <form class="card" id="sched-form">
        <p class="hint">One line per stop, in the order the coach calls. "Time" is when the coach arrives (or departs, for the first stop of a day); "Until" is when it leaves after a break. An overnight stay is two lines: arriving in the evening, then departing from the same place next morning. Customers can join and leave at any stop. Clear a line to remove it.</p>
        <div class="tbl-wrap"><table class="tbl sched-edit"><thead><tr><th>Date</th><th>Time</th><th>Until</th><th>Place</th><th>What happens</th></tr></thead>
          <tbody id="sched-rows">${rows.concat([blank, blank, blank]).map(rowHtml).join('')}</tbody></table></div>
        <datalist id="places">${places.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        <datalist id="activities">${['Depart', 'Animal welfare stop', 'Lunch', 'Overnight stay, pet-friendly hotel', 'Arrive'].map((a) => `<option value="${a}">`).join('')}</datalist>
        <p><button type="button" class="btn btn-light btn-small" id="add-stop">+ Add a stop</button></p>
        <div class="grid2"><label>Move the whole trip so it starts on <small>optional: keeps every time and the gaps between days</small><input type="date" name="move_to"></label>
          <label>Status<select name="status">${[['open', 'Open for booking'], ['closed', 'Closed (not bookable)'], ['cancelled', 'Cancelled']].map(([v, l]) => `<option value="${v}" ${status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
        <label class="check"><input type="checkbox" name="apply_later" value="1"> <span>Also use these stops and times for every later week from ${esc(t.origin)} that has no bookings yet (each keeps its own date)</span></label>
        <button class="btn" type="submit">Save schedule</button></form>`);
    const body = document.getElementById('sched-rows'), form = document.getElementById('sched-form');
    document.getElementById('add-stop').addEventListener('click', () => {
      const all = body.querySelectorAll('tr'), row = all[all.length - 1].cloneNode(true);
      row.querySelectorAll('input').forEach((i) => { i.value = ''; });
      const filled = Array.from(all).filter((r) => r.querySelector('[name="date"]').value);
      if (filled.length) row.querySelector('[name="date"]').value = filled[filled.length - 1].querySelector('[name="date"]').value;
      body.appendChild(row); row.querySelector('[name="time"]').focus();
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
        if (broken.length) throw new Error(`These bookings join or leave at a stop this change removes or reorders: ${broken.map((b) => `${b.ref} (${b.from} to ${b.to})`).join(', ')}. Cancel them first.`);
        Object.assign(t, sch, { status: form.status.value });
        let later = '';
        if (form.apply_later.checked) {
          const upd = TRIPS.filter((x) => x !== t && x.origin === t.origin && x.date > t.date && x.status !== 'cancelled' && !liveBookings(x.code).length);
          upd.forEach((x) => { x.days = JSON.parse(JSON.stringify(t.days)); x.destination = t.destination; });
          later = ` ${upd.length} later week${upd.length === 1 ? '' : 's'} updated to match.`;
        }
        saveTrips();
        viewAdminTrip(code, {}, { notice: `Schedule saved.${later} The booking calendar now uses these dates and times.` });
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
        if (parts[1] === 'schedule') return parts[2] ? viewAdminTrip(parts[2], q) : viewAdminSchedule(q);
        if (window.CTDemoAdmin) return window.CTDemoAdmin(parts.slice(1), q);
        break;
      default: return viewBook(q);
    }
  }
  // For the demo admin console (admin.js): read and change the same browser-only data.
  window.CTDemo = {
    get db() { return db; }, save, go, page, esc, money, fmtDate, addDays, dayDate, trips: () => TRIPS, saveTrips, tripBy, points, allPets, takenFor,
    seats: ALL_SEATS, kennels: KENNELS, docStatus, amountDue, legStart, depositFor, faresFor, passengerFare, newRef, presold: PRESOLD,
    DEPOSIT_PERCENT, REFUND_DAYS, docLabel: STATUS_LABEL,
  };
  window.addEventListener('hashchange', route);
  route();
})();
