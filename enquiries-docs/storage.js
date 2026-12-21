// Secure, logically filed storage for uploaded pet documents.
//
// Every file is encrypted with AES-256-GCM before it touches the disk, so a
// copied disk or backup is unreadable without DOCUMENT_KEY. Each file holds
// its own random IV and authentication tag, so it can be decrypted from a
// backup on its own; tampering or a wrong key makes decryption fail.
//
// Files are filed by booking and pet, under names that say what they are:
//   <UPLOAD_DIR>/bookings/CT-ABC123/pet-12-bella/2026-12-21_rabies-vaccination_1a2b3c4d.pdf.enc
//   <UPLOAD_DIR>/bookings/CT-ABC123/whole-booking/2026-12-21_vet-letter_5e6f7a8b.pdf.enc
// The database (pet_documents) is the index: customer, pet, travel day, trip,
// document type and review status for every file.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = Buffer.from('CTD1'); // Companion Travel Document, format 1
const IV_LEN = 12;
const TAG_LEN = 16;

const slug = (s, max = 40) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || 'x';

/** 32-byte key from DOCUMENT_KEY: 64 hex characters are used as they are; any other text is hashed. */
function keyFrom(value) {
  const v = String(value).trim();
  if (/^[0-9a-f]{64}$/i.test(v)) return Buffer.from(v, 'hex');
  if (v.length < 32) throw new Error('DOCUMENT_KEY must be at least 32 characters (or 64 hex characters)');
  return crypto.createHash('sha256').update(v).digest();
}

/**
 * The key: DOCUMENT_KEY when set (required in production). For local use only,
 * a key is made once and kept in data/document.key so files survive restarts.
 */
function loadKey({ documentKey = process.env.DOCUMENT_KEY, uploadDir, production = process.env.NODE_ENV === 'production' } = {}) {
  if (documentKey) return keyFrom(documentKey);
  if (production) throw new Error('DOCUMENT_KEY must be set in production (uploaded pet documents are encrypted with it)');
  const file = path.join(path.dirname(path.resolve(uploadDir)), 'document.key');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    console.warn(`[enquiries-docs] DOCUMENT_KEY not set; made a local key in ${file} (set DOCUMENT_KEY in production)`);
  }
  return keyFrom(fs.readFileSync(file, 'utf8'));
}

function createDocumentStore({ uploadDir, key }) {
  const root = path.resolve(uploadDir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });

  // Never let a stored name point outside the upload folder.
  const abs = (rel) => {
    const p = path.resolve(root, rel);
    if (p !== root && !p.startsWith(root + path.sep)) throw new Error('Bad document path');
    return p;
  };

  const encrypt = (buf) => {
    const iv = crypto.randomBytes(IV_LEN);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(MAGIC);
    const body = Buffer.concat([c.update(buf), c.final()]);
    return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
  };
  const isEncrypted = (buf) => buf.length >= MAGIC.length + IV_LEN + TAG_LEN && buf.subarray(0, MAGIC.length).equals(MAGIC);
  const decrypt = (buf) => {
    const iv = buf.subarray(MAGIC.length, MAGIC.length + IV_LEN);
    const tag = buf.subarray(MAGIC.length + IV_LEN, MAGIC.length + IV_LEN + TAG_LEN);
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAAD(MAGIC); d.setAuthTag(tag);
    return Buffer.concat([d.update(buf.subarray(MAGIC.length + IV_LEN + TAG_LEN)), d.final()]);
  };

  /** Relative path for a new file: bookings/<ref>/<pet folder>/<date>_<type>_<random>.<ext>.enc */
  function pathFor({ reference, petId, petName, passengerId, passengerName, docType, ext, when = new Date() }) {
    const pet = passengerId ? `passenger-${passengerId}-${slug(passengerName, 30)}` : petId ? `pet-${petId}-${slug(petName, 30)}` : 'whole-booking';
    const name = `${when.toISOString().slice(0, 10)}_${slug(docType)}_${crypto.randomBytes(4).toString('hex')}.${slug(ext, 5)}.enc`;
    return path.posix.join('bookings', slug(reference, 20).toUpperCase(), pet, name);
  }

  /** Encrypt and write. Returns the relative stored name for the index. */
  function save(buf, meta) {
    const rel = pathFor(meta);
    const file = abs(rel);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, encrypt(buf), { mode: 0o600, flag: 'wx' });
    return rel;
  }

  /** The original bytes, or null if the file is missing. Throws if it fails to decrypt or its checksum is wrong. */
  function read(doc) {
    const file = abs(doc.stored_name);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file);
    const buf = isEncrypted(raw) ? decrypt(raw) : raw; // files from before encryption
    if (doc.sha256 && crypto.createHash('sha256').update(buf).digest('hex') !== doc.sha256) throw new Error(`Document ${doc.id} does not match its checksum`);
    return buf;
  }

  /** Every file under the upload folder, as relative paths (for backups). */
  function listFiles(dir = root) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...listFiles(p));
      else if (e.isFile()) out.push(path.relative(root, p).split(path.sep).join('/'));
    }
    return out.sort();
  }

  return { root, abs, encrypt, decrypt, isEncrypted, pathFor, save, read, listFiles, slug };
}

module.exports = { createDocumentStore, loadKey, keyFrom, slug };
