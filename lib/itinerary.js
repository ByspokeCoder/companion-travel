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

/** Overnight stops (the last stop of every day except the final one). */
function overnights(days) {
  return days.slice(0, -1).map(d => d.stops[d.stops.length - 1]?.location).filter(Boolean);
}

// ---------- The real route (from Andrew, 29 Nov 2026) ----------
const DAY_TIMES = [['08:00', null], ['10:00', '10:30'], ['12:30', '13:30'], ['15:30', '16:00'], ['18:00', null]];
const DAY_ACTIVITIES = ['Depart', 'Animal welfare stop', 'Lunch', 'Animal welfare stop', 'Overnight stay'];
const SOUTHBOUND_PLACES = [ // Malaga to Maidstone, as given
  ['Malaga', 'Almeria', 'Murcia', 'Valencia', 'Peniscola'],
  ['Peniscola', 'Barcelona', 'Perpignan', 'La Canourgue', 'Clermont-Ferrand'],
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

module.exports = { parse, toText, fromText, overnights, normTime, MALAGA_TO_MAIDSTONE, MAIDSTONE_TO_MALAGA };
