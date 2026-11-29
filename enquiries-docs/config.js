// Document rules for the Malaga <-> Maidstone coach route (Spain, France,
// Great Britain). Based on the non-commercial pet travel rules for dogs moving
// between the EU and Great Britain; ASSUMPTION: Andrew to confirm, and to
// re-check if a UK-EU veterinary (SPS) agreement changes them.
//
// Document types a customer can upload.
const DOC_TYPES = {
  pet_passport:       { label: 'EU pet passport' },
  health_certificate: { label: 'Animal Health Certificate (AHC)' },
  rabies_vaccination: { label: 'Rabies vaccination record' },
  microchip_record:   { label: 'Microchip record' },
  tapeworm_treatment: { label: 'Tapeworm treatment (vet-signed passport page or AHC entry)' },
  vaccination_record: { label: 'Other vaccinations (distemper, parvovirus, kennel cough)' },
  vet_letter:         { label: 'Vet letter (medical condition or medication)' },
  other:              { label: 'Other supporting document' },
};

// What each dog needs. A requirement is met by any of its `accepts` types,
// because an EU pet passport also records the microchip and rabies jab.
//   directions: 'to_gb' (Spain to UK), 'to_eu' (UK to Spain), 'domestic' (UK only)
const REQUIREMENTS = [
  { key: 'travel_document', label: 'EU pet passport or Animal Health Certificate',
    accepts: ['pet_passport', 'health_certificate'], directions: ['to_gb', 'to_eu'],
    hint: { to_gb: 'Dogs that live in Spain or elsewhere in the EU usually have an EU pet passport.',
            to_eu: 'A UK vet must issue the AHC no more than 10 days before we reach France. A valid EU pet passport also works.' } },
  { key: 'microchip', label: 'Microchip record',
    accepts: ['microchip_record', 'pet_passport', 'health_certificate'], directions: ['to_gb', 'to_eu', 'domestic'],
    hint: 'The chip must be fitted before (or on the same day as) the rabies vaccination.' },
  { key: 'rabies', label: 'Rabies vaccination',
    accepts: ['rabies_vaccination', 'pet_passport'], directions: ['to_gb', 'to_eu'],
    hint: 'Given at least 21 days before travel, when your dog was at least 12 weeks old.' },
  { key: 'tapeworm', label: 'Tapeworm treatment',
    accepts: ['tapeworm_treatment'], directions: ['to_gb'],
    hint: 'Needed to enter Great Britain. A vet must give and record it 1 to 5 days (24 to 120 hours) before we arrive in the UK.' },
  // ASSUMPTION: Companion Travel's own rule because dogs share the lower deck.
  { key: 'vaccinations', label: 'Other vaccinations up to date',
    accepts: ['vaccination_record', 'pet_passport'], directions: ['to_gb', 'to_eu', 'domestic'],
    hint: 'Our own rule, as dogs travel together: distemper, parvovirus and kennel cough.' },
];

// Unknown direction shows the Spain-to-UK list, which is the fuller one.
const requirementsFor = (direction) => {
  const d = ['to_eu', 'domestic'].includes(direction) ? direction : 'to_gb';
  return REQUIREMENTS.filter((r) => r.directions.includes(d))
    .map((r) => ({ ...r, hint: typeof r.hint === 'string' ? r.hint : r.hint[d] || '' }));
};

const ENQUIRY_TOPICS = {
  booking: 'Booking a seat and kennel',
  coaching: 'Travel coaching for my dog',
  documents: 'Help with pet travel documents',
  private_hire: 'Private hire of the coach',
  other: 'Something else',
};

// ASSUMPTION: PDFs and photos/scans only, 10 MB each. HEIC is accepted because
// iPhones produce it; admins may need a viewer that supports it.
const ALLOWED_TYPES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
};
const MAX_FILE_BYTES = 10 * 1024 * 1024;

module.exports = { DOC_TYPES, REQUIREMENTS, requirementsFor, ENQUIRY_TOPICS, ALLOWED_TYPES, MAX_FILE_BYTES };
