from flask import Blueprint, jsonify, request
from backend.database import get_db

admin_bp = Blueprint("admin", __name__, url_prefix="/api/admin")


@admin_bp.get("")
def admin_overview():
    db = get_db()
    banks = db.execute("SELECT user_id, name, bbid, verified FROM users WHERE role = 'bank'").fetchall()
    flagged = db.execute("SELECT user_id, name, strikes FROM users WHERE strikes > 0").fetchall()
    return jsonify({"banks": [dict(b) for b in banks], "flagged": [dict(f) for f in flagged]})


@admin_bp.post("/approve-bank")
def approve_bank():
    data = request.get_json(force=True)
    db = get_db()
    db.execute("UPDATE users SET verified = 1 WHERE user_id = ?", (data["user_id"],))
    db.commit()
    return jsonify({"status": "approved"})