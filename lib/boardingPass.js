'use strict';
// Printable boarding passes: one A4 page per passenger, with a signed QR code that
// staff scan at boarding (it opens the admin check-in page for that passenger).

const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { passengerToken } = require('./security');
const { fmtDate, fmtTime } = require('./html');
const itin = require('./itinerary');

const INK = '#123F3A';
const ACCENT = '#E8A33D';
const MUTED = '#5E6B69';
const LINE = '#E4DDD0';

function checkinUrl(baseUrl, passenger, booking) {
  return `${baseUrl.replace(/\/$/, '')}/admin/checkin/${passengerToken(passenger.id, booking.reference)}`;
}

function field(doc, label, value, x, y, w) {
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(label.toUpperCase(), x, y, { width: w, characterSpacing: 0.8 });
  doc.font('Helvetica-Bold').fontSize(15).fillColor('#22302E').text(value || '-', x, y + 12, { width: w });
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
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#FFFFFF').text('Companion Travel', X + 24, Y + 18);
    doc.font('Helvetica').fontSize(10).fillColor('#FFFFFF').text('BOARDING PASS', X + 24, Y + 44, { characterSpacing: 2 });
    doc.font('Helvetica-Bold').fontSize(12).fillColor(ACCENT).text(booking.reference, X + W - 184, Y + 28, { width: 160, align: 'right' });

    // Route
    const ry = Y + 92;
    doc.font('Helvetica-Bold').fontSize(26).fillColor(INK).text(t.origin, X + 24, ry, { width: 200 });
    // Arrow drawn as vector (the built-in PDF fonts have no arrow glyph)
    doc.save().lineWidth(2).strokeColor(ACCENT).moveTo(X + 230, ry + 16).lineTo(X + 256, ry + 16).stroke()
      .moveTo(X + 249, ry + 9).lineTo(X + 257, ry + 16).lineTo(X + 249, ry + 23).stroke().restore();
    doc.font('Helvetica-Bold').fontSize(26).fillColor(INK).text(t.destination, X + 270, ry, { width: 240 });

    // Fields
    const colW = 120, fy = ry + 56;
    field(doc, 'Passenger', p.name, X + 24, fy, 240);
    field(doc, 'Seat (upper deck)', p.seat_label, X + 270, fy, colW);
    field(doc, 'Departs', `${fmtDate(t.depart_at)}, ${fmtTime(t.depart_at)}`, X + 24, fy + 52, 240);
    field(doc, 'Arrives', t.arrive_at ? fmtDate(t.arrive_at, { weekday: 'short', day: 'numeric', month: 'short' }) : '-', X + 270, fy + 52, colW);
    field(doc, 'Pick-up point', t.pickup_point || 'See your confirmation email', X + 24, fy + 104, 240);
    const dogs = (p.dogs || []).filter(d => d.active);
    field(doc, dogs.length > 1 ? 'Dogs and kennels' : 'Dog and kennel',
      dogs.length ? dogs.map(d => `${d.name}: ${d.kennel_label}`).join('\n') : 'No dog', X + 270, fy + 104, 230);

    // QR code
    const qr = await QRCode.toBuffer(checkinUrl(baseUrl, p, booking), { margin: 1, width: 300, errorCorrectionLevel: 'M', color: { dark: INK, light: '#FFFFFF' } });
    doc.image(qr, X + W - 150, ry + 46, { width: 126 });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text('Show this code at boarding', X + W - 160, ry + 176, { width: 146, align: 'center' });

    // Stub line
    const sy = Y + 300;
    doc.moveTo(X + 16, sy).lineTo(X + W - 16, sy).dash(4, { space: 4 }).strokeColor(LINE).stroke().undash();
    doc.font('Helvetica').fontSize(9).fillColor(MUTED)
      .text(`${t.title}  ·  Booking ${booking.reference}  ·  Passenger ${i + 1} of ${passengers.length}`, X + 24, sy + 18, { width: W - 48 });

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
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#22302E').text(`${st.time}${st.until ? `-${st.until}` : ''}`, cx, cy, { width: 58 });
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
    doc.font('Helvetica').fontSize(9.5).fillColor('#22302E').list([
      'Arrive 30 minutes before departure. A Kennel Host will meet you and check your dog in.',
      'Your dog rests in their kennel on the lower deck while you ride upstairs. Bring a familiar blanket or toy.',
      'Bring a lead and collar or harness with an ID tag, any medication (clearly labelled) and enough food for the whole journey.',
      t.international
        ? `Bring your dog's pet passport or Animal Health Certificate, rabies vaccination record and microchip details.${t.travel_direction === 'to_gb' ? ' Dogs entering the UK also need a tapeworm treatment recorded by a vet 1 to 5 days before arrival.' : ''}`
        : 'Bring proof of vaccinations and your dog\'s microchip number, or upload them in advance on our website.',
    ], X, ny + 18, { width: W, bulletRadius: 2, paragraphGap: 3 });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED)
      .text('Draft wording to be confirmed by Companion Travel.', X, doc.page.height - 60, { width: W });
  }

  doc.end();
  return done;
}

module.exports = { renderBoardingPasses, checkinUrl };
