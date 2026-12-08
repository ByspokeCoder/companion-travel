/* Mobile numbers with a country code prefix.
 *
 * One copy shared by the server (lib/phone.js requires this file) and the
 * browser-only demo on GitHub Pages (public/demo loads it as a script), so the
 * list of codes and the rules stay the same in both.
 *
 * A number is stored as one string: the prefix, a space, then the national
 * number without its leading 0, e.g. "+44 7700900123" or "+34 612345678".
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CTPhone = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Spain, France and the UK first (the route), then nearby and common countries.
  const CODES = [
    { cc: '+44', label: 'UK' },
    { cc: '+34', label: 'Spain' },
    { cc: '+33', label: 'France' },
    { cc: '+353', label: 'Ireland' },
    { cc: '+350', label: 'Gibraltar' },
    { cc: '+376', label: 'Andorra' },
    { cc: '+377', label: 'Monaco' },
    { cc: '+351', label: 'Portugal' },
    { cc: '+32', label: 'Belgium' },
    { cc: '+31', label: 'Netherlands' },
    { cc: '+352', label: 'Luxembourg' },
    { cc: '+49', label: 'Germany' },
    { cc: '+41', label: 'Switzerland' },
    { cc: '+43', label: 'Austria' },
    { cc: '+39', label: 'Italy' },
    { cc: '+45', label: 'Denmark' },
    { cc: '+46', label: 'Sweden' },
    { cc: '+47', label: 'Norway' },
    { cc: '+358', label: 'Finland' },
    { cc: '+48', label: 'Poland' },
    { cc: '+1', label: 'USA / Canada' },
    { cc: '+61', label: 'Australia' },
    { cc: '+64', label: 'New Zealand' },
  ];
  const DEFAULT_CC = '+44';
  const KNOWN = new Set(CODES.map(c => c.cc));
  // Longest first, so "+353" matches before "+35" style clashes.
  const BY_LENGTH = CODES.map(c => c.cc).sort((a, b) => b.length - a.length);
  const ERROR = 'Please check the mobile number: choose the country code, then type the rest of the number.';

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /**
   * Validates a country code and number and returns { ok, value, error }.
   * An empty number is fine (the field is optional): value is ''.
   * A number typed with its own "+.." or "00.." prefix wins over the dropdown.
   */
  function normalize(cc, number) {
    let n = String(number == null ? '' : number).trim();
    if (!n) return { ok: true, value: '' };
    if (/^00/.test(n)) n = '+' + n.slice(2);
    if (n[0] === '+') {
      const digits = n.slice(1).replace(/[\s\-().]/g, '');
      if (!/^\d{7,15}$/.test(digits)) return { ok: false, value: '', error: ERROR };
      const full = '+' + digits;
      const known = BY_LENGTH.find(c => full.startsWith(c));
      return { ok: true, value: known ? known + ' ' + full.slice(known.length) : full };
    }
    const code = String(cc == null || cc === '' ? DEFAULT_CC : cc).trim();
    if (!KNOWN.has(code)) return { ok: false, value: '', error: ERROR };
    let digits = n.replace(/[\s\-().]/g, '');
    if (!/^\d+$/.test(digits)) return { ok: false, value: '', error: ERROR };
    // Drop the trunk 0 people type at home (07700..., 06...), except Italy, which keeps it.
    if (code !== '+39') digits = digits.replace(/^0/, '');
    if (digits.length < 6 || digits.length > 14) return { ok: false, value: '', error: ERROR };
    return { ok: true, value: code + ' ' + digits };
  }

  /** Splits a stored number back into { cc, number } to fill the form again. */
  function split(stored) {
    const s = String(stored == null ? '' : stored).trim();
    if (s[0] === '+') {
      const compact = '+' + s.slice(1).replace(/\s+/g, '');
      const known = BY_LENGTH.find(c => compact.startsWith(c));
      if (known) return { cc: known, number: compact.slice(known.length) };
    }
    return { cc: DEFAULT_CC, number: s };
  }

  /**
   * HTML for a country code dropdown plus the number box. The dropdown posts
   * as `${name}_cc`. Pass either `stored` (a saved number) or `cc` + `number`
   * (what the person typed, when the form is shown again after an error).
   */
  function fieldHtml(opts) {
    const o = opts || {};
    const name = o.name || 'phone';
    const parts = o.number != null || o.cc != null
      ? { cc: o.cc || DEFAULT_CC, number: o.number || '' }
      : split(o.stored);
    const label = o.label || 'Mobile number';
    const optional = o.optional === false ? '' : ' <small>optional</small>';
    const options = CODES.map(c =>
      `<option value="${c.cc}"${c.cc === parts.cc ? ' selected' : ''}>${esc(c.label)} ${c.cc}</option>`).join('');
    return `<label class="phone-label">${esc(label)}${optional}<span class="phone-field">` +
      `<select name="${esc(name)}_cc" aria-label="Country code" autocomplete="tel-country-code">${options}</select>` +
      `<input type="tel" name="${esc(name)}" value="${esc(parts.number)}" aria-label="${esc(label)} without the country code" ` +
      `autocomplete="tel-national" inputmode="tel" maxlength="24"></span></label>`;
  }

  return { CODES, DEFAULT_CC, normalize, split, fieldHtml, ERROR };
}));
