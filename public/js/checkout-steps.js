// Step-by-step checkout (Andrew, 9 Dec 2026): the booking form shows one step at a time, like an
// airline checkout. Finished steps fold up to a one-line summary with an Edit link, later steps
// are listed below, locked, and open one by one as each step is confirmed (a list of dropdowns).
// Used by the booking page (routes/booking.js) and the GitHub Pages demo (public/demo/demo.js).
// Without JavaScript every step simply shows, in the same order, as one form.
//
// Markup: <section class="ck-step" data-step="journey|hotels|quote|passengers|pets|details|payment">
//   <div class="ck-head"><span class="ck-num">1</span><div class="ck-titles"><h2>..</h2><p class="ck-sum"></p></div>
//   <button type="button" class="link ck-edit" hidden>Edit</button></div>
//   <div class="ck-body">..</div>
//   <div class="ck-actions" hidden><p class="ck-error" role="alert"></p><button type="button" class="btn ck-next">Continue</button></div>
// </section>
(function () {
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
      return b && b.value ? b.value : 'random bay';
    }
    // The hotel step only shows when the journey includes an overnight stay (public/js/hotels.js).
    var HOT = window.CTHotels;
    function skipped(s) {
      if (name(s) === 'pets') return !namedPets().length;
      if (name(s) === 'hotels') return !HOT || !HOT.needed(form).length;
      return false;
    }
    function visible() { return steps.filter(function (s) { return !skipped(s); }); }

    // ---------- Quote: how many people and pets, with the price, before anyone types details ----------
    var quoteBox = form.querySelector('#ck-quote');
    var sets = arr(form.querySelectorAll('fieldset.passenger'));
    var maxPeople = quoteBox ? Number(quoteBox.dataset.maxPeople) || sets.length : sets.length;
    var maxPets = quoteBox ? Number(quoteBox.dataset.maxPets) || 2 : 2;
    var WEIGHT = { medium: '1–19 kg', large: '20–50 kg' };
    function clearEl(el) {
      arr(el.querySelectorAll('input, select')).forEach(function (x) {
        if (x.type === 'radio' || x.type === 'checkbox') x.checked = false;
        else if (x.tagName === 'SELECT') x.selectedIndex = 0; else x.value = '';
      });
    }
    // Counts from the form as it is (e.g. shown again after an error).
    var counts = { people: Math.max(1, passengers().length), medium: 0, large: 0 };
    pets().forEach(function (p) { var sz = p.slot.querySelector('.dog-size'); if (sz && sz.value === 'large') counts.large++; else if (sz && sz.value) counts.medium++; });
    // Show that many travellers, and spread the pets over them (20 to 50 kg first), each pet's weight set from the quote.
    function applyQuote() {
      var list = [];
      for (var a = 0; a < counts.large; a++) list.push('large');
      for (var b = 0; b < counts.medium; b++) list.push('medium');
      sets.forEach(function (fs, i) {
        var on = i < counts.people;
        if (!on && !fs.hidden) clearEl(fs);
        fs.hidden = !on;
        arr(fs.querySelectorAll('.pet-slot')).forEach(function (slot, j) {
          var k = j * counts.people + i, size = on && k < list.length ? list[k] : null;
          var sz = slot.querySelector('.dog-size');
          if (!size) { if (!slot.hidden) clearEl(slot); slot.hidden = true; return; }
          slot.hidden = false;
          if (sz) {
            sz.value = size; sz.classList.add('ck-locked-field'); sz.tabIndex = -1;
            sz.setAttribute('aria-readonly', 'true'); sz.title = 'Weight from your quote. Change it in Who\'s travelling.';
          }
        });
      });
      form.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function renderQuote() {
      if (!quoteBox) return;
      if (!quoteBox.firstChild) {
        var row = function (key, label, hint) {
          return '<div class="qty-row"><div class="qty-label"><strong>' + label + '</strong>' + (hint ? '<small>' + hint + '</small>' : '') + '</div>' +
            '<div class="qty"><button type="button" class="qty-btn" data-q="' + key + '" data-d="-1" aria-label="One fewer: ' + label + '">−</button>' +
            '<output data-qv="' + key + '" aria-live="polite"></output>' +
            '<button type="button" class="qty-btn" data-q="' + key + '" data-d="1" aria-label="One more: ' + label + '">+</button></div></div>';
        };
        quoteBox.innerHTML = row('people', 'People', 'Everyone travelling, adults and children') +
          row('medium', 'Pets 1–19 kg', '') + row('large', 'Pets 20–50 kg', '') +
          '<p class="hint qty-limit">Up to ' + maxPeople + ' people, each with up to ' + maxPets + ' pets.</p>' +
          '<h3 class="fare-head">Price</h3><table class="fare-lines"><tbody class="quote-lines"></tbody>' +
          '<tfoot><tr><th scope="row">Total</th><td class="num"><strong class="quote-total"></strong></td></tr></tfoot></table>' +
          '<p class="hint">Happy with the price so far? Continue to the next step.</p>';
        quoteBox.addEventListener('click', function (e) {
          var b = e.target.closest('.qty-btn'); if (!b) return;
          var key = b.dataset.q, d = Number(b.dataset.d), c = counts;
          if (key === 'people') c.people = Math.min(maxPeople, Math.max(1, c.people + d));
          else c[key] = Math.max(0, c[key] + d);
          // No more pets than the travellers can bring.
          var over = c.medium + c.large - c.people * maxPets;
          while (over-- > 0) { if (key === 'large' && c.medium) c.medium--; else if (key === 'medium' && c.large) c.large--; else if (c.medium) c.medium--; else c.large--; }
          applyQuote();
        });
      }
      ['people', 'medium', 'large'].forEach(function (k) { quoteBox.querySelector('[data-qv="' + k + '"]').textContent = counts[k]; });
      arr(quoteBox.querySelectorAll('.qty-btn')).forEach(function (b) {
        var k = b.dataset.q, d = Number(b.dataset.d), c = counts;
        b.disabled = d < 0 ? (k === 'people' ? c.people <= 1 : c[k] <= 0) : (k === 'people' ? c.people >= maxPeople : c.medium + c.large >= c.people * maxPets);
      });
      var lines = form.querySelector('#fare-lines'), total = form.querySelector('#total');
      if (lines) quoteBox.querySelector('.quote-lines').innerHTML = lines.innerHTML;
      if (total) quoteBox.querySelector('.quote-total').textContent = total.textContent;
    }

    // ---------- Traveller ID: where it is needed depends on the issuing country and the journey ----------
    var IDS = window.CTCountries;
    function legDir() {
      var f = form.querySelector('#from_stop'), t = form.querySelector('#to_stop');
      var legs = JSON.parse(form.dataset.legs || '{}');
      return f && t ? legs[f.value + '|' + t.value] || 'domestic' : 'domestic';
    }
    function travelDate() { var d = form.querySelector('.jp-date'); return d ? d.value : ''; }
    function arriveDate() { var t = form.querySelector('#to_stop'); return t ? (JSON.parse(form.dataset.arrive || '{}')[t.value] || '') : ''; }
    function idOf(fs) {
      var g = function (k) { var x = field(fs, new RegExp('^p\\d+_id_' + k + '$')); return x ? x.value : ''; };
      return { type: g('type'), number: g('number'), expiry: g('expiry'), country: g('country') };
    }
    function renderIdNotes() {
      if (!IDS) return;
      var dir = legDir();
      passengers().forEach(function (fs) {
        var note = fs.querySelector('.id-note'); if (!note) return;
        // Only the ID types that work for the whole journey can be chosen (Andrew, 10 Dec 2026).
        var typeSel = field(fs, /^p\d+_id_type$/), ok = IDS.allowedTypes(idOf(fs).country, dir);
        if (typeSel) {
          arr(typeSel.options).forEach(function (o) { if (o.value) o.disabled = ok.indexOf(o.value) < 0; });
          if ((typeSel.value && ok.indexOf(typeSel.value) < 0) || (!typeSel.value && ok.length === 1 && idOf(fs).country)) typeSel.value = ok.length === 1 ? ok[0] : '';
        }
        var exp = field(fs, /^p\d+_id_expiry$/), after = IDS.crosses(dir) ? IDS.mustExpireAfter(arriveDate()) : '';
        if (exp) { if (after) exp.min = after; else exp.removeAttribute('min'); }
        var id = idOf(fs), rule = IDS.idRule(id.country, id.type, dir);
        if (!id.country) { note.innerHTML = ''; return; }
        note.className = 'id-note ' + (rule.required ? 'need' : 'no-need');
        note.innerHTML = '';
        if (rule.warning) {
          note.className = 'id-note need id-warning';
          var wh = document.createElement('p'); wh.className = 'id-warn'; wh.textContent = 'Important information:'; note.appendChild(wh);
          var ul = document.createElement('ul');
          rule.warning.forEach(function (t) { var li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
          note.appendChild(ul);
          after = '';
        }
        rule.notes.forEach(function (t) { var p = document.createElement('p'); p.textContent = t; note.appendChild(p); });
        if (after) {
          var h = document.createElement('p');
          var bad = id.expiry && id.expiry < after;
          h.className = bad ? 'id-warn' : '';
          h.textContent = (bad ? 'This document expires too soon. ' : '') + 'It must be valid until at least ' + IDS.fmtDay(after) + ' (' + IDS.VALID_MONTHS + ' months after you arrive).';
          note.appendChild(h);
        }
        var opt = !rule.required ? ' (optional)' : '';
        arr(fs.querySelectorAll('.pax-id label')).forEach(function (l) {
          var inp = l.querySelector('input'); if (!inp) return;
          var sm = l.querySelector('.ck-opt'); if (!sm) { sm = document.createElement('small'); sm.className = 'ck-opt'; l.insertBefore(sm, inp); }
          sm.textContent = opt;
        });
      });
    }

    // The field a failed check is about, so a red note can appear next to it (Andrew, 18 Dec 2026).
    var bad = null;
    function fail(el, msg, note) { bad = el ? { el: el, note: note || msg } : null; return msg; }
    function idField(fs, msg) {
      var k = /country that issued/.test(msg) ? 'country' : /identification|needs a passport/.test(msg) ? 'type' : /ID number/.test(msg) ? 'number' : 'expiry';
      return field(fs, new RegExp('^p\\d+_id_' + k + '$'));
    }
    function validate(s) {
      bad = null;
      switch (name(s)) {
        case 'journey': {
          if (form.classList.contains('journey-pending')) return fail(form.querySelector('.jp-date-btn') || form.querySelector('#from_stop'), 'Please choose where you join, your date and where you leave.');
          var f = form.querySelector('#from_stop'), t = form.querySelector('#to_stop');
          if (f && t && f.selectedOptions[0] && t.selectedOptions[0] && Number(t.selectedOptions[0].dataset.i) <= Number(f.selectedOptions[0].dataset.i)) return fail(t, 'Please choose a leaving stop after your joining stop.');
          return null;
        }
        case 'hotels': {
          var hm = HOT ? HOT.missing(form) : null;
          if (!hm) return null;
          var hp = /hotel for your night/.test(hm) ? [].filter.call(form.querySelectorAll('.hotel-pick'), function (x) { return !x.querySelector('input:checked'); })[0] : form.querySelector('.hotel-rooms');
          return fail(hp, hm);
        }
        case 'quote': return null;
        case 'payment': {
          var terms = form.querySelector('#terms_ack');
          return terms && !terms.checked ? fail(terms, 'Please read the terms and conditions and tick the box to agree to them.', 'You must accept the terms and conditions.') : null;
        }
        case 'passengers': {
          var list = passengers();
          for (var i = 0; i < list.length; i++) {
            var fs = list[i], fn = field(fs, /^p\d+_first$/), ln = field(fs, /^p\d+_last$/), seat = field(fs, /^p\d+_seat$/);
            var who = paxName(fs) || 'passenger ' + (i + 1);
            if (!fn || !fn.value.trim()) { if (fn) fn.focus(); return fail(fn, 'Please enter a first name for passenger ' + (i + 1) + '.', 'Please enter a first name.'); }
            if (!ln || !ln.value.trim()) { ln && ln.focus(); return fail(ln, 'Please enter a last name for ' + fn.value.trim() + '.', 'Please enter a last name.'); }
            if (IDS) {
              var id = idOf(fs), r = IDS.checkId(who, id.type, id.number, id.expiry, id.country, travelDate(), legDir(), arriveDate());
              if (!r.ok) return fail(idField(fs, r.error), r.error);
            }
          }
          var ps = pets();
          for (var j = 0; j < ps.length; j++) {
            var p = ps[j], sz = p.slot.querySelector('.dog-size'), sp = field(p.slot, /_species$/), br = field(p.slot, /_breed$/);
            if (!p.name) { var nb = field(p.slot, /_d\d_name$/); if (nb) nb.focus(); return fail(nb, 'Please enter a name for each pet.', 'Please enter your pet\'s name.'); }
            if (sz && !sz.value) { sz.focus(); return fail(sz, 'Please choose ' + p.name + '\'s weight. It sets the price and the size of the bay.', 'Please choose a weight.'); }
            if (sp && sp.value === 'other' && br && !br.value.trim()) { br.focus(); return fail(br, 'Please tell us what kind of animal ' + p.name + ' is.'); }
          }
          return null;
        }
        case 'pets': {
          var docs = form.querySelector('#pet-docs'), ack = form.querySelector('#docs_ack');
          if (docs && !docs.hidden && ack && !ack.checked) return fail(ack, 'Please read your pet\'s travel document requirements and tick the box to confirm you understand them.', 'You must accept the travel document requirements.');
          return null;
        }
        case 'details': {
          var email = s.querySelector('input[type="email"]');
          if (email) {
            var v = email.value.trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { email.focus(); return fail(email, 'Please enter a valid email address.'); }
          }
          var mode = s.querySelector('input[name="account_mode"]:checked'), pw = s.querySelector('input[type="password"]');
          if (mode && mode.value === 'create' && pw && pw.value.length < Number(pw.getAttribute('minlength') || 8)) {
            pw.focus(); return fail(pw, 'Please choose a password of at least ' + (pw.getAttribute('minlength') || 8) + ' characters, or continue as a guest.', 'At least ' + (pw.getAttribute('minlength') || 8) + ' characters, or continue as a guest.');
          }
          var tel = s.querySelector('input[type="tel"]'), cc = tel && s.querySelector('select[name="' + tel.name + '_cc"]');
          if (tel && tel.value.trim() && cc && window.CTPhone) {
            var r = window.CTPhone.normalize(cc.value, tel.value);
            if (!r.ok) { tel.focus(); return fail(tel, r.error); }
          }
          return null;
        }
      }
      return null;
    }

    /** The chosen journey: places, days and times, and how many stops it is. */
    function journeyParts() {
      var f = form.querySelector('#from_stop'), t = form.querySelector('#to_stop'), d = form.querySelector('.jp-date');
      var day = function (iso) { return /^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(',', '') : ''; };
      var btn = form.querySelector('.jp-date-btn'), dep = btn && /(\d{1,2}:\d{2})\s*$/.exec(btn.textContent);
      var opt = t && t.selectedOptions[0], arr2 = opt && /(\d{1,2}:\d{2})\s*$/.exec(opt.textContent);
      var fo = f && f.selectedOptions[0];
      var stops = fo && opt && fo.dataset.i != null && opt.dataset.i != null ? Number(opt.dataset.i) - Number(fo.dataset.i) : 0;
      return { from: f ? f.value : '', depDay: day(d && d.value), depTime: dep ? dep[1] : '', to: t ? t.value : '', arrDay: day(arriveDate()), arrTime: arr2 ? arr2[1] : '', stops: stops > 0 ? stops : 0 };
    }

    // ---------- Trip details beside the steps (Dec 2026, like a coach booking site) ----------
    var aside = document.createElement('aside');
    aside.className = 'ck-aside';
    aside.setAttribute('aria-label', 'Trip details');
    aside.innerHTML = '<div class="ck-aside-card"><h3>Trip details</h3>' +
      '<ol class="res-line"><li class="res-dep"><time data-a="dt"></time><span><b data-a="from"></b><small data-a="dd"></small></span></li>' +
      '<li class="res-mid" data-a="via"></li>' +
      '<li class="res-arr"><time data-a="at"></time><span><b data-a="to"></b><small data-a="ad"></small></span></li></ol>' +
      '<dl class="ck-aside-list"><dt>Travellers</dt><dd data-a="who"></dd><dt class="ck-aside-total">Total</dt><dd class="ck-aside-total" data-a="total"></dd></dl></div>';
    form.insertBefore(aside, form.firstChild);
    form.classList.add('ck-has-aside');
    function renderAside() {
      var j = journeyParts(), set = function (k, v) { var el = aside.querySelector('[data-a="' + k + '"]'); if (el) el.textContent = v; };
      set('from', j.from || 'Choose where you join'); set('dd', j.depDay); set('dt', j.depTime);
      set('to', j.to || 'Choose where you get off'); set('ad', j.arrDay); set('at', j.arrTime);
      set('via', j.stops ? j.stops + (j.stops === 1 ? ' stop' : ' stops') : '');
      var c = counts, bits = [c.people + (c.people === 1 ? ' person' : ' people')];
      if (c.medium) bits.push(c.medium + (c.medium === 1 ? ' pet ' : ' pets ') + WEIGHT.medium);
      if (c.large) bits.push(c.large + (c.large === 1 ? ' pet ' : ' pets ') + WEIGHT.large);
      set('who', bits.join(', '));
      var tot = form.querySelector('#total'); set('total', tot ? tot.textContent : '');
    }

    function summary(s) {
      switch (name(s)) {
        case 'journey': {
          // Departure place, date and time, then arrival place, date and time (Andrew, 10 Dec 2026).
          var j = journeyParts();
          var out = [j.from, j.depDay, j.depTime].filter(Boolean).join(', ');
          var inn = [j.to, j.arrDay, j.arrTime ? 'around ' + j.arrTime : ''].filter(Boolean).join(', ');
          return out + ' → ' + inn;
        }
        case 'hotels': return HOT ? HOT.summary(form) : '';
        case 'quote': {
          var c = counts, bits = [c.people + (c.people === 1 ? ' person' : ' people')];
          if (c.medium) bits.push(c.medium + (c.medium === 1 ? ' pet ' : ' pets ') + WEIGHT.medium);
          if (c.large) bits.push(c.large + (c.large === 1 ? ' pet ' : ' pets ') + WEIGHT.large);
          var tot = form.querySelector('#total');
          return bits.join(', ') + (tot ? ' · ' + tot.textContent : '');
        }
        case 'passengers': {
          var people = passengers().map(function (fs) {
            var seat = field(fs, /^p\d+_seat$/);
            return paxName(fs) + (seat && seat.value ? ' (seat ' + seat.value + ')' : ' (random seat)');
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
      // For the highlighted pet: random allocation, or choose a bay on the map (Andrew, 18 Dec 2026).
      var act = list.filter(function (p) { return p.slot.classList.contains('active-pet'); })[0];
      if (!act) return;
      var sel = act.slot.querySelector('.bay-select'), random = !sel || !sel.value;
      var row = document.createElement('div');
      row.className = 'bay-mode';
      row.innerHTML = '<span></span><button type="button" class="bay-mode-btn" data-m="random">Random allocation</button><button type="button" class="bay-mode-btn" data-m="map">Choose on the pet bay map</button>';
      row.querySelector('span').textContent = act.name + ':';
      arr(row.querySelectorAll('button')).forEach(function (b) {
        var on = (b.dataset.m === 'random') === random;
        b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.addEventListener('click', function () {
          if (b.dataset.m === 'random') { if (sel) sel.value = ''; form.dispatchEvent(new Event('change', { bubbles: true })); return; }
          var map = form.querySelector('.baymap, #baymap');
          if (map) map.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      });
      chips.appendChild(row);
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
      renderQuote();
      renderIdNotes();
      renderAside();
      form.classList.toggle('ck-last', cur === steps.length - 1);
    }

    // Under Continue: "Information missing" in red with what to fix; next to the field: a short red note.
    function showError(s, msg) {
      var e = s.querySelector('.ck-error');
      if (e) {
        e.textContent = '';
        // Only "Information missing." by Continue; the detail is in the red note beside the field (Andrew, 18 Dec 2026).
        // With no field to point at, the full message stays so the customer knows what to fix.
        if (msg) e.textContent = bad && bad.el && s.contains(bad.el) ? 'Information missing.' : 'Information missing. ' + msg;
      }
      arr(form.querySelectorAll('.field-err')).forEach(function (x) { x.remove(); });
      arr(form.querySelectorAll('.field-bad')).forEach(function (x) { x.classList.remove('field-bad'); });
      if (!msg || !bad || !bad.el || !s.contains(bad.el)) return;
      var el = bad.el, at = el.closest('label') || el;
      if (at.tagName === 'FIELDSET') at = at.querySelector('legend') || at;
      var n = document.createElement('p'); n.className = 'field-err'; n.textContent = bad.note;
      // Inside a text or choice field's own label, so the fields beside it stay where they are; after a tick box's label.
      if (at.tagName === 'LABEL' && el.type !== 'checkbox') at.appendChild(n); else at.parentNode.insertBefore(n, at.nextSibling);
      (el.closest('label') || el).classList.add('field-bad');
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
      for (var i = 0; i < steps.length; i++) {
        if (skipped(steps[i])) continue;
        var err = validate(steps[i]);
        if (err) { e.preventDefault(); e.stopImmediatePropagation(); done[name(steps[i])] = false; open(i); showError(steps[i], err); return; }
      }
    }, true);
    // Keep the summaries, the pet list and the skipped pets step up to date as things change.
    var pending = false;
    function later() { if (pending) return; pending = true; setTimeout(function () { pending = false; if (skipped(steps[cur])) next(); else render(); }, 0); }
    form.addEventListener('change', later);
    form.addEventListener('input', later);
    // Typing or choosing something clears the last step's message.
    form.addEventListener('input', function (e) { if (e.isTrusted) showError(steps[cur], ''); });
    form.addEventListener('click', later);

    applyQuote();
    // Start at the first step that still needs something (a search already chose the journey).
    for (var i = 0; i < steps.length - 1; i++) {
      if (skipped(steps[i])) continue;
      // Who's travelling always opens first after the journey, even when a signed-in customer's name is
      // already filled in (Andrew, 18 Dec 2026). Only a form shown again after an error goes on past it.
      if (name(steps[i]) === 'quote' && !document.querySelector('.alert[role="alert"]')) break;
      if (validate(steps[i])) break;
      done[name(steps[i])] = true;
    }
    cur = Math.min(i, steps.length - 1);
    render();
  }

  window.CTSteps = { mount: mount };
})();
