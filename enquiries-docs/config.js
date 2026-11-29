// Document rules match the site's FAQ: every trip needs proof of vaccinations
// and a microchip record; international routes (London to Paris) also need an
// Animal Health Certificate, which in turn needs a rabies vaccination.
// ASSUMPTION: to confirm with Andrew, including whether kennel cough must be
// covered because dogs share the lower deck.
//   scope 'all'           -> required on every trip
//   scope 'international' -> required only when the booking is international
//   scope 'optional'      -> can be uploaded, never required
const DOC_TYPES = {
  vaccination_record: { label: 'Vaccination record (up to date)', scope: 'all' },
  microchip_record:   { label: 'Microchip registration record', scope: 'all' },
  health_certificate: { label: 'Animal Health Certificate (AHC)', scope: 'international' },
  rabies_vaccination: { label: 'Rabies vaccination record', scope: 'international' },
  tapeworm_treatment: { label: 'Tapeworm treatment record (for return to Great Britain)', scope: 'optional' },
  vet_letter:         { label: 'Vet letter (medical condition or medication)', scope: 'optional' },
  other:              { label: 'Other supporting document', scope: 'optional' },
};

const requiredTypes = (international) => Object.entries(DOC_TYPES)
  .filter(([, t]) => t.scope === 'all' || (international && t.scope === 'international'))
  .map(([type]) => type);

const ENQUIRY_TOPICS = {
  booking: 'Booking a seat and kennel',
  coaching: 'Travel coaching for my dog',
  private_hire: 'Private hire of the coach',
  route: 'Suggesting a route',
  documents: 'Help with documents',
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

module.exports = { DOC_TYPES, requiredTypes, ENQUIRY_TOPICS, ALLOWED_TYPES, MAX_FILE_BYTES };
