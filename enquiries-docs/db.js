// Creates only this module's tables. The shared DatabaseSync, and the
// bookings / booking_dogs tables, are owned by the seat-booking module.
function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS enquiries (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT,
      pet_name TEXT,
      pet_species TEXT,
      pet_breed TEXT,
      pet_weight_kg REAL,
      origin TEXT,
      destination TEXT,
      travel_date TEXT,
      topic TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','closed')),
      admin_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pet_documents (
      id INTEGER PRIMARY KEY,
      booking_id INTEGER NOT NULL,
      booking_dog_id INTEGER,
      doc_type TEXT NOT NULL,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      expires_on TEXT,
      customer_note TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      review_note TEXT,
      reviewed_at TEXT,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_pet_docs_booking ON pet_documents(booking_id);
    CREATE INDEX IF NOT EXISTS idx_pet_docs_status ON pet_documents(status);

    -- Audit trail of who did what to each document.
    CREATE TABLE IF NOT EXISTS pet_document_events (
      id INTEGER PRIMARY KEY,
      document_id INTEGER NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      note TEXT,
      at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // Added after the first release: upgrade existing databases in place.
  const cols = db.prepare(`SELECT name FROM pragma_table_info('enquiries')`).all().map((c) => c.name);
  if (!cols.includes('pet_species')) db.exec('ALTER TABLE enquiries ADD COLUMN pet_species TEXT');
  // Which checklist row an upload was made for (null for older or general uploads).
  const docCols = db.prepare(`SELECT name FROM pragma_table_info('pet_documents')`).all().map((c) => c.name);
  if (!docCols.includes('requirement_key')) db.exec('ALTER TABLE pet_documents ADD COLUMN requirement_key TEXT');
  // The document index (Andrew, 2026-12-21): who, which pet and which travel day each
  // file is for, copied from the booking so the list can be filtered and exported.
  // Kept up to date by refreshIndex() in index.js. encrypted = 1 once the file on
  // disk is AES-256-GCM encrypted (storage.js).
  const indexCols = {
    customer_name: 'TEXT', customer_email: 'TEXT', pet_name: 'TEXT', pet_species: 'TEXT',
    trip_code: 'TEXT', travel_date: 'TEXT', from_stop: 'TEXT', to_stop: 'TEXT', direction: 'TEXT',
    encrypted: 'INTEGER NOT NULL DEFAULT 0',
    // Set when the customer uploads a newer file on the same checklist row for the
    // same pet: the old file is kept for the record but no longer counts.
    superseded_by: 'INTEGER',
    uploaded_by: "TEXT NOT NULL DEFAULT 'customer'", // 'customer' or 'admin' (staff replaced the file)
    // A passenger's passport or ID card (Andrew, 21 Dec 2026): booking_passengers.id, booking_dog_id is null.
    passenger_id: 'INTEGER',
  };
  for (const [c, type] of Object.entries(indexCols)) if (!docCols.includes(c)) db.exec(`ALTER TABLE pet_documents ADD COLUMN ${c} ${type}`);
  // Email conversations (Andrew, 2026-12-21): every enquiry has a reference (EQ-XXXXXX, or the
  // customer's booking reference CT-XXXXXX), which goes in each email's subject so emails read
  // from the bookings@ mailbox (emails.js) can be filed against the enquiry and the booking.
  const enqCols = db.prepare(`SELECT name FROM pragma_table_info('enquiries')`).all().map((c) => c.name);
  if (!enqCols.includes('reference')) db.exec('ALTER TABLE enquiries ADD COLUMN reference TEXT');
  if (!enqCols.includes('booking_id')) db.exec('ALTER TABLE enquiries ADD COLUMN booking_id INTEGER');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_enquiries_ref ON enquiries(reference);
    CREATE TABLE IF NOT EXISTS email_messages (
      id INTEGER PRIMARY KEY,
      message_id TEXT UNIQUE,              -- the email's Message-ID header, so nothing is filed twice
      direction TEXT NOT NULL CHECK (direction IN ('in','out')),
      reference TEXT,                      -- CT-XXXXXX or EQ-XXXXXX found in the subject (or body)
      enquiry_id INTEGER,
      booking_id INTEGER,
      from_addr TEXT, from_name TEXT, to_addr TEXT, cc_addr TEXT,
      subject TEXT, body TEXT,
      in_reply_to TEXT,
      sent_at TEXT NOT NULL,
      source TEXT NOT NULL,                -- 'mailbox' (read from Inbox/Sent), 'console' (sent from the console), 'system', 'webhook'
      internal INTEGER NOT NULL DEFAULT 0, -- staff alert copies: kept for de-duplication, not shown in the conversation
      dismissed INTEGER NOT NULL DEFAULT 0,-- unmatched emails staff chose to ignore
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_ref ON email_messages(reference);
    CREATE INDEX IF NOT EXISTS idx_email_enq ON email_messages(enquiry_id);
    CREATE INDEX IF NOT EXISTS idx_email_booking ON email_messages(booking_id);
    -- Where the mailbox reader got to in each folder (IMAP UIDs).
    CREATE TABLE IF NOT EXISTS email_sync (folder TEXT PRIMARY KEY, uid_validity TEXT, last_uid INTEGER NOT NULL DEFAULT 0,
      checked_at TEXT, error TEXT);`);

  db.exec(`CREATE INDEX IF NOT EXISTS idx_pet_docs_travel ON pet_documents(travel_date);
    CREATE INDEX IF NOT EXISTS idx_pet_docs_pet ON pet_documents(booking_dog_id);`);
}

module.exports = { migrate };
