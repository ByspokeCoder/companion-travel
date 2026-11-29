'use strict';
// Payment provider seam.
//
// ASSUMPTION: no payment provider is connected yet (that's a paid service Andrew must choose).
// Two built-in modes, picked with PAYMENT_PROVIDER:
//   demo   - a fake checkout page that marks the booking paid. Default outside production.
//            Clearly labelled as a test; never take real money with it.
//   manual - "Pay now" behaves like a reservation; Andrew takes payment by bank transfer or
//            card over the phone and marks the booking paid in the admin. Default in production.
// A Stripe Checkout provider would slot in here: createCheckout() returns Stripe's hosted URL,
// and a webhook route calls booking.markPaid() with the Stripe payment id.

const PROVIDER = process.env.PAYMENT_PROVIDER
  || (process.env.NODE_ENV === 'production' ? 'manual' : 'demo');

/** Where to send the customer after they choose "Pay now". null = no online payment. */
function checkoutUrl(booking) {
  if (PROVIDER === 'demo') return `/pay/${booking.reference}?t=${booking.access_token}`;
  return null;
}

module.exports = { PROVIDER, checkoutUrl };
