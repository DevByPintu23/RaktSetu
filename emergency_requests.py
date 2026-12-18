from datetime import datetime
from flask import Blueprint, jsonify, request
from backend.blood_rules import COMPATIBILITY, is_donor_eligible, next_radius
from backend.database import get_db

req_bp = Blueprint("requests", __name__, url_prefix="/api")
RADAR_STEPS = [5.0, 10.0, 20.0]


def _ensure_columns(db):
    req_cols = [r["name"] for r in db.execute("PRAGMA table_info(blood_requests)").fetchall()]
    if "slip_ref" not in req_cols:
        db.execute("ALTER TABLE blood_requests ADD COLUMN slip_ref TEXT")
    if "patient_lat" not in req_cols:
        db.execute("ALTER TABLE blood_requests ADD COLUMN patient_lat REAL")
    if "patient_lon" not in req_cols:
        db.execute("ALTER TABLE blood_requests ADD COLUMN patient_lon REAL")
    if "patient_location_text" not in req_cols:
        db.execute("ALTER TABLE blood_requests ADD COLUMN patient_location_text TEXT")

    t_cols = [r["name"] for r in db.execute("PRAGMA table_info(request_targets)").fetchall()]
    if "target_lat" not in t_cols:
        db.execute("ALTER TABLE request_targets ADD COLUMN target_lat REAL")
    if "target_lon" not in t_cols:
        db.execute("ALTER TABLE request_targets ADD COLUMN target_lon REAL")
    if "target_location_text" not in t_cols:
        db.execute("ALTER TABLE request_targets ADD COLUMN target_location_text TEXT")
    if "location_mode" not in t_cols:
        db.execute("ALTER TABLE request_targets ADD COLUMN location_mode TEXT")
    if "updated_at" not in t_cols:
        db.execute("ALTER TABLE request_targets ADD COLUMN updated_at TEXT")

    db.commit()


def _populate_targets_for_radius(db, req_id: int, blood_group: str, radius_km: float):
    compatible_groups = COMPATIBILITY.get(blood_group, [blood_group])
    placeholders = ",".join("?" for _ in compatible_groups)

    existing_targets = db.execute(
        "SELECT target_type, target_user_id FROM request_targets WHERE request_id = ?",
        (req_id,),
    ).fetchall()
    existing_keys = {(t["target_type"], t["target_user_id"]) for t in existing_targets}

    if radius_km <= 5.0:
        donor_limit, bank_limit, base_dist = 2, 1, 1.2
    elif radius_km <= 10.0:
        donor_limit, bank_limit, base_dist = 4, 2, 5.6
    else:
        donor_limit, bank_limit, base_dist = 6, 3, 11.4

    donors = db.execute(
        f"""
        SELECT user_id, name, phone, last_donation
        FROM users
        WHERE role = 'donor' AND blood_group IN ({placeholders})
        LIMIT ?
        """,
        (*compatible_groups, donor_limit),
    ).fetchall()

    added = []
    donor_idx = 0
    for d in donors:
        key = ("donor", d["user_id"])
        if key in existing_keys:
            continue
        last_don = d["last_donation"] if "last_donation" in d.keys() else None
        if not is_donor_eligible(last_don):
            continue
        dist = round(min(radius_km - 0.3, base_dist + donor_idx * 1.3), 1)
        donor_idx += 1
        cur = db.execute(
            """
            INSERT INTO request_targets
                (request_id, target_type, target_user_id, target_name, target_phone, distance_km, status, phone_unlocked)
            VALUES (?, 'donor', ?, ?, ?, ?, 'Pending', 0)
            """,
            (req_id, d["user_id"], d["name"], d["phone"], dist),
        )
        existing_keys.add(key)
        added.append(
            {
                "id": cur.lastrowid,
                "target_type": "donor",
                "target_user_id": d["user_id"],
                "target_name": d["name"],
                "distance_km": dist,
                "status": "Pending",
            }
        )

    banks = db.execute(
        "SELECT user_id, name, phone FROM users WHERE role = 'blood_bank' LIMIT ?",
        (bank_limit,),
    ).fetchall()
    for idx, b in enumerate(banks):
        key = ("blood_bank", b["user_id"])
        if key in existing_keys:
            continue
        dist = round(min(radius_km - 0.2, base_dist + 1.4 + idx * 1.9), 1)
        cur = db.execute(
            """
            INSERT INTO request_targets
                (request_id, target_type, target_user_id, target_name, target_phone, distance_km, status, phone_unlocked)
            VALUES (?, 'blood_bank', ?, ?, ?, ?, 'Pending', 0)
            """,
            (req_id, b["user_id"], b["name"], b["phone"], dist),
        )
        existing_keys.add(key)
        added.append(
            {
                "id": cur.lastrowid,
                "target_type": "blood_bank",
                "target_user_id": b["user_id"],
                "target_name": b["name"],
                "distance_km": dist,
                "status": "Pending",
            }
        )

    return added


