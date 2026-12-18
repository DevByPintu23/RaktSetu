import sqlite3
from datetime import datetime
from flask import g
from werkzeug.security import generate_password_hash
from backend.config import BASE_DIR, DATA_DIR, DB_PATH


def get_db():
    if "db" not in g:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
    return g.db


def close_db(error=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    schema_file = BASE_DIR / "data" / "tables.sql"
    db.executescript(schema_file.read_text(encoding="utf-8"))

    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    stock_seed = [
        ("A+", 24, 0, 14),
        ("A-", 5, 0, 4),
        ("B+", 18, 0, 12),
        ("B-", 3, 0, 6),
        ("AB+", 9, 0, 20),
        ("AB-", 2, 0, 5),
        ("O+", 28, 0, 15),
        ("O-", 4, 0, 3),
    ]
    for group, units, reserved, exp_days in stock_seed:
        db.execute(
            "INSERT OR IGNORE INTO blood_stock (blood_group, units, reserved_units, expires_in_days, updated_at) VALUES (?, ?, ?, ?, ?)",
            (group, units, reserved, exp_days, now),
        )

    pw = generate_password_hash("123456")
    users_seed = [
        ("RS-2026-10001", "donor", "Amit Verma", "9835011122", pw, "B+", None, 1, 1, "2026-07-01", 0),
        ("RS-2026-10002", "donor", "Pooja Kumari", "9835011133", pw, "O-", None, 1, 1, "2026-06-10", 0),
        ("BB-BR-10234", "bank", "City Care Blood Centre", "9835099900", pw, None, "BB-BR-10234", 1, 1, None, 0),
        ("BB-BR-9041", "bank", "Sitamarhi Life Bank", "9835099911", pw, None, "BB-BR-9041", 0, 1, None, 0),
    ]
    for row in users_seed:
        db.execute(
            """
            INSERT OR IGNORE INTO users
            (user_id, role, name, phone, password_hash, blood_group, bbid, verified, available, last_donation, strikes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            row,
        )

    db.commit()
    db.close()