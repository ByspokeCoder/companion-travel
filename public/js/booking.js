// Seat and bay picker: click a seat to give it to the highlighted passenger, or a pet bay to give
// it to the highlighted pet; keeps the seat and bay lists, both maps and the running total in
// sync. The form works without this.
(function () {
  var form = document.getElementById('book-form');
  if (!form) return;
  var fares = JSON.parse(form.dataset.fares || '{}'), lastStop = Number(form.dataset.stops) - 1;
  var fromSel = document.getElementById('from_stop'), toSel = document.getElementById('to_stop');
  var fmt = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' });
  function journey() {
    var f = Number(fromSel.selectedOptions[0].dataset.i), t = Number(toSel.selectedOptions[0].dataset.i);
    return { kind: f === 0 && t === lastStop ? 'full' : 'half', ok: t > f, stops: t - f };
  }
  var sets = Array.prototype.slice.call(form.querySelectorAll('fieldset.passenger'));
  var active = 0;

  function q(fs, n) { return fs.querySelector('[name="p' + fs.dataset.index + '_' + n + '"]'); }
  // First name + last name, as one name.
  function paxName(fs) { return [q(fs, 'first'), q(fs, 'last')].map(function (x) { return x ? x.value.trim() : ''; }).filter(Boolean).join(' '); }
  function setActive(i) {
    active = i;
    sets.forEach(function (fs, j) { fs.classList.toggle('active', j === i); });
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  // Pet documents: shown once a pet is added on a journey that crosses a border, one list per
  // pet with its own requirements, plus a required acknowledgement tick.
  var docsBox = document.getElementById('pet-docs'), docsData = docsBox ? JSON.parse(docsBox.dataset.docs || 'null') : null;
  var WHERE = { to_gb: 'into the UK', to_eu: 'from the UK into Spain or France', eu_internal: 'between Spain and France' };
  var SPECIES = { dog: 'dog', cat: 'cat' };
  function renderPetDocs() {
    if (!docsBox || !docsData) return;
    var dir = docsData.legs[fromSel.value + '|' + toSel.value], pets = [];
    sets.forEach(function (fs) {
      if (fs.hidden) return;
      for (var j = 0; j < 2; j++) {
        var dn = q(fs, 'd' + j + '_name'), sp = q(fs, 'd' + j + '_species'), br = q(fs, 'd' + j + '_breed');
        if (dn && dn.value.trim()) {
          var s = sp ? sp.value : 'dog';
          pets.push({ name: dn.value.trim(), species: s === 'cat' || s === 'dog' ? s : 'other', what: s === 'other' ? (br && br.value.trim()) || 'pet' : SPECIES[s] || 'pet' });
        }
      }
    });
    var reqs = docsData.reqs[dir];
    var show = !!reqs && pets.some(function (p) { return (reqs[p.species] || []).length; });
    docsBox.hidden = !show;
    var ack = document.getElementById('docs_ack');
    if (ack) ack.required = show;
    if (!show) return;
    document.getElementById('pet-docs-list').innerHTML = '<p>This journey travels ' + WHERE[dir] + '. Each pet needs the documents below, approved by us before we issue your boarding passes.</p>' +
      pets.map(function (p) {
        var list = reqs[p.species] || [];
        return '<div class="pet-docs-pet"><h3>' + esc(p.name) + ' <small>(' + esc(p.what) + ')</small></h3><ul>' +
          list.map(function (r) { return '<li><strong>' + esc(r.label) + '</strong>' + (r.hint ? ': ' + esc(r.hint) : '') + '</li>'; }).join('') + '</ul></div>';
      }).join('');
  }
  function refresh() {
    var chosen = {}, total = 0, j0 = journey(), f = fares[Math.max(0, Math.min(fares.length, j0.stops) - 1)] || fares[fares.length - 1];
    var n = { person: 0, small: 0, large: 0 };
    sets.forEach(function (fs) {
      var seat = q(fs, 'seat').value, name = paxName(fs);
      if (seat) chosen[seat] = true;
      // Every traveller shown counts (the quote step sets how many), and every pet shown with a weight.
      if (!fs.hidden || name || seat) {
        // Flat fares: one per person, plus one per pet by its weight (1 to 19 kg or 20 to 50 kg).
        total += f.person; n.person++;
        for (var j = 0; j < 2; j++) {
          var dn = q(fs, 'd' + j + '_name'), ds = q(fs, 'd' + j + '_size'), slot = dn && dn.closest('.pet-slot');
          if (dn && (dn.value.trim() || (slot && !slot.hidden && ds && ds.value))) {
            var large = !!(ds && ds.value === 'large');
            total += large ? f.petLarge : f.petSmall; n[large ? 'large' : 'small']++;
          }
        }
      }
    });
    // Itemised price, one line per ticket as named on the Fares page.
    var band = j0.stops <= 6 ? 'Band 1 (1–6 stops)' : j0.stops <= 8 ? 'Band 2 (7–8 stops)' : 'Band 3 (9–12 stops)';
    if (j0.stops >= lastStop) band = 'Band 3 (9–12 stops)';
    var hotel = window.CTHotels ? window.CTHotels.formLines(form) : [];
    hotel.forEach(function (l) { total += l.amount; });
    var items = [['person', 'Person', f.person], ['small', 'Pet 1–19 kg', f.petSmall], ['large', 'Pet 20–50 kg', f.petLarge]];
    var lines = document.getElementById('fare-lines');
    if (lines) {
      var rows = items.filter(function (it) { return n[it[0]]; }).map(function (it) {
        var m = function (c) { return fmt.format(c / 100).replace(/\.00$/, ''); };
        return '<tr><td>' + n[it[0]] + 'x ' + esc(it[1]) + ', ' + band + (n[it[0]] > 1 ? ' (' + m(it[2]) + ' each)' : '') + '</td><td class="num">' + m(n[it[0]] * it[2]) + '</td></tr>';
      });
      // Hotel rooms for the overnight stays (public/js/hotels.js).
      hotel.forEach(function (l) { rows.push('<tr><td>' + esc(l.label) + '</td><td class="num">' + fmt.format(l.amount / 100).replace(/\.00$/, '') + '</td></tr>'); });
      lines.innerHTML = rows.length ? rows.join('') : '<tr><td class="hint">Add a passenger to see the price.</td><td></td></tr>';
    }
    renderPetDocs();
    document.getElementById('journey-kind').textContent = !j0.ok
      ? 'Please choose a leaving stop after your joining stop.'
      : j0.kind === 'full' ? 'Full journey, the whole way' : fromSel.value + ' to ' + toSel.value + ': ' + j0.stops + (j0.stops === 1 ? ' stop' : ' stops');
    form.querySelectorAll('.seat[data-seat]').forEach(function (b) { b.classList.toggle('mine', !!chosen[b.dataset.seat]); });
    refreshBays();
    // Deposit option: only when the balance date (5 days before the joining stop) is still ahead.
    var dep = JSON.parse(form.dataset.deposit || 'null'), depBox = form.querySelector('input[name="payment_mode"][value="deposit"]');
    if (dep && depBox) {
      var due = dep.due[fromSel.value], note = document.getElementById('deposit-note');
      depBox.disabled = !due;
      if (!due && depBox.checked) { depBox.checked = false; form.querySelector('input[name="payment_mode"][value="pay_now"]').checked = true; }
      if (note) note.textContent = due ? 'Full payment due by ' + due + '. The deposit is refundable if you cancel up to ' + dep.refundDays + ' days before your journey.'
        : 'Not available when your journey starts within ' + dep.balanceDays + ' days.';
      var row = document.getElementById('deposit-row');
      if (row) {
        row.hidden = !(depBox.checked && total > 0);
        document.getElementById('deposit-amount').textContent = fmt.format(Math.round(total * dep.percent / 100 / 100)).replace(/\.00$/, '');
      }
    }
    var txt = fmt.format(total / 100).replace(/\.00$/, '');
    document.getElementById('total').textContent = txt;
    var m = document.getElementById('total-m'); if (m) m.textContent = txt;
  }

  // ---------- Pet bays ----------
  // Same as bayTiers in lib/booking.js: 1-19 kg medium, else large, else small; 20-50 kg large, else medium.
  function tiers(size) { return size === 'large' ? [['large'], ['medium']] : [['medium'], ['large'], ['small']]; }
  function suits(size, fits) { return !!fits && fits.split(' or ').indexOf(size) >= 0; }
  var bayBtns = Array.prototype.slice.call(form.querySelectorAll('.bay[data-bay]'));
  var activePet = null;
  function slots() { return Array.prototype.slice.call(form.querySelectorAll('.pet-slot')).filter(function (s) { return !s.hidden && !s.closest('fieldset').hidden; }); }
  function petSize(slot) { return slot.querySelector('.dog-size').value; }
  function petName(slot) {
    var n = slot.querySelector('input[name$="_name"]').value.trim();
    return n || 'Pet ' + (Number(slot.dataset.pet) + 1) + ' of passenger ' + (Number(slot.closest('fieldset').dataset.index) + 1);
  }
  function bayOf(slot) { return slot.querySelector('.bay-select').value; }
  function setBay(slot, label) { slot.querySelector('.bay-select').value = label; }
  function sizeOfBay(label) { var b = bayBtns.filter(function (x) { return x.dataset.bay === label; })[0]; return b && b.dataset.size; }
  // Bays this booking has given to pets other than `except`.
  function chosenBays(except) {
    var out = {};
    slots().forEach(function (s) { if (s !== except && bayOf(s)) out[bayOf(s)] = s; });
    return out;
  }
  // The size of bay a pet can have now: its preferred one, or the next in tiers() once that is full.
  function fitsSize(slot) {
    var size = petSize(slot); if (!size) return null;
    var others = chosenBays(slot);
    var free = function (sz) { return bayBtns.filter(function (b) { return b.dataset.size === sz && !b.classList.contains('taken') && !others[b.dataset.bay]; }).length; };
    var t = tiers(size).filter(function (tier) { return tier.some(function (sz) { return free(sz) > 0; }); })[0];
    return t ? t.join(' or ') : null;
  }
  function setActivePet(slot) {
    activePet = slot;
    form.querySelectorAll('.pet-slot').forEach(function (s) { s.classList.toggle('active-pet', s === slot); });
  }
  function refreshBays() {
    if (!bayBtns.length) return;
    if (activePet && slots().indexOf(activePet) < 0) setActivePet(slots()[0] || null);
    // Each pet: drop a bay that no longer suits it, and only offer bays that do.
    slots().forEach(function (s) {
      var fits = fitsSize(s), others = chosenBays(s), sel = s.querySelector('.bay-select');
      if (bayOf(s) && (others[bayOf(s)] || !suits(sizeOfBay(bayOf(s)), fits))) setBay(s, '');
      Array.prototype.forEach.call(sel.options, function (o) { if (o.value) o.disabled = !!others[o.value] || !suits(o.dataset.size, fits); });
    });
    var mine = chosenBays(null), fits = activePet && fitsSize(activePet);
    bayBtns.forEach(function (b) {
      var taken = b.classList.contains('taken');
      b.classList.toggle('mine', !!mine[b.dataset.bay]);
      b.classList.toggle('current', !!activePet && mine[b.dataset.bay] === activePet);
      b.classList.toggle('off', !taken && !mine[b.dataset.bay] && (!activePet || !suits(b.dataset.size, fits)));
      b.title = b.dataset.bay + (taken ? ' (taken)' : mine[b.dataset.bay] ? ': ' + petName(mine[b.dataset.bay]) : '');
    });
    var st = document.getElementById('bay-status');
    if (!st) return;
    if (!activePet) st.textContent = 'Add a pet to a passenger to choose its bay.';
    else if (!petSize(activePet)) st.textContent = 'Choose ' + petName(activePet) + "'s weight to see which bays suit it.";
    else if (!fits) st.textContent = 'Sorry, there are no bays left that suit ' + petName(activePet) + '.';
    else st.textContent = 'Choosing for ' + petName(activePet) + ': ' + (bayOf(activePet) ? bayOf(activePet) : 'random allocation, or click a ' + fits + ' bay') + '.';
  }
  bayBtns.forEach(function (btn) {
    if (btn.disabled) return;
    btn.addEventListener('click', function () {
      var label = btn.dataset.bay, owner = chosenBays(null)[label], st = document.getElementById('bay-status');
      if (owner) { setBay(owner, owner === activePet ? '' : label); if (owner !== activePet) { setActivePet(owner); setActive(sets.indexOf(owner.closest('fieldset'))); } refresh(); return; }
      if (!activePet) { refresh(); return; }
      var fits = fitsSize(activePet);
      if (!petSize(activePet) || !suits(btn.dataset.size, fits)) {
        refresh();
        if (st && petSize(activePet) && fits) st.textContent = btn.dataset.bay + ' is a ' + btn.dataset.size + ' bay. ' + petName(activePet) + ' needs a ' + fits + ' bay.';
        return;
      }
      setBay(activePet, label);
      // Move on to the next pet still on random allocation.
      var next = slots().filter(function (s) { return !bayOf(s) && petSize(s); })[0];
      if (next) { setActivePet(next); setActive(sets.indexOf(next.closest('fieldset'))); }
      refresh();
    });
  });
  form.addEventListener('focusin', function (e) { var s = e.target.closest && e.target.closest('.pet-slot'); if (s) setActivePet(s); });
  form.addEventListener('click', function (e) { var s = e.target.closest && e.target.closest('.pet-slot'); if (s && !e.target.classList.contains('remove-pet')) setActivePet(s); });

  sets.forEach(function (fs, i) {
    fs.addEventListener('focusin', function () { setActive(i); });
    fs.addEventListener('click', function () { setActive(i); });
  });
  // "Other" animal: the breed box becomes "What animal?".
  form.addEventListener('change', function (e) {
    var m = /^p(\d+)_d(\d+)_species$/.exec(e.target.name || '');
    if (!m) return;
    var slot = e.target.closest('.pet-slot'), other = e.target.value === 'other';
    slot.querySelector('.breed-label').textContent = other ? 'What animal?' : 'Breed';
    var box = slot.querySelector('[name$="_breed"]');
    box.placeholder = other ? 'e.g. rabbit' : 'optional';
    if (other) box.focus();
  });
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.querySelectorAll('.seat[data-seat]:not([disabled])').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var label = btn.dataset.seat;
      // Clicking a seat someone in this booking already has frees it.
      var owner = sets.filter(function (fs) { return q(fs, 'seat').value === label; })[0];
      if (owner) { q(owner, 'seat').value = ''; setActive(sets.indexOf(owner)); }
      else {
        q(sets[active], 'seat').value = label;
        // Move on to the next traveller still without a seat (after this one first, then from the top).
        var free = function (fs, j) { return j !== active && !fs.hidden && !q(fs, 'seat').value; };
        var next = sets.findIndex(function (fs, j) { return j > active && free(fs, j); });
        if (next < 0) next = sets.findIndex(free);
        if (next > -1) setActive(next);
      }
      refresh();
    });
  });
  // "+" buttons: show the next passenger or pet; "Remove" clears and hides it again.
  function clear(el) { el.querySelectorAll('input, select').forEach(function (x) { if (x.tagName === 'SELECT') x.selectedIndex = 0; else x.value = ''; }); }
  function syncButtons() {
    var shown = sets.filter(function (fs) { return !fs.hidden; }).length;
    var addPax = document.getElementById('add-pax');
    if (addPax) addPax.hidden = shown >= sets.length;
    sets.forEach(function (fs) {
      var slots = Array.prototype.slice.call(fs.querySelectorAll('.pet-slot'));
      var open = slots.filter(function (s) { return !s.hidden; }).length;
      var add = fs.querySelector('.add-pet');
      add.hidden = open >= slots.length;
      add.textContent = open ? '+ Add another pet' : '+ Add a pet';
    });
  }
  var addPaxBtn = document.getElementById('add-pax');
  if (addPaxBtn) addPaxBtn.addEventListener('click', function () {
    var next = sets.filter(function (fs) { return fs.hidden; })[0];
    if (!next) return;
    next.hidden = false; setActive(sets.indexOf(next)); q(next, 'first').focus(); syncButtons();
  });
  form.addEventListener('click', function (e) {
    var t = e.target;
    if (t.classList.contains('add-pet')) {
      var slot = t.closest('fieldset').querySelector('.pet-slot[hidden]');
      if (slot) { slot.hidden = false; setActivePet(slot); slot.querySelector('input').focus(); }
    } else if (t.classList.contains('remove-pet')) {
      var ps = t.closest('.pet-slot'); clear(ps); ps.hidden = true;
    } else if (t.classList.contains('remove-pax')) {
      var fs = t.closest('fieldset'); clear(fs); fs.querySelectorAll('.pet-slot').forEach(function (x) { x.hidden = true; }); fs.hidden = true; setActive(0);
    } else return;
    syncButtons(); refresh();
  });
  // Journey picker: departure, then a date from the calendar, then destination. The rest of the
  // form waits until all three are chosen; a different coach (another date) opens its own page.
  var jp = document.getElementById('journey');
  if (jp && window.CTJourney) {
    var started = false;
    window.CTJourney.mount(jp, {
      trips: JSON.parse(jp.dataset.trips || '[]'), from: fromSel.value, date: jp.dataset.date, to: toSel.value,
      onChange: function (s) {
        if (s.complete && s.code !== jp.dataset.trip) {
          location.href = '/trips/' + encodeURIComponent(s.code) + '?from=' + encodeURIComponent(s.from) + '&to=' + encodeURIComponent(s.to);
          return;
        }
        form.classList.toggle('journey-pending', !s.complete);
        if (started && s.complete) form.dispatchEvent(new Event('change'));
      },
    });
    started = true;
  }
  setActive(0);
  setActivePet(slots()[0] || null);
  syncButtons();
  refresh();
  // Overnight hotel choices (public/js/hotels.js), before the steps so the hotel step knows its nights.
  if (window.CTHotels) {
    var hb = document.getElementById('ck-hotels');
    window.CTHotels.mount(form, { imgBase: '/', chosen: hb ? JSON.parse(hb.dataset.chosen || '{}') : {}, rooms: hb ? JSON.parse(hb.dataset.rooms || 'null') : null });
    refresh();
  }
  // One step at a time (public/js/checkout-steps.js).
  if (window.CTSteps) window.CTSteps.mount(form);
})();
