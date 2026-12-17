'use strict';
// Day-by-day itinerary for a trip, stored as JSON in trips.itinerary:
//   [{ day: 1, stops: [{ time: '08:00', until: null, activity: 'Depart', location: 'Malaga' }, ...] }, ...]
// Times are local to each stop (Spain and France on CET, the UK on GMT).
//
// Admins edit it as plain text, one stop per line, with "Day N" headings:
//   Day 1
//   08:00 | Depart | Malaga
//   10:00-10:30 | Animal welfare stop | Almeria

const TIME = /^(\d{1,2}):?(\d{2})$/;

function normTime(t) {
  const m = TIME.exec(String(t || '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function parse(json) {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function toText(days) {
  return days.map(d => [`Day ${d.day}`, ...d.stops.map(s => `${s.time}${s.until ? `-${s.until}` : ''} | ${s.activity} | ${s.location}`)].join('\n')).join('\n\n');
}

/** Parses the admin text format. Throws Error with a readable message on a bad line. */
function fromText(text) {
  const days = [];
  let current = null;
  for (const [i, rawLine] of String(text || '').split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const dm = /^day\s*(\d+)$/i.exec(line);
    if (dm) { current = { day: Number(dm[1]), stops: [] }; days.push(current); continue; }
    const parts = line.split('|').map(s => s.trim());
    if (parts.length !== 3) throw new Error(`Itinerary line ${i + 1}: use "time | activity | place"`);
    const [timeRange, activity, location] = parts;
    const [from, to] = timeRange.split('-');
    const time = normTime(from), until = to ? normTime(to) : null;
    if (!time || (to && !until)) throw new Error(`Itinerary line ${i + 1}: time should look like 08:00 or 10:00-10:30`);
    if (!activity || !location) throw new Error(`Itinerary line ${i + 1}: add both an activity and a place`);
    if (!current) { current = { day: 1, stops: [] }; days.push(current); }
    current.stops.push({ time, until, activity: activity.slice(0, 60), location: location.slice(0, 80) });
  }
  return days;
}

/**
 * Places a passenger can join or leave: every stop on the itinerary, in order
 * (Andrew, 29 Nov 2026: "any listed on the 3 day journey planner").
 * Each point has the day and time you'd board there (day, time) and the day and
 * time you'd get off there (arriveDay, arriveTime). They differ only at an
 * overnight stop, which is one point: arrive in the evening, depart next morning.
 * The first point has no arrival and the last (arrival: true) no departure.
 * Without an itinerary, just the trip's origin and destination.
 */
function boardingPoints(trip) {
  const days = parse(trip.itinerary).filter(d => d.stops.length);
  if (!days.length) return [{ location: trip.origin, day: 1, time: null }, { location: trip.destination, day: null, time: null, arriveDay: null, arriveTime: null, arrival: true }];
  const pts = [];
  for (const d of days) {
    d.stops.forEach((s, i) => {
      const prev = pts[pts.length - 1];
      // The overnight stop (last of the previous day) is the same place as this day's departure.
      if (i === 0 && prev && prev.location === s.location) { prev.day = d.day; prev.time = s.time; return; }
      // Boarding is when the coach leaves (after a break, its "until" time); getting off is when it arrives.
      pts.push({ location: s.location, day: d.day, time: s.until || s.time, arriveDay: d.day, arriveTime: s.time });
    });
  }
  delete pts[0].arriveDay; delete pts[0].arriveTime;
  pts[pts.length - 1].arrival = true;
  return pts;
}

/** Overnight stops (the last stop of every day except the final one). */
function overnights(days) {
  return days.slice(0, -1).map(d => d.stops[d.stops.length - 1]?.location).filter(Boolean);
}

// ---------- The real route (from Andrew, 29 Nov 2026) ----------
const DAY_TIMES = [['08:00', null], ['10:00', '10:30'], ['12:30', '13:30'], ['15:30', '16:00'], ['18:00', null]];
const DAY_ACTIVITIES = ['Depart', 'Animal welfare stop', 'Lunch', 'Animal welfare stop', 'Overnight stay, pet-friendly hotel'];
const SOUTHBOUND_PLACES = [ // Malaga to Maidstone, as given
  ['Malaga', 'Almeria', 'Murcia', 'Valencia', 'Castellón de la Plana'],
  ['Castellón de la Plana', 'Barcelona', 'Perpignan', 'La Canourgue', 'Clermont-Ferrand'],
  ['Clermont-Ferrand', 'Bourges', 'Versailles', 'Calais', 'Maidstone'],
];

function buildDays(placesByDay) {
  return placesByDay.map((places, i) => ({
    day: i + 1,
    stops: places.map((location, j) => ({
      time: DAY_TIMES[j][0], until: DAY_TIMES[j][1],
      activity: j === places.length - 1 && i === placesByDay.length - 1 ? 'Arrive' : DAY_ACTIVITIES[j],
      location,
    })),
  }));
}

const MALAGA_TO_MAIDSTONE = buildDays(SOUTHBOUND_PLACES);
// "The return is the same route starting 0800": same stops in reverse, same daily times.
const MAIDSTONE_TO_MALAGA = buildDays(SOUTHBOUND_PLACES.slice().reverse().map(day => day.slice().reverse()));

// ---------- Calendar dates (the admin schedule) ----------
// A trip's itinerary counts days from its departure date (trips.depart_at), so day 1 is
// the departure date and day N is N - 1 days later. Date sums are done in UTC on plain
// YYYY-MM-DD strings so the server's time zone never shifts a date.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
function addDays(iso, n) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  const t = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
}
const startDate = (trip) => String(trip.depart_at || '').slice(0, 10);

/** boardingPoints with calendar dates: date (boarding there) and arriveDate (getting off there). */
function datedPoints(trip) {
  const start = startDate(trip);
  return boardingPoints(trip).map((p, i) => ({
    ...p, i,
    date: p.day ? addDays(start, p.day - 1) : null,
    arriveDate: p.arriveDay ? addDays(start, p.arriveDay - 1) : null,
  }));
}

/** The itinerary as dated rows for the admin schedule editor. */
function toRows(trip) {
  const start = startDate(trip);
  const out = [];
  for (const d of parse(trip.itinerary)) for (const s of d.stops) out.push({ date: addDays(start, d.day - 1), ...s });
  return out;
}

/**
 * Reads the admin schedule editor's rows ({ date, time, until, location, activity }),
 * skipping blank rows. Returns { days, departAt, arriveAt, origin, destination }.
 * Throws Error with a readable message on a bad row.
 */
function fromRows(rows) {
  const stops = [];
  rows.forEach((r, n) => {
    // A line with no time and no place is empty (it may still carry a date or activity from "Add a stop").
    const blank = !['time', 'until', 'location'].some(k => String(r[k] || '').trim());
    if (blank) return;
    const row = `Row ${n + 1}`;
    const date = String(r.date || '').trim(), location = String(r.location || '').trim().slice(0, 80);
    const time = normTime(r.time), until = String(r.until || '').trim() ? normTime(r.until) : null;
    if (!ISO_DAY.test(date)) throw new Error(`${row}: choose a date`);
    if (!time) throw new Error(`${row}: the time should look like 08:00`);
    if (String(r.until || '').trim() && (!until || until <= time)) throw new Error(`${row}: "until" should be a time after ${time}, or left empty`);
    if (!location) throw new Error(`${row}: add the place`);
    stops.push({ date, time, until, location, activity: String(r.activity || '').trim().slice(0, 60) || 'Stop' });
  });
  if (stops.length < 2) throw new Error('A trip needs at least two stops');
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1], b = stops[i];
    if (`${b.date}T${b.time}` <= `${a.date}T${a.until || a.time}`) {
      throw new Error(`Row ${i + 1} (${b.location}) is not after row ${i} (${a.location}). List the stops in the order the coach calls there.`);
    }
  }
  const start = stops[0].date, days = [];
  for (const s of stops) {
    const day = daysBetween(start, s.date) + 1;
    let d = days[days.length - 1];
    if (!d || d.day !== day) { d = { day, stops: [] }; days.push(d); }
    d.stops.push({ time: s.time, until: s.until, activity: s.activity, location: s.location });
  }
  const first = stops[0], last = stops[stops.length - 1];
  return { days, departAt: `${first.date}T${first.time}`, arriveAt: `${last.date}T${last.time}`, origin: first.location, destination: last.location };
}

