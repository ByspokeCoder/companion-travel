// Document rules for the Malaga <-> Maidstone coach route (Spain, France,
// Great Britain).
// Rules come from Andrew's "How it works" wording (2026-11-29): when departure
// and destination are in different countries every pet needs a microchip, a
// rabies vaccination, a pet passport and a vet health certificate issued less
// than 48 hours before departure; dogs entering the UK also need tapeworm
// treatment 1 to 5 days before arrival. All must be approved before a
// boarding pass is issued. Trips within one country need no documents.

// Document types a customer can upload.
const DOC_TYPES = {
  pet_passport:       { label: 'Pet passport' },
  health_certificate: { label: 'Animal Health Certificate (AHC)' },
  fit_to_travel:      { label: 'Vet health certificate (fit to travel, under 48 hours old)' },
  rabies_vaccination: { label: 'Rabies vaccination record' },
  microchip_record:   { label: 'Microchip record' },
  tapeworm_treatment: { label: 'Tapeworm treatment (vet-signed passport page or certificate entry)' },
  vaccination_record: { label: 'Other vaccinations' },
  vet_letter:         { label: 'Vet letter (medical condition or medication)' },
  other:              { label: 'Other supporting document' },
};

// What each animal needs. A requirement is met by any of its `accepts` types,
// because a pet passport also records the microchip and rabies vaccination.
//   directions: 'to_gb' (Spain to UK), 'to_eu' (UK to Spain); 'domestic' needs none.
const INTERNATIONAL = ['to_gb', 'to_eu'];
const REQUIREMENTS = [
  { key: 'microchip', label: 'Microchip',
    accepts: ['microchip_record', 'pet_passport', 'health_certificate'], directions: INTERNATIONAL,
    hint: 'Your pet passport shows this, or upload the microchip record.' },
  { key: 'rabies', label: 'Rabies vaccination',
    accepts: ['rabies_vaccination', 'pet_passport'], directions: INTERNATIONAL,
    hint: 'Usually given at least 21 days before travel. Your pet passport may already show it.' },
  { key: 'passport', label: 'Pet passport',
    accepts: ['pet_passport', 'health_certificate'], directions: INTERNATIONAL,
    hint: 'Pets that live in Great Britain can use an Animal Health Certificate instead.' },
  { key: 'fit_to_travel', label: 'Vet health certificate',
    accepts: ['fit_to_travel'], directions: INTERNATIONAL,
    hint: 'Issued by a vet less than 48 hours before departure.' },
  { key: 'tapeworm', label: 'Tapeworm treatment',
    accepts: ['tapeworm_treatment'], directions: ['to_gb'], species: ['dog'],
    hint: 'Dogs entering the UK only. A vet must give and record it 1 to 5 days before arrival.' },
];

// species: 'dog', 'cat' or anything else; unknown is treated as a dog, the
// stricter case (only dogs need tapeworm treatment to enter the UK).
const requirementsFor = (direction, species) => {
  const d = ['to_eu', 'domestic'].includes(direction) ? direction : 'to_gb';
  const sp = ['dog', 'cat'].includes(species) ? species : species ? 'other' : 'dog';
  return REQUIREMENTS.filter((r) => r.directions.includes(d) && (!r.species || r.species.includes(sp)));
};

const SPECIES = { dog: 'Dog', cat: 'Cat', other: 'Other' };

const ENQUIRY_TOPICS = {
  booking: 'Booking a seat and kennel',
  coaching: 'Travel coaching for my pet',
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

module.exports = { DOC_TYPES, REQUIREMENTS, requirementsFor, SPECIES, ENQUIRY_TOPICS, ALLOWED_TYPES, MAX_FILE_BYTES };
