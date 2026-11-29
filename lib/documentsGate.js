'use strict';
// Boarding passes are issued only once every pet's required documents are approved
// (Andrew, 29 Nov 2026: "This stage is mandatory before a ticket can be issued").
// The rules live in the documents module (enquiries-docs), so both modules agree on
// what counts. Its checklist.js is used when present; otherwise the same logic is
// applied to its config.js. Without the documents module, nothing is enforced.
// Passengers travelling without a pet need no pet documents.

let checklistMod = null, config = null;
try { checklistMod = require('../enquiries-docs/checklist'); } catch { /* older documents module */ }
try { config = require('../enquiries-docs/config'); } catch { /* documents module not installed */ }

const RANK = { approved: 3, pending: 2, rejected: 1 };

function fallbackChecklist(pets, docs, direction) {
  return pets.map(pet => ({
    pet,
    items: config.requirementsFor(direction, pet.species).map(r => {
      const best = docs.filter(d => r.accepts.includes(d.doc_type) && (d.booking_dog_id == null || d.booking_dog_id === pet.id))
        .sort((a, b) => (RANK[b.status] || 0) - (RANK[a.status] || 0))[0];
      return { key: r.key, label: r.label, status: best ? best.status : 'missing' };
    }),
  }));
}

/**
 * Document status for a booking (with booking.dogs loaded, as getBooking does).
 * Returns { ok, enforced, pets: [{ pet, items: [{ label, status }] }], missing: [{ pet, label, status }] }
 * status is 'approved' | 'pending' | 'rejected' | 'missing'.
 */
function documentStatus(db, booking, direction) {
  const none = { ok: true, enforced: false, pets: [], missing: [] };
  if (process.env.BOARDING_PASS_REQUIRES_DOCS === 'false' || !config) return none;
  const pets = (booking.dogs || []).filter(d => d.active);
  if (!pets.length || direction === 'domestic') return { ...none, enforced: true };
  let docs;
  try { docs = db.prepare('SELECT doc_type, status, booking_dog_id FROM pet_documents WHERE booking_id = ?').all(booking.id); }
  catch { return none; } // documents table not created (module not mounted)
  const lists = checklistMod ? checklistMod.checklist(pets, docs, direction) : fallbackChecklist(pets, docs, direction);
  const missing = lists.flatMap(({ pet, items }) => items.filter(i => i.status !== 'approved').map(i => ({ pet, label: i.label, status: i.status })));
  return { ok: missing.length === 0, enforced: true, pets: lists, missing };
}

module.exports = { documentStatus };
