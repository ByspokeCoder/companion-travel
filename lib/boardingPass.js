'use strict';
// Printable boarding passes: one A4 page per passenger, with a signed QR code that
// staff scan at boarding (it opens the admin check-in page for that passenger).

const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { passengerToken } = require('./security');
const { fmtDate, fmtTime } = require('./html');
const itin = require('./itinerary');

const INK = '#2C3A1C';
const ACCENT = '#8FA35A';
const MUTED = '#666B61';
const LINE = '#E5E7DF';
// The logo font (Playfair Display, SIL Open Font License, lib/fonts/OFL-PlayfairDisplay.txt).
const LOGO_FONT = require('path').join(__dirname, 'fonts', 'PlayfairDisplay-Bold.woff');

function checkinUrl(baseUrl, passenger, booking) {
  return `${baseUrl.replace(/\/$/, '')}/admin/checkin/${passengerToken(passenger.id, booking.reference)}`;
}

function field(doc, label, value, x, y, w, size = 15) {
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(label.toUpperCase(), x, y, { width: w, characterSpacing: 0.8 });
  doc.font('Helvetica-Bold').fontSize(size).fillColor('#1E2318').text(value || '-', x, y + 12, { width: w });
}

/** Dates and times a passenger joins and leaves, from the trip's boarding points. */
function journeyTimes(t, fromStop, toStop) {
  const pts = itin.boardingPoints(t);
  const at = (p) => {
    const d = new Date(t.depart_at);
    if (!p || isNaN(d) || !p.day) return null;
    d.setDate(d.getDate() + p.day - 1);
    return `${fmtDate(d.toISOString().slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short' })}${p.time ? `, ${p.time}` : ''}`;
  };
  const from = pts.find(p => p.location === fromStop && !p.arrival) || pts[0];
  const to = pts.find(p => p.location === toStop && p !== pts[0]);
  const leave = to ? at({ day: to.arriveDay, time: to.arriveTime }) : null;
  return {
    join: at(from) || `${fmtDate(t.depart_at)}, ${fmtTime(t.depart_at)}`,
    leave: leave || (t.arrive_at ? fmtDate(t.arrive_at, { weekday: 'short', day: 'numeric', month: 'short' }) : '-'),
  };
}

