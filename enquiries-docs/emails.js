'use strict';
// Email conversations filed by reference (Andrew, 2026-12-21: "The booking reference can
// track the conversation and record it").
//
// - Every enquiry has a reference: the customer's booking reference (CT-XXXXXX) when they
//   give one that matches their email, otherwise its own (EQ-XXXXXX).
// - Every email we send carries that reference in the subject, so replies keep it.
// - The server reads the bookings@ mailbox's Inbox and Sent folders (mailbox.js), finds the
//   reference in each email's subject (or body, or the email it replies to) and files it
//   against the enquiry and the booking. Replies written in Outlook are picked up from Sent.
// - A customer email about a booking that has no enquiry yet starts one, and a customer
//   reply puts a replied or closed enquiry back to "Needs a reply".
// - Emails with no reference wait in "Unmatched emails" for staff to file or dismiss.

const crypto = require('node:crypto');
const { esc } = require('./views');

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // same as booking references (no 0/O/1/I)
const REF_RE = /\b(CT|EQ)-([A-HJ-NP-Z2-9]{6})\b/i;
const findReference = (...texts) => {
  for (const t of texts) { const m = REF_RE.exec(String(t || '')); if (m) return `${m[1]}-${m[2]}`.toUpperCase(); }
  return null;
};
const ENQUIRY_STATUS = { new: 'Needs a reply', in_progress: 'Replied', closed: 'Closed' };
const EMAIL_TOPIC = 'Email about a booking'; // enquiries started by an email rather than the form

/** Splits an email into what was written and the quoted earlier messages below it. */
function splitQuoted(text) {
  const s = String(text || '').replace(/\r\n/g, '\n').trim();
  const m = /^(On .{5,200}wrote:\s*$|-{2,}\s*Original Message\s*-{2,}|From: .+$|_{8,}|>.*$)/im.exec(s);
  if (!m || m.index === 0) return { main: s, quoted: '' };
  return { main: s.slice(0, m.index).trim(), quoted: s.slice(m.index).trim() };
}

const when = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? esc(iso) : esc(d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }));
};

