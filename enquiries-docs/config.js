// Document rules for the Malaga <-> Maidstone coach route (Spain, France,
// Great Britain).
// Rules set by Andrew (2026-11-29). Trips within one country need none.
//
// Spain or France -> UK (Great Britain)
//   microchip (before rabies vaccination); valid rabies vaccination (at least
//   21 days before entry, no more than 3 years old); EU pet passport or AHC;
//   dogs: tapeworm treatment 1 to 5 days before arrival; signed declaration
//   that the pet is not for sale and is fit to travel (form from the host).
// UK (Great Britain) -> Spain or France
//   microchip; valid rabies vaccination; AHC from an official UK vet issued
//   no more than 10 days before the pet enters the EU.
// Spain <-> France (dogs, cats, ferrets)
//   EU pet passport issued in an EU country; microchip (before rabies
//   vaccination); valid rabies vaccination recorded in the passport.
// All must be approved before a boarding pass is issued.

// Document types a customer can upload.
const DOC_TYPES = {
  pet_passport:       { label: 'EU pet passport' },
  health_certificate: { label: 'Animal Health Certificate (AHC)' },
  rabies_vaccination: { label: 'Rabies vaccination record' },
  microchip_record:   { label: 'Microchip record' },
  tapeworm_treatment: { label: 'Tapeworm treatment (vet-signed passport page or certificate entry)' },
  declaration:        { label: 'Signed declaration: not for sale or transfer of ownership, healthy and fit to travel, born and bred in captivity' },
  vaccination_record: { label: 'Other vaccinations' },
  vet_letter:         { label: 'Vet letter (medical condition or medication)' },
  passenger_id:       { label: 'Passport or ID card' },
  other:              { label: 'Other supporting document' },
};

// What each animal needs. A requirement is met by any of its `accepts` types,
// because a passport or AHC also records the microchip and rabies vaccination.
//   directions: 'to_gb' (into the UK), 'to_eu' (UK to Spain or France),
//   'eu_internal' (between Spain and France)
const BOTH = ['to_gb', 'to_eu'];
const REQUIREMENTS = [
  { key: 'eu_passport', label: 'EU pet passport', directions: ['eu_internal'],
    proof: 'Upload a photo of the passport pages showing your pet\'s details, microchip and rabies vaccination.',
    accepts: ['pet_passport'],
    hint: 'Must be issued in an EU country.' },
  { key: 'microchip', label: 'Microchip', directions: [...BOTH, 'eu_internal'],
    proof: 'Upload a photo or scan of the microchip record, or the passport page that shows the microchip number.',
    accepts: ['microchip_record', 'pet_passport', 'health_certificate'],
    hint: 'Implanted before the rabies vaccination. You will need to have the code available when providing evidence.' },
  { key: 'rabies_eu', label: 'Rabies vaccination', directions: ['eu_internal'],
    proof: 'Upload a photo of the passport page with the rabies vaccination.',
    accepts: ['pet_passport'],
    hint: 'Valid, and recorded in the EU pet passport.' },
  { key: 'rabies', label: 'Rabies vaccination', directions: BOTH,
    proof: 'Upload a photo or scan of the rabies vaccination record, or the passport page that shows it.',
    accepts: ['rabies_vaccination', 'pet_passport', 'health_certificate'],
    hint: 'Given at least 21 days before entry, and no more than 3 years ago.' },
  { key: 'passport_or_ahc', label: 'EU pet passport or Animal Health Certificate', directions: ['to_gb'],
    proof: 'Upload a photo of the passport\'s details pages, or a scan of the Animal Health Certificate.',
    accepts: ['pet_passport', 'health_certificate'],
    hint: 'Pets that live in Great Britain use an Animal Health Certificate instead.' },
  { key: 'ahc', label: 'Animal Health Certificate (AHC)', directions: ['to_eu'],
    proof: 'Upload a scan or photo of every page of the Animal Health Certificate.',
    accepts: ['health_certificate'],
    hint: 'From an official UK vet, issued no more than 10 days before your pet enters the EU.' },
  { key: 'tapeworm', label: 'Tapeworm treatment', directions: ['to_gb'], species: ['dog'],
    proof: 'Upload a photo of the vet-signed tapeworm entry in the passport or certificate.',
    accepts: ['tapeworm_treatment'],
    hint: 'Dogs only. A vet must give and record it 1 to 5 days before arrival in the UK.' },
  { key: 'declaration', label: 'Signed declaration', directions: ['to_gb'],
    proof: 'Upload a photo or scan of the signed declaration.',
    accepts: ['declaration'],
    hint: 'Confirms your pet is not for sale or transfer of ownership, is healthy and fit to travel, and was born and bred in captivity. Your host will give you the form.' },
];

// Each passenger whose journey checks ID uploads a photo of it too (Andrew, 21 Dec 2026: "Documents
// uploaded should be for passenger and pet, as both need validating"). Which passengers is decided
// by the booking module (passengersNeedingId option).
const PASSENGER_REQUIREMENT = { key: 'passenger_id', label: 'Passport or ID card', accepts: ['passenger_id'],
  proof: 'Upload a clear photo of the page with the photo and details.',
  hint: 'The same document as the details you gave when booking.' };

// species: 'dog', 'cat' or anything else; unknown is treated as a dog, the
// stricter case (only dogs need tapeworm treatment to enter the UK).
const requirementsFor = (direction, species) => {
  const d = ['to_eu', 'eu_internal', 'domestic'].includes(direction) ? direction : 'to_gb';
  const sp = ['dog', 'cat'].includes(species) ? species : species ? 'other' : 'dog';
  return REQUIREMENTS.filter((r) => r.directions.includes(d) && (!r.species || r.species.includes(sp)));
};

const SPECIES = { dog: 'Dog', cat: 'Cat', ferret: 'Ferret', other: 'Other' };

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

module.exports = { DOC_TYPES, REQUIREMENTS, PASSENGER_REQUIREMENT, requirementsFor, SPECIES, ENQUIRY_TOPICS, ALLOWED_TYPES, MAX_FILE_BYTES };
