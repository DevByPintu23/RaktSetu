from datetime import datetime, timedelta

COMPATIBILITY = {
    "O-": ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"],
    "O+": ["O+", "A+", "B+", "AB+"],
    "A-": ["A-", "A+", "AB-", "AB+"],
    "A+": ["A+", "AB+"],
    "B-": ["B-", "B+", "AB-", "AB+"],
    "B+": ["B+", "AB+"],
    "AB-": ["AB-", "AB+"],
    "AB+": ["AB+"],
}

RADII = [5, 10, 25]


def is_donor_eligible(last_donation_str, min_days=90):
    if not last_donation_str:
        return True
    try:
        last_dt = datetime.strptime(last_donation_str, "%Y-%m-%d")
        return datetime.now() >= last_dt + timedelta(days=min_days)
    except ValueError:
        return True


def next_radius(current_km):
    if current_km < 10:
        return 10
    return 25