'use strict';
// Page fragments shared by the booking pages and My account.

const B = require('../lib/booking');
const itin = require('../lib/itinerary');
const { html, raw, fmtDate, fmtTime, fmtDateTime } = require('../lib/html');

const money = B.formatMoney;

function statusBadge(b) {
  const label = { reserved: 'Reserved, awaiting payment', deposit_paid: 'Deposit paid, balance due', paid: 'Paid and confirmed', cancelled: 'Cancelled' }[b.status];
  return html`<span class="badge badge-${b.status}">${label}</span>`;
}

/** "3 days, overnight in Castellón de la Plana and Clermont-Ferrand" */
function tripSummary(t) {
  const days = itin.parse(t.itinerary);
  if (days.length < 2) return '';
  return `${days.length} days, overnight in ${itin.overnights(days).join(' and ')}`;
}

/** The booking's own stops with their times, e.g. Castellón de la Plana day 2 at 08:00. */
function legTimes(b) {
  const pts = B.boardingPoints(b.trip);
  const find = (name) => pts.find(p => p.location === name);
  return { from: find(b.from_stop || b.trip.origin), to: find(b.to_stop || b.trip.destination) };
}
function dayDate(t, n) {
  const d = new Date(t.depart_at);
  if (isNaN(d)) return '';
  d.setDate(d.getDate() + n - 1);
  return fmtDate(d.toISOString().slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Itemised fare lines ("1x person, 1-6 stops  €250") with the total underneath. */
function fareBreakdownHtml(b) {
  const lines = B.bookingFareLines(b);
  return html`<table class="fare-lines"><tbody>
    ${lines.map(l => html`<tr><td>${l.qty ? `${l.qty}x ` : ''}${l.label}${l.qty > 1 ? ` (${money(l.unit)} each)` : ''}</td><td class="num">${money(l.amount)}</td></tr>`)}
    </tbody><tfoot><tr><th scope="row">Total</th><td class="num"><strong>${money(b.total_cents)}</strong></td></tr>
    ${b.deposit_cents && b.status !== 'cancelled' ? html`
      <tr class="sub"><td>Deposit (${B.DEPOSIT_PERCENT}%)${b.deposit_paid_at || b.status === 'paid' ? ', paid' : ', due now'}</td><td class="num">${money(b.deposit_cents)}</td></tr>
      <tr class="sub"><td>Balance${b.status === 'paid' ? ', paid' : b.balance_due_at ? `, due by ${dueDate(b)}` : ''}</td><td class="num">${money(b.total_cents - b.deposit_cents)}</td></tr>` : ''}
    </tfoot></table>`;
}
/** "The deposit is refundable if you cancel by Wed 19 May." */
function refundNote(b) {
  const start = B.legDeparture(b.trip, b.from_stop);
  if (!start) return '';
  const by = new Date(start.getTime() - B.DEPOSIT_REFUND_DAYS * 86400e3);
  return by > new Date() ? `The deposit is refundable if you cancel by ${fmtDate(by.toISOString().slice(0, 10))} (${B.DEPOSIT_REFUND_DAYS} days before your journey).` : '';
}
/** "5pm UK local time on Thu, 27 May 2027" */
const dueText = (when) => `5pm UK local time on ${fmtDate(B.ukDate(when))}`;
const dueDate = (b) => dueText(b.balance_due_at);

/** "Pay €300 deposit now" / "Pay €1,200 balance now" / "Pay €1,500 now" for what's due next. */
function payLabel(b) {
  const due = B.amountDue(b);
  if (!due) return '';
  return `Pay ${money(due.cents)}${due.kind === 'deposit' ? ' deposit' : due.kind === 'balance' ? ' balance' : ''} now`;
}
/** One sentence on what to pay next and by when. */
function paymentDueHtml(b) {
  const due = B.amountDue(b);
  if (!due) return '';
  if (due.kind === 'deposit') return html`<strong>Pay the ${money(due.cents)} deposit by ${fmtDateTime(b.hold_expires_at)}</strong> to keep your seats. The balance of ${money(b.total_cents - b.deposit_cents)} is due by ${dueDate(b)}. ${refundNote(b)}`;
  if (due.kind === 'balance') return html`<strong>Pay the balance of ${money(due.cents)} by ${dueDate(b)}</strong>. Your deposit is paid and your seats are held. ${refundNote(b)}`;
  return html`<strong>Pay ${money(due.cents)} by ${fmtDateTime(b.hold_expires_at)}</strong> to keep your seats.`;
}

function bookingSummaryHtml(b) {
  const t = b.trip, leg = legTimes(b);
  return html`<div class="card">
    <h2>${b.from_stop || t.origin} → ${b.to_stop || t.destination}</h2>
    ${b.journey === 'half' ? html`<p><span class="badge">Part journey</span> on the ${t.origin} to ${t.destination} coach</p>` : ''}
    <p>${leg.from ? `Departs ${dayDate(t, leg.from.day)} at ${leg.from.time}` : `Departs ${fmtDate(t.depart_at)} at ${fmtTime(t.depart_at)}`}${b.from_stop === t.origin && t.pickup_point ? ` from ${t.pickup_point}` : ''}
      ${leg.to ? html`<br>Arrives ${dayDate(t, leg.to.arriveDay)} around ${leg.to.arriveTime}` : ''}
      ${tripSummary(t) && b.journey === 'full' ? html`<br>${tripSummary(t)}` : ''}</p>
    <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Passenger</th><th>Seat</th><th>Pets and bays</th></tr></thead><tbody>
      ${b.passengers.map(p => html`<tr><td>${p.name}</td><td>${p.seat_label}</td>
        <td>${p.dogs.length ? p.dogs.map(d => html`<div>${d.name}${d.breed ? ` (${d.breed})` : ''}: <strong>${d.kennel_label}</strong> (${d.kennel_size})</div>`) : '-'}</td></tr>`)}
    </tbody></table></div>
    ${fareBreakdownHtml(b)}
  </div>`;
}

const DOC_BADGE = { approved: 'Approved', pending: 'Being checked', rejected: 'Please re-upload', missing: 'Needed' };

function documentsCardHtml(docs, action = null) {
  if (!docs.enforced || !docs.pets.length) return '';
  return html`<div class="card">
    <h2>Pet documents</h2>
    <p>${docs.ok ? 'All documents are approved.' : 'We check every document before the journey. Your boarding passes are issued once everything below is approved.'}</p>
    ${docs.pets.map(({ pet, items }) => html`<h3>${pet.name}</h3><ul class="doc-list">
      ${items.map(i => html`<li><span>${i.label}</span> <span class="badge badge-${i.status === 'missing' ? 'pending' : i.status}">${DOC_BADGE[i.status]}</span></li>`)}
    </ul>`)}
    ${docs.ok ? '' : action || html`<a class="btn" href="/documents">Upload documents</a>`}
  </div>`;
}

/** Opens the documents upload page for this booking without retyping the reference. */
function uploadButtonHtml(b) {
  return html`<form method="post" action="/documents/lookup" class="inline">
    <input type="hidden" name="reference" value="${b.reference}"><input type="hidden" name="email" value="${b.customer_email}">
    <button class="btn" type="submit">Upload documents</button></form>`;
}

function docsShort(docs) {
  if (!docs.enforced || !docs.pets.length) return '';
  if (docs.ok) return 'Documents approved';
  const needed = docs.missing.filter(m => m.status === 'missing' || m.status === 'rejected').length;
  return needed ? `${needed} document${needed === 1 ? '' : 's'} needed` : 'Documents being checked';
}

// Requirements checklist (lib/requirements.js): everything a booking needs before its boarding passes are issued.
const CHECK_BADGE = { done: ['approved', 'Done'], needed: ['pending', 'Needed'], pending: ['pending', 'Being checked'], rejected: ['rejected', 'Please re-upload'] };
function checklistCardHtml(c, { action = null } = {}) {
  const left = c.outstanding.length;
  return html`<div class="card checklist-card">
    <h2>Your checklist</h2>
    <p>${c.ready ? 'Everything is done. Your boarding passes are ready.'
      : html`Your boarding passes are issued automatically once every item below is done. ${left} item${left === 1 ? '' : 's'} to go${c.customerTodo.length ? html`, <strong>${c.customerTodo.length} for you</strong>` : ', all with us'}.`}</p>
    ${c.groups.map(g => html`<h3>${g.title}</h3><ul class="doc-list">
      ${g.items.map(i => {
        const st = i.done ? 'done' : i.who === 'staff' && i.status === 'needed' ? 'pending' : i.status;
        const [cls, text] = CHECK_BADGE[st] || CHECK_BADGE.needed;
        return html`<li><span>${i.label}${!i.done && i.detail && i.who === 'customer' ? html`<br><small>${i.detail}</small>` : ''}</span> <span class="badge badge-${cls}">${i.who === 'staff' && !i.done ? 'With us' : text}</span></li>`;
      })}
    </ul>`)}
    ${c.customerTodo.length && action ? action : ''}
  </div>`;
}

function bookingCardHtml(b, docs, c = null) {
  const t = b.trip, d = docsShort(docs);
  return html`<a class="card trip-card booking-card" href="/account/bookings/${b.reference}">
    <div class="trip-route">${b.from_stop || t.origin} <span>→</span> ${b.to_stop || t.destination}</div>
    <div class="trip-meta">${fmtDate(t.depart_at)} · ${b.reference} · ${b.passengers.length} passenger${b.passengers.length === 1 ? '' : 's'}${b.dogs.length ? `, ${b.dogs.length} pet${b.dogs.length === 1 ? '' : 's'}` : ''}</div>
    <div class="booking-card-status">${statusBadge(b)}${d && !c && b.status !== 'cancelled' ? html` <span class="badge ${docs.ok ? 'badge-approved' : 'badge-pending'}">${d}</span>` : ''}
      ${c ? (b.status !== 'cancelled' ? (c.ready ? raw(' <span class="badge badge-paid">Boarding passes ready</span>')
        : html` <span class="badge badge-pending">${c.customerTodo.length ? `${c.customerTodo.length} to do` : 'Being checked'}</span>`) : '')
        : b.status === 'paid' && docs.ok ? raw(' <span class="badge badge-paid">Boarding passes ready</span>') : ''}</div>
  </a>`;
}

// Choose a coach (search and results), then the booking form, payment and confirmation (Andrew, 18 Dec 2026).
const STEPS = ['Choose your coach', 'Travellers, pets and hotel', 'Payment', 'Confirmation'];
/** Step indicator for the booking flow; `current` counts from 1. */
function stepsHtml(current) {
  return html`<ol class="progress-steps" aria-label="Booking steps">
    ${STEPS.map((s, i) => html`<li class="${i + 1 < current ? 'done' : i + 1 === current ? 'now' : ''}" ${i + 1 === current ? raw('aria-current="step"') : ''}><span>${i + 1}</span> ${s}</li>`)}
  </ol>`;
}

module.exports = { statusBadge, tripSummary, dayDate, legTimes, bookingSummaryHtml, fareBreakdownHtml, payLabel, paymentDueHtml, refundNote, dueText, documentsCardHtml, checklistCardHtml, uploadButtonHtml, docsShort, bookingCardHtml, stepsHtml, DOC_BADGE };
