# Enquiry emails, filed by reference

Every enquiry has a reference, and every email about it carries that reference in the subject:

- **CT-XXXXXX** when the customer has a booking (they type it on the enquiry form, and it must match the email they booked with).
- **EQ-XXXXXX** for an enquiry with no booking.

The server reads the **bookings@companiontravel.co.uk** mailbox (Namecheap Private Email) the same way Outlook does, over IMAP, every couple of minutes. It looks in the **Inbox** (customer emails) and **Sent** (your replies from Outlook) and files each email under the reference it finds in the subject. If a subject has no reference, it also checks the body and the email being replied to. So:

1. A customer sends the enquiry form. They get an email "Your enquiry EQ-ABC123: …" and you get a copy in the bookings@ inbox, with Reply-To set to the customer.
2. You reply in Outlook as normal (Reply keeps the reference in the subject). The reply is picked up from Sent and shown on the enquiry.
3. The customer's answer lands in the Inbox, is filed under the same reference, and puts the enquiry back to **Needs a reply**.
4. You set the enquiry to **Closed** in the console when it's sorted.

Other rules:

- An email that mentions a booking reference but has no enquiry yet starts one, linked to the booking.
- An email with no reference from a customer who has exactly one open enquiry is filed on that enquiry.
- Anything else waits under **Enquiries > Unmatched emails**, where you can file it under a reference, start a new enquiry from it, or dismiss it.
- The booking page in the console shows every email about that booking.
- You can also reply from the console. It sends through the mailbox's SMTP server and copies the email into Sent, so Outlook shows it too.
- When you email a customer first, from Outlook, put their reference in the subject (for example "Your booking CT-ABC123") and it is filed automatically.

## Turning it on (once the server is hosted)

Set these on the host (Render: the service's Environment page). Never put them in the repository.

| Variable | Value |
| --- | --- |
| `MAIL_USER` | `bookings@companiontravel.co.uk` |
| `MAIL_PASSWORD` | the mailbox password (the one Outlook uses) |
| `MAIL_IMAP_HOST` | optional, default `mail.privateemail.com` (port 993, SSL) |
| `MAIL_SMTP_HOST` | optional, default `mail.privateemail.com` (port 465, SSL) |
| `MAIL_POLL_MINUTES` | optional, default 2 |
| `MAIL_SYNC_DAYS` | optional, how far back the first check looks, default 14 |

Without `MAIL_USER` and `MAIL_PASSWORD` nothing is read or sent, and the console shows "Reply in Outlook" links that open a new email with the reference already in the subject.

Tip: a separate mailbox password is safer. If Namecheap offers an app password for Private Email, use that instead of the main one.
