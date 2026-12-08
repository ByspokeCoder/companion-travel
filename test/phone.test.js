'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/phone');

test('mobile numbers: country code plus number, stored as one string', () => {
  assert.deepEqual(P.normalize('+44', '07700 900123'), { ok: true, value: '+44 7700900123' });
  assert.deepEqual(P.normalize('+34', '612-34-56-78'), { ok: true, value: '+34 612345678' });
  assert.deepEqual(P.normalize('+33', '06 12 34 56 78'), { ok: true, value: '+33 612345678' });
  assert.deepEqual(P.normalize('+39', '0612 345678'), { ok: true, value: '+39 0612345678' }, 'Italy keeps its leading 0');
  assert.deepEqual(P.normalize('', '07700 900123'), { ok: true, value: '+44 7700900123' }, 'no code: UK');
  assert.deepEqual(P.normalize('+44', ''), { ok: true, value: '' }, 'optional');
  // A prefix typed into the number wins over the dropdown, and stored values pass through unchanged
  assert.deepEqual(P.normalize('+44', '+34 612 345 678'), { ok: true, value: '+34 612345678' });
  assert.deepEqual(P.normalize('+44', '0033 612345678'), { ok: true, value: '+33 612345678' });
  assert.deepEqual(P.normalize(undefined, '+353 851234567'), { ok: true, value: '+353 851234567' });
  assert.equal(P.normalize('+999', '612345678').ok, false);
  assert.equal(P.normalize('+34', '123').ok, false);
  assert.equal(P.normalize('+34', 'ring me').ok, false);
});

test('mobile numbers: split back for the form, and the form field', () => {
  assert.deepEqual(P.split('+33 612345678'), { cc: '+33', number: '612345678' });
  assert.deepEqual(P.split('+353 851234567'), { cc: '+353', number: '851234567' });
  assert.deepEqual(P.split('07700 900123'), { cc: '+44', number: '07700 900123' }, 'older numbers saved without a code');
  assert.deepEqual(P.split(null), { cc: '+44', number: '' });
  const html = P.fieldHtml({ name: 'phone', stored: '+34 612345678' });
  assert.match(html, /<select name="phone_cc" aria-label="Country code"/);
  assert.match(html, /<option value="\+34" selected>Spain \+34<\/option>/);
  assert.match(html, /name="phone" value="612345678"/);
  assert.match(P.fieldHtml({ name: 'x', number: '"><b>' }), /value="&quot;&gt;&lt;b&gt;"/);
  for (const cc of ['+44', '+34', '+33']) assert.ok(P.CODES.some(c => c.cc === cc));
});
