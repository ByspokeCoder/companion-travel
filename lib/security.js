'use strict';
const crypto = require('node:crypto');

// Used to sign boarding pass QR codes. Set APP_SECRET in production, or passes
// issued before a restart will fail to scan.
const SECRET = process.env.APP_SECRET || (() => {
  if (process.env.NODE_ENV === 'production') {
    console.warn('[security] APP_SECRET is not set; boarding pass QR codes will change on restart.');
  }
  return crypto.randomBytes(32).toString('hex');
})();

function sign(value) {
  return crypto.createHmac('sha256', SECRET).update(String(value)).digest('base64url').slice(0, 22);
}

function verify(value, sig) {
  const a = Buffer.from(sign(value)), b = Buffer.from(String(sig || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Token printed in a passenger's QR code: "<passengerId>.<signature>". */
function passengerToken(passengerId, reference) {
  return `${passengerId}.${sign(`pax:${passengerId}:${reference}`)}`;
}

function parsePassengerToken(token) {
  const m = /^(\d+)\.([A-Za-z0-9_-]+)$/.exec(String(token || ''));
  return m ? { passengerId: Number(m[1]), sig: m[2] } : null;
}

function verifyPassengerToken(token, reference) {
  const t = parsePassengerToken(token);
  return !!t && verify(`pax:${t.passengerId}:${reference}`, t.sig);
}

module.exports = { sign, verify, passengerToken, parsePassengerToken, verifyPassengerToken };