function createEmails({ db, mailbox = null, log = (...a) => console.log('[emails]', ...a) }) {
  const q = {
    byMessageId: db.prepare('SELECT * FROM email_messages WHERE message_id = ?'),
    insert: db.prepare(`INSERT INTO email_messages (message_id, direction, reference, enquiry_id, booking_id, from_addr, from_name, to_addr, cc_addr,
      subject, body, in_reply_to, sent_at, source, internal) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    enquiry: db.prepare('SELECT * FROM enquiries WHERE id = ?'),
    enquiryByRef: db.prepare('SELECT * FROM enquiries WHERE reference = ? ORDER BY id DESC LIMIT 1'),
    openEnquiriesFrom: db.prepare("SELECT * FROM enquiries WHERE lower(email) = lower(?) AND status != 'closed' ORDER BY id DESC"),
    bookingByRef: db.prepare('SELECT * FROM bookings WHERE reference = ? COLLATE NOCASE'),
    booking: db.prepare('SELECT * FROM bookings WHERE id = ?'),
    setStatus: db.prepare("UPDATE enquiries SET status = ?, updated_at = datetime('now') WHERE id = ?"),
    newEnquiry: db.prepare(`INSERT INTO enquiries (name, email, topic, message, reference, booking_id, status) VALUES (?,?,?,?,?,?,'new')`),
    link: db.prepare('UPDATE email_messages SET reference = ?, enquiry_id = ?, booking_id = ? WHERE id = ?'),
    dismiss: db.prepare('UPDATE email_messages SET dismissed = 1 WHERE id = ?'),
    message: db.prepare('SELECT * FROM email_messages WHERE id = ?'),
    unmatched: db.prepare(`SELECT * FROM email_messages WHERE direction = 'in' AND enquiry_id IS NULL AND booking_id IS NULL
      AND dismissed = 0 AND internal = 0 ORDER BY sent_at DESC LIMIT 200`),
    forEnquiry: db.prepare('SELECT * FROM email_messages WHERE enquiry_id = ? AND internal = 0 ORDER BY sent_at, id'),
    forBooking: db.prepare('SELECT * FROM email_messages WHERE (booking_id = ? OR reference = ?) AND internal = 0 ORDER BY sent_at, id'),
    lastIn: db.prepare("SELECT * FROM email_messages WHERE direction = 'in' AND (enquiry_id = ? OR booking_id = ?) AND internal = 0 ORDER BY sent_at DESC, id DESC LIMIT 1"),
    sync: db.prepare('SELECT * FROM email_sync WHERE folder = ?'),
    saveSync: db.prepare(`INSERT INTO email_sync (folder, uid_validity, last_uid, checked_at, error) VALUES (?,?,?,datetime('now'),?)
      ON CONFLICT(folder) DO UPDATE SET uid_validity = excluded.uid_validity, last_uid = excluded.last_uid, checked_at = excluded.checked_at, error = excluded.error`),
  };
  const ours = (addr) => !!mailbox && String(addr || '').toLowerCase() === mailbox.address;

  function newEnquiryReference() {
    let r;
    do { r = 'EQ-' + Array.from(crypto.randomBytes(6), (b) => REF_ALPHABET[b % REF_ALPHABET.length]).join(''); }
    while (q.enquiryByRef.get(r));
    return r;
  }

  /** Which enquiry and booking an email belongs to. May start an enquiry for a customer email about a booking. */
  function resolve({ ref, direction, fromAddr, fromName, text, inReplyTo }) {
    if (!ref && inReplyTo) { const parent = q.byMessageId.get(inReplyTo); if (parent && parent.reference) ref = parent.reference; }
    let enquiry = null, booking = null;
    if (ref && ref.startsWith('EQ-')) {
      enquiry = q.enquiryByRef.get(ref);
      if (enquiry && enquiry.booking_id) booking = q.booking.get(enquiry.booking_id);
    } else if (ref) {
      booking = q.bookingByRef.get(ref) || null;
      enquiry = q.enquiryByRef.get(ref) || null;
      if (booking && !enquiry && direction === 'in') {
        const id = Number(q.newEnquiry.run(fromName || booking.customer_name || fromAddr, String(fromAddr || '').toLowerCase(), 'email',
          splitQuoted(text).main.slice(0, 4000) || '(no message)', booking.reference, booking.id).lastInsertRowid);
        enquiry = q.enquiry.get(id);
      }
    }
    // No reference: a customer with exactly one open enquiry is almost certainly writing about it.
    if (!enquiry && !booking && direction === 'in' && fromAddr) {
      const open = q.openEnquiriesFrom.all(fromAddr);
      if (open.length === 1) { enquiry = open[0]; if (enquiry.booking_id) booking = q.booking.get(enquiry.booking_id); }
    }
    return { ref: enquiry ? enquiry.reference : booking ? booking.reference : ref, enquiry, booking };
  }

  // A customer email means the enquiry needs a reply; our reply means it has one.
  function touch(enquiry, direction) {
    if (!enquiry) return;
    if (direction === 'in' && enquiry.status !== 'new') q.setStatus.run('new', enquiry.id);
    if (direction === 'out' && enquiry.status === 'new') q.setStatus.run('in_progress', enquiry.id);
  }

  /**
   * Files one email. m: { messageId, direction?, from: { address, name }, to, cc, subject, text, date, inReplyTo, source, internal }.
   * Returns the stored row, or null for a duplicate or an email of ours that isn't about a customer.
   */
  function record(m) {
    if (m.messageId && q.byMessageId.get(m.messageId)) return null;
    const fromAddr = String(m.from?.address || '').toLowerCase();
    const direction = m.direction || (ours(fromAddr) ? 'out' : 'in');
    const text = String(m.text || '').slice(0, 50000);
    const found = findReference(m.subject) || findReference(splitQuoted(text).main) || findReference(text);
    const { ref, enquiry, booking } = resolve({ ref: found, direction, fromAddr, fromName: m.from?.name, text, inReplyTo: m.inReplyTo });
    if (direction === 'out' && !enquiry && !booking) return null; // other emails we send are none of the console's business
    const r = q.insert.run(m.messageId || `local-${crypto.randomUUID()}`, direction, ref || null, enquiry?.id ?? null, booking?.id ?? null,
      fromAddr || null, m.from?.name || null, m.to || null, m.cc || null, String(m.subject || '').slice(0, 300), text,
      m.inReplyTo || null, m.date || new Date().toISOString(), m.source || 'mailbox', m.internal ? 1 : 0);
    if (!m.internal) touch(enquiry, direction);
    return q.message.get(Number(r.lastInsertRowid));
  }

  /** Sends from the bookings@ mailbox and files the email. Returns the row, or null if no mailbox is connected. */
  async function send({ to, subject, text, ref, replyTo, internal = false, source = 'console' }) {
    if (ref && !findReference(subject)) subject = `${subject} [${ref}]`;
    if (!mailbox) { log(`not sent (no mailbox connected): to ${to}: ${subject}`); return null; }
    const { enquiry, booking } = ref ? resolve({ ref, direction: 'out' }) : {};
    const last = !internal && (enquiry || booking) ? q.lastIn.get(enquiry?.id ?? -1, booking?.id ?? -1) : null;
    const { messageId } = await mailbox.send({ to, replyTo, subject, text, inReplyTo: last?.message_id, references: last?.message_id });
    return record({ messageId, direction: 'out', from: { address: mailbox.address, name: 'Companion Travel' }, to, subject, text,
      date: new Date().toISOString(), inReplyTo: last?.message_id, source, internal });
  }

  /** The email a customer gets when their enquiry arrives, plus a copy in the bookings@ inbox for staff. */
  async function enquiryReceived(e, topicLabel) {
    const subject = `${e.booking_id ? 'Your booking' : 'Your enquiry'} ${e.reference}: ${topicLabel}`;
    const ack = `Dear ${e.name},\n\nThank you for getting in touch. Your reference is ${e.reference}. If you reply, please keep it in the subject line so your messages stay together.\n\n`
      + `We usually reply within one working day.\n\nYour message:\n${e.message}\n\nCompanion Travel\nbookings@companiontravel.co.uk`;
    const sent = [];
    try { sent.push(await send({ to: e.email, subject, text: ack, ref: e.reference, source: 'system' })); } catch (err) { log('could not send the enquiry acknowledgement:', err.message); }
    if (mailbox) {
      const alert = `New enquiry ${e.reference} from ${e.name} <${e.email}>${e.phone ? `, ${e.phone}` : ''}.\n\n${e.message}\n\n`
        + `Reply to this email in Outlook: it goes to the customer and is filed against ${e.reference} in the admin console.`;
      try { sent.push(await send({ to: mailbox.address, replyTo: e.email, subject, text: alert, ref: e.reference, internal: true, source: 'system' })); } catch (err) { log('could not send the staff alert:', err.message); }
    }
    return sent.filter(Boolean);
  }

  // ---------- Reading the mailbox ----------
  let running = null;
  async function sync() {
    if (!mailbox) return { added: 0, error: 'No mailbox connected' };
    if (running) return running;
    running = (async () => {
      let added = 0, error = null;
      // Read both folders first, then file oldest first, so the latest email decides the enquiry's status.
      const batch = [], states = [];
      for (const folder of ['inbox', 'sent']) {
        const st = q.sync.get(folder) || {};
        try {
          const res = await mailbox.fetchFolder(folder, { uidValidity: st.uid_validity, lastUid: st.last_uid || 0 });
          // Our own alerts to bookings@ arrive in the Inbox too: those are already filed by Message-ID.
          for (const m of res.messages) batch.push({ ...m, direction: folder === 'sent' || ours(m.from?.address) ? 'out' : 'in', source: 'mailbox' });
          states.push([folder, res.uidValidity != null ? String(res.uidValidity) : null, res.lastUid || 0]);
        } catch (e) {
          error = `${folder}: ${e.message}`;
          q.saveSync.run(folder, st.uid_validity ?? null, st.last_uid || 0, e.message.slice(0, 300));
          log('mailbox check failed', error);
        }
      }
      batch.sort((x, y) => String(x.date).localeCompare(String(y.date)));
      for (const m of batch) if (record(m)) added++;
      for (const [folder, v, uid] of states) q.saveSync.run(folder, v, uid, null);
      return { added, error };
    })();
    try { return await running; } finally { running = null; }
  }
  let timer = null;
  function start(minutes = 2) {
    if (!mailbox || timer) return;
    timer = setInterval(() => sync().catch((e) => log(e.message)), Math.max(1, minutes) * 60e3);
    timer.unref?.();
    setTimeout(() => sync().catch((e) => log(e.message)), 2000).unref?.();
  }
  const stop = () => { clearInterval(timer); timer = null; };

  // ---------- Staff actions on unmatched emails ----------
  function fileUnder(id, ref) {
    const m = q.message.get(id);
    ref = findReference(ref);
    if (!m || !ref) return false;
    const r = resolve({ ref, direction: m.direction, fromAddr: m.from_addr, fromName: m.from_name, text: m.body });
    if (!r.enquiry && !r.booking) return false;
    q.link.run(r.ref, r.enquiry?.id ?? null, r.booking?.id ?? null, id);
    touch(r.enquiry, m.direction);
    return r;
  }
  function startEnquiry(id) {
    const m = q.message.get(id);
    if (!m) return null;
    const ref = newEnquiryReference();
    const eid = Number(q.newEnquiry.run(m.from_name || m.from_addr, m.from_addr, 'email', splitQuoted(m.body).main.slice(0, 4000) || m.subject || '(no message)', ref, null).lastInsertRowid);
    q.link.run(ref, eid, null, id);
    return q.enquiry.get(eid);
  }

  // ---------- Views (plain admin look) ----------
  const status = () => {
    const rows = db.prepare('SELECT * FROM email_sync').all();
    return { connected: !!mailbox, address: mailbox?.address, checkedAt: rows.map((r) => r.checked_at).filter(Boolean).sort().pop() || null, errors: rows.filter((r) => r.error) };
  };
  const mailboxLine = (back) => {
    const s = status();
    if (!s.connected) return `<p class="muted">The bookings@ mailbox isn't connected yet, so emails aren't read or sent from here. Once the server is hosted, set MAIL_USER and MAIL_PASSWORD (see docs/email.md). Until then, use "Reply in Outlook".</p>`;
    return `<form method="post" action="/admin/emails/check" class="inline"><input type="hidden" name="back" value="${esc(back)}">
      <span class="muted">Mailbox ${esc(s.address)} · checked ${s.checkedAt ? when(s.checkedAt.replace(' ', 'T') + 'Z') : 'not yet'}${s.errors.length ? ` · <strong>last check failed: ${esc(s.errors[0].error)}</strong>` : ''}</span>
      <button type="submit">Check now</button></form>`;
  };
  function thread(rows, opening) {
    const items = rows.map((m) => {
      const { main, quoted } = splitQuoted(m.body);
      const who = m.direction === 'in' ? `From ${esc(m.from_name ? `${m.from_name} <${m.from_addr}>` : m.from_addr)}` : `From us to ${esc(m.to_addr)}`;
      return `<li class="email email-${m.direction}"><p class="email-head"><strong>${m.direction === 'in' ? 'Customer' : 'Us'}</strong> · ${when(m.sent_at)} · ${who}</p>
        <p class="email-subject">${esc(m.subject)}</p><div class="email-body">${esc(main || '(no text)')}</div>
        ${quoted ? `<details><summary>Earlier messages quoted in this email</summary><div class="email-body muted">${esc(quoted)}</div></details>` : ''}</li>`;
    });
    if (opening) items.unshift(`<li class="email email-in"><p class="email-head"><strong>Customer</strong> · ${when(opening.at)} · sent with the website enquiry form</p><div class="email-body">${esc(opening.message)}</div></li>`);
    return items.length ? `<ol class="email-thread">${items.join('')}</ol>` : '<p class="muted">No emails yet.</p>';
  }
  function replyForm({ ref, to, subject, back, send = true }) {
    const subj = /^re:/i.test(subject || '') ? subject : `Re: ${subject || `Your booking ${ref}`}`;
    const withRef = findReference(subj) ? subj : `${subj} [${ref}]`;
    const outlook = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(withRef)}`;
    if (!send) return `<p class="muted">This is a record of the conversation in Outlook: emails with ${esc(ref)} in the subject are filed here automatically. <a href="${esc(outlook)}">Email the customer in Outlook</a></p>`;
    return `<h3>Reply</h3>
      ${mailbox ? `<form method="post" action="/admin/emails/send" class="email-reply">
        <input type="hidden" name="ref" value="${esc(ref)}"><input type="hidden" name="back" value="${esc(back)}">
        <label>To<input name="to" type="email" required value="${esc(to)}"></label>
        <label>Subject<input name="subject" required maxlength="250" value="${esc(withRef)}"></label>
        <label>Message<textarea name="text" rows="8" required maxlength="20000"></textarea></label>
        <button type="submit">Send from ${esc(mailbox.address)}</button></form>` : ''}
      <p><a href="${esc(outlook)}">Reply in Outlook</a> <span class="muted">(opens a new email with ${esc(ref)} in the subject. Keep the reference in the subject and the reply is filed here automatically.)</span></p>`;
  }
  function enquiryPanel(e, back) {
    const rows = q.forEnquiry.all(e.id);
    const lastSubject = rows.length ? rows[rows.length - 1].subject : '';
    return `<h2>Emails</h2>${mailboxLine(back)}
      ${thread(rows, e.topic === 'email' ? null : { at: String(e.created_at).replace(' ', 'T') + 'Z', message: e.message })}
      ${replyForm({ ref: e.reference, to: e.email, subject: lastSubject || `Your enquiry ${e.reference}`, back })}`;
  }
  function bookingPanel(b) {
    if (!b) return '';
    const rows = q.forBooking.all(b.id, b.reference);
    const enq = db.prepare('SELECT id, reference, status, created_at FROM enquiries WHERE booking_id = ? OR reference = ? ORDER BY id DESC').all(b.id, b.reference);
    const back = `/admin/bookings/${b.reference}`;
    return `<div class="card" id="emails"><h2>Emails</h2>
      ${enq.length ? `<p>Enquiries: ${enq.map((x) => `<a href="/admin/enquiries/${x.id}">${esc(x.reference)} from ${esc(String(x.created_at).slice(0, 10))}</a> (${esc(ENQUIRY_STATUS[x.status] || x.status)})`).join(', ')}</p>` : ''}
      ${rows.length ? thread(rows) : `<p class="muted">No emails about ${esc(b.reference)} yet.</p>`}
      ${replyForm({ ref: b.reference, to: b.customer_email, subject: rows.length ? rows[rows.length - 1].subject : `Your booking ${b.reference}`, back, send: false })}</div>`;
  }
  const lastEmail = (enquiryId) => db.prepare('SELECT direction, sent_at FROM email_messages WHERE enquiry_id = ? AND internal = 0 ORDER BY sent_at DESC, id DESC LIMIT 1').get(enquiryId);
  const countFor = (enquiryId) => db.prepare('SELECT COUNT(*) n FROM email_messages WHERE enquiry_id = ? AND internal = 0').get(enquiryId).n;

  return { REF_RE, findReference, splitQuoted, newEnquiryReference, record, send, enquiryReceived, sync, start, stop, fileUnder, startEnquiry,
    dismiss: (id) => q.dismiss.run(id), unmatched: () => q.unmatched.all(), status, mailboxLine, thread, enquiryPanel, bookingPanel, lastEmail, countFor, when, mailbox };
}

module.exports = { createEmails, findReference, splitQuoted, ENQUIRY_STATUS, EMAIL_TOPIC, REF_RE };
