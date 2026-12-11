/* Booking terms and conditions (Andrew, 11 Dec 2026). The customer must tick to agree before paying.
 * One copy shared by the server (routes/booking.js) and the GitHub Pages demo (public/demo). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CTTerms = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const TERMS = [
    'Identification must have at least 3 months\' validity remaining before expiry if travelling outside the departure country.',
    'All pets must meet the required paperwork and vaccination requirements.',
    'Pets that need to visit a vet en route will be taken to an approved vet en route. The coach will stop for a maximum of 30 minutes whilst your vet is inside, then will depart. No journey refund will be provided.',
    'All aggressive dogs and dogs over 20kg must travel with a muzzle.',
    'All travel documents must be uploaded to the portal minimum 48 hours before departure, or your journey will be cancelled and no refund provided.',
    'The coach will not wait for passengers who are not at the target collection point on time.',
  ];
  const ERROR = 'Please read the terms and conditions and tick the box to agree to them.';
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /** The tick box with the terms listed below it. */
  function html(checked) {
    return `<div class="terms-box" id="terms-box">` +
      `<label class="check terms-ack"><input type="checkbox" name="terms_ack" value="yes" id="terms_ack"${checked ? ' checked' : ''} required>` +
      `<span>I have read and agree to the terms and conditions below.</span></label>` +
      `<p class="ck-error" role="alert"></p>` +
      `<ol class="terms-list">${TERMS.map(t => `<li>${esc(t)}</li>`).join('')}</ol></div>`;
  }
  return { TERMS, ERROR, html };
}));
