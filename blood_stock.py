from datetime import datetime
from flask import Blueprint, jsonify, request
from backend.database import get_db

stock_bp = Blueprint("stock", __name__, url_prefix="/api")


@stock_bp.get("/stock")
def get_stock():
    rows = get_db().execute("SELECT * FROM blood_stock ORDER BY blood_group").fetchall()
    return jsonify([dict(r) for r in rows])


@stock_bp.post("/stock/adjust")
def adjust_stock():
    data = request.get_json(force=True)
    group = data.get("blood_group")
    delta = int(data.get("delta", 0))
    db = get_db()
    row = db.execute("SELECT * FROM blood_stock WHERE blood_group = ?", (group,)).fetchone()
    if not row:
        return jsonify({"error": "Invalid blood group"}), 404
    new_units = max(0, row["units"] + delta)
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    db.execute("UPDATE blood_stock SET units = ?, updated_at = ? WHERE blood_group = ?", (new_units, now, group))
    db.commit()
    return jsonify({"blood_group": group, "units": new_units, "updated_at": now})


@stock_bp.get("/expiry-alerts")
def get_expiry():
    rows = get_db().execute("SELECT * FROM blood_stock WHERE expires_in_days <= 7 ORDER BY expires_in_days").fetchall()
    return jsonify([dict(r) for r in rows])


@stock_bp.post("/expiry-alerts/respond")
def respond_expiry():
    data = request.get_json(force=True)
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    db = get_db()
    db.execute(
        "INSERT INTO expiry_alerts (blood_group, units, expires_in_days, hospital_response, created_at) VALUES (?, ?, ?, ?, ?)",
        (data["blood_group"], data["units"], data["expires_in_days"], data["response"], now),
    )
    db.commit()
    return jsonify({"status": "recorded"})