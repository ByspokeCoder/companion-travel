// Per-pet document checklist, shared by the customer page and by other
// modules (boarding passes, manifest) that need to know if a booking is cleared.
const { requirementsFor } = require('./config');

const RANK = { approved: 3, pending: 2, rejected: 1 };

function petsFor(db, bookingId) {
  const hasActive = db.prepare(`SELECT 1 FROM pragma_table_info('booking_dogs') WHERE name = 'active'`).get();
  return db.prepare(`SELECT * FROM booking_dogs WHERE booking_id = ?${hasActive ? ' AND active = 1' : ''} ORDER BY id`).all(bookingId);
}

// For each pet, the best status among the documents that satisfy each
// requirement. A document uploaded without a specific pet counts for every pet.
// A booking with no pets (a passenger travelling alone) has nothing to check.
function checklist(pets, allDocs, direction) {
  // A file replaced by a newer upload on the same row no longer counts.
  const docs = allDocs.filter((d) => d.superseded_by == null);
  return pets.map((pet) => ({
    pet,
    items: requirementsFor(direction, pet.species).map((r) => {
      // Uploaded on this row, or a document type that covers it (a passport
      // also covers microchip and rabies). Best status wins, newest first.
      // (Only one file per row counts: a new upload on a row replaces the old one.)
      const best = docs.filter((d) => (d.requirement_key === r.key || r.accepts.includes(d.doc_type)) && (d.booking_dog_id == null || d.booking_dog_id === pet.id))
        .sort((a, b) => (RANK[b.status] || 0) - (RANK[a.status] || 0) || b.id - a.id)[0];
      return { key: r.key, label: r.label, hint: r.hint, proof: r.proof, status: best ? best.status : 'missing', doc: best || null };
    }),
  }));
}

// { cleared, outstanding: [{ pet, label, status }] }. A booking is cleared when
// every requirement for every pet has an approved document (trips within one
// country have no requirements, so they are always cleared).
function documentStatus(db, booking, direction) {
  const pets = petsFor(db, booking.id);
  const docs = db.prepare('SELECT * FROM pet_documents WHERE booking_id = ?').all(booking.id);
  const outstanding = [];
  for (const { pet, items } of checklist(pets, docs, direction)) {
    for (const i of items) if (i.status !== 'approved') outstanding.push({ pet: pet.name, label: i.label, status: i.status });
  }
  return { cleared: outstanding.length === 0, outstanding };
}

module.exports = { petsFor, checklist, documentStatus };
