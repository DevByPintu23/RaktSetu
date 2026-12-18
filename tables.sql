CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    blood_group TEXT,
    bbid TEXT,
    verified INTEGER DEFAULT 1,
    approved INTEGER NOT NULL DEFAULT 1,
    available INTEGER DEFAULT 1,
    last_donation TEXT,
    strikes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS blood_stock (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bbid TEXT NOT NULL,
    blood_group TEXT NOT NULL,
    units INTEGER NOT NULL DEFAULT 0,
    reserved_units INTEGER NOT NULL DEFAULT 0,
    expires_in_days INTEGER NOT NULL DEFAULT 14,
    expiry_date TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS blood_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_user_id TEXT NOT NULL,
    blood_group TEXT NOT NULL,
    units INTEGER NOT NULL DEFAULT 1,
    urgency TEXT NOT NULL DEFAULT 'Normal',
    slip_id TEXT,
    slip_status TEXT NOT NULL DEFAULT 'Pending',
    radius_km REAL NOT NULL DEFAULT 5.0,
    status TEXT NOT NULL DEFAULT 'Open',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS request_targets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL,
    target_type TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    target_name TEXT NOT NULL,
    target_phone TEXT,
    distance_km REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'Pending',
    phone_unlocked INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (request_id) REFERENCES blood_requests(id)
);

CREATE TABLE IF NOT EXISTS expiry_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bbid TEXT NOT NULL,
    blood_group TEXT NOT NULL,
    units INTEGER NOT NULL DEFAULT 0,
    expiry_date TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);