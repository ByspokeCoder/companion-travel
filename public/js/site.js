// On the static GitHub Pages copy there is no booking server, so links to server
// pages open the in-browser booking demo (demo/) or the contact page instead.
(function () {
  if (!(/\.github\.io$/.test(location.hostname) || location.protocol === 'file:')) return;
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
      demo.innerHTML = '<p class="book-msg">Thanks, we have your enquiry and will reply within one working day.</p>';
    });
  }
})();
