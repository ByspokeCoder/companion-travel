// Step-by-step checkout (Andrew, 9 Dec 2026): the booking form shows one step at a time, like an
// airline checkout. Finished steps fold up to a one-line summary with an Edit link, later steps
// are listed below, locked, and open one by one as each step is confirmed (a list of dropdowns).
// Used by the booking page (routes/booking.js) and the GitHub Pages demo (public/demo/demo.js).
// Without JavaScript every step simply shows, in the same order, as one form.
//
// Markup: <section class="ck-step" data-step="journey|passengers|pets|details|payment">
//   <div class="ck-head"><span class="ck-num">1</span><div class="ck-titles"><h2>..</h2><p class="ck-sum"></p></div>
//   <button type="button" class="link ck-edit" hidden>Edit</button></div>
//   <div class="ck-body">..</div>
//   <div class="ck-actions" hidden><p class="ck-error" role="alert"></p><button type="button" class="btn ck-next">Continue</button></div>
// </section>
(function () {
  var SHORT = { journey: 'Journey', passengers: 'Travellers', pets: 'Pets', details: 'Your details', payment: 'Payment' };
  function arr(x) { return Array.prototype.slice.call(x); }

  function mount(form) {
    if (!form || form.dataset.steps === 'on') return;
    form.dataset.steps = 'on';
    form.classList.add('steps-on');
    // Each step checks its own fields, so the browser mustn't block the final submit over a field in a folded step.
    form.noValidate = true;
    var steps = arr(form.querySelectorAll('.ck-step'));
    if (!steps.length) return;
    var done = {}, cur = 0;
    var name = function (s) { return s.dataset.step; };
    var title = function (s) { var h = s.querySelector('.ck-head h2'); return h ? h.textContent : ''; };

    // ---------- Reading the form ----------
    function passengers() { return arr(form.querySelectorAll('fieldset.passenger')).filter(function (fs) { return !fs.hidden; }); }
    function field(scope, re) { return arr(scope.querySelectorAll('input, select')).filter(function (x) { return re.test(x.name || ''); })[0]; }
    function pets() {
      var out = [];
      passengers().forEach(function (fs) {
        arr(fs.querySelectorAll('.pet-slot')).forEach(function (slot) {
          if (slot.hidden) return;
          var n = field(slot, /_d\d_name$/);
          out.push({ slot: slot, name: n ? n.value.trim() : '', owner: fs });
        });
      });
      return out;
    }
    function paxName(fs) { return [field(fs, /^p\d+_first$/), field(fs, /^p\d+_last$/)].map(function (x) { return x ? x.value.trim() : ''; }).filter(Boolean).join(' '); }
    function namedPets() { return pets().filter(function (p) { return p.name; }); }
    function bayText(p) {
      var b = p.slot.querySelector('.bay-select');
      return b && b.value ? b.value : 'automatic bay';
    }
    function skipped(s) { return name(s) === 'pets' && !namedPets().length; }
    function visible() { return steps.filter(function (s) { return !skipped(s); }); }

    function validate(s) {
      switch (name(s)) {
        case 'journey': {
          if (form.classList.contains('journey-pending')) return 'Please choose where you join, your date and where you leave.';
          var f = form.querySelector('#from_stop'), t = form.querySelector('#to_stop');
          if (f && t && f.selectedOptions[0] && t.selectedOptions[0] && Number(t.selectedOptions[0].dataset.i) <= Number(f.selectedOptions[0].dataset.i)) return 'Please choose a leaving stop after your joining stop.';
          return null;
        }
        case 'passengers': {
          var list = passengers();
          for (var i = 0; i < list.length; i++) {
            var fs = list[i], fn = field(fs, /^p\d+_first$/), ln = field(fs, /^p\d+_last$/), seat = field(fs, /^p\d+_seat$/);
            var who = paxName(fs) || 'passenger ' + (i + 1);
            if (!fn || !fn.value.trim()) { if (fn) fn.focus(); return 'Please enter a first name for passenger ' + (i + 1) + ', or remove them.'; }
            if (!ln || !ln.value.trim()) { ln && ln.focus(); return 'Please enter a last name for ' + fn.value.trim() + '.'; }
            if (!seat || !seat.value) return 'Please choose a seat for ' + who + '. Click a seat on the map or pick one from the list.';
          }
          var ps = pets();
          for (var j = 0; j < ps.length; j++) {
            var p = ps[j], sz = p.slot.querySelector('.dog-size'), sp = field(p.slot, /_species$/), br = field(p.slot, /_breed$/);
            if (!p.name) { var nb = field(p.slot, /_d\d_name$/); if (nb) nb.focus(); return 'Please enter your pet\'s name, or remove that pet.'; }
            if (sz && !sz.value) { sz.focus(); return 'Please choose ' + p.name + '\'s weight. It sets the price and the size of the bay.'; }
            if (sp && sp.value === 'other' && br && !br.value.trim()) { br.focus(); return 'Please tell us what kind of animal ' + p.name + ' is.'; }
          }
          return null;
        }
        case 'pets': {
          var docs = form.querySelector('#pet-docs'), ack = form.querySelector('#docs_ack');
          if (docs && !docs.hidden && ack && !ack.checked) return 'Please read your pet\'s travel document requirements and tick the box to confirm you understand them.';
          return null;
        }
        case 'details': {
          var email = s.querySelector('input[type="email"]');
          if (email) {
            var v = email.value.trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { email.focus(); return 'Please enter a valid email address.'; }
          }
          var mode = s.querySelector('input[name="account_mode"]:checked'), pw = s.querySelector('input[type="password"]');
          if (mode && mode.value === 'create' && pw && pw.value.length < Number(pw.getAttribute('minlength') || 8)) {
            pw.focus(); return 'Please choose a password of at least ' + (pw.getAttribute('minlength') || 8) + ' characters, or continue as a guest.';
          }
          var tel = s.querySelector('input[type="tel"]'), cc = tel && s.querySelector('select[name="' + tel.name + '_cc"]');
          if (tel && tel.value.trim() && cc && window.CTPhone) {
            var r = window.CTPhone.normalize(cc.value, tel.value);
            if (!r.ok) { tel.focus(); return r.error; }
          }
          return null;
        }
      }
      return null;
    }

    function summary(s) {
      switch (name(s)) {
        case 'journey': {
          var f = form.querySelector('#from_stop'), t = form.querySelector('#to_stop'), d = form.querySelector('.jp-date');
          var when = '';
          if (d && /^\d{4}-\d{2}-\d{2}$/.test(d.value)) {
            when = new Date(d.value + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
          }
          return (f ? f.value : '') + ' → ' + (t ? t.value : '') + (when ? ', ' + when : '');
        }
        case 'passengers': {
          var people = passengers().map(function (fs) {
            var seat = field(fs, /^p\d+_seat$/);
            return paxName(fs) + (seat && seat.value ? ' (seat ' + seat.value + ')' : '');
          });
          var n = namedPets().length;
          return people.join(', ') + (n ? ' · ' + n + (n === 1 ? ' pet' : ' pets') : '');
        }
        case 'pets': {
          var docs = form.querySelector('#pet-docs');
          return namedPets().map(function (p) { return p.name + ': ' + bayText(p); }).join(', ') + (docs && !docs.hidden ? ' · Documents noted' : '');
        }
        case 'details': {
          var email = s.querySelector('input[type="email"]'), mode = s.querySelector('input[name="account_mode"]:checked');
          var signed = s.querySelector('.signed-in strong');
          if (signed) return 'Booking as ' + signed.textContent;
          return (mode && mode.value === 'create' ? 'Registering with ' : 'Guest, ') + (email ? email.value.trim() : '');
        }
      }
      return '';
    }

    // ---------- Pet chooser for the bay map: pick which pet you are choosing a bay for ----------
    var chips = form.querySelector('#ck-pets');
    function renderChips() {
      if (!chips) return;
      var list = namedPets();
      chips.innerHTML = '';
      list.forEach(function (p) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'ck-chip' + (p.slot.classList.contains('active-pet') ? ' on' : '');
        b.setAttribute('aria-pressed', p.slot.classList.contains('active-pet') ? 'true' : 'false');
        b.innerHTML = '<strong></strong> <small></small>';
        b.querySelector('strong').textContent = p.name;
        b.querySelector('small').textContent = bayText(p);
        b.addEventListener('click', function () {
          p.slot.click();
          form.dispatchEvent(new Event('change', { bubbles: true }));
        });
        chips.appendChild(b);
      });
    }

    function render() {
      var vis = visible();
      steps.forEach(function (s, i) {
        var skip = skipped(s), isCur = i === cur, isDone = !!done[name(s)] && !isCur;
        // Every step shows as a row in the list; later ones stay locked until the one before is confirmed.
        s.hidden = skip;
        s.classList.toggle('ck-open', isCur);
        s.classList.toggle('ck-done', isDone);
        s.classList.toggle('ck-locked', !isCur && !isDone);
        var head = s.querySelector('.ck-head');
        if (head) {
          head.setAttribute('aria-expanded', isCur ? 'true' : 'false');
          if (isDone) { head.setAttribute('role', 'button'); head.tabIndex = 0; } else { head.removeAttribute('role'); head.removeAttribute('tabindex'); }
          if (!isCur && !isDone) head.setAttribute('aria-disabled', 'true'); else head.removeAttribute('aria-disabled');
        }
        var num = s.querySelector('.ck-num'); if (num) num.textContent = isDone ? '✓' : String(vis.indexOf(s) + 1);
        var body = s.querySelector('.ck-body'); if (body) body.hidden = !isCur;
        var edit = s.querySelector('.ck-edit'); if (edit) { edit.hidden = !isDone; edit.setAttribute('aria-label', 'Edit ' + title(s)); }
        var sum = s.querySelector('.ck-sum'); if (sum) sum.textContent = isDone ? summary(s) : '';
        var act = s.querySelector('.ck-actions');
        if (act) act.hidden = !isCur || i === steps.length - 1;
      });
      renderChips();
      form.classList.toggle('ck-last', cur === steps.length - 1);
    }

    function showError(s, msg) {
      var e = s.querySelector('.ck-error');
      if (e) e.textContent = msg || '';
    }
    function scrollTo(s) {
      s.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    function open(i) {
      cur = i; render();
      showError(steps[i], '');
      scrollTo(steps[i]);
    }
    // Next step: the first later one that isn't finished, or no longer passes its checks.
    function next() {
      var s = steps[cur], err = validate(s);
      showError(s, err);
      if (err) return false;
      done[name(s)] = true;
      for (var i = cur + 1; i < steps.length; i++) {
        if (skipped(steps[i])) continue;
        if (i === steps.length - 1 || !done[name(steps[i])] || validate(steps[i])) { open(i); return true; }
      }
      return true;
    }

    steps.forEach(function (s, i) {
      var b = s.querySelector('.ck-next'); if (b) b.addEventListener('click', next);
      // A confirmed step's whole row opens it again, like a dropdown.
      var h = s.querySelector('.ck-head');
      if (h) {
        h.addEventListener('click', function (ev) { if (s.classList.contains('ck-done') && !ev.defaultPrevented) { ev.preventDefault(); open(i); } });
        h.addEventListener('keydown', function (ev) { if ((ev.key === 'Enter' || ev.key === ' ') && s.classList.contains('ck-done')) { ev.preventDefault(); open(i); } });
      }
    });
    // Enter key, or the phone's sticky Continue button: move on a step instead of submitting.
    document.addEventListener('submit', function (e) {
      if (e.target !== form) return;
      if (cur < steps.length - 1) { e.preventDefault(); e.stopImmediatePropagation(); next(); return; }
      // Final check before paying: send the customer back to any step that is no longer right.
      for (var i = 0; i < steps.length - 1; i++) {
        if (skipped(steps[i])) continue;
        var err = validate(steps[i]);
        if (err) { e.preventDefault(); e.stopImmediatePropagation(); done[name(steps[i])] = false; open(i); showError(steps[i], err); return; }
      }
    }, true);
    // Keep the summaries, the pet list and the skipped pets step up to date as things change.
    var pending = false;
    function later() { if (pending) return; pending = true; setTimeout(function () { pending = false; if (skipped(steps[cur])) next(); else render(); }, 0); }
    form.addEventListener('change', later);
    form.addEventListener('click', later);

    // Start at the first step that still needs something (a search already chose the journey).
    for (var i = 0; i < steps.length - 1; i++) {
      if (skipped(steps[i])) continue;
      if (validate(steps[i])) break;
      done[name(steps[i])] = true;
    }
    cur = Math.min(i, steps.length - 1);
    render();
  }

  window.CTSteps = { mount: mount };
})();
