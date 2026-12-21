'use strict';
// The bookings@ mailbox, reached the same way Outlook reaches it: IMAP to read the
// Inbox and Sent folders, SMTP to send. Andrew's mailbox is Namecheap Private Email
// (Andrew, 2026-12-21), so those are the defaults; any IMAP/SMTP mailbox works.
//
// Environment (set on the host, never in the repo):
//   MAIL_USER       the mailbox address, e.g. bookings@companiontravel.co.uk
//   MAIL_PASSWORD   its password (the same one Outlook uses)
//   MAIL_IMAP_HOST  default mail.privateemail.com (port 993, SSL)
//   MAIL_SMTP_HOST  default mail.privateemail.com (port 465, SSL)
//   MAIL_IMAP_PORT, MAIL_SMTP_PORT  only if the provider uses other ports
//   MAIL_SYNC_DAYS  how far back the first check looks (default 14)
//
// emails.js only needs this interface, so tests pass a fake one:
//   address
//   send({ to, cc, replyTo, subject, text, inReplyTo, references }) -> { messageId }
//   fetchFolder('inbox' | 'sent', { uidValidity, lastUid }) -> { uidValidity, lastUid, messages: [...] }

function mailboxFromEnv(env = process.env) {
  if (!env.MAIL_USER || !env.MAIL_PASSWORD) return null;
  return createMailbox({
    user: env.MAIL_USER,
    password: env.MAIL_PASSWORD,
    imapHost: env.MAIL_IMAP_HOST || 'mail.privateemail.com',
    imapPort: Number(env.MAIL_IMAP_PORT || 993),
    smtpHost: env.MAIL_SMTP_HOST || 'mail.privateemail.com',
    smtpPort: Number(env.MAIL_SMTP_PORT || 465),
    syncDays: Number(env.MAIL_SYNC_DAYS || 14),
    fromName: env.MAIL_FROM_NAME || 'Companion Travel',
  });
}

function createMailbox({ user, password, imapHost, imapPort = 993, smtpHost, smtpPort = 465, syncDays = 14, fromName = 'Companion Travel' }) {
  const { ImapFlow } = require('imapflow');
  const nodemailer = require('nodemailer');
  const MailComposer = require('nodemailer/lib/mail-composer');
  const { simpleParser } = require('mailparser');

  const auth = { user, pass: password };
  const smtp = nodemailer.createTransport({ host: smtpHost, port: smtpPort, secure: smtpPort === 465, auth });
  const imap = () => new ImapFlow({ host: imapHost, port: imapPort, secure: imapPort === 993, auth, logger: false });

  // The provider's own name for Sent ("Sent", "Sent Items", "INBOX.Sent"...), found by its \Sent flag.
  async function folderPath(client, kind) {
    if (kind === 'inbox') return 'INBOX';
    const list = await client.list();
    const sent = list.find((f) => f.specialUse === '\\Sent') || list.find((f) => /^(inbox[./])?sent( items| messages)?$/i.test(f.path));
    if (!sent) throw new Error('Could not find the Sent folder in the mailbox');
    return sent.path;
  }

  const addrs = (a) => (a && a.value ? a.value.map((x) => x.address).filter(Boolean).join(', ') : '');

  async function fetchFolder(kind, { uidValidity, lastUid = 0 } = {}) {
    const client = imap();
    await client.connect();
    try {
      const lock = await client.getMailboxLock(await folderPath(client, kind));
      try {
        const box = client.mailbox;
        const validity = String(box.uidValidity);
        // A new UIDVALIDITY means the folder was rebuilt: start again (Message-IDs stop duplicates).
        const from = validity === String(uidValidity || '') ? lastUid : 0;
        const query = from ? { uid: `${from + 1}:*` } : { since: new Date(Date.now() - syncDays * 864e5) };
        const messages = [];
        let maxUid = from;
        for await (const m of client.fetch(query, { uid: true, source: true }, { uid: true })) {
          if (m.uid <= from) continue; // "n:*" always returns the newest message, even if old
          maxUid = Math.max(maxUid, m.uid);
          const p = await simpleParser(m.source);
          messages.push({
            messageId: p.messageId || null,
            from: { address: p.from?.value?.[0]?.address || '', name: p.from?.value?.[0]?.name || '' },
            to: addrs(p.to), cc: addrs(p.cc),
            subject: p.subject || '',
            text: p.text || (p.html ? String(p.html).replace(/<[^>]+>/g, ' ') : ''),
            date: (p.date || new Date()).toISOString(),
            inReplyTo: p.inReplyTo || null,
          });
        }
        return { uidValidity: validity, lastUid: maxUid, messages };
      } finally { lock.release(); }
    } finally { await client.logout().catch(() => {}); }
  }

  async function send({ to, cc, replyTo, subject, text, inReplyTo, references }) {
    const mail = { from: { name: fromName, address: user }, to, cc, replyTo, subject, text, inReplyTo, references };
    const info = await smtp.sendMail(mail);
    // SMTP doesn't keep a copy, so file one in Sent: Outlook then shows it like any other reply.
    try {
      const raw = await new MailComposer({ ...mail, messageId: info.messageId }).compile().build();
      const client = imap();
      await client.connect();
      try { await client.append(await folderPath(client, 'sent'), raw, ['\\Seen']); } finally { await client.logout().catch(() => {}); }
    } catch (e) { console.warn('[emails] sent, but could not copy to the Sent folder:', e.message); }
    return { messageId: info.messageId };
  }

  return { address: user.toLowerCase(), send, fetchFolder, describe: `${user} (IMAP ${imapHost}, SMTP ${smtpHost})` };
}

module.exports = { mailboxFromEnv, createMailbox };