@req_bp.get("/requests")
def list_requests():
    db = get_db()
    _ensure_columns(db)

    rows = db.execute("SELECT * FROM blood_requests ORDER BY id DESC").fetchall()
    result = []
    for r in rows:
        item = dict(r)
        targets = db.execute(
            "SELECT * FROM request_targets WHERE request_id = ? ORDER BY distance_km ASC, id ASC",
            (r["id"],),
        ).fetchall()
        item["matches"] = [dict(t) for t in targets]
        result.append(item)

    return jsonify(result)


@req_bp.post("/requests")
def create_request():
    data = request.get_json(silent=True) or request.form.to_dict() or {}

    patient_id = (
        data.get("patient_user_id")
        or data.get("patient_id")
        or "GUEST-PATIENT"
    ).strip()
    blood_group = (data.get("blood_group") or "B+").strip().upper()
    units = max(1, int(data.get("units") or 1))
    urgency = (data.get("urgency") or "Emergency").strip()
    radius_km = float(data.get("radius_km") or 5.0)
    patient_lat = data.get("patient_lat")
    patient_lon = data.get("patient_lon")
    patient_location_text = (data.get("city") or data.get("patient_location_text") or "Patna").strip()

    uploaded_name = ""
    if request.files:
        uploaded = next(iter(request.files.values()), None)
        if uploaded and uploaded.filename:
            uploaded_name = uploaded.filename.strip()

    slip_ref = (
        data.get("slip_ref")
        or data.get("slip_reference")
        or data.get("slip_id")
        or data.get("slip_file_name")
        or uploaded_name
        or f"SLIP-{datetime.now().strftime('%H%M%S')}"
    ).strip().upper()

    db = get_db()
    _ensure_columns(db)

    user = db.execute("SELECT strikes FROM users WHERE user_id = ?", (patient_id,)).fetchone()
    if user and (user["strikes"] or 0) >= 3:
        return jsonify({"error": "Account blocked (3 strikes)"}), 403

    dup = db.execute("SELECT id FROM blood_requests WHERE slip_ref = ?", (slip_ref,)).fetchone()
    slip_status = "PENDING_REVIEW" if dup else "VERIFIED"

    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    cur = db.execute(
        """
        INSERT INTO blood_requests
            (patient_user_id, blood_group, units, urgency, slip_id, slip_ref, slip_status, radius_km, status, created_at, patient_lat, patient_lon, patient_location_text)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)
        """,
        (
            patient_id,
            blood_group,
            units,
            urgency,
            slip_ref,
            slip_ref,
            slip_status,
            radius_km,
            now,
            patient_lat,
            patient_lon,
            patient_location_text,
        ),
    )
    req_id = cur.lastrowid

    targets = _populate_targets_for_radius(db, req_id, blood_group, radius_km)
    expanded_to = radius_km

    if not targets:
        for step in RADAR_STEPS:
            if step <= radius_km:
                continue
            targets = _populate_targets_for_radius(db, req_id, blood_group, step)
            expanded_to = step
            db.execute("UPDATE blood_requests SET radius_km = ? WHERE id = ?", (step, req_id))
            if targets:
                break

    db.commit()

    return (
        jsonify(
            {
                "request_id": req_id,
                "slip_ref": slip_ref,
                "slip_status": slip_status,
                "radius_km": expanded_to,
                "next_radius_km": next_radius(expanded_to),
                "status": "PENDING",
                "matches": targets,
            }
        ),
        201,
    )


@req_bp.post("/requests/<int:req_id>/expand-radar")
def expand_radar(req_id: int):
    db = get_db()
    _ensure_columns(db)
    req_row = db.execute("SELECT * FROM blood_requests WHERE id = ?", (req_id,)).fetchone()
    if not req_row:
        return jsonify({"error": "Request not found"}), 404

    if req_row["status"] in ("ACCEPTED", "FULFILLED", "CLOSED"):
        return jsonify(
            {
                "request_id": req_id,
                "radius_km": float(req_row["radius_km"] or 5.0),
                "added_matches": 0,
                "status": req_row["status"],
            }
        )

    current_r = float(req_row["radius_km"] or 5.0)
    next_r = 10.0 if current_r < 10.0 else 20.0
    added = _populate_targets_for_radius(db, req_id, req_row["blood_group"], next_r)
    db.execute("UPDATE blood_requests SET radius_km = ? WHERE id = ?", (next_r, req_id))
    db.commit()

    return jsonify(
        {
            "request_id": req_id,
            "radius_km": next_r,
            "added_matches": len(added),
            "status": req_row["status"],
        }
    )


