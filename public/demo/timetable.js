// The coach timetable for the static site (GitHub Pages has no server): the booking demo and the
// home page search both read it. Same rules as the booking server (lib/itinerary.js, lib/weekly.js):
// both directions every week, out Tuesday to Thursday from Malaga, back Saturday to Monday.
// Kept in this browser's localStorage so the demo admin can change it.
(function () {
  'use strict';
  const key = (s) => String(s || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

  // ---------- The route (same as the server's seed trips) ----------
  const TIMES = ['08:00', '10:00', '12:30', '15:30', '18:00'];
  const ACTS = ['Depart', 'Animal welfare stop', 'Lunch', 'Animal welfare stop', 'Overnight stay, pet-friendly hotel'];
  const SOUTH = [
    ['Malaga', 'Almeria', 'Murcia', 'Valencia', 'Castellón de la Plana'],
    ['Castellón de la Plana', 'Barcelona', 'Perpignan', 'La Canourgue', 'Clermont-Ferrand'],
    ['Clermont-Ferrand', 'Bourges', 'Versailles', 'Calais', 'Maidstone'],
  ];
  const UNTIL = [null, '10:30', '13:30', '16:00', null]; // when the coach leaves again after a break
  const buildDays = (byDay) => byDay.map((places, i) => ({ day: i + 1, stops: places.map((location, j) => ({ time: TIMES[j], until: UNTIL[j], location, activity: j === places.length - 1 && i === byDay.length - 1 ? 'Arrive' : ACTS[j] })) }));
  const SOUTH_DAYS = buildDays(SOUTH), NORTH_DAYS = buildDays(SOUTH.slice().reverse().map((d) => d.slice().reverse()));
  const DEFAULT_TRIPS = () => [
    { code: 'MAL-MAI-2027-06-01', origin: 'Malaga', destination: 'Maidstone', date: '2027-06-01', status: 'open', days: buildDays(SOUTH) },
    { code: 'MAI-MAL-2027-06-05', origin: 'Maidstone', destination: 'Malaga', date: '2027-06-05', status: 'open', days: buildDays(SOUTH.slice().reverse().map((d) => d.slice().reverse())) },
  ];
  // The coach schedule: kept in this browser so the demo admin can add trips and change times.
  // v2 (9 Dec 2026): both directions every week, so earlier demo data starts afresh.
  const TRIP_STORE = 'ct_demo_trips_v4'; // v4: Castellón de la Plana replaces Peñíscola
  function loadTrips() {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(TRIP_STORE) || 'null'); } catch (e) { /* fall back */ }
    const fresh = !(Array.isArray(v) && v.length);
    const trips = fresh ? DEFAULT_TRIPS() : v;
    // Starting afresh (first visit, or the trip store key was bumped): forget which weeks were
    // already added, or the old list would stop every week after the first being added again.
    if (weeklyTopUp(trips, fresh).length || fresh) { try { localStorage.setItem(TRIP_STORE, JSON.stringify(trips)); } catch (e) { /* private mode */ } }
    return trips;
  }
  // ---------- Weekly timetable (Andrew, 8 and 9 Dec 2026; same rules as lib/weekly.js) ----------
  // Both directions every week: out on the first journey's weekday (Tuesday), back after a rest
  // day in the UK (Saturday).
  // Missing weeks are added up to `weeksAhead` weeks ahead; a week once added (then moved,
  // cancelled or removed) is never added again.
  const WEEKLY_STORE = 'ct_demo_weekly_v3';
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
  function weeklyTopUp(trips, fresh) {
    const w = weeklySettings();
    if (fresh) w.done = [];
    if (!w.enabled) return [];
    const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const end = addDays(today > w.firstDate ? today : w.firstDate, w.weeksAhead * 7), added = [];
    for (let k = 0; k < 520; k++) {
      const date = addDays(w.firstDate, k * 7);
      if (date > end) break;
      [[date, w.firstOrigin], [addDays(date, w.returnDays === 3 ? 3 : 4), otherEnd(w.firstOrigin)]].forEach(([d2, origin]) => {
        if (d2 > end || addDays(d2, 3) < today || w.done.includes(d2)) return;
        if (breakOn(w, d2, addDays(d2, 2))) return; // out of service: not marked done, so it comes back if the period is removed
        if (!trips.some((t) => t.date === d2)) added.push(addWeekTrip(trips, origin, d2));
        w.done.push(d2);
      });
    }
    saveWeekly(w);
    return added;
  }

  /** The out of service period (Andrew, 21 Dec 2026) covering any day from `from` to `to`, if any. */
  const breakOn = (w, from, to) => (w.breaks || []).find((b) => b.from <= (to || from) && b.to >= from) || null;
  const tripEnd = (t) => addDays(t.date, t.days[t.days.length - 1].day - 1);

  /** Every stop; an overnight town is one stop (arrive 18:00, board again 08:00). */
  function points(trip) {
    const pts = [];
    trip.days.forEach((d) => d.stops.forEach((s, i) => {
      const prev = pts[pts.length - 1];
      if (i === 0 && prev && prev.location === s.location) { prev.day = d.day; prev.time = s.time; return; }
      pts.push({ location: s.location, day: d.day, time: s.until || s.time, arriveDay: d.day, arriveTime: s.time });
    }));
    if (pts.length) { delete pts[0].arriveDay; delete pts[0].arriveTime; }
    return pts;
  }

  const openTrips = (trips) => trips.filter((t) => (t.status || 'open') === 'open').sort((a, b) => a.date.localeCompare(b.date));
  /** The journey picker's data: each coach's stops with the dates it calls there. */
  const journeyData = (trips) => trips.map((t) => ({ code: t.code, points: points(t).map((p) => ({ l: p.location, d: addDays(t.date, p.day - 1), t: p.time, ad: p.arriveDay ? addDays(t.date, p.arriveDay - 1) : null, at: p.arriveTime })) }));
  const save = (trips) => { try { localStorage.setItem(TRIP_STORE, JSON.stringify(trips)); } catch (e) { /* private mode */ } };

  window.CTTimetable = { TIMES, ACTS, SOUTH, buildDays, SOUTH_DAYS, NORTH_DAYS, TRIP_STORE, WEEKLY_STORE, load: loadTrips, save, weeklySettings, saveWeekly, weeklyTopUp, addWeekTrip, otherEnd, points, openTrips, journeyData, breakOn, tripEnd, addDays };
})();
