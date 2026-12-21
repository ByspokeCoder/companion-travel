// On the static GitHub Pages copy there is no booking server, so links to server
// pages open the in-browser booking demo (demo/) or the contact page instead.
// The Pages copy is served at www.companiontravel.co.uk (Andrew, 19 Dec 2026) and at github.io.
// When the booking server goes live on companiontravel.co.uk, take the domain out of this test
// and the same one in book-search.js.
(function () {
  if (!(/(\.github\.io|(^|\.)companiontravel\.co\.uk)$/.test(location.hostname) || location.protocol === 'file:')) return;
  var map = [
    [/^\/(book|trips)(\/.*)?$/, 'demo/#/book'],
    [/^\/(account|booking|documents)(\/.*)?$/, 'demo/#/account'],
    [/^\/enquire(\/.*)?$/, 'contact.html#enquiry']
  ];
  var links = document.querySelectorAll('a[href^="/"]');
  for (var i = 0; i < links.length; i++) {
    var href = links[i].getAttribute('href'), path = href.split(/[?#]/)[0];
    // A search link such as /book?from=Malaga&to=Maidstone keeps its search in the demo.
    var query = /^\/book$/.test(path) && href.indexOf('?') >= 0 ? '?' + href.split('?')[1] : '';
    for (var j = 0; j < map.length; j++) if (map[j][0].test(path)) { links[i].setAttribute('href', map[j][1] + query); break; }
  }
  // Contact page: show the demo enquiry form in place of the server form link.
  var demo = document.getElementById('enquiry');
  if (demo) {
    demo.hidden = false;
    var cta = document.getElementById('enquiry-cta'); if (cta) cta.hidden = true;
    demo.addEventListener('submit', function (e) {
      e.preventDefault();
      // Saved in this browser's demo data, so it shows in the demo admin console with its reference
      // (EQ-..., or the booking's CT-... reference if it matches a demo booking made with this email).
      var f = new FormData(demo), ref = null;
      try {
        var db = JSON.parse(localStorage.getItem('ct_demo_v2') || '{}');
        db.bookings = db.bookings || []; db.enquiries = db.enquiries || []; db.emails = db.emails || [];
        var email = String(f.get('email') || '').trim().toLowerCase(), given = String(f.get('booking_ref') || '').trim().toUpperCase();
        var booking = db.bookings.filter(function (b) { return b.ref === given && String(b.email).toLowerCase() === email; })[0];
        var A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        ref = booking ? booking.ref : 'EQ-' + Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(6)), function (x) { return A[x % A.length]; }).join('');
        var now = new Date().toISOString(), name = String(f.get('name') || '').trim();
        var message = String(f.get('message') || '') + (f.get('pet') ? '\n\nPet: ' + f.get('pet') : '');
        db.enquiries.push({ id: Date.now(), ref: ref, name: name, email: email, topic: booking ? 'Booking a seat and kennel' : 'Something else', message: message, status: 'new', created: now, note: '' });
        db.emails.push({ id: Date.now() + 1, ref: ref, dir: 'out', from: 'bookings@companiontravel.co.uk', to: email, auto: true, at: now,
          subject: (booking ? 'Your booking ' : 'Your enquiry ') + ref + ': ' + (booking ? 'Booking a seat and kennel' : 'Something else'),
          body: 'Dear ' + name + ',\n\nThank you for getting in touch. Your reference is ' + ref + '. If you reply, please keep it in the subject line so your messages stay together.\n\nWe usually reply within one working day.\n\nCompanion Travel\nbookings@companiontravel.co.uk' });
        localStorage.setItem('ct_demo_v2', JSON.stringify(db));
      } catch (err) { /* private browsing: just say thanks */ }
      demo.innerHTML = '<p class="book-msg">Thanks, we have your enquiry and will reply within one working day.' +
        (ref ? ' Your reference is <strong>' + ref + '</strong>. We email you a copy, and if you write to us about it, please keep ' + ref + ' in the subject line.</p>' +
          '<p class="small">Demo: no email is sent. Staff can see this enquiry in the <a href="demo/#/admin/enquiries">demo admin console</a>.' : '') + '</p>';
    });
  }
})();