@req_bp.post("/requests/<int:req_id>/patient-location")
def update_patient_location(req_id: int):
    data = request.get_json(silent=True) or {}
    db = get_db()
    _ensure_columns(db)
    db.execute(
        """
        UPDATE blood_requests
        SET patient_lat = ?, patient_lon = ?, patient_location_text = ?
        WHERE id = ?
        """,
        (
            data.get("lat"),
            data.get("lon"),
            (data.get("location_text") or "").strip() or None,
            req_id,
        ),
    )
    db.commit()
    return jsonify({"request_id": req_id, "updated": True})


@req_bp.post("/requests/<int:req_id>/close")
def close_request(req_id: int):
    data = request.get_json(silent=True) or {}
    reason = (data.get("reason") or "FULFILLED").strip().upper()

    db = get_db()
    req_row = db.execute("SELECT id FROM blood_requests WHERE id = ?", (req_id,)).fetchone()
    if not req_row:
        return jsonify({"error": "Request not found"}), 404

    final_status = "CLOSED" if reason in ("CLOSED", "CANCELLED") else "FULFILLED"
    db.execute("UPDATE blood_requests SET status = ? WHERE id = ?", (final_status, req_id))
    db.execute(
        "UPDATE request_targets SET status = 'Filled' WHERE request_id = ? AND status = 'Pending'",
        (req_id,),
    )
    db.commit()

    return jsonify({"request_id": req_id, "status": final_status})


@req_bp.post("/matches/<int:match_id>/respond")
def respond_match(match_id: int):
    data = request.get_json(silent=True) or {}
    action = (data.get("action") or "").strip().lower()
    if action not in ("accept", "reject"):
        return jsonify({"error": "Invalid action"}), 400

    db = get_db()
    _ensure_columns(db)
    target = db.execute("SELECT * FROM request_targets WHERE id = ?", (match_id,)).fetchone()
    if not target:
        return jsonify({"error": "Match not found"}), 404

    req_id = target["request_id"]
    req_row = db.execute("SELECT * FROM blood_requests WHERE id = ?", (req_id,)).fetchone()

    if action == "accept" and req_row and req_row["status"] in ("ACCEPTED", "FULFILLED", "CLOSED"):
        return jsonify({"error": "Request already accepted by another donor or blood bank"}), 409

    new_status = "Accepted" if action == "accept" else "Rejected"
    unlocked = 1 if action == "accept" else 0
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    db.execute(
        """
        UPDATE request_targets
        SET status = ?, phone_unlocked = ?, target_lat = ?, target_lon = ?, target_location_text = ?, location_mode = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            new_status,
            unlocked,
            data.get("lat"),
            data.get("lon"),
            (data.get("location_text") or "").strip() or None,
            (data.get("location_mode") or "").strip() or None,
            now,
            match_id,
        ),
    )

    if action == "accept":
        db.execute("UPDATE blood_requests SET status = 'ACCEPTED' WHERE id = ?", (req_id,))
        # Baaki sab Pending donors & blood banks se request auto-close (Filled) kar do
        db.execute(
            """
            UPDATE request_targets
            SET status = 'Filled'
            WHERE request_id = ? AND id != ? AND status = 'Pending'
            """,
            (req_id, match_id),
        )
    elif req_row and req_row["status"] not in ("FULFILLED", "CLOSED", "ACCEPTED"):
        remaining = db.execute(
            "SELECT COUNT(*) AS cnt FROM request_targets WHERE request_id = ? AND status = 'Pending'",
            (req_id,),
        ).fetchone()["cnt"]
        if remaining == 0:
            cur_r = float(req_row["radius_km"] or 5.0)
            next_r = 10.0 if cur_r < 10.0 else 20.0
            _populate_targets_for_radius(db, req_id, req_row["blood_group"], next_r)
            db.execute("UPDATE blood_requests SET radius_km = ? WHERE id = ?", (next_r, req_id))

    patient_phone = None
    if action == "accept" and req_row:
        p_row = db.execute(
            "SELECT phone FROM users WHERE user_id = ?",
            (req_row["patient_user_id"],),
        ).fetchone()
        if p_row:
            patient_phone = p_row["phone"]

    db.commit()

    return jsonify(
        {
            "match_id": match_id,
            "status": new_status,
            "phone_unlocked": bool(unlocked),
            "patient_phone": patient_phone,
        }
    )