/** Renders the PDF and resolves with a Buffer. */
async function renderBoardingPasses(booking, { baseUrl }) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Boarding pass ${booking.reference}`, Author: 'Companion Travel' } });
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  const t = booking.trip;
  const passengers = booking.passengers.filter(p => p.active);
  for (const [i, p] of passengers.entries()) {
    if (i > 0) doc.addPage();
    const W = doc.page.width - 80; // content width
    const X = 40, Y = 40;

    // Ticket card
    doc.roundedRect(X, Y, W, 360, 14).lineWidth(1).strokeColor(LINE).stroke();
    doc.save().roundedRect(X, Y, W, 70, 14).clip().rect(X, Y, W, 70).fill(INK).restore();
    doc.font(LOGO_FONT).fontSize(20).fillColor('#FFFFFF').text('Companion Travel', X + 24, Y + 16);
    doc.font('Helvetica').fontSize(10).fillColor('#FFFFFF').text('BOARDING PASS', X + 24, Y + 44, { characterSpacing: 2 });
    doc.font('Helvetica-Bold').fontSize(12).fillColor(ACCENT).text(booking.reference, X + W - 184, Y + 28, { width: 160, align: 'right' });

    // Route
    const ry = Y + 92;
    const fromStop = booking.from_stop || t.origin, toStop = booking.to_stop || t.destination;
    const rs = Math.max(fromStop.length, toStop.length) > 12 ? 20 : 26;
    doc.font('Helvetica-Bold').fontSize(rs).fillColor(INK).text(fromStop, X + 24, ry, { width: 172, lineBreak: false, ellipsis: true });
    // Arrow drawn as vector (the built-in PDF fonts have no arrow glyph)
    doc.save().lineWidth(2).strokeColor(ACCENT).moveTo(X + 200, ry + 14).lineTo(X + 224, ry + 14).stroke()
      .moveTo(X + 217, ry + 7).lineTo(X + 225, ry + 14).lineTo(X + 217, ry + 21).stroke().restore();
    doc.font('Helvetica-Bold').fontSize(rs).fillColor(INK).text(toStop, X + 236, ry, { width: 270, lineBreak: false, ellipsis: true });

    // Fields
    const colW = 160, RX = X + 236, fy = ry + 56;
    field(doc, 'Passenger', p.name, X + 24, fy, 200);
    field(doc, 'Seat (upper deck)', p.seat_label, RX, fy, colW);
    const { join, leave } = journeyTimes(t, fromStop, toStop);
    field(doc, 'Departs', join, X + 24, fy + 52, 200);
    field(doc, 'Arrives', leave, RX, fy + 52, colW);
    field(doc, 'Pick-up point', fromStop === t.origin ? (t.pickup_point || fromStop) : fromStop, X + 24, fy + 104, 200);
    const dogs = (p.dogs || []).filter(d => d.active);
    field(doc, dogs.length > 1 ? 'Pets and bays' : 'Pet and bay',
      dogs.length ? dogs.map(d => `${d.name}: ${d.kennel_label}`).join('\n') : 'No pet', RX, fy + 104, colW, dogs.length > 1 ? 12 : 15);

    // QR code
    const qr = await QRCode.toBuffer(checkinUrl(baseUrl, p, booking), { margin: 1, width: 300, errorCorrectionLevel: 'M', color: { dark: INK, light: '#FFFFFF' } });
    doc.image(qr, X + W - 150, ry + 46, { width: 126 });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text('Show this code at boarding', X + W - 160, ry + 176, { width: 146, align: 'center' });

    // Stub line
    const sy = Y + 300;
    doc.moveTo(X + 16, sy).lineTo(X + W - 16, sy).dash(4, { space: 4 }).strokeColor(LINE).stroke().undash();
    doc.font('Helvetica').fontSize(9).fillColor(MUTED)
      .text(`${t.title}${booking.journey === 'half' ? ' (part journey)' : ''}  ·  Booking ${booking.reference}  ·  Passenger ${i + 1} of ${passengers.length}`, X + 24, sy + 18, { width: W - 48 });

    // Itinerary, one column per day
    let ny = Y + 384;
    const days = itin.parse(t.itinerary);
    if (days.length) {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text('Your journey', X, ny);
      const cols = Math.min(days.length, 3), gap = 14, cw = (W - gap * (cols - 1)) / cols;
      let maxY = ny;
      days.slice(0, 3).forEach((d, k) => {
        const cx = X + k * (cw + gap);
        const start = new Date(t.depart_at);
        if (!isNaN(start)) start.setDate(start.getDate() + d.day - 1);
        let cy = ny + 20;
        doc.font('Helvetica-Bold').fontSize(9).fillColor(ACCENT)
          .text(`DAY ${d.day}${isNaN(start) ? '' : `  ·  ${fmtDate(start.toISOString().slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short' }).toUpperCase()}`}`, cx, cy, { width: cw });
        cy += 15;
        for (const st of d.stops) {
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#1E2318').text(`${st.time}${st.until ? `-${st.until}` : ''}`, cx, cy, { width: 58 });
          doc.font('Helvetica-Bold').fontSize(8.5).text(st.location, cx + 60, cy, { width: cw - 60 });
          cy = doc.y;
          doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(st.activity, cx + 60, cy, { width: cw - 60 });
          cy = doc.y + 4;
        }
        maxY = Math.max(maxY, cy);
      });
      doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text('Times are local. Spain and France are one hour ahead of the UK.', X, maxY + 2, { width: W });
      ny = doc.y + 14;
    }

    // Notes
    doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text('Before you travel', X, ny);
    doc.font('Helvetica').fontSize(9.5).fillColor('#1E2318').list([
      'Arrive 30 minutes before departure. A Kennel Host will meet you and check your pet in.',
      'Your pet rests in their own bay on the lower deck while you ride upstairs. Bring a familiar blanket or toy.',
      'Overnight stays are in pet-friendly hotels, with your pet in your room.',
      'Bring a lead and collar or harness with an ID tag, any medication (clearly labelled) and enough food for the whole journey.',
      ({
        to_gb: 'Bring the originals of your approved documents: microchip details, rabies vaccination, EU pet passport or Animal Health Certificate, and your signed declaration (not for sale or transfer of ownership, healthy and fit to travel, born and bred in captivity). Dogs entering the UK also need a tapeworm treatment recorded by a vet 1 to 5 days before arrival.',
        to_eu: 'Bring the originals of your approved documents: microchip details, rabies vaccination and an Animal Health Certificate issued within 10 days of travel.',
        eu_internal: 'Bring your pet\'s EU pet passport, showing the microchip and rabies vaccination.',
      })[itin.legDirection(t, booking.from_stop, booking.to_stop)]
        || 'Bring proof of vaccinations and your pet\'s microchip number, or upload them in advance on our website.',
      'Questions? Email bookings@companiontravel.co.uk with your booking reference.',
    ], X, ny + 18, { width: W, bulletRadius: 2, paragraphGap: 3 });
  }

  doc.end();
  return done;
}

module.exports = { renderBoardingPasses, checkinUrl };
