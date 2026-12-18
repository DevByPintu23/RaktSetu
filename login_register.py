import secrets
from flask import Blueprint, jsonify, request
from werkzeug.security import check_password_hash, generate_password_hash
from backend.database import get_db

auth_bp = Blueprint("auth", __name__, url_prefix="/api")

VALID_ROLES = {"patient", "donor", "blood_bank", "admin"}


@auth_bp.post("/register")
def register():
    data = request.get_json(silent=True) or {}
    role = str(data.get("role") or "patient").strip().lower().replace(" ", "_")
    name = str(data.get("name") or "").strip()
    phone = str(data.get("phone") or "").strip()
    password = str(data.get("password") or "")
    blood_group = data.get("blood_group")
    bbid = (data.get("bbid") or "").strip() or None

    if role not in VALID_ROLES:
        return jsonify({"error": "Invalid role"}), 400
    if not name or not phone or not password:
        return jsonify({"error": "Name, phone, and password are required"}), 400

    db = get_db()
    existing = db.execute(
        "SELECT id FROM users WHERE phone = ? OR user_id = ?",
        (phone, phone),
    ).fetchone()
    if existing:
        return jsonify({"error": "Phone already registered"}), 409

    # Mobile number itself becomes the user_id
    user_id = phone

    if role == "blood_bank" and not bbid:
        bbid = f"BB-BR-{secrets.randbelow(90000) + 10000}"

    pw_hash = generate_password_hash(password)
    approved = 0 if role == "blood_bank" else 1

    cur = db.execute(
        """
        INSERT INTO users (user_id, role, name, phone, blood_group, bbid, password_hash, approved, strikes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
        """,
        (user_id, role, name, phone, blood_group, bbid, pw_hash, approved),
    )
    db.commit()

    user = {
        "id": cur.lastrowid,
        "user_id": user_id,
        "role": role,
        "name": name,
        "phone": phone,
        "blood_group": blood_group,
        "bbid": bbid,
        "approved": approved,
    }
    return jsonify(
        {
            "user": user,
            "user_id": user_id,
            "message": "You registered successfully. Your mobile number is your User ID.",
        }
    ), 201


@auth_bp.post("/login")
def login():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("user_id") or data.get("phone") or "").strip()
    password = str(data.get("password") or "")

    if not identifier or not password:
        return jsonify({"error": "User ID / mobile number and password are required"}), 400

    db = get_db()
    row = db.execute(
        "SELECT * FROM users WHERE user_id = ? OR phone = ?",
        (identifier, identifier),
    ).fetchone()

    if not row or not check_password_hash(row["password_hash"], password):
        return jsonify({"error": "Invalid credentials"}), 401

    user = {
        "id": row["id"],
        "user_id": row["user_id"],
        "role": row["role"],
        "name": row["name"],
        "phone": row["phone"],
        "blood_group": row["blood_group"],
        "bbid": row["bbid"],
        "approved": row["approved"],
    }
    return jsonify({"user": user}), 200