// ---------- Which border rules apply to a leg ----------
// Country of each stop on the route (ES Spain, FR France, GB Great Britain).
const COUNTRY = {
  malaga: 'ES', almeria: 'ES', murcia: 'ES', valencia: 'ES', 'castellon de la plana': 'ES', barcelona: 'ES',
  perpignan: 'FR', 'la canourgue': 'FR', 'clermont-ferrand': 'FR', bourges: 'FR', versailles: 'FR', calais: 'FR',
  maidstone: 'GB',
};
const placeKey = (s) => String(s || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const countryOf = (place) => COUNTRY[placeKey(place)] || null;

/**
 * Document rules for travelling from one stop to another:
 * 'to_gb' (ends in Great Britain), 'to_eu' (starts in Great Britain),
 * 'eu_internal' (Spain <-> France) or 'domestic' (same country).
 * Falls back to the trip's own setting when a stop isn't on the known route.
 */
function legDirection(trip, fromStop, toStop) {
  const a = countryOf(fromStop || trip.origin), b = countryOf(toStop || trip.destination);
  if (!a || !b) return trip.travel_direction || 'domestic';
  if (a === b) return 'domestic';
  if (b === 'GB') return 'to_gb';
  if (a === 'GB') return 'to_eu';
  return 'eu_internal';
}

module.exports = { addDays, daysBetween, datedPoints, toRows, fromRows, placeKey, parse, toText, fromText, overnights, boardingPoints, normTime, countryOf, legDirection, MALAGA_TO_MAIDSTONE, MAIDSTONE_TO_MALAGA };
