/* Travel documents: identification types and issuing countries.
 *
 * One copy shared by the server (routes/booking.js and lib/booking.js require this file)
 * and the browser-only demo on GitHub Pages (public/demo loads it as a script).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CTCountries = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ID_TYPES = [['passport', 'Passport'], ['national_id', 'National ID card']];

  // The route's countries first, then every country A to Z.
  const FIRST = ['United Kingdom', 'Spain', 'France', 'Ireland'];
  const ALL = ['Afghanistan', 'Albania', 'Algeria', 'Andorra', 'Angola', 'Antigua and Barbuda', 'Argentina', 'Armenia', 'Australia',
    'Austria', 'Azerbaijan', 'Bahamas', 'Bahrain', 'Bangladesh', 'Barbados', 'Belarus', 'Belgium', 'Belize', 'Benin', 'Bhutan',
    'Bolivia', 'Bosnia and Herzegovina', 'Botswana', 'Brazil', 'Brunei', 'Bulgaria', 'Burkina Faso', 'Burundi', 'Cambodia',
    'Cameroon', 'Canada', 'Cape Verde', 'Central African Republic', 'Chad', 'Chile', 'China', 'Colombia', 'Comoros', 'Congo',
    'Costa Rica', 'Croatia', 'Cuba', 'Cyprus', 'Czechia', 'Democratic Republic of the Congo', 'Denmark', 'Djibouti', 'Dominica',
    'Dominican Republic', 'Ecuador', 'Egypt', 'El Salvador', 'Equatorial Guinea', 'Eritrea', 'Estonia', 'Eswatini', 'Ethiopia',
    'Fiji', 'Finland', 'France', 'Gabon', 'Gambia', 'Georgia', 'Germany', 'Ghana', 'Gibraltar', 'Greece', 'Grenada', 'Guatemala',
    'Guinea', 'Guinea-Bissau', 'Guyana', 'Haiti', 'Honduras', 'Hong Kong', 'Hungary', 'Iceland', 'India', 'Indonesia', 'Iran', 'Iraq',
    'Ireland', 'Israel', 'Italy', 'Ivory Coast', 'Jamaica', 'Japan', 'Jordan', 'Kazakhstan', 'Kenya', 'Kiribati', 'Kosovo', 'Kuwait',
    'Kyrgyzstan', 'Laos', 'Latvia', 'Lebanon', 'Lesotho', 'Liberia', 'Libya', 'Liechtenstein', 'Lithuania', 'Luxembourg',
    'Madagascar', 'Malawi', 'Malaysia', 'Maldives', 'Mali', 'Malta', 'Marshall Islands', 'Mauritania', 'Mauritius', 'Mexico',
    'Micronesia', 'Moldova', 'Monaco', 'Mongolia', 'Montenegro', 'Morocco', 'Mozambique', 'Myanmar', 'Namibia', 'Nauru', 'Nepal',
    'Netherlands', 'New Zealand', 'Nicaragua', 'Niger', 'Nigeria', 'North Korea', 'North Macedonia', 'Norway', 'Oman', 'Pakistan',
    'Palau', 'Palestine', 'Panama', 'Papua New Guinea', 'Paraguay', 'Peru', 'Philippines', 'Poland', 'Portugal', 'Qatar', 'Romania',
    'Russia', 'Rwanda', 'Saint Kitts and Nevis', 'Saint Lucia', 'Saint Vincent and the Grenadines', 'Samoa', 'San Marino',
    'Sao Tome and Principe', 'Saudi Arabia', 'Senegal', 'Serbia', 'Seychelles', 'Sierra Leone', 'Singapore', 'Slovakia', 'Slovenia',
    'Solomon Islands', 'Somalia', 'South Africa', 'South Korea', 'South Sudan', 'Spain', 'Sri Lanka', 'Sudan', 'Suriname', 'Sweden',
    'Switzerland', 'Syria', 'Taiwan', 'Tajikistan', 'Tanzania', 'Thailand', 'Timor-Leste', 'Togo', 'Tonga', 'Trinidad and Tobago',
    'Tunisia', 'Turkey', 'Turkmenistan', 'Tuvalu', 'Uganda', 'Ukraine', 'United Arab Emirates', 'United Kingdom', 'United States',
    'Uruguay', 'Uzbekistan', 'Vanuatu', 'Vatican City', 'Venezuela', 'Vietnam', 'Yemen', 'Zambia', 'Zimbabwe'];
  const COUNTRIES = FIRST.concat(ALL.filter(c => !FIRST.includes(c)));

  // EU countries plus Iceland, Liechtenstein, Norway and Switzerland: their documents need no check between Spain and France.
  const EU = ['Austria', 'Belgium', 'Bulgaria', 'Croatia', 'Cyprus', 'Czechia', 'Denmark', 'Estonia', 'Finland', 'France', 'Germany',
    'Greece', 'Hungary', 'Ireland', 'Italy', 'Latvia', 'Lithuania', 'Luxembourg', 'Malta', 'Netherlands', 'Poland', 'Portugal',
    'Romania', 'Slovakia', 'Slovenia', 'Spain', 'Sweden', 'Iceland', 'Liechtenstein', 'Norway', 'Switzerland'];
  const isEu = (c) => EU.includes(c);

  /** Whether the journey crosses a border (Andrew, 10 Dec 2026: a journey within Spain, France or the UK doesn't). */
  const crosses = (dir) => dir === 'to_gb' || dir === 'to_eu' || dir === 'eu_internal';

  /**
   * ID types accepted for the whole journey (Andrew, 10 Dec 2026): the UK only takes passports, and a
   * national ID card only works between EU countries when an EU (or EEA / Swiss) country issued it.
   */
  function allowedTypes(country, dir) {
    if (dir === 'to_gb') return ['passport'];
    // Within one country there is no border: any passport or ID card identifies the traveller to the driver.
    if (!crosses(dir)) return ['passport', 'national_id'];
    return !country || isEu(country) ? ['passport', 'national_id'] : ['passport'];
  }

  /**
   * Where a traveller's document is needed (Andrew, 9 Dec 2026), from its issuing country and the
   * journey's direction (lib/itinerary.js legDirection: to_gb, to_eu, eu_internal or domestic).
   * An EU document needs no check for travel within the EU but is needed to enter the UK; a UK or other
   * non-EU passport is needed to enter the EU. Notes are general guidance, not legal advice.
   * Returns { required, notes: [] }, plus warning: [] when the note is a warning instead.
   */
  function idRule(country, type, dir) {
    const notes = [];
    if (!country) return { required: true, notes };
    const eu = isEu(country), uk = country === 'United Kingdom', ie = country === 'Ireland';
    if (dir === 'to_gb') {
      // Andrew, 18 Dec 2026: for non-UK passport holders the whole note is this one warning.
      if (!uk && !ie) return { required: true, notes, warning: ['Non-UK passport holders must obtain an ETA (Electronic Travel Authorisation) to enter the UK. This must be approved at least 48 hours before travel.',
        'Passports and ID cards must not expire within 3 months of entering the destination country.'] };
      notes.push('Needed: checked at the UK border in Calais. The UK needs a passport for this journey, so ID cards can\'t be used.');
      return { required: true, notes };
    }
    if (dir === 'to_eu') {
      notes.push('Needed: checked at the French border before the coach leaves the UK.');
      if (!eu) notes.push('Travellers without an EU document need a passport.');
      return { required: true, notes };
    }
    if (!crosses(dir)) {
      notes.push('There is no border on this journey, but please carry this ID with you: the driver will check it to identify you when you board.');
      return { required: false, notes };
    }
    if (eu) {
      notes.push('Not needed for this journey: there are no ID checks between Spain and France for EU documents. Please still bring it with you.');
      return { required: false, notes };
    }
    notes.push('Needed: travellers without an EU document must carry their passport in Spain and France.');
    return { required: true, notes };
  }

  /** YYYY-MM-DD plus n months, kept within the month (31 Jan + 1 month = 28 or 29 Feb). */
  function addMonths(day, n) {
    const [y, m, d] = day.split('-').map(Number);
    const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
  }
  const fmtDay = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  /** The ID must still be valid 3 months after the traveller arrives, that day included (Andrew, 10 Dec 2026). */
  const VALID_MONTHS = 3;
  const mustExpireAfter = (arriveDay) => arriveDay ? addMonths(arriveDay, VALID_MONTHS) : '';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /** The ID fields for passenger i: type, number, expiry date and issuing country. */
  function idFieldsHtml(i, v) {
    const g = (k) => (v && v[`p${i}_id_${k}`]) || '';
    return `<div class="grid2 pax-id">` +
      `<label>Issuing country<select name="p${i}_id_country"><option value="">Choose</option>` +
      COUNTRIES.map(c => `<option${g('country') === c ? ' selected' : ''}>${esc(c)}</option>`).join('') + `</select></label>` +
      `<label>Identification<select name="p${i}_id_type"><option value="">Choose</option>` +
      ID_TYPES.map(([val, label]) => `<option value="${val}"${g('type') === val ? ' selected' : ''}>${label}</option>`).join('') + `</select></label>` +
      `<label>ID number<input name="p${i}_id_number" value="${esc(g('number'))}" maxlength="30" autocomplete="off" spellcheck="false"></label>` +
      `<label>Expiry date<input type="date" name="p${i}_id_expiry" value="${esc(g('expiry'))}"></label></div>` +
      `<div class="id-note" data-i="${i}" aria-live="polite"></div>`;
  }

  /**
   * Checks one passenger's ID. `travelDate` is the YYYY-MM-DD day they board.
   * Returns { ok, value: { id_type, id_number, id_expiry, id_country } } or { ok: false, error }.
   */
  function checkId(who, type, number, expiry, country, travelDate, dir, arriveDay) {
    type = String(type || ''); number = String(number || '').trim().toUpperCase(); expiry = String(expiry || ''); country = String(country || '');
    if (!COUNTRIES.includes(country)) return { ok: false, error: `Please choose the country that issued ${who}'s ID.` };
    if (!ID_TYPES.some(([v]) => v === type)) return { ok: false, error: `Please choose ${who}'s identification: passport or national ID card.` };
    if (!allowedTypes(country, dir).includes(type)) return { ok: false, error: `${who} needs a passport for this journey. A national ID card can't be used.` };
    // Number and expiry are only needed where the document is checked on this journey; checked whenever given.
    const need = idRule(country, type, dir).required;
    if ((need || number) && !/^[A-Z0-9 -]{4,30}$/.test(number)) return { ok: false, error: `Please enter ${who}'s ID number, as shown on the document.` };
    if ((need || expiry) && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return { ok: false, error: `Please enter the expiry date of ${who}'s ID.` };
    // Expiry rules only apply when the journey crosses a border; within one country an expired ID still identifies you.
    if (!crosses(dir)) return { ok: true, value: { id_type: type, id_number: number || null, id_expiry: expiry || null, id_country: country } };
    if (expiry && travelDate && expiry < travelDate) return { ok: false, error: `${who}'s ID expires before the journey. Please use a document that is still valid on the day you travel.` };
    const after = mustExpireAfter(arriveDay);
    if (expiry && after && expiry < after) return { ok: false, error: `${who}'s ID must be valid until at least ${fmtDay(after)}, ${VALID_MONTHS} months after you arrive (${fmtDay(arriveDay)}).` };
    return { ok: true, value: { id_type: type, id_number: number || null, id_expiry: expiry || null, id_country: country } };
  }

  const idLabel = (type) => (ID_TYPES.find(([v]) => v === type) || [, ''])[1];

  return { ID_TYPES, COUNTRIES, EU, isEu, crosses, idRule, allowedTypes, mustExpireAfter, fmtDay, VALID_MONTHS, idFieldsHtml, checkId, idLabel };
}));
