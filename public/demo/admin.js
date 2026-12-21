// Demo admin console for the GitHub Pages site: the same screens as the real
// console (routes/adminConsole.js, routes/admin.js, enquiries-docs/) but working on
// this browser's demo data (localStorage, see demo.js). Load before demo.js.
// The Schedule screen lives in demo.js (viewAdminSchedule); this file has the rest.
(function () {
  'use strict';
  const D = () => window.CTDemo;
  const NAV = [['', 'Dashboard'], ['bookings', 'Bookings'], ['outstanding', 'Outstanding'], ['schedule', 'Schedule'], ['documents', 'Documents'], ['enquiries', 'Enquiries'], ['refunds', 'Refunds'], ['data', 'Export and backup']];
  const NO_PROVIDER = 'No payment provider is connected yet, so recording a refund here does not send any money. Pay it back yourself (bank transfer or card terminal), then mark it as refunded.';
  const BOOKING_LABEL = { reserved: 'awaiting payment', deposit_paid: 'deposit paid', paid: 'paid', cancelled: 'cancelled' };
  const REFUND_LABEL = { to_pay: 'To pay', refunded: 'Refunded', withdrawn: 'Withdrawn' };
  const ENQ_LABEL = { new: 'Needs a reply', in_progress: 'Replied', closed: 'Closed' };
  const MAILBOX = 'bookings@companiontravel.co.uk';
  const DOC_LABEL = { pending: 'Pending review', approved: 'Approved', rejected: 'Rejected' };
  const badge = (cls, label) => `<span class="badge badge-${cls}">${D().esc(label)}</span>`;
  const bBadge = (b) => badge(b.status, BOOKING_LABEL[b.status]);
  const fmtWhen = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const tripDate = (b) => D().fmtDate(D().tripBy(b.trip).date);
  const paidCents = (b) => b.paidAt || (b.status === 'paid') ? b.total : b.depositPaidAt || b.status === 'deposit_paid' ? (b.deposit || 0) : 0;
  const committed = (b) => (b.refunds || []).filter((r) => r.status !== 'withdrawn').reduce((s, r) => s + r.amount, 0);
  const overdue = (b) => b.status === 'deposit_paid' && b.balanceDue && new Date(`${b.balanceDue}T17:00:00`) < new Date();
  const allDocs = () => [].concat.apply([], D().db.bookings.map((b) => (b.docs || []).map((d) => ({ d, b }))));

  // ---------- Sample data, added the first time the console opens ----------
  function seed() {
    const db = D().db;
    // Sample travellers carry passports, as the booking form asks for them (requirements checklist, 21 Dec 2026).
    db.bookings.forEach((b) => b.sample && b.passengers.forEach((p, i) => {
      if (!p.id_type) Object.assign(p, { id_type: 'passport', id_number: String(5e8 + ((b.ref.charCodeAt(3) * 7919 + i * 104729) % 4e8)), id_expiry: '2032-03-01', id_country: 'United Kingdom' });
    }));
    if (db.samples) return;
    const now = Date.now(), ago = (h) => new Date(now - h * 3600e3).toISOString();
    const mk = (trip, from, to, name, email, pax, status, created) => {
      const t = D().tripBy(trip), pts = D().points(t), last = pts.length - 1;
      const stops = pts.findIndex((p) => p.location === to) - pts.findIndex((p) => p.location === from);
      const f = D().faresFor(stops, last);
      let id = 0;
      pax.forEach((p) => p.pets.forEach((pet) => { pet.id = ++id; }));
      const b = { ref: D().newRef(), trip, from, to, stops, journey: stops === last ? 'full' : 'part', name, email, phone: '+44 7700900123', account: null, sample: true,
        passengers: pax, total: pax.reduce((s, p) => s + D().passengerFare(f, p.pets), 0), status: 'reserved', mode: 'pay_now', created: ago(created), docs: [] };
      if (status === 'deposit_paid') { b.mode = 'deposit'; b.deposit = D().depositFor(b.total); b.balanceDue = D().addDays(t.date, -5); b.depositPaidAt = ago(created - 1); }
      if (status === 'paid') b.paidAt = ago(created - 1);
      if (status === 'reserved') b.holdUntil = new Date(now + 40 * 3600e3).toISOString();
      b.status = status;
      b.passengers.forEach((p, i) => Object.assign(p, { id_type: 'passport', id_number: String(5e8 + ((b.ref.charCodeAt(3) * 7919 + i * 104729) % 4e8)), id_expiry: '2032-03-01', id_country: 'United Kingdom' }));
      db.bookings.push(b);
      return b;
    };
    const pet = (name, size, kennel, kennelSize, species) => ({ name, species: species || 'dog', size, kennel, kennelSize, breed: '' });
    const a = mk('MAL-MAI-2027-06-01', 'Malaga', 'Maidstone', 'Helen Carter', 'helen@example.com',
      [{ name: 'Helen Carter', seat: '1A', pets: [pet('Bramble', 'large', 'Bay 1', 'large')] }, { name: 'Tom Carter', seat: '1B', pets: [pet('Misty', 'small', 'Bay 10', 'small', 'cat')] }], 'paid', 70);
    const b = mk('MAL-MAI-2027-06-01', 'Valencia', 'Maidstone', 'Javier Ruiz', 'javier@example.com',
      [{ name: 'Javier Ruiz', seat: '2C', pets: [pet('Coco', 'medium', 'Bay 16', 'medium')] }], 'deposit_paid', 30);
    mk('MAL-MAI-2027-06-01', 'Malaga', 'Barcelona', 'Anna Schmidt', 'anna@example.com', [{ name: 'Anna Schmidt', seat: '5A', pets: [] }], 'paid', 50);
    mk('MAL-MAI-2027-06-01', 'Murcia', 'Perpignan', 'Owen Davies', 'owen@example.com', [{ name: 'Owen Davies', seat: '7C', pets: [] }], 'reserved', 6);
    mk('MAI-MAL-2027-06-05', 'Maidstone', 'Malaga', 'Priya Shah', 'priya@example.com',
      [{ name: 'Priya Shah', seat: '3A', pets: [pet('Rolo', 'large', 'Bay 2', 'large')] }, { name: 'Dev Shah', seat: '3B', pets: [] }], 'paid', 20);
    mk('MAI-MAL-2027-06-05', 'Maidstone', 'Valencia', 'Grace Lee', 'grace@example.com', [{ name: 'Grace Lee', seat: '8C', pets: [pet('Pepper', 'medium', 'Bay 17', 'medium')] }], 'deposit_paid', 10);
    // Some documents waiting for review.
    [[a, 3], [b, 2]].forEach(([bk, n]) => {
      const items = [].concat.apply([], D().docStatus(bk).lists.map((l) => l.items)).slice(0, n);
      items.forEach((i, k) => bk.docs.push({ id: now + Math.random(), req: i.key, type: i.type, pet: i.pet, file: `${i.type.replace(/_/g, '-')}-${k + 1}.pdf`, status: 'pending', uploaded: ago(5 + k) }));
    });
    db.enquiries = (db.enquiries || []).concat([
      { id: 1, name: 'Maria Lopez', email: 'maria@example.com', topic: 'Booking a seat and pet bay', message: 'Can my two cats share one bay, or do they need a bay each?', status: 'new', created: ago(3), note: '' },
      { id: 2, name: 'Peter Hughes', email: 'peter@example.com', topic: 'Pet documents', message: 'My dog has an EU pet passport issued in Spain. Is that enough to travel into the UK?', status: 'new', created: ago(26), note: '' },
      { id: 3, name: 'Sofia Rossi', email: 'sofia@example.com', topic: 'Group or private hire', message: 'We are a group of 8 with 5 pets travelling in September. Can we book the whole lower deck?', status: 'in_progress', created: ago(80), note: 'Sent group rates' },
    ]);
    db.samples = true;
    D().save();
  }

  // ---------- Email conversations (enquiries-docs/emails.js on the real server) ----------
  // Every enquiry has a reference (its booking's CT-… or its own EQ-…). Emails carry it in the
  // subject, and the server reads the bookings@ Inbox and Sent folders and files each email under it.
  const REF_RE = /\b(CT|EQ)-([A-HJ-NP-Z2-9]{6})\b/i;
  const findRef = (t) => { const m = REF_RE.exec(String(t || '')); return m ? `${m[1]}-${m[2]}`.toUpperCase() : null; };
  function newEqRef() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let r;
    do { r = 'EQ-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => A[x % A.length]).join(''); } while ((D().db.enquiries || []).some((e) => e.ref === r));
    return r;
  }
  const subjectFor = (e) => `${/^CT-/.test(e.ref) ? 'Your booking' : 'Your enquiry'} ${e.ref}: ${e.topic}`;
  const ack = (e) => `Dear ${e.name},\n\nThank you for getting in touch. Your reference is ${e.ref}. If you reply, please keep it in the subject line so your messages stay together.\n\nWe usually reply within one working day.\n\nCompanion Travel\n${MAILBOX}`;
  let mailId = 0;
  const addEmail = (m) => { const db = D().db; db.emails = db.emails || []; m.id = Date.now() + (++mailId); db.emails.push(m); return m; };
  // Gives older demo data references and a few sample conversations, once.
  function seedEmails() {
    const db = D().db, now = Date.now(), ago = (h) => new Date(now - h * 3600e3).toISOString();
    db.enquiries = db.enquiries || [];
    db.enquiries.forEach((e) => { if (!e.ref) e.ref = newEqRef(); });
    if (db.emailsSeeded) return;
    db.emails = db.emails || [];
    db.enquiries.filter((e) => e.id === 1 || e.id === 2 || e.id === 3).forEach((e) => {
      addEmail({ ref: e.ref, dir: 'out', from: MAILBOX, to: e.email, subject: subjectFor(e), body: ack(e), at: e.created, auto: true });
    });
    const sofia = db.enquiries.find((e) => e.id === 3);
    if (sofia) {
      addEmail({ ref: sofia.ref, dir: 'out', from: MAILBOX, to: sofia.email, subject: `RE: ${subjectFor(sofia)}`, at: ago(60),
        body: 'Hi Sofia,\n\nYes, a group can book the whole lower deck. For 8 people and 5 pets in September the group rate is attached.\n\nBest wishes,\nAndrew' });
    }
    const javier = db.bookings.find((b) => b.sample && b.name === 'Javier Ruiz');
    if (javier) {
      const e = { id: 4, ref: javier.ref, booking: javier.ref, name: 'Javier Ruiz', email: javier.email, topic: 'Email about a booking', fromEmail: true,
        message: 'Hello, can I pay the balance by bank transfer?', status: 'in_progress', created: ago(28), note: '' };
      db.enquiries.push(e);
      addEmail({ ref: e.ref, dir: 'in', from: e.email, fromName: e.name, to: MAILBOX, subject: `Balance for ${javier.ref}`, body: e.message, at: ago(28) });
      addEmail({ ref: e.ref, dir: 'out', from: MAILBOX, to: e.email, subject: `RE: Balance for ${javier.ref}`, at: ago(25),
        body: 'Hi Javier,\n\nYes, bank transfer is fine. Please put your booking reference as the payment reference.\n\nBest wishes,\nAndrew\n\nOn Sun, Javier Ruiz wrote:\n> Hello, can I pay the balance by bank transfer?' });
    }
    addEmail({ ref: null, dir: 'in', from: 'lucy@example.com', fromName: 'Lucy Brown', to: MAILBOX, subject: 'Rabbits?', at: ago(4),
      body: 'Hi, do you take rabbits on the coach? We are moving from Valencia to Kent in July.' });
    db.emailsSeeded = true;
    D().save();
  }
  const emailsFor = (ref) => (D().db.emails || []).filter((m) => m.ref === ref).sort((a, b) => a.at.localeCompare(b.at));
  const unmatched = () => (D().db.emails || []).filter((m) => !m.ref && !m.dismissed && m.dir === 'in');
  function splitQuoted(text) {
    const s = String(text || '').trim();
    const m = /^(On .{5,200}wrote:\s*$|-{2,}\s*Original Message\s*-{2,}|From: .+$|_{8,}|>.*$)/im.exec(s);
    return !m || m.index === 0 ? { main: s, quoted: '' } : { main: s.slice(0, m.index).trim(), quoted: s.slice(m.index).trim() };
  }
  function threadHtml(rows, opening) {
    const esc = D().esc;
    const items = rows.map((m) => {
      const { main, quoted } = splitQuoted(m.body);
      return `<li class="email email-${m.dir}"><p class="email-head"><strong>${m.dir === 'in' ? 'Customer' : 'Us'}</strong> · ${fmtWhen(m.at)} · ${m.dir === 'in' ? `From ${esc(m.fromName ? `${m.fromName} <${m.from}>` : m.from)}` : `From us to ${esc(m.to)}`}${m.auto ? ' · sent automatically' : ''}</p>
        <p class="email-subject">${esc(m.subject)}</p><div class="email-body">${esc(main || '(no text)')}</div>
        ${quoted ? `<details><summary>Earlier messages quoted in this email</summary><div class="email-body hint">${esc(quoted)}</div></details>` : ''}</li>`;
    });
    if (opening) items.unshift(`<li class="email email-in"><p class="email-head"><strong>Customer</strong> · ${fmtWhen(opening.created)} · sent with the website enquiry form</p><div class="email-body">${D().esc(opening.message)}</div></li>`);
    return items.length ? `<ol class="email-thread">${items.join('')}</ol>` : '<p class="hint">No emails yet.</p>';
  }
  function replyHtml(ref, to, lastSubject, send = true) {
    const esc = D().esc;
    let subj = /^re:/i.test(lastSubject || '') ? lastSubject : `Re: ${lastSubject || `Your booking ${ref}`}`;
    if (!findRef(subj)) subj += ` [${ref}]`;
    const sim = '<button type="button" class="dadm-link" id="sim-reply">Pretend the customer replies</button>';
    if (!send) return `<p class="hint">This is a record of the conversation in Outlook: emails with ${esc(ref)} in the subject, from the customer or from you, are filed here automatically. <a href="mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subj)}">Email the customer in Outlook</a></p>
      <p class="adm-note">Demo: on the real server the bookings@ Inbox and Sent folders are read every couple of minutes. ${sim}</p>`;
    return `<h3>Reply</h3>
      <form class="email-reply" id="reply" data-ref="${esc(ref)}"><label>To<input name="to" type="email" required value="${esc(to)}"></label>
        <label>Subject<input name="subject" required value="${esc(subj)}"></label>
        <label>Message<textarea name="text" rows="6" required></textarea></label>
        <button class="btn" type="submit">Send from ${MAILBOX}</button></form>
      <p><a href="mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subj)}">Reply in Outlook</a> <span class="hint">(opens a new email with ${esc(ref)} in the subject. Keep the reference in the subject and the reply is filed here automatically.)</span></p>
      <p class="adm-note">Demo: nothing is emailed. On the real server, a reply sent here goes from ${MAILBOX} and is copied to its Sent folder, so it shows in Outlook too. Replies you write in Outlook, and the customer's answers, are read from the mailbox every couple of minutes and filed under the reference in the subject.
        <button type="button" class="dadm-link" id="sim-reply">Pretend the customer replies</button></p>`;
  }
  // Wires the reply form and the demo "customer replies" button; after() redraws the page.
  function wireReply(ref, enquiry, after) {
    const f = document.getElementById('reply');
    if (f) f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const d = new FormData(f); let subject = String(d.get('subject'));
      if (!findRef(subject)) subject += ` [${ref}]`;
      addEmail({ ref, dir: 'out', from: MAILBOX, to: d.get('to'), subject, body: d.get('text'), at: new Date().toISOString() });
      if (enquiry && enquiry.status === 'new') enquiry.status = 'in_progress';
      D().save(); after(`Sent to ${d.get('to')} (demo: not really emailed).`);
    });
    const sim = document.getElementById('sim-reply');
    if (sim) sim.addEventListener('click', () => {
      const rows = emailsFor(ref), last = rows[rows.length - 1];
      const who = enquiry || {}, b = D().db.bookings.find((x) => x.ref === ref) || {};
      addEmail({ ref, dir: 'in', from: who.email || b.email, fromName: who.name || b.name, to: MAILBOX, at: new Date().toISOString(),
        subject: last ? (/^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`) : `About ${ref}`,
        body: `Thank you, that's really helpful.\n\nOn ${fmtWhen(last ? last.at : new Date().toISOString())}, Companion Travel wrote:\n> ${String(last ? splitQuoted(last.body).main : '').split('\n').join('\n> ')}` });
      if (enquiry) enquiry.status = 'new';
      D().save(); after('A customer reply arrived and was filed by the reference in its subject. The enquiry is back to "Needs a reply".');
    });
  }

  // ---------- Layout ----------
  function shell(active, title, body) {
    D().page(`${title} · Admin`, `<div class="dadm">
      <div class="dadm-head"><a class="dadm-brand" href="#/admin">Companion Travel <span>Admin</span></a>
        <a class="dadm-exit" href="#/book">Public site</a></div>
      <nav class="dadm-nav" aria-label="Admin">${NAV.map(([k, l]) => `<a href="#/admin${k ? '/' + k : ''}"${k === active ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
      <p class="dadm-demo">Demo admin console with sample bookings, saved only in this browser. The real console needs the admin password. <button type="button" class="dadm-link" id="dadm-reset">Reset demo data</button></p>
      ${body}</div>`);
    const nav = document.querySelector('.dadm-nav [aria-current]');
    if (nav && nav.scrollIntoView && window.innerWidth < 600) nav.scrollIntoView({ block: 'nearest', inline: 'center' });
    document.getElementById('dadm-reset').addEventListener('click', () => {
      if (!window.confirm('Remove the sample data and any bookings made in this demo?')) return;
      try { localStorage.removeItem('ct_demo_v2'); localStorage.removeItem('ct_demo_trips_v4'); localStorage.removeItem('ct_demo_weekly_v3'); } catch (e) { /* ignore */ }
      location.hash = '#/admin'; location.reload();
    });
  }
  const on = (sel, ev, fn) => document.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, fn));

  // ---------- Dashboard ----------
  function viewDashboard() {
    const db = D().db, bk = db.bookings;
    const docsPending = allDocs().filter((x) => x.d.status === 'pending' && !x.d.replacedBy);
    const enqNew = (db.enquiries || []).filter((e) => e.status === 'new');
    const refundsToPay = [].concat.apply([], bk.map((b) => (b.refunds || []).filter((r) => r.status === 'to_pay')));
    const refunded = [].concat.apply([], bk.map((b) => (b.refunds || []).filter((r) => r.status === 'refunded'))).reduce((s, r) => s + r.amount, 0);
    const late = bk.filter(overdue);
    const unpaid = bk.filter((b) => b.status === 'reserved');
    const taken = bk.reduce((s, b) => s + paidCents(b), 0) - refunded;
    const owed = bk.reduce((s, b) => s + (b.status === 'reserved' ? b.total : b.status === 'deposit_paid' ? b.total - b.deposit : 0), 0);
    const m = D().money;
    const todo = (href, label, n, note) => `<tr class="${n ? '' : 'zero'}"><td class="num">${n}</td><td><a href="${href}">${label}</a>${note ? ` <small>${note}</small>` : ''}</td></tr>`;
    const list = (head, rows, empty) => rows.length
      ? `<div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
      : `<p class="hint">${empty}</p>`;
    const esc = D().esc;
    const recent = bk.slice().sort((a, b) => (b.created || '').localeCompare(a.created || '')).slice(0, 6);
    const today = new Date().toISOString().slice(0, 10);
    const next = D().trips().filter((t) => t.date >= today && t.status !== 'cancelled').slice(0, 6);
    shell('', 'Dashboard', `<h1>Dashboard</h1>
      <table class="adm-todo"><tbody>
        ${(() => { const today = new Date().toISOString().slice(0, 10);
          const o = bk.filter((b) => b.status !== 'cancelled' && D().tripBy(b.trip)).map((b) => D().checklist(b)).filter((c) => c.travelDate >= today && c.outstanding.length);
          return todo('#/admin/outstanding?who=staff', 'Bookings waiting on us (passport checks, hotels to book, documents to review)', o.filter((c) => c.staffTodo.length).length)
            + todo('#/admin/outstanding?who=customer', 'Bookings waiting on the customer', o.filter((c) => c.customerTodo.length).length); })()}
        ${todo('#/admin/documents', 'Pet documents to review', docsPending.length)}
        ${todo('#/admin/enquiries', 'Enquiries needing a reply', enqNew.length)}
        ${todo('#/admin/enquiries?status=unmatched', 'Emails not filed under a booking or enquiry', unmatched().length)}
        ${todo('#/admin/refunds?status=to_pay', 'Refunds to pay', refundsToPay.length, refundsToPay.length ? m(refundsToPay.reduce((s, r) => s + r.amount, 0)) : '')}
        ${todo('#/admin/bookings?status=overdue', 'Balances overdue', late.length)}
        ${todo('#/admin/bookings?status=reserved', 'Bookings awaiting payment', unpaid.length)}
      </tbody></table>
      <p>Payments taken ${m(taken)}, still to come ${m(owed)}.</p>
      <form class="inline" id="dash-find"><label>Find a booking <input name="q" placeholder="Reference, name, email or pet"></label><button class="btn" type="submit">Search</button></form>
      <div class="adm-grid">
        <section class="card"><h2>Next departures</h2>
          ${list(['Departs', 'Coach', 'Seats', 'Pet bays', 'Status'], next.map((t) => {
            const tk = D().takenFor(t.code);
            return `<tr><td><a href="#/admin/schedule/${t.code}">${D().fmtDate(t.date)}, ${t.days[0].stops[0].time}</a></td><td>${esc(t.origin)} → ${esc(t.destination)}</td>
              <td class="num">${tk.seats.size}/${D().seats.length}</td><td class="num">${tk.kennels.size}/${D().kennels.length}</td><td>${esc(t.status || 'open')}</td></tr>`; }), 'No departures scheduled.')}
          <p><a href="#/admin/schedule">Full schedule</a></p></section>
        <section class="card"><h2>Latest bookings</h2>
          ${list(['Ref', 'Lead booker', 'Departure', 'Total', 'Status'], recent.map((b) => `<tr><td><a href="#/admin/booking/${b.ref}">${b.ref}</a></td><td>${esc(b.name)}</td>
            <td>${tripDate(b)}<br><small>${esc(b.from)} → ${esc(b.to)}</small></td><td class="num">${m(b.total)}</td><td>${bBadge(b)}</td></tr>`), 'No bookings yet.')}
          <p><a href="#/admin/bookings">All bookings</a></p></section>
        <section class="card"><h2>Documents waiting</h2>
          ${list(['Document', 'Booking', 'Pet', 'Uploaded'], docsPending.slice(0, 6).map(({ d, b }) => `<tr><td><a href="#/admin/booking/${b.ref}">${esc(typeLabel(d.type))}</a></td><td>${b.ref}</td><td>${esc(petName(b, d.pet))}</td><td>${fmtWhen(d.uploaded)}</td></tr>`), 'Nothing waiting for review.')}
          <p><a href="#/admin/documents">All documents</a></p></section>
        <section class="card"><h2>Enquiries needing a reply</h2>
          ${list(['Ref', 'From', 'Topic', 'Received'], enqNew.slice(0, 6).map((e) => `<tr><td><a href="#/admin/enquiry/${e.id}">${esc(e.ref || '')}</a></td><td>${esc(e.name)}</td><td>${esc(e.topic)}</td><td>${fmtWhen(e.created)}</td></tr>`), 'Nothing waiting.')}
          <p><a href="#/admin/enquiries">All enquiries</a></p></section>
      </div>`);
    document.getElementById('dash-find').addEventListener('submit', (e) => { e.preventDefault(); D().go(`/admin/bookings?q=${encodeURIComponent(new FormData(e.target).get('q'))}`); });
  }
  const typeLabel = (t) => { const s = String(t || '').replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
  const petName = (b, id) => { const p = D().allPets(b).find((x) => x.id === id); return p ? p.name : 'all pets'; };

  // ---------- Bookings ----------
  function viewBookings(q) {
    const term = String(q.q || '').trim().toLowerCase(), status = q.status || '', trip = q.trip || '';
    const rows = D().db.bookings.filter((b) => {
      if (trip && b.trip !== trip) return false;
      if (status === 'overdue' ? !overdue(b) : status && b.status !== status) return false;
      if (!term) return true;
      const hay = [b.ref, b.name, b.email, b.phone].concat(b.passengers.map((p) => p.name), D().allPets(b).map((p) => p.name)).join(' ').toLowerCase();
      return hay.includes(term);
    }).sort((a, b) => (b.created || '').localeCompare(a.created || ''));
    const opt = (v, l, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`;
    shell('bookings', 'Bookings', `<h1>Bookings</h1>
      <form class="filters card" id="bk-filter">
        <label>Search<input name="q" value="${D().esc(q.q || '')}" placeholder="Reference, name, email, phone or pet"></label>
        <label>Departure<select name="trip">${opt('', 'All departures', trip)}${D().trips().map((t) => opt(t.code, `${D().fmtDate(t.date)} ${D().esc(t.origin)} → ${D().esc(t.destination)}`, trip)).join('')}</select></label>
        <label>Status<select name="status">${[['', 'Any'], ['reserved', 'Awaiting payment'], ['deposit_paid', 'Deposit paid'], ['overdue', 'Balance overdue'], ['paid', 'Paid'], ['cancelled', 'Cancelled']].map(([v, l]) => opt(v, l, status)).join('')}</select></label>
        <button class="btn" type="submit">Search</button></form>
      <p class="hint">${rows.length} booking${rows.length === 1 ? '' : 's'}. Open a booking to cancel it, take a payment or record a refund.</p>
      <div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Ref</th><th>Departure</th><th>Lead booker</th><th>Seats</th><th>Pets</th><th>Total</th><th>Status</th></tr></thead><tbody>
      ${rows.length ? rows.map((b) => `<tr><td data-label="Ref"><a href="#/admin/booking/${b.ref}"><strong>${b.ref}</strong></a></td>
        <td data-label="Departure">${tripDate(b)}<br><small>${D().esc(b.from)} → ${D().esc(b.to)}</small></td>
        <td data-label="Lead booker">${D().esc(b.name)}<br><small>${D().esc(b.email)}</small></td>
        <td data-label="Seats">${b.passengers.map((p) => p.seat).join(' ')}</td><td data-label="Pets">${D().allPets(b).length}</td>
        <td data-label="Total">${D().money(b.total)}</td><td data-label="Status">${bBadge(b)}${overdue(b) ? ' <strong>overdue</strong>' : ''}</td></tr>`).join('') : '<tr><td colspan="7">No bookings match.</td></tr>'}
      </tbody></table></div>`);
    document.getElementById('bk-filter').addEventListener('submit', (e) => {
      e.preventDefault();
      const p = new URLSearchParams([...new FormData(e.target)].filter(([, v]) => v));
      D().go(`/admin/bookings${p.toString() ? '?' + p : ''}`);
    });
  }

  // ---------- One booking ----------
  function suggestion(b) {
    const paid = paidCents(b), already = committed(b), left = Math.max(0, paid - already);
    const start = D().legStart(D().tripBy(b.trip), b.from);
    const days = Math.floor((start - new Date()) / 86400e3);
    const inTime = days >= D().REFUND_DAYS;
    const keep = inTime ? 0 : Math.min(paid, b.deposit || D().depositFor(b.total));
    const cents = Math.max(0, Math.min(left, paid - keep - already));
    const why = !paid ? 'Nothing has been paid on this booking, so there is nothing to refund.'
      : inTime ? `The journey is ${days} days away, so the deposit is still refundable (${D().REFUND_DAYS} days or more before departure): the suggestion is everything paid.`
        : `The journey is ${Math.max(0, days)} days away, past the ${D().REFUND_DAYS}-day deposit refund deadline, so the suggestion keeps the ${D().DEPOSIT_PERCENT}% deposit (${D().money(keep)}).`;
    return { paid, already, left, cents, why };
  }

  // ---------- Requirements checklist (same as the server's booking page and /admin/outstanding) ----------
  const WHO = { customer: 'Customer', staff: 'Us' };
  const STATE = { done: 'Done', needed: 'Needed', pending: 'To review', rejected: 'Rejected, customer to re-upload' };
  function checklistCard(b) {
    if (b.status === 'cancelled') return '';
    const esc = D().esc, c = D().issuePasses(b);
    return `<div class="card" id="checklist"><h2>Requirements checklist</h2>
      <p>${c.issuedAt ? `Boarding passes issued ${fmtWhen(c.issuedAt)} and emailed to the customer.` : `${c.outstanding.length} outstanding (${c.customerTodo.length} with the customer, ${c.staffTodo.length} with us). Boarding passes are issued automatically and emailed once everything is done. This only shows status: passport checks are marked in Passengers and hotel bookings in Hotels.`}
        Travels ${D().fmtDate(c.travelDate)}.</p>
      <div class="tbl-wrap"><table class="tbl req-tbl"><colgroup><col class="c-mark"><col class="c-req"><col class="c-who"><col class="c-status"><col class="c-notes"></colgroup>
        <thead><tr><th></th><th>Requirement</th><th>Waiting on</th><th>Status</th><th>Notes</th></tr></thead><tbody>
        ${c.groups.map((g) => `<tr class="req-group"><th colspan="5">${esc(g.title)}</th></tr>${g.items.map((i) => {
          const extra = [i.status !== 'done' || i.key.indexOf('doc:') !== 0 ? i.detail : '', i.doneAt ? fmtWhen(i.doneAt) : ''].filter(Boolean).join(' · ');
          const link = i.done ? '' : i.key.indexOf('doc:') === 0 ? `#/admin/documents?q=${b.ref}` : i.key.indexOf('id_check:') === 0 ? 'passengers' : i.key.indexOf('hotel:') === 0 ? 'hotels' : '';
          return `<tr>
          <td class="req-mark">${i.done ? '✓' : '✗'}</td>
          <td>${esc(i.label)}</td><td>${i.done ? '' : WHO[i.who]}</td>
          <td>${STATE[i.status] || i.status}${extra ? ` <i class="req-detail">${link ? (link[0] === '#' ? `<a href="${link}">${esc(extra)}</a>` : `<a href="#" data-jump="${link}">${esc(extra)}</a>`) : esc(extra)}</i>` : ''}</td>
          <td>${(i.notes || []).map((n) => `<div class="req-note-line"><span>${fmtWhen(n.at)}</span> ${esc(n.note)}</div>`).join('')}
            <form class="req-note note-form" data-key="${esc(i.key)}"><input name="note" placeholder="Add a note" maxlength="1000" aria-label="New note: ${esc(i.label)}" required><button class="btn btn-light btn-small">Save</button></form></td></tr>`;
        }).join('')}`).join('')}
      </tbody></table></div>
      ${c.customerTodo.length ? `<p>${b.lastReminderAt ? `Last reminder emailed ${fmtWhen(b.lastReminderAt)}. ` : 'No reminder sent yet. '}Automatic reminders go from ${D().REMINDER_FROM_DAYS} days before travel, weekly, then every ${D().REMINDER_LAST_WEEK_EVERY_DAYS} days in the last week.
        <button class="btn btn-light btn-small" id="remind">Email a reminder now</button></p>` : ''}
    </div>`;
  }
  // Passport checks and hotel bookings are marked where the work happens; the checklist only shows status.
  function idCheckCell(b, i) {
    const item = D().checklist(b).items.find((x) => x.key === `id_check:${i}`);
    if (b.status === 'cancelled') return '-';
    if (!item) return '<small>Not needed on this journey</small>';
    return item.done ? `Checked <small>${fmtWhen(item.doneAt)}</small> <button class="btn btn-light btn-small" data-check="${item.key}" data-done="0">Undo</button>`
      : `<button class="btn btn-small" data-check="${item.key}" data-done="1">Mark passport checked</button>`;
  }
  function hotelsCard(b) {
    if (!(b.hotels || []).length || b.status === 'cancelled') return '';
    const esc = D().esc, items = D().checklist(b).items;
    return `<div class="card" id="hotels"><h2>Hotels</h2><div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Night</th><th>Hotel</th><th>Rooms</th><th>Booked with the hotel</th></tr></thead><tbody>
      ${b.hotels.map((h, n) => {
        const item = items.find((x) => x.key === `hotel:${h.i != null ? h.i : n}`) || {};
        return `<tr><td data-label="Night">${D().fmtDate(h.date)}</td><td data-label="Hotel">${esc(h.hotel_name)}, ${esc(h.stop)}</td><td data-label="Rooms">${h.single != null ? esc(CTHotels.roomsText(h)) : '-'}</td>
          <td data-label="Booked">${item.done ? `Booked${item.note ? `, ref <strong>${esc(item.note)}</strong>` : ''} <small>${fmtWhen(item.doneAt)}</small> <button class="btn btn-light btn-small" data-check="${item.key}" data-done="0">Undo</button>`
            : `<input class="input-small" placeholder="Confirmation number" data-ref-for="${item.key}"> <button class="btn btn-small" data-check="${item.key}" data-done="1">Mark booked</button>`}</td></tr>`;
      }).join('')}</tbody></table></div></div>`;
  }
  function wireChecklist(b, after) {
    document.querySelectorAll('[data-check]').forEach((btn) => btn.addEventListener('click', () => {
      const key = btn.dataset.check, done = btn.dataset.done === '1';
      const refEl = document.querySelector(`[data-ref-for="${key}"]`), note = refEl ? refEl.value.trim() : '';
      const item = D().checklist(b).items.find((i) => i.key === key) || { label: key };
      b.checks = b.checks || {};
      if (done) b.checks[key] = { at: new Date().toISOString(), note }; else delete b.checks[key];
      D().logEvent(b, `${done ? 'Ticked' : 'Unticked'}: ${item.group ? item.group + ': ' : ''}${item.label}${done && note ? ` (${note})` : ''}`, 'Staff');
      D().save();
      const issued = done && !b.passesIssuedAt && D().issuePasses(b).issuedAt;
      after(issued ? 'Done. Everything on the checklist is complete, so the boarding passes were issued and emailed to the customer (demo: see Emails below).'
        : done ? (key.indexOf('hotel:') === 0 ? 'Hotel marked as booked.' : 'Passport marked as checked.') : 'Undone.');
    }));
    document.querySelectorAll('[data-jump]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const el = document.getElementById(a.dataset.jump); if (el) el.scrollIntoView(); }));
    document.querySelectorAll('.note-form').forEach((f) => f.addEventListener('submit', (e) => {
      e.preventDefault();
      const item = D().checklist(b).items.find((i) => i.key === f.dataset.key) || { label: f.dataset.key };
      const note = String(new FormData(f).get('note') || '').trim().slice(0, 1000);
      if (!note) return;
      b.noteLog = b.noteLog || {};
      (b.noteLog[f.dataset.key] = b.noteLog[f.dataset.key] || []).push({ note, at: new Date().toISOString() });
      D().logEvent(b, `Note on ${item.group && item.group !== 'Payment' ? item.group + ': ' : ''}${item.label}: ${note}`, 'Staff');
      D().save(); after('Note saved.');
    }));
    const r = document.getElementById('remind');
    if (r) r.addEventListener('click', () => { D().sendReminder(b, true); after('Reminder emailed (demo: not really sent, see Emails below).'); });
  }
  function viewOutstanding(q) {
    const esc = D().esc, who = q && ['customer', 'staff'].includes(q.who) ? q.who : '';
    const today = new Date().toISOString().slice(0, 10);
    const list = D().db.bookings.filter((b) => b.status !== 'cancelled' && D().tripBy(b.trip))
      .map((b) => ({ b, c: D().issuePasses(b) }))
      .filter(({ c }) => c.travelDate >= today && c.outstanding.length && (!who || (who === 'customer' ? c.customerTodo.length : c.staffTodo.length)))
      .sort((x, y) => x.c.travelDate.localeCompare(y.c.travelDate));
    const line = (i) => `<li>${i.group === 'Payment' ? '' : esc(i.group) + ': '}${esc(i.label)}${i.who === 'customer' && i.detail ? ` <small>(${esc(i.detail)})</small>` : ''}</li>`;
    shell('outstanding', 'Outstanding', `<h1>Outstanding</h1>
      <p>Upcoming bookings that still need something before their boarding passes can be issued, soonest first.</p>
      <nav class="dadm-tabs">${[['', 'All'], ['customer', 'Waiting on the customer'], ['staff', 'Waiting on us']].map(([v, l]) => `<a href="#/admin/outstanding${v ? '?who=' + v : ''}"${v === who ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
      ${list.length ? `<div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Travels</th><th>Booking</th><th>Customer</th><th>Waiting on the customer</th><th>Waiting on us</th><th>Last reminder</th></tr></thead><tbody>
        ${list.map(({ b, c }) => `<tr><td data-label="Travels">${D().fmtDate(c.travelDate)}</td>
          <td data-label="Booking"><a href="#/admin/booking/${b.ref}"><strong>${b.ref}</strong></a><br><small>${esc(b.from)} to ${esc(b.to)}</small></td>
          <td data-label="Customer">${esc(b.name)}<br><a href="mailto:${esc(b.email)}">${esc(b.email)}</a>${b.phone ? `<br>${esc(b.phone)}` : ''}</td>
          <td data-label="Customer to do">${c.customerTodo.length ? `<ul>${c.customerTodo.map(line).join('')}</ul>` : '-'}</td>
          <td data-label="Us to do">${c.staffTodo.length ? `<ul>${c.staffTodo.map(line).join('')}</ul>` : '-'}</td>
          <td data-label="Last reminder">${b.lastReminderAt ? fmtWhen(b.lastReminderAt) : '-'}</td></tr>`).join('')}
      </tbody></table></div>` : '<p>Nothing outstanding.</p>'}`);
  }

  function viewBooking(ref, notice) {
    const db = D().db, b = db.bookings.find((x) => x.ref === String(ref || '').toUpperCase());
    if (!b) return shell('bookings', 'Not found', '<h1>Booking not found</h1><p><a href="#/admin/bookings">← All bookings</a></p>');
    const t = D().tripBy(b.trip), m = D().money, esc = D().esc, st = D().docStatus(b), s = suggestion(b);
    const pts = D().points(t), from = pts.find((p) => p.location === b.from) || pts[0];
    const docs = b.docs || [];
    shell('bookings', `Booking ${b.ref}`, `<p><a href="#/admin/bookings">← All bookings</a></p>
      <h1>${b.ref} ${bBadge(b)}</h1>
      ${notice ? `<div class="alert alert-ok" role="status">${esc(notice)}</div>` : ''}
      <div class="grid2">
        <div class="card"><h2>Customer</h2><p>${esc(b.name)}<br><a href="mailto:${esc(b.email)}">${esc(b.email)}</a>${b.phone ? `<br>${esc(b.phone)}` : ''}</p>
          <p><small>Booked ${fmtWhen(b.created)} · ${b.mode === 'deposit' ? `${D().DEPOSIT_PERCENT}% deposit, balance later` : 'Pay in full now'}</small></p>
          ${b.deposit ? `<p>Deposit ${m(b.deposit)}${b.depositPaidAt || b.status === 'paid' ? ' paid' : ' not paid yet'}. Balance ${m(b.total - b.deposit)} due by 5pm UK time on ${D().fmtDate(b.balanceDue)}${overdue(b) ? ' <strong>(overdue)</strong>' : ''}.</p>` : ''}
          ${b.paidAt ? `<p>Paid ${fmtWhen(b.paidAt)}</p>` : ''}
          ${b.cancelledAt ? `<p>Cancelled ${fmtWhen(b.cancelledAt)}${b.cancelReason ? `: ${esc(b.cancelReason)}` : ''}</p>` : ''}</div>
        <div class="card"><h2>Journey</h2><p>${esc(b.from)} → ${esc(b.to)}<br>${D().dayDate(t, from.day)}, ${from.time}</p>
          <p><small>${esc(t.origin)} to ${esc(t.destination)} coach, ${D().fmtDate(t.date)}</small></p><p class="total">${m(b.total)}</p></div>
      </div>
      <div class="card" id="passengers"><h2>Passengers</h2><div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Name</th><th>ID</th><th>ID check</th><th>Seat</th><th>Pets and bays</th></tr></thead><tbody>
        ${b.passengers.map((p, pi) => `<tr><td data-label="Name">${esc(p.name)}</td><td data-label="ID">${p.id_type ? esc([CTCountries.idLabel(p.id_type) + (p.id_number ? ' ' + p.id_number : ''), p.id_country, p.id_expiry ? 'expires ' + D().fmtDate(p.id_expiry, { day: 'numeric', month: 'short', year: 'numeric' }) : ''].filter(Boolean).join(', ')) : '-'}</td><td data-label="ID check">${idCheckCell(b, pi)}</td><td data-label="Seat">${p.seat}${b.status === 'cancelled' ? ' <small>(released)</small>' : ''}</td>
          <td data-label="Pets">${p.pets.length ? p.pets.map((d) => `<div>${esc(d.name)} (${esc(d.species || 'pet')}): <strong>${d.kennel}</strong> ${d.kennelSize || ''}${b.status === 'cancelled' ? ' <small>(released)</small>' : ''}</div>`).join('') : '-'}</td></tr>`).join('')}
      </tbody></table></div></div>
      ${hotelsCard(b)}
      ${checklistCard(b)}
      ${st.lists.length ? `<div class="card"><h2>Pet documents</h2>
        ${st.ok ? '<p>All documents are approved.</p>' : `<p>Boarding passes are issued once every document is approved. Still outstanding: ${[].concat.apply([], st.lists.map((l) => l.items.filter((i) => i.status !== 'approved').map((i) => `${esc(l.pet.name)}: ${esc(i.label)} (${D().docLabel[i.status].toLowerCase()})`))).join('; ')}.</p>`}
        ${docs.length ? `<ul class="adm-list">${docs.map((d) => docRow(b, d)).join('')}</ul>` : '<p class="hint">Nothing uploaded yet.</p>'}</div>` : ''}
      <div class="card actions">
        ${b.status === 'reserved' || b.status === 'deposit_paid' ? `${b.status === 'reserved' && b.mode === 'deposit' ? '<button class="btn btn-light" id="pay-dep">Mark deposit paid</button>' : ''}<button class="btn" id="pay-full">Mark as paid in full</button>` : ''}
        ${b.status !== 'cancelled' ? `<form class="inline" id="cancel"><label>Reason<input name="reason" placeholder="optional"></label><button class="btn btn-danger" type="submit">Cancel booking and release seats and pet bays</button></form>` : '<p>This booking is cancelled. Its seats and pet bays are back on sale.</p>'}
      </div>
      ${s.paid || (b.refunds || []).length ? `<div class="card" id="refunds"><h2>Refunds</h2>
        <p>Paid so far ${m(s.paid)}${s.already ? ` · refunds recorded ${m(s.already)}` : ''} · left to refund ${m(s.left)}</p>
        ${(b.refunds || []).length ? `<ul class="adm-list">${b.refunds.map((r) => refundRow(b, r)).join('')}</ul>` : ''}
        ${s.left > 0 ? `<form class="inline" id="refund"><label>Amount (€)<input name="amount" type="number" step="0.01" min="0.01" max="${(s.left / 100).toFixed(2)}" value="${(s.cents / 100).toFixed(2)}" required></label>
          <label>Reason<input name="reason" value="${b.status === 'cancelled' ? 'Booking cancelled' : ''}" placeholder="e.g. booking cancelled"></label><button class="btn" type="submit">Record refund</button></form>
          <p class="hint">${s.why}</p>` : ''}
        <p class="adm-note">${NO_PROVIDER}</p></div>` : ''}
      <div class="card" id="activity"><h2>Activity log</h2><div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>When</th><th>Who</th><th>What happened</th></tr></thead><tbody>
        ${D().activity(b).map((e) => `<tr><td data-label="When">${fmtWhen(e.at)}</td><td data-label="Who">${esc(e.who)}</td><td data-label="What">${esc(e.text)}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card" id="emails"><h2>Emails</h2>
        ${(() => { const enq = (db.enquiries || []).filter((e) => e.ref === b.ref); return enq.length ? `<p>Enquiries: ${enq.map((e) => `<a href="#/admin/enquiry/${e.id}">${e.ref} from ${D().fmtDate(e.created.slice(0, 10))}</a> (${ENQ_LABEL[e.status]})`).join(', ')}</p>` : ''; })()}
        ${emailsFor(b.ref).length ? threadHtml(emailsFor(b.ref)) : `<p class="hint">No emails about ${b.ref} yet.</p>`}
        ${replyHtml(b.ref, b.email, (emailsFor(b.ref).slice(-1)[0] || {}).subject, false)}</div>`);
    wireReply(b.ref, (db.enquiries || []).filter((e) => e.ref === b.ref).slice(-1)[0], (msg) => viewBooking(b.ref, msg));
    const save = (msg) => { D().save(); viewBooking(b.ref, msg); };
    const pd = document.getElementById('pay-dep');
    if (pd) pd.addEventListener('click', () => { b.status = 'deposit_paid'; b.depositPaidAt = new Date().toISOString(); b.holdUntil = null; save('Deposit marked as paid.'); });
    const pf = document.getElementById('pay-full');
    if (pf) pf.addEventListener('click', () => { b.status = 'paid'; b.paidAt = new Date().toISOString(); b.holdUntil = null; save('Marked as paid in full.'); });
    const cf = document.getElementById('cancel');
    if (cf) cf.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!window.confirm(`Cancel ${b.ref}? Its seats and pet bays go back on sale straight away.`)) return;
      b.status = 'cancelled'; b.cancelledAt = new Date().toISOString(); b.cancelReason = new FormData(cf).get('reason') || 'Cancelled by Companion Travel';
      save(`Cancelled. Seats ${b.passengers.map((p) => p.seat).join(', ')}${D().allPets(b).length ? ` and ${D().allPets(b).map((p) => p.kennel).join(', ')}` : ''} are back on sale.`);
    });
    const rf = document.getElementById('refund');
    if (rf) rf.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(rf), cents = Math.round(parseFloat(f.get('amount')) * 100);
      if (!(cents > 0) || cents > s.left) return viewBooking(b.ref, `Please enter an amount between €0.01 and ${m(s.left)}.`);
      (b.refunds = b.refunds || []).push({ id: Date.now(), amount: cents, reason: String(f.get('reason') || '').trim(), status: 'to_pay', created: new Date().toISOString() });
      save(`Refund of ${m(cents)} recorded. Pay it back to the customer, then mark it as refunded.`);
    });
    wireRefunds(() => viewBooking(b.ref));
    wireDocs(() => viewBooking(b.ref));
    wireChecklist(b, (msg) => viewBooking(b.ref, msg));
  }

  function docRow(b, d) {
    const esc = D().esc;
    return `<li><div><strong>${esc(typeLabel(d.type))}</strong> · ${esc(petName(b, d.pet))}<br><small>${esc(d.file)}${d.uploaded ? ` · ${fmtWhen(d.uploaded)}` : ''}</small>${d.note ? `<br><small>Note: ${esc(d.note)}</small>` : ''}</div>
      <div class="dadm-doc">${d.replacedBy ? badge('replaced', 'Replaced') : badge(d.status, DOC_LABEL[d.status] || d.status)}${docActions(b, d)}</div></li>`;
  }
  // Approve / reject a pending file; change a decision later (or send it back to pending);
  // or replace the customer's file with one of your own (e.g. a better scan sent by email).
  function docActions(b, d) {
    if (d.replacedBy) return '';
    const btn = (act, label, light) => `<button class="btn btn-small${light ? ' btn-light' : ''}" data-doc="${d.id}" data-ref="${b.ref}" data-act="${act}">${label}</button>`;
    const decide = d.status === 'pending' ? btn('approved', 'Approve') + btn('rejected', 'Reject', true)
      : `<small>Change to:</small> ${d.status === 'approved' ? btn('rejected', 'Reject', true) : btn('approved', 'Approve')}${btn('pending', 'Pending', true)}`;
    return `${decide}<label class="btn btn-small btn-light">Replace file<input type="file" class="doc-replace" data-doc="${d.id}" data-ref="${b.ref}" accept="image/*,application/pdf" hidden></label>`;
  }
  function wireDocs(after) {
    on('[data-doc]', 'click', (e) => {
      const el = e.currentTarget, b = D().db.bookings.find((x) => x.ref === el.dataset.ref);
      const d = b && b.docs.find((x) => String(x.id) === el.dataset.doc);
      if (!d) return;
      if (el.dataset.act === 'rejected') {
        const note = window.prompt('Note to the customer: why is this document rejected?');
        if (!note) return;
        d.note = note;
      }
      if (el.dataset.act !== 'rejected' && el.dataset.act !== d.status) d.note = '';
      D().logEvent(b, d.status === 'pending' ? `${el.dataset.act === 'approved' ? 'Approved' : el.dataset.act === 'rejected' ? 'Rejected' : 'Back to pending:'} ${D().docLogLabel(b, d)}${el.dataset.act === 'rejected' && d.note ? ` (${d.note})` : ''}`
        : `${D().docLogLabel(b, d)}: decision changed from ${d.status} to ${el.dataset.act}`, 'Staff');
      d.status = el.dataset.act; D().save(); after();
    });
    on('.doc-replace', 'change', (e) => {
      const el = e.currentTarget, file = el.files && el.files[0];
      const b = D().db.bookings.find((x) => x.ref === el.dataset.ref), d = b && b.docs.find((x) => String(x.id) === el.dataset.doc);
      if (!file || !d) return;
      // Only the name is kept in the demo. Staff files are approved straight away.
      const doc = { id: Date.now(), req: d.req, type: d.type, pet: d.pet, file: file.name, status: 'approved', uploaded: new Date().toISOString(), by: 'admin', note: 'Added by Companion Travel' };
      b.docs.forEach((x) => { if (!x.replacedBy && (x === d || (d.req && x.req === d.req && x.pet === d.pet))) x.replacedBy = doc.id; });
      b.docs.push(doc); D().save(); after();
    });
  }

  function refundRow(b, r) {
    return `<li><div><strong>${D().money(r.amount)}</strong> ${D().esc(r.reason || '')}<br><small>recorded ${fmtWhen(r.created)}${r.note ? ` · ${D().esc(r.note)}` : ''}</small></div>
      <div class="dadm-doc">${badge(r.status, REFUND_LABEL[r.status])}${r.status === 'to_pay'
        ? `<button class="btn btn-small" data-refund="${r.id}" data-ref="${b.ref}" data-act="refunded">Mark refunded</button><button class="btn btn-small btn-light" data-refund="${r.id}" data-ref="${b.ref}" data-act="withdrawn">Withdraw</button>`
        : `<button class="btn btn-small btn-light" data-refund="${r.id}" data-ref="${b.ref}" data-act="to_pay">Undo</button>`}</div></li>`;
  }
  function wireRefunds(after) {
    on('[data-refund]', 'click', (e) => {
      const el = e.currentTarget, b = D().db.bookings.find((x) => x.ref === el.dataset.ref);
      const r = b && (b.refunds || []).find((x) => String(x.id) === el.dataset.refund);
      if (!r) return;
      if (el.dataset.act === 'refunded') {
        const note = window.prompt('How was it paid back? (e.g. bank transfer 3 May)', '');
        if (note === null) return;
        r.note = note;
      }
      r.status = el.dataset.act; r.processed = el.dataset.act === 'to_pay' ? null : new Date().toISOString();
      D().save(); after();
    });
  }

  // ---------- Documents ----------
  // The document index (same as the real console): every upload by travel day, booking, customer,
  // pet and type. In the real console files are stored encrypted, filed as
  // bookings/<booking ref>/<pet>/<date>_<document>_<id>.pdf.enc; here an upload is only a file name.
  function viewDocuments(q) {
    const esc = D().esc;
    const status = ['pending', 'approved', 'rejected', 'all'].includes(q.status) ? q.status : 'pending';
    const day = /^\d{4}-\d{2}-\d{2}$/.test(q.day || '') ? q.day : '';
    const type = q.type || '', find = String(q.q || '').trim().toLowerCase();
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const travelDay = (b) => { try { return iso(D().legStart(D().tripBy(b.trip), b.from)); } catch (e) { return ''; } };
    const all = allDocs().map((x) => Object.assign(x, { day: travelDay(x.b), pet: petName(x.b, x.d.pet) }));
    const rows = all.filter((x) => (status === 'all' || (x.d.status === status && !x.d.replacedBy)) && (!day || x.day === day) && (!type || x.d.type === type)
      && (!find || [x.b.ref, x.b.name, x.b.email, x.pet].some((v) => String(v || '').toLowerCase().includes(find))))
      .sort((x, y) => (x.day || '9').localeCompare(y.day || '9') || x.b.ref.localeCompare(y.b.ref) || x.pet.localeCompare(y.pet) || String(x.d.uploaded || '').localeCompare(String(y.d.uploaded || '')));
    const days = [...new Set(all.map((x) => x.day).filter(Boolean))].sort();
    const types = [...new Set(all.map((x) => x.d.type))].sort();
    const link = (extra) => '#/admin/documents?' + new URLSearchParams(Object.assign({ status }, day && { day }, type && { type }, find && { q: find }, extra));
    const niceDay = (d) => d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : 'No travel day';
    let last = null;
    const body = rows.map(({ d, b, day: dd, pet }) => {
      const head = dd !== last ? `<tr class="group"><th colspan="6" scope="colgroup">${esc(niceDay(dd))} · ${esc(b.trip)}</th></tr>` : '';
      last = dd;
      return `${head}<tr><td data-label="Booking"><a href="#/admin/booking/${b.ref}">${b.ref}</a><br><small>${esc(b.from)} to ${esc(b.to)}</small></td>
        <td data-label="Customer">${esc(b.name)}</td><td data-label="Pet">${esc(pet)}</td>
        <td data-label="Document"><strong>${esc(typeLabel(d.type))}</strong><br><small>${esc(d.file)}${d.uploaded ? ` · ${fmtWhen(d.uploaded)}` : ''}</small></td>
        <td data-label="Status">${d.replacedBy ? badge('replaced', 'Replaced') : badge(d.status, DOC_LABEL[d.status] || d.status)}</td>
        <td data-label="" class="doc-acts">${docActions(b, d)}</td></tr>`;
    }).join('');
    shell('documents', 'Documents', `<h1>Pet documents</h1>
      <nav class="dadm-tabs">${['pending', 'approved', 'rejected', 'all'].map((s) => `<a href="${link({ status: s })}"${s === status ? ' aria-current="page"' : ''}>${s[0].toUpperCase() + s.slice(1)}</a>`).join('')}</nav>
      <form class="card doc-filters" id="doc-filters">
        <label>Travel day<select name="day"><option value="">All days</option>${days.map((x) => `<option value="${x}"${x === day ? ' selected' : ''}>${esc(niceDay(x))} (${all.filter((y) => y.day === x).length})</option>`).join('')}</select></label>
        <label>Document<select name="type"><option value="">All types</option>${types.map((t) => `<option value="${esc(t)}"${t === type ? ' selected' : ''}>${esc(typeLabel(t))}</option>`).join('')}</select></label>
        <label>Booking, customer or pet<input name="q" value="${esc(find)}" placeholder="CT-ABC123, name, email or pet"></label>
        <div><button class="btn" type="submit">Filter</button>${day || type || find ? ` <a href="#/admin/documents?status=${status}">Clear</a>` : ''}</div>
      </form>
      <div class="card">${rows.length ? `<div class="tbl-wrap"><table class="tbl doc-index"><thead><tr><th>Booking</th><th>Customer</th><th>Pet</th><th>Document</th><th>Status</th><th></th></tr></thead><tbody>${body}</tbody></table></div>` : '<p>Nothing here.</p>'}
      <p class="hint">Grouped by the day each customer boards the coach. In the real console every file is stored encrypted and filed by booking and pet, and you open it to check before approving. Here the uploads are only file names.</p></div>`);
    on('#doc-filters', 'submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      location.hash = '#/admin/documents?' + new URLSearchParams(Object.assign({ status }, ...['day', 'type', 'q'].map((k) => (f.get(k) ? { [k]: f.get(k) } : {}))));
    });
    wireDocs(() => viewDocuments(q));
  }

  // ---------- Enquiries ----------
  function viewEnquiries(q, notice) {
    const status = ['new', 'in_progress', 'closed', 'all', 'unmatched'].includes(q.status) ? q.status : 'new';
    const esc = D().esc, db = D().db;
    const tabs = `<nav class="dadm-tabs">${['new', 'in_progress', 'closed', 'all'].map((s) => `<a href="#/admin/enquiries?status=${s}"${s === status ? ' aria-current="page"' : ''}>${ENQ_LABEL[s] || 'All'}</a>`).join('')}<a href="#/admin/enquiries?status=unmatched"${status === 'unmatched' ? ' aria-current="page"' : ''}>Unmatched emails (${unmatched().length})</a></nav>`;
    const mailboxLine = `<p class="hint">Mailbox ${MAILBOX} · on the real server it's checked every couple of minutes. Each email is filed under the CT-… or EQ-… reference in its subject.</p>`;
    let body;
    if (status === 'unmatched') {
      const rows = unmatched();
      body = `<p class="hint">Emails to bookings@ with no booking or enquiry reference in the subject. File one under a reference, start a new enquiry from it, or dismiss it if it isn't from a customer.</p>
        ${rows.length ? `<div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Received</th><th>From</th><th>Subject and message</th><th></th></tr></thead><tbody>${rows.map((m) => `<tr>
          <td data-label="Received">${fmtWhen(m.at)}</td><td data-label="From">${esc(m.fromName || '')}<br><small>${esc(m.from)}</small></td>
          <td data-label="Message"><strong>${esc(m.subject)}</strong><br><small>${esc(String(m.body).slice(0, 300))}</small></td>
          <td data-label=""><form class="inline" data-file="${m.id}"><input name="ref" required maxlength="12" placeholder="CT-ABC123" aria-label="Reference"><button class="btn btn-small" type="submit">File</button></form>
            <button class="btn btn-small btn-light" data-new="${m.id}">New enquiry</button> <button class="dadm-link" data-dismiss="${m.id}">Dismiss</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="card"><p>Nothing here.</p></div>'}`;
    } else {
      const list = (db.enquiries || []).filter((e) => status === 'all' || e.status === status).sort((a, b) => b.created.localeCompare(a.created));
      body = list.length ? `<div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Reference</th><th>From</th><th>About</th><th>Received</th><th>Last email</th><th>Status</th></tr></thead><tbody>${list.map((e) => {
        const ems = emailsFor(e.ref), last = ems[ems.length - 1];
        return `<tr><td data-label="Reference"><a href="#/admin/enquiry/${e.id}"><strong>${esc(e.ref)}</strong></a></td><td data-label="From">${esc(e.name)}<br><small>${esc(e.email)}</small></td>
          <td data-label="About">${esc(e.topic)}</td><td data-label="Received">${fmtWhen(e.created)}</td>
          <td data-label="Last email">${last ? `${last.dir === 'in' ? 'Customer' : 'Us'}, ${fmtWhen(last.at)} <small>(${ems.length})</small>` : '-'}</td><td data-label="Status">${esc(ENQ_LABEL[e.status])}</td></tr>`;
      }).join('')}</tbody></table></div>` : '<div class="card"><p>Nothing here.</p></div>';
    }
    shell('enquiries', 'Enquiries', `<h1>Enquiries</h1>${notice ? `<div class="alert alert-ok" role="status">${esc(notice)}</div>` : ''}${tabs}${mailboxLine}${body}`);
    const find = (id) => db.emails.find((m) => String(m.id) === String(id));
    on('form[data-file]', 'submit', (ev) => {
      ev.preventDefault();
      const m = find(ev.currentTarget.dataset.file), ref = findRef(new FormData(ev.currentTarget).get('ref'));
      const known = ref && ((db.enquiries || []).some((e) => e.ref === ref) || db.bookings.some((b) => b.ref === ref));
      if (!known) return viewEnquiries(q, `No booking or enquiry ${ref || ''} found.`);
      m.ref = ref; const e = (db.enquiries || []).filter((x) => x.ref === ref).slice(-1)[0]; if (e) e.status = 'new';
      D().save(); viewEnquiries(q, `Filed under ${ref}.`);
    });
    on('[data-new]', 'click', (ev) => {
      const m = find(ev.currentTarget.dataset.new);
      const e = { id: Date.now(), ref: newEqRef(), name: m.fromName || m.from, email: m.from, topic: 'Email', fromEmail: true, message: m.body, status: 'new', created: m.at, note: '' };
      db.enquiries.push(e); m.ref = e.ref; D().save();
      D().go(`/admin/enquiry/${e.id}`);
    });
    on('[data-dismiss]', 'click', (ev) => { find(ev.currentTarget.dataset.dismiss).dismissed = true; D().save(); viewEnquiries(q, 'Dismissed.'); });
  }

  function viewEnquiry(id, notice) {
    const db = D().db, esc = D().esc, e = (db.enquiries || []).find((x) => String(x.id) === String(id));
    if (!e) return shell('enquiries', 'Not found', '<h1>Enquiry not found</h1><p><a href="#/admin/enquiries">← Enquiries</a></p>');
    const b = db.bookings.find((x) => x.ref === e.ref);
    const rows = emailsFor(e.ref);
    shell('enquiries', `Enquiry ${e.ref}`, `<p><a href="#/admin/enquiries?status=${e.status}">← Enquiries</a></p>
      <h1>${esc(e.ref)} · ${esc(e.name)}</h1>${notice ? `<div class="alert alert-ok" role="status">${esc(notice)}</div>` : ''}
      <div class="card"><table class="kv"><tbody>
        <tr><th>Status</th><td>${esc(ENQ_LABEL[e.status])}</td></tr><tr><th>About</th><td>${esc(e.topic)}</td></tr>
        <tr><th>Customer</th><td>${esc(e.name)} · <a href="mailto:${esc(e.email)}">${esc(e.email)}</a></td></tr>
        ${b ? `<tr><th>Booking</th><td><a href="#/admin/booking/${b.ref}">${b.ref}</a> · ${esc(b.name)}</td></tr>` : ''}
        <tr><th>Received</th><td>${fmtWhen(e.created)}</td></tr></tbody></table>
      <form class="inline" id="enq-status"><label>Status<select name="status">${Object.entries(ENQ_LABEL).map(([k, l]) => `<option value="${k}"${k === e.status ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label style="flex:1">Private note<input name="note" value="${esc(e.note)}" maxlength="1000"></label><button class="btn" type="submit">Save</button></form></div>
      <div class="card"><h2>Emails</h2>${threadHtml(rows, e.fromEmail ? null : e)}${replyHtml(e.ref, e.email, (rows.slice(-1)[0] || {}).subject || subjectFor(e))}</div>`);
    document.getElementById('enq-status').addEventListener('submit', (ev) => {
      ev.preventDefault(); const d = new FormData(ev.target);
      e.status = d.get('status'); e.note = d.get('note'); D().save(); viewEnquiry(id, 'Saved.');
    });
    wireReply(e.ref, e, (msg) => viewEnquiry(id, msg));
  }

  // ---------- Refunds ----------
  function viewRefunds(q) {
    const status = ['to_pay', 'refunded', 'withdrawn'].includes(q.status) ? q.status : '';
    const all = [].concat.apply([], D().db.bookings.map((b) => (b.refunds || []).map((r) => ({ r, b }))));
    const rows = all.filter((x) => !status || x.r.status === status).sort((a, b) => (a.r.status !== 'to_pay') - (b.r.status !== 'to_pay') || b.r.created.localeCompare(a.r.created));
    const sum = (s) => all.filter((x) => x.r.status === s).reduce((n, x) => n + x.r.amount, 0);
    shell('refunds', 'Refunds', `<h1>Refunds</h1>
      <p class="adm-note">${NO_PROVIDER} To start a refund, open the booking and use "Record refund". The ${D().DEPOSIT_PERCENT}% deposit is refundable if the booking is cancelled ${D().REFUND_DAYS} or more days before the journey.</p>
      <p>To pay: <strong>${D().money(sum('to_pay'))}</strong>. Refunded so far: ${D().money(sum('refunded'))}.</p>
      <nav class="dadm-tabs">${[['', 'All'], ['to_pay', 'To pay'], ['refunded', 'Refunded'], ['withdrawn', 'Withdrawn']].map(([s, l]) => `<a href="#/admin/refunds${s ? '?status=' + s : ''}"${s === status ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
      <div class="card">${rows.length ? `<ul class="adm-list">${rows.map(({ r, b }) => refundRow(b, r).replace('<br><small>recorded', `<br><small><a href="#/admin/booking/${b.ref}">${b.ref}</a> · ${D().esc(b.name)} · recorded`)).join('')}</ul>`
        : '<p>No refunds here. Try it: open a paid booking, cancel it, then record the refund.</p>'}</div>`);
    wireRefunds(() => viewRefunds(q));
  }

  // ---------- Export and backup (same screen as /admin/data on the server) ----------
  const FORMAT = 'companion-travel-backup';
  const eur = (c) => (c === null || c === undefined ? null : c / 100);
  const label = (v) => (v ? String(v).replace(/_/g, ' ') : '');
  function sheets() {
    const db = D().db, bk = db.bookings;
    const refunded = (b) => (b.refunds || []).filter((r) => r.status === 'refunded').reduce((s, r) => s + r.amount, 0);
    const pass = [].concat.apply([], bk.map((b) => b.passengers.map((p) => ({ b, p }))));
    return [
      { name: 'Bookings', rows: [['Reference', 'Status', 'Booked', 'Departure', 'From', 'To', 'Lead booker', 'Email', 'Phone', 'People', 'Seats', 'Pets', 'Total (EUR)', 'Payment', 'Deposit (EUR)', 'Balance due', 'Paid so far (EUR)', 'Refunded (EUR)', 'Cancelled', 'Cancel reason']]
        .concat(bk.map((b) => [b.ref, BOOKING_LABEL[b.status] || b.status, b.created, D().tripBy(b.trip).date, b.from, b.to, b.name, b.email, b.phone, b.passengers.length,
          b.passengers.map((p) => p.seat).join(' '), D().allPets(b).length, eur(b.total), label(b.mode), eur(b.deposit), b.balanceDue, eur(paidCents(b)), eur(refunded(b)), b.cancelledAt, b.cancelReason])) },
      { name: 'Passengers', rows: [['Booking', 'Departure', 'Name', 'Seat', 'ID type', 'ID number', 'ID country', 'ID expiry', 'Active']]
        .concat(pass.map(({ b, p }) => [b.ref, D().tripBy(b.trip).date, p.name, p.seat, label(p.id_type), p.id_number, p.id_country, p.id_expiry, b.status === 'cancelled' ? 'no' : 'yes'])) },
      { name: 'Pets', rows: [['Booking', 'Departure', 'Pet', 'Species', 'Breed', 'Size', 'Pet bay', 'Bay size', 'Owner', 'Active']]
        .concat([].concat.apply([], pass.map(({ b, p }) => p.pets.map((d) => [b.ref, D().tripBy(b.trip).date, d.name, d.species || 'pet', d.breed, d.size, d.kennel, d.kennelSize, p.name, b.status === 'cancelled' ? 'no' : 'yes'])))) },
      { name: 'Accounts', rows: [['Name', 'Email', 'Phone', 'Bookings']]
        .concat((db.accounts || []).map((a) => [a.name, a.email, a.phone, bk.filter((b) => String(b.email).toLowerCase() === String(a.email).toLowerCase()).length])) },
      { name: 'Enquiries', rows: [['Reference', 'Received', 'Status', 'Name', 'Email', 'Topic', 'Message', 'Staff note']]
        .concat((db.enquiries || []).map((e) => [e.ref, e.created, ENQ_LABEL[e.status] || e.status, e.name, e.email, e.topic, e.message, e.note])) },
      { name: 'Emails', rows: [['Reference', 'Date', 'Direction', 'From', 'To', 'Subject', 'Message']]
        .concat((db.emails || []).filter((m) => !m.dismissed).map((m) => [m.ref || '(not filed)', m.at, m.dir === 'in' ? 'From customer' : 'From us', m.from, m.to, m.subject, m.body])) },
      { name: 'Documents', rows: [['Booking', 'Pet', 'Document', 'File', 'Uploaded', 'Status', 'Note']]
        .concat(allDocs().map(({ d, b }) => [b.ref, petName(b, d.pet), typeLabel(d.type), d.file, d.uploaded, d.replacedBy ? 'Replaced' : DOC_LABEL[d.status] || d.status, d.note])) },
      { name: 'Refunds', rows: [['Booking', 'Customer', 'Amount (EUR)', 'Reason', 'Status', 'Recorded', 'How paid']]
        .concat([].concat.apply([], bk.map((b) => (b.refunds || []).map((r) => [b.ref, b.name, eur(r.amount), r.reason, REFUND_LABEL[r.status], r.created, r.note])))) },
      { name: 'Departures', rows: [['Code', 'Date', 'From', 'To', 'Status', 'Seats sold', 'Pet bays sold']]
        .concat(D().trips().map((t) => { const tk = D().takenFor(t.code); return [t.code, t.date, t.origin, t.destination, t.status || 'open', tk.seats.size, tk.kennels.size]; })) },
    ];
  }
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
  function download(name, bytes, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  // The demo keeps everything in this browser's localStorage under ct_demo_* keys.
  const demoKeys = () => Object.keys(localStorage).filter((k) => k.startsWith('ct_demo'));

  function viewData(q) {
    const counts = sheets().map((s) => `<tr><td class="num">${s.rows.length - 1}</td><td>${s.name}</td></tr>`).join('');
    shell('data', 'Export and backup', `<h1>Export and backup</h1>
      ${q.restored ? `<div class="alert alert-ok" role="status">${D().esc(q.restored)}</div>` : ''}
      <div id="data-msg"></div>
      <section class="card"><h2>Export to Excel</h2>
        <p>One Excel file with a sheet for each list below. Account passwords are never included.</p>
        <table class="adm-todo"><tbody>${counts}</tbody></table>
        <p><button class="btn" type="button" id="dl-xlsx">Download Excel file</button></p></section>
      <section class="card"><h2>Back up</h2>
        <p>Downloads everything (bookings, accounts, enquiries, documents, refunds and the schedule) as one backup file. Keep it somewhere safe; it holds customers' personal details.</p>
        <p><button class="btn" type="button" id="dl-backup">Download backup</button></p></section>
      <section class="card"><h2>Restore</h2>
        <p>Replaces all current data with the data in a backup file. Download a backup first if you might want today's data back.</p>
        <form class="inline" id="restore">
          <label>Backup file <input type="file" name="backup" accept=".json,application/json" required></label>
          <label><input type="checkbox" name="confirm" value="yes" required> I understand this replaces the current data</label>
          <button class="btn btn-danger" type="submit">Restore</button></form></section>`);
    document.getElementById('dl-xlsx').addEventListener('click', () => download(`companion-travel-${stamp()}.xlsx`, window.CTXlsx.build(sheets()), window.CTXlsx.MIME));
    document.getElementById('dl-backup').addEventListener('click', () => {
      const data = { format: FORMAT, version: 1, demo: true, created_at: new Date().toISOString(), storage: {} };
      demoKeys().forEach((k) => { data.storage[k] = localStorage.getItem(k); });
      download(`companion-travel-demo-backup-${stamp()}.json`, JSON.stringify(data), 'application/json');
    });
    document.getElementById('restore').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = (t) => { document.getElementById('data-msg').innerHTML = `<div class="alert" role="alert">${D().esc(t)}</div>`; };
      const file = new FormData(e.target).get('backup');
      let data;
      try { data = JSON.parse(await file.text()); } catch (err) { return msg('This is not a Companion Travel backup file.'); }
      if (!data || data.format !== FORMAT) return msg('This is not a Companion Travel backup file.');
      if (!data.storage) return msg('This backup is from the real booking system. It can be restored there, not in this demo.');
      if (!window.confirm('Replace all current demo data with this backup?')) return;
      demoKeys().forEach((k) => localStorage.removeItem(k));
      Object.entries(data.storage).forEach(([k, v]) => { if (k.startsWith('ct_demo') && typeof v === 'string') localStorage.setItem(k, v); });
      const n = (() => { try { return JSON.parse(data.storage.ct_demo_v2 || '{}').bookings.length; } catch (err) { return 0; } })();
      location.hash = `#/admin/data?restored=${encodeURIComponent(`Restored the backup from ${fmtWhen(data.created_at)}: ${n} bookings.`)}`;
      location.reload();
    });
  }

  // ---------- Schedule (only until demo.js has its own schedule screen) ----------
  function viewScheduleFallback() {
    shell('schedule', 'Schedule', `<h1>Schedule</h1><div class="card"><ul class="adm-list">${D().trips().map((t) => `<li><div><strong>${D().fmtDate(t.date)}</strong> ${D().esc(t.origin)} → ${D().esc(t.destination)}<br><small>${D().points(t).map((p) => D().esc(p.location)).join(' · ')}</small></div></li>`).join('')}</ul>
      <p class="hint">Editing the schedule is coming to this demo shortly.</p></div>`);
  }

  window.CTDemoAdmin = function (parts, q) {
    seed();
    seedEmails();
    // The server sends reminder emails hourly; the demo checks whenever the console opens.
    if (D().remindersDue) D().remindersDue();
    switch (parts[0]) {
      case 'bookings': return viewBookings(q);
      case 'booking': return viewBooking(parts[1]);
      case 'outstanding': return viewOutstanding(q);
      case 'documents': return viewDocuments(q);
      case 'enquiries': return viewEnquiries(q);
      case 'enquiry': return viewEnquiry(parts[1]);
      case 'refunds': return viewRefunds(q);
      case 'data': return viewData(q);
      case 'schedule': return viewScheduleFallback();
      default: return viewDashboard();
    }
  };
  // demo.js draws the Schedule screens inside the same console layout.
  window.CTDemoAdmin.shell = shell;
  window.CTDemoAdmin.seed = seed;
})();
