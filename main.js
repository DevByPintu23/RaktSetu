let currentUser = null;
let latestRequests = [];
let donorAvailable = true;
let selectedStockGroup = "A+";
let bbStockMap = {};
let bbExpiryMap = {};
let bbRequestStates = {};
let autoExpandTimer = null;
let pendingAcceptContext = null;
let capturedGps = null;
let activeMapContext = null;

const ADMIN_FIXED_ID = "7761935312";
const ADMIN_FIXED_PASS = "Pintu@12";

const AUTO_EXPAND_DELAY_MS = 15000;
const ALL_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
const DEFAULT_UNITS = { "A+": 24, "A-": 6, "B+": 30, "B-": 4, "AB+": 12, "AB-": 3, "O+": 45, "O-": 8 };

const USERS_KEY = "raktsetu_local_users_v1";
const VERIFIED_IDS_KEY = "raktsetu_verified_entities_v1";
const PENDING_IDS_KEY = "raktsetu_pending_entities_v1";
const CAMPS_KEY = "raktsetu_global_camp_alerts_v1";
const HOSP_EXP_KEY = "raktsetu_hospital_expiry_alerts_v1";
const HOSP_REQ_KEY = "raktsetu_hospital_requests_v1";
const SLIPS_KEY = "raktsetu_request_slips_v1";

const DEFAULT_VERIFIED_IDS = [
  { type: "blood_bank", id: "BB-RB-001", name: "Sitamarhi Blood Bank", verifiedAt: "Pre-verified" },
  { type: "hospital", id: "HOSP-BR-1042", name: "Navjeevan Multispeciality Hospital", verifiedAt: "Pre-verified" },
  { type: "ngo", id: "BR/2026/1001", name: "Seva Sankalp NGO", verifiedAt: "Pre-verified" },
];

const DEFAULT_CAMPS = [
  { id: "camp-patna-1", title: "PMCH Emergency Blood Drive", city: "Patna", date: "28 Dec 2026", time: "9:30 AM – 3:00 PM", ngoName: "Bihar Red Cross" },
  { id: "camp-sitamarhi-1", title: "Sadar Hospital Voluntary Camp", city: "Sitamarhi", date: "04 Jan 2027", time: "10:00 AM – 4:00 PM", ngoName: "Seva Sankalp NGO" },
];

const DEFAULT_EXPIRY_ALERTS = [
  { id: "exp-1", bankName: "Sitamarhi Blood Bank", bloodGroup: "A-", units: 6, expiryDate: "23 Dec 2026", status: "PENDING" },
  { id: "exp-2", bankName: "City Blood Bank Patna", bloodGroup: "AB-", units: 3, expiryDate: "24 Dec 2026", status: "PENDING" },
];

const welcomeScreen = document.getElementById("welcomeScreen");
const authScreen = document.getElementById("authScreen");
const logoutBtn = document.getElementById("logoutBtn");
const statusBanner = document.getElementById("statusBanner");

const allDashboards = {
  patient: document.getElementById("dash-patient"),
  donor: document.getElementById("dash-donor"),
  blood_bank: document.getElementById("dash-blood_bank"),
  hospital: document.getElementById("dash-hospital"),
  ngo: document.getElementById("dash-ngo"),
  admin: document.getElementById("dash-admin"),
};

function byId(id) { return document.getElementById(id); }
function setText(id, val) { const el = byId(id); if (el) el.textContent = val; }
function escapeAttr(val) {
  const amp = String.fromCharCode(38);
  return String(val ?? "").replace(/&/g, `${amp}amp;`).replace(/"/g, `${amp}quot;`).replace(/</g, `${amp}lt;`).replace(/>/g, `${amp}gt;`);
}
function normalizeRole(role) { return String(role || "patient").trim().toLowerCase().replace(/[\s-]+/g, "_"); }
function normalizeId(val) { return String(val || "").trim().toUpperCase(); }
function formatDateTime(val) {
  if (!val) return "Not recorded";
  const parsed = new Date(String(val).replace(" ", "T"));
  if (Number.isNaN(parsed.getTime())) return String(val);
  return parsed.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
function readJson(key, fallback) { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; } }
function writeJson(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {} }
function setBanner(text) {
  if (!statusBanner) return;
  if (!text) { statusBanner.textContent = ""; statusBanner.classList.add("hidden"); return; }
  statusBanner.textContent = text; statusBanner.classList.remove("hidden");
}
function clearAutoExpandTimer() { if (autoExpandTimer) { clearTimeout(autoExpandTimer); autoExpandTimer = null; } }

/* Uploaded Slips Storage (Photo / PDF Data URL) */
function loadSavedSlips() { return readJson(SLIPS_KEY, {}); }
function saveSlipRecord(key, record) {
  if (!key || !record) return;
  const map = loadSavedSlips();
  map[String(key)] = record;
  writeJson(SLIPS_KEY, map);
}
function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    if (!file) return resolve(null);
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, type: file.type || "application/octet-stream", dataUrl: reader.result });
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}
function findSlipForRequest(r) {
  const map = loadSavedSlips();
  const candidates = [
    r?.id ? `req-${r.id}` : null,
    r?.request_id ? `req-${r.request_id}` : null,
    r?.slip_ref || null,
    r?.slip_id || null,
    r?.slip_file_name || null,
  ].filter(Boolean);
  for (const k of candidates) {
    if (map[String(k)]) return map[String(k)];
  }
  return null;
}

/* Admin Verification Registry & Pending Queue */
function loadVerifiedEntities() {
  const list = readJson(VERIFIED_IDS_KEY, null);
  if (!Array.isArray(list) || !list.length) { writeJson(VERIFIED_IDS_KEY, DEFAULT_VERIFIED_IDS); return [...DEFAULT_VERIFIED_IDS]; }
  return list;
}
function saveVerifiedEntities(list) { writeJson(VERIFIED_IDS_KEY, list); }
function isEntityVerified(type, id) {
  const target = normalizeId(id);
  return Boolean(target) && loadVerifiedEntities().some((e) => e.type === type && normalizeId(e.id) === target);
}
function loadPendingEntities() { const list = readJson(PENDING_IDS_KEY, []); return Array.isArray(list) ? list : []; }
function savePendingEntities(list) { writeJson(PENDING_IDS_KEY, list); }
function recordPendingEntity(type, id, name, phone) {
  const normId = normalizeId(id);
  if (!normId || isEntityVerified(type, normId)) return;
  const list = loadPendingEntities().filter((x) => !(x.type === type && normalizeId(x.id) === normId));
  list.unshift({ type, id: normId, name: name || normId, phone: phone || "", submittedAt: formatDateTime(new Date().toISOString()) });
  savePendingEntities(list);
}

/* Local Users */
function loadLocalUsers() { const list = readJson(USERS_KEY, []); return Array.isArray(list) ? list : []; }
function saveLocalUser(user) {
  const list = loadLocalUsers();
  const idx = list.findIndex((u) => String(u.user_id) === String(user.user_id));
  if (idx >= 0) list[idx] = { ...list[idx], ...user }; else list.push(user);
  writeJson(USERS_KEY, list);
}

/* Camps */
function loadCamps() { const list = readJson(CAMPS_KEY, null); if (!Array.isArray(list) || !list.length) { writeJson(CAMPS_KEY, DEFAULT_CAMPS); return [...DEFAULT_CAMPS]; } return list; }
function saveCamps(list) { writeJson(CAMPS_KEY, list); }

/* Hospital Expiry Alerts */
function loadHospitalExpiryAlerts() { const list = readJson(HOSP_EXP_KEY, null); if (!Array.isArray(list) || !list.length) { writeJson(HOSP_EXP_KEY, DEFAULT_EXPIRY_ALERTS); return [...DEFAULT_EXPIRY_ALERTS]; } return list; }
function saveHospitalExpiryAlerts(list) { writeJson(HOSP_EXP_KEY, list); }

/* Hospital Requests */
function loadHospitalRequests() { return readJson(HOSP_REQ_KEY, []); }
function saveHospitalRequests(list) { writeJson(HOSP_REQ_KEY, list); }

/* Donor History & Profile */
function donorStorageKey() { return `raktsetu_donor_profile_${currentUser?.user_id || "guest"}`; }
function donorHistoryKey() { return `raktsetu_donor_history_${currentUser?.user_id || "guest"}`; }
function loadDonationHistory() { const list = readJson(donorHistoryKey(), []); return Array.isArray(list) ? list : []; }
function appendDonationHistory(entry) {
  const list = loadDonationHistory();
  list.unshift({ id: entry.id || `DON-${Date.now()}`, recipient: entry.recipient || "Emergency Patient", bloodGroup: entry.bloodGroup || currentUser?.blood_group || "O+", units: Math.max(1, Number(entry.units || 1)), city: entry.city || loadDonorProfile().address || "Patna", date: entry.date || new Date().toISOString().slice(0, 10) });
  writeJson(donorHistoryKey(), list.slice(0, 50)); renderDonorHistory();
}
function renderDonorHistory() {
  const box = byId("donorHistoryList"); const countBadge = byId("donorHistoryCount"); if (!box) return;
  const list = loadDonationHistory();
  if (countBadge) countBadge.textContent = `${list.length} ${list.length === 1 ? "donation" : "donations"}`;
  box.innerHTML = list.length ? list.map((item) => `<div class="donor-history-item"><div><strong>To: ${escapeAttr(item.recipient)}</strong><div class="muted">City: ${escapeAttr(item.city)} · Date: <strong>${escapeAttr(item.date)}</strong></div></div><span class="tag-bg">${escapeAttr(item.bloodGroup)} · ${escapeAttr(item.units)}u</span></div>`).join("") : `<div class="muted">Abhi tak koi donation record nahi hai.</div>`;
}

function donorCampKey() { return `raktsetu_donor_camps_${currentUser?.user_id || "guest"}`; }
function renderDonorCampAlerts() {
  const box = byId("donorCampList"); if (!box) return;
  const reminders = readJson(donorCampKey(), {}); const camps = loadCamps();
  box.innerHTML = camps.map((camp) => `<div class="donor-camp-item"><div><strong>${escapeAttr(camp.title)}</strong><div class="muted">${escapeAttr(camp.city)} · ${escapeAttr(camp.date)} · ${escapeAttr(camp.time)} · NGO: ${escapeAttr(camp.ngoName || "Partner NGO")}</div></div><button type="button" class="btn-outline-sm ${reminders[camp.id] ? "camp-reminded" : ""}" data-camp-id="${escapeAttr(camp.id)}">${reminders[camp.id] ? "Alert Set ✓" : "Notify Me"}</button></div>`).join("");
  box.querySelectorAll("[data-camp-id]").forEach((btn) => { btn.onclick = () => { const id = btn.dataset.campId; const next = readJson(donorCampKey(), {}); next[id] = !next[id]; writeJson(donorCampKey(), next); renderDonorCampAlerts(); }; });
}

function loadDonorProfile() { return { address: currentUser?.city || "Patna", health: "None / Healthy", gender: currentUser?.gender || "Male", age: currentUser?.age || 22, weight: currentUser?.weight || 60, lastDonated: currentUser?.last_donation || "", ...readJson(donorStorageKey(), {}) }; }
function saveDonorProfile(data) { writeJson(donorStorageKey(), data); }
function getDonorLockInfo() {
  const profile = loadDonorProfile(); const lockDays = String(profile.gender).toLowerCase() === "female" ? 120 : 90;
  if (!profile.lastDonated) return { locked: false, daysLeft: 0, nextEligibleDate: null, lockDays, profile };
  const lastDt = new Date(profile.lastDonated); if (Number.isNaN(lastDt.getTime())) return { locked: false, daysLeft: 0, nextEligibleDate: null, lockDays, profile };
  const nextDt = new Date(lastDt.getTime() + lockDays * 86400000); const daysLeft = Math.ceil((nextDt.getTime() - Date.now()) / 86400000);
  return { locked: daysLeft > 0, daysLeft: Math.max(0, daysLeft), nextEligibleDate: nextDt, lockDays, profile };
}
function triggerDonorAutoLock(reasonText = "Donation completed", historyEntry = null) {
  const prev = loadDonorProfile(); const today = new Date().toISOString().slice(0, 10);
  saveDonorProfile({ ...prev, lastDonated: today });
  appendDonationHistory({ recipient: historyEntry?.recipient || "Direct Blood Bank / Camp", bloodGroup: historyEntry?.bloodGroup || currentUser?.blood_group || "O+", units: historyEntry?.units || 1, city: historyEntry?.city || prev.address || "Patna", date: today });
  setText("donorProfileMsg", `${reasonText}. ID auto-locked.`); renderDonorMeta();
}

/* Blood Bank Account */
function bbAccountStorageKey() { return `raktsetu_bb_account_${currentUser?.bbid || currentUser?.user_id || "BB-10234"}`; }
function loadBbAccount() { return { name: currentUser?.name || "City Blood Bank", address: currentUser?.city || "Patna", phone: currentUser?.phone || currentUser?.user_id || "Not set", email: currentUser?.email || "", license: currentUser?.bbid || "BB-10234", hours: "24×7 Open", ...readJson(bbAccountStorageKey(), {}) }; }
function saveBbAccount(data) { writeJson(bbAccountStorageKey(), data); }
function renderBloodBankMeta() {
  if (!currentUser) return;
  const acc = loadBbAccount(); const bbid = String(currentUser.bbid || acc.license || "BB-10234");
  setText("bbIdText", bbid.replace(/^BB-?/i, "") || "10234"); setText("bbNameText", acc.name || "City Blood Bank"); setText("bbBannerNameText", acc.name || "City Blood Bank");
  setText("bbAddressText", `Address: ${acc.address || "Patna"}`); setText("bbPhoneText", `Phone: ${acc.phone || "Not set"}`); setText("bbEmailText", `Email: ${acc.email || "Not set"}`);
  setText("bbLicenseText", `License: ${acc.license || bbid}`); setText("bbHoursText", `Hours: ${acc.hours || "24×7 Open"}`);
  if (byId("bbNameInput")) byId("bbNameInput").value = acc.name || ""; if (byId("bbAddressInput")) byId("bbAddressInput").value = acc.address || "";
  if (byId("bbPhoneInput")) byId("bbPhoneInput").value = acc.phone === "Not set" ? "" : acc.phone || ""; if (byId("bbEmailInput")) byId("bbEmailInput").value = acc.email || "";
  if (byId("bbLicenseInput")) byId("bbLicenseInput").value = acc.license || bbid; if (byId("bbHoursInput")) byId("bbHoursInput").value = acc.hours || "24×7 Open";
}
if (byId("bbEditAccountBtn")) byId("bbEditAccountBtn").onclick = () => { renderBloodBankMeta(); byId("bbAccountForm")?.classList.remove("hidden"); };
if (byId("bbCancelAccountBtn")) byId("bbCancelAccountBtn").onclick = () => byId("bbAccountForm")?.classList.add("hidden");
if (byId("bbAccountForm")) {
  byId("bbAccountForm").onsubmit = (e) => {
    e.preventDefault();
    const updated = { name: (byId("bbNameInput")?.value || "City Blood Bank").trim(), address: (byId("bbAddressInput")?.value || "Patna").trim(), phone: (byId("bbPhoneInput")?.value || "").trim() || "Not set", email: (byId("bbEmailInput")?.value || "").trim(), license: (byId("bbLicenseInput")?.value || currentUser?.bbid || "BB-10234").trim(), hours: byId("bbHoursInput")?.value || "24×7 Open" };
    saveBbAccount(updated); if (currentUser) Object.assign(currentUser, { name: updated.name, city: updated.address, phone: updated.phone, email: updated.email, bbid: updated.license });
    renderBloodBankMeta(); setText("bbAccountMsg", "Account details saved."); setTimeout(() => byId("bbAccountForm")?.classList.add("hidden"), 700);
  };
}

/* Patient Info & Slip Modal (Photo + PDF Viewer) */
function renderPatientInformation() {
  if (!currentUser) return;
  const city = currentUser.city || "Patna";
  const phone = currentUser.phone || currentUser.user_id || "-";
  if (byId("patientAccountCard")) {
    byId("patientAccountCard").innerHTML = `<div><strong>Name:</strong> ${escapeAttr(currentUser.name || "-")}</div><div><strong>User ID (Mobile):</strong> ${escapeAttr(currentUser.user_id || phone)}</div><div><strong>City:</strong> ${escapeAttr(city)}</div><div><strong>Role:</strong> patient</div>`;
  }
  if (byId("pInfoName")) byId("pInfoName").value = currentUser.name || "";
  if (byId("pInfoCity")) byId("pInfoCity").value = city;
  if (byId("pInfoPhone")) byId("pInfoPhone").value = phone;
}
if (byId("patientInfoForm")) {
  byId("patientInfoForm").onsubmit = (e) => {
    e.preventDefault(); if (!currentUser) return;
    currentUser.name = (byId("pInfoName")?.value || "").trim();
    currentUser.city = (byId("pInfoCity")?.value || "Patna").trim();
    currentUser.phone = (byId("pInfoPhone")?.value || "").trim();
    saveLocalUser(currentUser);
    setText("patientGreeting", `Hi, ${currentUser.name}`);
    setText("pInfoMsg", "Patient information saved.");
    renderPatientInformation();
  };
}
function openSlipModal(r) {
  const slipId = r.slip_ref || r.slip_id || r.slip_reference || r.slip_file_name || "SLIP-ATTACHED";
  const savedFile = findSlipForRequest(r);
  const mime = String(savedFile?.type || "").toLowerCase();
  const fileName = String(savedFile?.name || slipId).toLowerCase();
  const isImage = mime.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(fileName);
  const isPdf = mime === "application/pdf" || fileName.endsWith(".pdf");

  setText("slipModalTitle", `Hospital Slip — Request #${r.id}`);
  setText("slipModalSub", `${r.blood_group} · ${r.units} units · ${r.urgency}`);

  let mediaHtml = `<div class="muted">No photo/PDF file attached; only Slip ID is recorded.</div>`;
  if (savedFile?.dataUrl && isImage) {
    mediaHtml = `
      <img src="${savedFile.dataUrl}" alt="Uploaded Hospital Slip" class="slip-preview-img" />
      <a href="${savedFile.dataUrl}" download="${escapeAttr(savedFile.name || "hospital-slip")}" class="btn-map-link">Open / Download Photo ↗</a>
    `;
  } else if (savedFile?.dataUrl && isPdf) {
    mediaHtml = `
      <iframe src="${savedFile.dataUrl}" class="slip-preview-frame" title="Uploaded PDF Slip"></iframe>
      <a href="${savedFile.dataUrl}" target="_blank" rel="noopener" class="btn-map-link">Open PDF in New Tab ↗</a>
    `;
  } else if (savedFile?.dataUrl) {
    mediaHtml = `<a href="${savedFile.dataUrl}" download="${escapeAttr(savedFile.name || "slip")}" class="btn-map-link">Download Slip File ↗</a>`;
  }

  if (byId("slipModalBody")) {
    byId("slipModalBody").innerHTML = `
      <div class="item"><strong>Request ID:</strong> #${escapeAttr(r.id)}</div>
      <div class="item"><strong>Patient:</strong> ${escapeAttr(r.patient_name || r.patient_user_id || "Patient")}</div>
      <div class="item"><strong>Blood Group:</strong> <span class="tag-bg">${escapeAttr(r.blood_group)}</span></div>
      <div class="item"><strong>Urgency:</strong> <span class="tag-urg ${urgencyClass(r.urgency)}">${escapeAttr(r.urgency || "Normal")}</span></div>
      <div class="item"><strong>Units Needed:</strong> ${escapeAttr(r.units)} units</div>
      <div class="item"><strong>Location / Hospital:</strong> ${escapeAttr(r.city || "Patna")}</div>
      <div class="item"><strong>Slip ID:</strong> ${escapeAttr(slipId)}</div>
      <div class="item">${mediaHtml}</div>
    `;
  }
  byId("slipPreviewModal")?.classList.remove("hidden");
}
if (byId("closeSlipModalBtn")) byId("closeSlipModalBtn").onclick = () => byId("slipPreviewModal")?.classList.add("hidden");

/* Hospital Dashboard */
async function renderHospitalDashboard() {
  if (!currentUser) return;
  setText("hospBannerName", currentUser.name || "Hospital"); setText("hospLicenseBadge", currentUser.license_no || "LIC-PENDING");
  if (byId("hospNameInput")) byId("hospNameInput").value = currentUser.name || ""; if (byId("hospTypeInput")) byId("hospTypeInput").value = currentUser.hospital_type || "Government";
  if (byId("hospAddrInput")) byId("hospAddrInput").value = currentUser.city || "Patna"; if (byId("hospPhoneInput")) byId("hospPhoneInput").value = currentUser.phone || currentUser.user_id || "";
  if (byId("hospLicInput")) byId("hospLicInput").value = currentUser.license_no || "";
  if (byId("hospAccountSummary")) byId("hospAccountSummary").innerHTML = `<div class="muted">Type: <strong>${escapeAttr(currentUser.hospital_type || "Government")}</strong></div><div class="muted">Address: <strong>${escapeAttr(currentUser.city || "Patna")}</strong></div><div class="muted">Mobile: <strong>${escapeAttr(currentUser.phone || currentUser.user_id || "-")}</strong></div><div class="muted">License: <strong>${escapeAttr(currentUser.license_no || "-")}</strong></div>`;

  const expAlerts = loadHospitalExpiryAlerts(); const expBox = byId("hospExpiryAlertsList");
  if (expBox) {
    expBox.innerHTML = expAlerts.map((a) => {
      const isDecided = ["ACCEPTED", "REJECTED", "DELIVERED"].includes(String(a.status).toUpperCase());
      return `<div class="item"><div class="item-head"><div><strong>${escapeAttr(a.bankName)}</strong> · <span class="tag-bg">${escapeAttr(a.bloodGroup)}</span> · <strong>${escapeAttr(a.units)}u</strong><div class="muted">Expiry: ${escapeAttr(a.expiryDate)} · Status: <strong>${escapeAttr(a.status)}</strong></div></div><div class="row-actions"><button type="button" class="btn-accept" data-exp-act="ACCEPTED" data-exp-id="${escapeAttr(a.id)}" ${isDecided ? "disabled" : ""}>Accept</button><button type="button" class="btn-reject" data-exp-act="REJECTED" data-exp-id="${escapeAttr(a.id)}" ${isDecided ? "disabled" : ""}>Reject</button></div></div></div>`;
    }).join("");
    expBox.querySelectorAll("[data-exp-act]:not([disabled])").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.expId; const status = btn.dataset.expAct;
        saveHospitalExpiryAlerts(loadHospitalExpiryAlerts().map((item) => (item.id === id && item.status === "PENDING" ? { ...item, status, respondedBy: currentUser.name || "Hospital", respondedAt: formatDateTime(new Date().toISOString()) } : item)));
        renderHospitalDashboard();
      };
    });
  }

  let backendReqs = [];
  try { const rows = await api("/api/requests"); if (Array.isArray(rows)) backendReqs = rows.filter((r) => String(r.patient_user_id) === String(currentUser.user_id)); } catch (_) {}
  const reqBox = byId("hospRequestsList"); if (!reqBox) return;
  if (backendReqs.length) {
    reqBox.innerHTML = backendReqs.map((r) => {
      const reqStatus = String(r.status || "PENDING").toUpperCase();
      const acceptedMatch = (r.matches || []).find((m) => String(m.status || "").toLowerCase() === "accepted");
      const cityOrWard = r.city || r.patient_location_text || currentUser.city || "Patna";
      const acceptedInfo = acceptedMatch ? `Accepted by <strong>${escapeAttr(acceptedMatch.target_name || "Blood Bank")}</strong>` : "Waiting for Blood Bank / Donor response...";
      const locLabel = acceptedMatch ? acceptedMatch.target_location_text || cityOrWard : cityOrWard;
      return `<div class="item ${reqStatus === "FULFILLED" || reqStatus === "CLOSED" ? "item-closed" : ""}"><div class="item-head"><strong>#${escapeAttr(r.id)} · ${escapeAttr(r.blood_group)} (${escapeAttr(r.units)}u) · ${escapeAttr(r.urgency)}</strong><div class="row-actions"><span class="pill ${statusBadgeClass(reqStatus)}">${escapeAttr(reqStatus)}</span>${acceptedMatch ? `<button type="button" class="btn-map-sm" data-map-title="${escapeAttr(acceptedMatch.target_name || "Match")}" data-map-sub="${escapeAttr(`City: ${locLabel}`)}" data-map-lat="${escapeAttr(acceptedMatch.target_lat ?? "")}" data-map-lon="${escapeAttr(acceptedMatch.target_lon ?? "")}" data-map-q="${escapeAttr(`${acceptedMatch.target_name || ""} ${locLabel}`)}">View Live Map</button>` : ""}</div></div><div class="muted">City: <strong>${escapeAttr(cityOrWard)}</strong> · Sent: ${escapeAttr(formatDateTime(r.created_at))} · ${acceptedInfo}</div></div>`;
    }).join("");
    reqBox.querySelectorAll(".btn-map-sm").forEach((btn) => { btn.onclick = () => openLiveMap(btn.dataset.mapTitle, btn.dataset.mapSub, btn.dataset.mapLat || null, btn.dataset.mapLon || null, btn.dataset.mapQ); });
    return;
  }
  const localReqs = loadHospitalRequests().filter((r) => String(r.hospital_id) === String(currentUser.user_id));
  reqBox.innerHTML = localReqs.length ? localReqs.map((r) => `<div class="item"><div class="item-head"><strong>#${escapeAttr(r.id)} · ${escapeAttr(r.blood_group)} (${escapeAttr(r.units)}u) · ${escapeAttr(r.urgency)}</strong><span class="pill pill-warn">${escapeAttr(r.status)}</span></div><div class="muted">City: <strong>${escapeAttr(r.city)}</strong> · Sent: ${escapeAttr(r.created_at)}</div></div>`).join("") : `<div class="muted mt-10">No blood requests sent yet.</div>`;
}
if (byId("hospAccountForm")) byId("hospAccountForm").onsubmit = (e) => { e.preventDefault(); if (!currentUser) return; Object.assign(currentUser, { name: (byId("hospNameInput")?.value || "").trim(), hospital_type: byId("hospTypeInput")?.value || "Government", city: (byId("hospAddrInput")?.value || "Patna").trim(), phone: (byId("hospPhoneInput")?.value || "").trim(), license_no: normalizeId(byId("hospLicInput")?.value || "") }); currentUser.user_id = currentUser.phone; saveLocalUser(currentUser); setText("hospAccountMsg", "Hospital account saved."); renderHospitalDashboard(); };
if (byId("hospReqForm")) {
  byId("hospReqForm").onsubmit = async (e) => {
    e.preventDefault(); if (!currentUser) return;
    const bg = byId("hospReqBg")?.value || "O+"; const units = Math.max(1, Number(byId("hospReqUnits")?.value || 1)); const urgency = byId("hospReqUrg")?.value || "Critical"; const city = (byId("hospReqCity")?.value || currentUser.city || "Patna").trim();
    let dispatchedId = null;
    try { const res = await api("/api/requests", "POST", { patient_id: currentUser.user_id, patient_user_id: currentUser.user_id, blood_group: bg, units, urgency, city, radius_km: 5.0, slip_ref: `HOSP-${currentUser.license_no || "LIC"}-${Date.now().toString().slice(-4)}` }); dispatchedId = res?.request_id || null; }
    catch (_) { const list = loadHospitalRequests(); list.unshift({ id: Date.now(), hospital_id: currentUser.user_id, blood_group: bg, units, urgency, city, status: "PENDING", created_at: formatDateTime(new Date().toISOString()) }); saveHospitalRequests(list); }
    setText("hospReqMsg", dispatchedId ? `Request #${dispatchedId} for ${bg} (${units}u) sent.` : `Blood request for ${bg} (${units}u) dispatched.`);
    renderHospitalDashboard();
  };
}

/* NGO Dashboard */
function renderNgoDashboard() {
  if (!currentUser) return;
  setText("ngoBannerName", currentUser.name || "NGO / Blood Camp"); setText("ngoDarpanBadge", `DARPAN: ${currentUser.darpan_id || "NA"}`);
  if (byId("ngoDarpanInput")) byId("ngoDarpanInput").value = currentUser.darpan_id || ""; if (byId("ngoNameInput")) byId("ngoNameInput").value = currentUser.name || "";
  if (byId("ngoPhoneInput")) byId("ngoPhoneInput").value = currentUser.phone || currentUser.user_id || ""; if (byId("ngoCityInput")) byId("ngoCityInput").value = currentUser.city || "Patna";
  const camps = loadCamps();
  if (byId("ngoDispatchedList")) byId("ngoDispatchedList").innerHTML = camps.map((c) => `<div class="item"><div class="item-head"><strong>${escapeAttr(c.title)}</strong><span class="pill pill-ok">Sent to Donors</span></div><div class="muted">${escapeAttr(c.city)} · ${escapeAttr(c.date)} · ${escapeAttr(c.time)} · By ${escapeAttr(c.ngoName || currentUser.name)}</div></div>`).join("");
}
if (byId("ngoAccountForm")) byId("ngoAccountForm").onsubmit = (e) => { e.preventDefault(); if (!currentUser) return; Object.assign(currentUser, { darpan_id: normalizeId(byId("ngoDarpanInput")?.value || ""), name: (byId("ngoNameInput")?.value || "").trim(), phone: (byId("ngoPhoneInput")?.value || "").trim(), city: (byId("ngoCityInput")?.value || "Patna").trim() }); currentUser.user_id = currentUser.phone; saveLocalUser(currentUser); setText("ngoAccountMsg", "NGO profile updated."); renderNgoDashboard(); };
if (byId("ngoCampForm")) byId("ngoCampForm").onsubmit = (e) => { e.preventDefault(); if (!currentUser) return; const camps = loadCamps(); camps.unshift({ id: `camp-${Date.now()}`, title: (byId("ngoCampTitle")?.value || "").trim(), city: (byId("ngoCampCity")?.value || "").trim(), date: (byId("ngoCampDate")?.value || "").trim(), time: (byId("ngoCampTime")?.value || "10:00 AM – 4:00 PM").trim(), ngoName: currentUser.name || "Registered NGO" }); saveCamps(camps); setText("ngoCampMsg", "Camp alert dispatched to all registered donors."); byId("ngoCampForm")?.reset(); renderNgoDashboard(); };

/* Admin 5 Sub-Pages + Patients 2 Sub-Sections */
function switchAdminTab(tabKey) {
  document.querySelectorAll(".admin-tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.atab === tabKey));
  document.querySelectorAll(".apage").forEach((p) => p.classList.add("hidden"));
  byId(`apage-${tabKey}`)?.classList.remove("hidden");
  const selectMap = { blood_banks: "blood_bank", hospitals: "hospital", ngos: "ngo" };
  if (selectMap[tabKey] && byId("adminVerifyType")) byId("adminVerifyType").value = selectMap[tabKey];
}
document.querySelectorAll(".admin-tab-btn").forEach((btn) => { btn.onclick = () => switchAdminTab(btn.dataset.atab); });

function switchAdminPatientSub(subKey) {
  document.querySelectorAll(".admin-sub-btn").forEach((b) => b.classList.toggle("active", b.dataset.asub === subKey));
  byId("apsub-pdata")?.classList.toggle("hidden", subKey !== "pdata");
  byId("apsub-preqs")?.classList.toggle("hidden", subKey !== "preqs");
}
document.querySelectorAll(".admin-sub-btn").forEach((btn) => { btn.onclick = () => switchAdminPatientSub(btn.dataset.asub); });

function renderEntityVerifyRows(type, emptyText) {
  const verified = loadVerifiedEntities().filter((e) => e.type === type);
  const pending = loadPendingEntities().filter((e) => e.type === type);
  const pendingHtml = pending.length
    ? pending.map((p) => `<div class="item item-head"><div><strong>${escapeAttr(p.name)}</strong> · <span class="pill pill-warn">PENDING DATA</span><div class="muted">ID: <strong>${escapeAttr(p.id)}</strong> · Phone: ${escapeAttr(p.phone || "-")} · Submitted: ${escapeAttr(p.submittedAt || "-")}</div></div><button type="button" class="btn-accept" data-approve-type="${type}" data-approve-id="${escapeAttr(p.id)}" data-approve-name="${escapeAttr(p.name)}">Verify & Approve</button></div>`).join("")
    : `<div class="muted">${emptyText}</div>`;
  const verifiedHtml = verified.length
    ? verified.map((e) => `<div class="item item-head"><div><strong>${escapeAttr(e.name)}</strong> · <span class="pill pill-ok">VERIFIED</span><div class="muted">ID: <strong>${escapeAttr(e.id)}</strong> · ${escapeAttr(e.verifiedAt || "")}</div></div><button type="button" class="btn-outline-sm" data-revoke-type="${type}" data-revoke-id="${escapeAttr(e.id)}">Revoke</button></div>`).join("")
    : "";
  return `<h4>Pending Submissions</h4>${pendingHtml}<h4 class="mt-14">Verified Registry</h4>${verifiedHtml}`;
}

async function renderAdminSubPages() {
  setText("adminNameBadge", currentUser?.name || "Admin");
  const bbBox = byId("apage-blood_banks");
  const hBox = byId("apage-hospitals");
  const nBox = byId("apage-ngos");
  const dBox = byId("apage-donors");
  const pDataBox = byId("apsub-pdata");
  const pReqsBox = byId("apsub-preqs");

  if (bbBox) bbBox.innerHTML = renderEntityVerifyRows("blood_bank", "No pending Blood Bank submissions.");
  if (hBox) hBox.innerHTML = renderEntityVerifyRows("hospital", "No pending Hospital submissions.");
  if (nBox) nBox.innerHTML = renderEntityVerifyRows("ngo", "No pending NGO / Camp submissions.");

  const localUsers = loadLocalUsers();
  const donors = localUsers.filter((u) => normalizeRole(u.role) === "donor");
  const patients = localUsers.filter((u) => normalizeRole(u.role) === "patient");

  if (dBox) {
    dBox.innerHTML = donors.length
      ? donors.map((d) => `<div class="item"><strong>${escapeAttr(d.name)}</strong> · <span class="tag-bg">${escapeAttr(d.blood_group || "O+")}</span><div class="muted">Mobile: ${escapeAttr(d.user_id)} · City: ${escapeAttr(d.city || "Patna")}</div></div>`).join("")
      : `<div class="item muted">Donors register directly with Blood Group & Auto-Lock (90d/120d).</div>`;
  }

  if (pDataBox) {
    pDataBox.innerHTML = patients.length
      ? patients.map((p) => `<div class="item"><strong>${escapeAttr(p.name)}</strong><div class="muted">Mobile / User ID: <strong>${escapeAttr(p.user_id)}</strong> · City: <strong>${escapeAttr(p.city || "Patna")}</strong></div></div>`).join("")
      : `<div class="item muted">No registered patients stored locally yet.</div>`;
  }

  let reqList = [];
  try { const rows = await api("/api/requests"); reqList = Array.isArray(rows) ? rows : []; } catch (_) {}

  if (pReqsBox) {
    if (!reqList.length) {
      pReqsBox.innerHTML = `<div class="item muted">No patient blood requests or hospital slips found yet.</div>`;
    } else {
      pReqsBox.innerHTML = reqList.map((r) => {
        const urgLabel = r.urgency === "Normal" ? "In few hrs" : (r.urgency || "Critical");
        const slipId = r.slip_ref || r.slip_id || r.slip_reference || r.slip_file_name || "SLIP-ATTACHED";
        return `
        <div class="item">
          <div class="item-head">
            <div>
              <strong>Request #${escapeAttr(r.id)}</strong> · ${escapeAttr(r.patient_name || r.patient_user_id || "Patient")}
              <div class="muted">Location: <strong>${escapeAttr(r.city || r.patient_location_text || "Patna")}</strong> · Units: <strong>${escapeAttr(r.units || 1)}</strong> · Slip ID: <strong>${escapeAttr(slipId)}</strong></div>
            </div>
            <div class="row-actions">
              <span class="tag-bg">${escapeAttr(r.blood_group || "A+")}</span>
              <span class="tag-urg ${urgencyClass(r.urgency)}">${escapeAttr(urgLabel)}</span>
              <span class="pill ${statusBadgeClass(r.status)}">${escapeAttr(r.status || "PENDING")}</span>
              <button type="button" class="btn-map-sm" data-admin-slip="${escapeAttr(r.id)}">Open Slip</button>
            </div>
          </div>
        </div>`;
      }).join("");
      pReqsBox.querySelectorAll("[data-admin-slip]").forEach((btn) => {
        btn.onclick = () => { const reqObj = reqList.find((x) => String(x.id) === String(btn.dataset.adminSlip)); if (reqObj) openSlipModal(reqObj); };
      });
    }
  }

  document.querySelectorAll("[data-approve-id]").forEach((btn) => {
    btn.onclick = () => {
      const type = btn.dataset.approveType; const id = normalizeId(btn.dataset.approveId); const name = btn.dataset.approveName;
      saveVerifiedEntities([{ type, id, name, verifiedAt: formatDateTime(new Date().toISOString()) }, ...loadVerifiedEntities().filter((x) => !(x.type === type && normalizeId(x.id) === id))]);
      savePendingEntities(loadPendingEntities().filter((x) => !(x.type === type && normalizeId(x.id) === id)));
      setText("adminVerifyMsg", `Verified ${id}. They can now register and log in.`);
      renderAdminSubPages();
    };
  });
  document.querySelectorAll("[data-revoke-id]").forEach((btn) => {
    btn.onclick = () => {
      const type = btn.dataset.revokeType; const id = normalizeId(btn.dataset.revokeId);
      saveVerifiedEntities(loadVerifiedEntities().filter((x) => !(x.type === type && normalizeId(x.id) === id)));
      renderAdminSubPages();
    };
  });
}

if (byId("adminVerifyForm")) {
  byId("adminVerifyForm").onsubmit = (e) => {
    e.preventDefault();
    const type = byId("adminVerifyType")?.value || "hospital"; const id = normalizeId(byId("adminVerifyId")?.value || ""); const name = (byId("adminVerifyName")?.value || "").trim();
    if (!id || !name) return;
    saveVerifiedEntities([{ type, id, name, verifiedAt: formatDateTime(new Date().toISOString()) }, ...loadVerifiedEntities().filter((x) => !(x.type === type && normalizeId(x.id) === id))]);
    savePendingEntities(loadPendingEntities().filter((x) => !(x.type === type && normalizeId(x.id) === id)));
    setText("adminVerifyMsg", `Verified ${type.replace("_", " ")} ID: ${id}.`);
    byId("adminVerifyForm")?.reset();
    renderAdminSubPages();
  };
}
if (byId("adminBackHomeBtn")) byId("adminBackHomeBtn").onclick = showWelcome;

/* GPS, Map & Accept Modal */
async function fetchCityFromCoords(lat, lon) {
  try { const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&zoom=10`); if (!res.ok) return "Unknown City"; const data = await res.json(); const addr = data?.address || {}; return addr.city || addr.town || addr.village || addr.municipality || addr.county || addr.state_district || addr.state || "Unknown City"; } catch (_) { return "Unknown City"; }
}
function fetchBrowserGps() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("Geolocation not supported."));
    navigator.geolocation.getCurrentPosition(async (pos) => { const lat = pos.coords.latitude; const lon = pos.coords.longitude; const city = await fetchCityFromCoords(lat, lon); resolve({ lat, lon, city }); }, (err) => reject(new Error(err.message || "Location permission denied.")), { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  });
}
function openLiveMap(title, subtitle, lat, lon, fallbackQuery) {
  activeMapContext = { title, subtitle, lat, lon, fallbackQuery }; setText("mapTitle", title); setText("mapSubtitle", subtitle);
  const frame = byId("patientMapFrame"); const link = byId("mapExternalLink");
  if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) {
    const la = Number(lat); const lo = Number(lon); const bbox = `${lo - 0.025}%2C${la - 0.018}%2C${lo + 0.025}%2C${la + 0.018}`;
    if (frame) frame.src = `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${la}%2C${lo}`;
    if (link) link.href = `https://www.google.com/maps?q=${la},${lo}`;
  } else {
    const q = encodeURIComponent(fallbackQuery || "Patna");
    if (frame) frame.src = `https://www.openstreetmap.org/export/embed.html?bbox=85.10%2C25.56%2C85.18%2C25.62&layer=mapnik`;
    if (link) link.href = `https://www.google.com/maps/search/?api=1&query=${q}`;
  }
  byId("liveMapModal")?.classList.remove("hidden");
}
if (byId("closeMapModalBtn")) byId("closeMapModalBtn").onclick = () => byId("liveMapModal")?.classList.add("hidden");
if (byId("refreshMapGpsBtn")) byId("refreshMapGpsBtn").onclick = async () => { try { const gps = await fetchBrowserGps(); if (activeMapContext) openLiveMap(activeMapContext.title, `City: ${gps.city}`, gps.lat, gps.lon, gps.city); } catch (err) { setBanner(err.message); } };

function openAcceptLocationModal(ctx) {
  if (currentUser?.role === "donor" && getDonorLockInfo().locked) return setBanner("Your donor ID is currently auto-locked after donation.");
  pendingAcceptContext = ctx; capturedGps = null;
  const regAddr = currentUser?.role === "donor" ? loadDonorProfile().address : currentUser?.role === "blood_bank" ? loadBbAccount().address : currentUser?.city || "Patna";
  setText("acceptRegAddrPreview", regAddr); setText("acceptGpsStatus", "Turn on GPS or select an option below.");
  if (byId("acceptCustomAddrInput")) { byId("acceptCustomAddrInput").value = ""; byId("acceptCustomAddrInput").classList.add("hidden"); }
  const gpsRadio = document.querySelector('input[name="acceptLocMode"][value="gps"]'); if (gpsRadio) gpsRadio.checked = true;
  byId("fetchAcceptGpsBtn")?.classList.remove("hidden"); byId("acceptLocationModal")?.classList.remove("hidden");
}
document.querySelectorAll('input[name="acceptLocMode"]').forEach((radio) => { radio.onchange = () => { const mode = radio.value; byId("acceptCustomAddrInput")?.classList.toggle("hidden", mode !== "custom"); byId("fetchAcceptGpsBtn")?.classList.toggle("hidden", mode !== "gps"); }; });
if (byId("fetchAcceptGpsBtn")) byId("fetchAcceptGpsBtn").onclick = async () => { setText("acceptGpsStatus", "Detecting live city..."); try { capturedGps = await fetchBrowserGps(); setText("acceptGpsStatus", `Detected City: ${capturedGps.city}`); } catch (err) { setText("acceptGpsStatus", `Error: ${err.message}`); } };
if (byId("cancelAcceptLocBtn")) byId("cancelAcceptLocBtn").onclick = () => { pendingAcceptContext = null; byId("acceptLocationModal")?.classList.add("hidden"); };
if (byId("confirmAcceptLocBtn")) {
  byId("confirmAcceptLocBtn").onclick = async () => {
    if (!pendingAcceptContext) return;
    const mode = document.querySelector('input[name="acceptLocMode"]:checked')?.value || "gps";
    let lat = null, lon = null, locationText = currentUser?.role === "donor" ? loadDonorProfile().address : currentUser?.city || "Patna";
    if (mode === "custom") { const customVal = (byId("acceptCustomAddrInput")?.value || "").trim(); if (!customVal) return setText("acceptGpsStatus", "Please enter a city/address."); locationText = customVal; }
    else if (mode === "gps") { try { const gps = capturedGps || (await fetchBrowserGps()); lat = gps.lat; lon = gps.lon; locationText = gps.city; } catch (err) { return setText("acceptGpsStatus", `GPS failed: ${err.message}`); } }
    const ctx = pendingAcceptContext; pendingAcceptContext = null; byId("acceptLocationModal")?.classList.add("hidden");
    if (ctx.matchId) { try { await api(`/api/matches/${ctx.matchId}/respond`, "POST", { action: "accept", lat, lon, location_text: locationText, location_mode: mode }); } catch (err) { setBanner(err?.message || "Could not accept request."); refreshRoleData(); return; } }
    if (typeof ctx.onDone === "function") ctx.onDone(locationText, lat, lon);
  };
}

/* Auth & Navigation */
function showWelcome() { clearAutoExpandTimer(); currentUser = null; setText("sessionBadge", "Welcome"); logoutBtn?.classList.add("hidden"); authScreen?.classList.add("hidden"); setBanner(""); Object.values(allDashboards).forEach((el) => el?.classList.add("hidden")); welcomeScreen?.classList.remove("hidden"); }
function openAuth(mode, role = "patient") {
  if (byId("authMode")) byId("authMode").value = mode;
  setText("authMsg", ""); setBanner("");
  const isRegister = mode === "register";
  setText("authTitle", isRegister ? `Register as ${role.replace("_", " ").toUpperCase()}` : role === "admin" ? "Admin Login" : "Login");
  setText("authSubmitBtn", isRegister ? "Register" : "Login");

  byId("roleWrap")?.classList.toggle("hidden", isRegister || role === "admin");
  byId("userIdWrap")?.classList.toggle("hidden", isRegister);
  byId("nameWrap")?.classList.toggle("hidden", !isRegister);
  byId("phoneWrap")?.classList.toggle("hidden", !isRegister);
  byId("bgWrap")?.classList.toggle("hidden", !(isRegister && role === "donor"));
  byId("bbidWrap")?.classList.toggle("hidden", !(isRegister && role === "blood_bank"));
  byId("hospTypeWrap")?.classList.toggle("hidden", !(isRegister && role === "hospital"));
  byId("hospAddrWrap")?.classList.toggle("hidden", !(isRegister && role === "hospital"));
  byId("hospLicWrap")?.classList.toggle("hidden", !(isRegister && role === "hospital"));
  byId("darpanWrap")?.classList.toggle("hidden", !(isRegister && role === "ngo"));

  if (isRegister && byId("authRole")) byId("authRole").value = role;
  welcomeScreen?.classList.add("hidden"); authScreen?.classList.remove("hidden");
}

function switchPatientView(viewName) {
  document.querySelectorAll("[data-pnav]").forEach((btn) => btn.classList.toggle("active", btn.dataset.pnav === viewName));
  document.querySelectorAll(".pview").forEach((el) => el.classList.add("hidden"));
  byId(`pview-${viewName}`)?.classList.remove("hidden");
}
function switchDonorView(viewName) {
  const isProfile = viewName === "profile";
  document.querySelectorAll(".dview").forEach((el) => el.classList.add("hidden"));
  byId(`dview-${viewName}`)?.classList.remove("hidden");
  document.querySelector(".donor-profile-corner-btn")?.classList.toggle("active", isProfile);
  document.querySelector(".donor-back-req-btn")?.classList.toggle("hidden", !isProfile);
  setText("donorPageTitle", isProfile ? "Manage Your Profile & Auto-Lock" : "Incoming Blood Requests");
}

function renderDonorMeta() {
  if (!currentUser) return;
  const { locked, daysLeft, nextEligibleDate, lockDays, profile } = getDonorLockInfo();
  const bg = currentUser.blood_group || "O+";
  setText("donorAvatar", bg); setText("donorName", currentUser.name || "Donor"); setText("donorBgSub", `Blood group ${bg}`);
  const digits = String(currentUser.phone || currentUser.user_id || "").replace(/\D/g, "");
  setText("donorContact", digits.length >= 6 ? `+91 ${digits.slice(0, 2)}XXX ${digits.slice(-3)}` : "Not provided");
  if (byId("donorAddressInput")) byId("donorAddressInput").value = profile.address || "Patna"; if (byId("donorHealthInput")) byId("donorHealthInput").value = profile.health || "None / Healthy";
  if (byId("donorGenderInput")) byId("donorGenderInput").value = profile.gender || "Male"; if (byId("donorAgeInput")) byId("donorAgeInput").value = profile.age || 22;
  if (byId("donorWeightInput")) byId("donorWeightInput").value = profile.weight || 60; setText("donorLastDonated", `Last donated: ${profile.lastDonated || "Not donated yet"}`);
  const availBtn = byId("toggleAvailBtn"); const lockCard = byId("donorLockCard");
  if (locked) { donorAvailable = false; if (availBtn) { availBtn.textContent = "LOCKED"; availBtn.classList.remove("on"); availBtn.classList.add("off"); availBtn.disabled = true; } const nextStr = nextEligibleDate.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }); setText("donorNextEligible", `Next eligible: ${nextStr} (${daysLeft} days left)`); setText("donorLockText", `AUTO-LOCK ACTIVE (${profile.gender}, ${lockDays} days).`); lockCard?.classList.add("locked-card"); }
  else { if (availBtn) { availBtn.disabled = false; availBtn.textContent = donorAvailable ? "ON" : "OFF"; availBtn.classList.toggle("on", donorAvailable); availBtn.classList.toggle("off", !donorAvailable); } setText("donorNextEligible", "Next eligible: Ready to donate now"); setText("donorLockText", "Male: 90 days (3 months) lock · Female: 120 days (4 months) lock."); lockCard?.classList.remove("locked-card"); }
  renderDonorCampAlerts(); renderDonorHistory();
}

if (byId("donorProfileForm")) byId("donorProfileForm").onsubmit = (e) => { e.preventDefault(); const age = Number(byId("donorAgeInput")?.value || 0); const weight = Number(byId("donorWeightInput")?.value || 0); if (age < 18 || weight < 45) return setText("donorProfileMsg", "Minimum age 18 yrs and weight 45 kg required."); saveDonorProfile({ ...loadDonorProfile(), address: (byId("donorAddressInput")?.value || "Patna").trim(), health: byId("donorHealthInput")?.value || "None / Healthy", gender: byId("donorGenderInput")?.value || "Male", age, weight }); setText("donorProfileMsg", "Profile saved."); renderDonorMeta(); loadDonor(); };
if (byId("donorMarkDonatedBtn")) byId("donorMarkDonatedBtn").onclick = () => { triggerDonorAutoLock("Donation marked", { recipient: "Direct Blood Bank / Camp", bloodGroup: currentUser?.blood_group || "O+", units: 1, city: loadDonorProfile().address || "Patna" }); loadDonor(); };

function openRoleDashboard(user, bannerText = "") {
  clearAutoExpandTimer(); currentUser = user || { name: "User", role: "patient" }; const roleKey = normalizeRole(currentUser.role); currentUser.role = roleKey;
  welcomeScreen?.classList.add("hidden"); authScreen?.classList.add("hidden"); logoutBtn?.classList.remove("hidden");
  setText("sessionBadge", `${currentUser.name || "User"} (${currentUser.user_id || roleKey})`); setBanner(bannerText);
  let matchedAny = false;
  Object.entries(allDashboards).forEach(([role, el]) => { if (!el) return; const isMatch = role === roleKey; el.classList.toggle("hidden", !isMatch); if (isMatch) matchedAny = true; });
  if (!matchedAny) allDashboards.patient?.classList.remove("hidden");

  if (currentUser.role === "patient") { setText("patientGreeting", `Hi, ${currentUser.name || "Patient"}`); renderPatientInformation(); switchPatientView("find"); }
  if (currentUser.role === "donor") { renderDonorMeta(); switchDonorView("requests"); }
  if (currentUser.role === "blood_bank") renderBloodBankMeta();
  if (currentUser.role === "hospital") renderHospitalDashboard();
  if (currentUser.role === "ngo") renderNgoDashboard();
  if (currentUser.role === "admin") { switchAdminTab("blood_banks"); switchAdminPatientSub("pdata"); renderAdminSubPages(); }
  refreshRoleData();
}

document.querySelectorAll(".bg-btn").forEach((btn) => { btn.onclick = () => { document.querySelectorAll(".bg-btn").forEach((b) => b.classList.remove("active")); btn.classList.add("active"); if (byId("reqBg")) byId("reqBg").value = btn.dataset.bg || "A+"; }; });
document.querySelectorAll(".urg-btn").forEach((btn) => { btn.onclick = () => { document.querySelectorAll(".urg-btn").forEach((b) => b.classList.remove("active")); btn.classList.add("active"); const urg = btn.dataset.urg || "Critical"; if (byId("reqUrgency")) byId("reqUrgency").value = urg; setText("stLevel", urg); }; });
const toggleAvailBtn = byId("toggleAvailBtn"); if (toggleAvailBtn) toggleAvailBtn.onclick = () => { if (getDonorLockInfo().locked) return; donorAvailable = !donorAvailable; toggleAvailBtn.textContent = donorAvailable ? "ON" : "OFF"; toggleAvailBtn.classList.toggle("on", donorAvailable); toggleAvailBtn.classList.toggle("off", !donorAvailable); };
document.querySelectorAll("[data-pnav]").forEach((btn) => (btn.onclick = () => switchPatientView(btn.dataset.pnav)));
document.querySelectorAll("[data-dnav]").forEach((btn) => (btn.onclick = () => switchDonorView(btn.dataset.dnav)));
document.querySelectorAll("[data-open-register]").forEach((btn) => (btn.onclick = () => openAuth("register", btn.dataset.openRegister)));
if (byId("openAdminLoginBtn")) byId("openAdminLoginBtn").onclick = () => openAuth("login", "admin");
if (byId("openLoginLink")) byId("openLoginLink").onclick = () => openAuth("login");
if (byId("backToWelcome")) byId("backToWelcome").onclick = showWelcome;
if (logoutBtn) logoutBtn.onclick = showWelcome;

const authForm = byId("authForm");
if (authForm) {
  authForm.onsubmit = async (e) => {
    e.preventDefault(); const mode = byId("authMode")?.value || "register"; setText("authMsg", "");
    try {
      if (mode === "register") {
        const role = normalizeRole(byId("authRole")?.value || "patient");
        const phone = (byId("authPhone")?.value || "").trim();
        const name = (byId("authName")?.value || "").trim();
        const password = byId("authPass")?.value || "";

        if (role === "admin") {
          return setText("authMsg", "Admin registration is disabled. Use fixed Admin Login credentials.");
        }
        if (role === "blood_bank") {
          const bbid = normalizeId(byId("authBbid")?.value || "");
          if (!isEntityVerified("blood_bank", bbid)) {
            recordPendingEntity("blood_bank", bbid, name, phone);
            return setText("authMsg", `Blood Bank ID "${bbid}" sent to Admin Console for verification. Verify first to register.`);
          }
          const res = await api("/api/register", "POST", { role, name, phone, bbid, password });
          const userObj = res?.user || { role, user_id: phone, phone, name, bbid };
          saveLocalUser({ ...userObj, password });
          return openRoleDashboard(userObj, "Blood Bank registered.");
        }
        if (role === "hospital") {
          const lic = normalizeId(byId("authHospLic")?.value || "");
          if (!isEntityVerified("hospital", lic)) {
            recordPendingEntity("hospital", lic, name, phone);
            return setText("authMsg", `Hospital License "${lic}" sent to Admin Console for verification. Verify first to register.`);
          }
          const hospUser = { role: "hospital", user_id: phone, phone, name, hospital_type: byId("authHospType")?.value || "Government", city: (byId("authHospAddr")?.value || "Patna").trim(), license_no: lic, password };
          saveLocalUser(hospUser);
          return openRoleDashboard(hospUser, `Hospital registered. Login ID: ${phone}`);
        }
        if (role === "ngo") {
          const darpan = normalizeId(byId("authDarpanId")?.value || "");
          if (!isEntityVerified("ngo", darpan)) {
            recordPendingEntity("ngo", darpan, name, phone);
            return setText("authMsg", `NGO Darpan ID "${darpan}" sent to Admin Console for verification. Verify first to register.`);
          }
          const ngoUser = { role: "ngo", user_id: phone, phone, name, darpan_id: darpan, city: "Patna", password };
          saveLocalUser(ngoUser);
          return openRoleDashboard(ngoUser, `NGO / Blood Camp registered. Login ID: ${phone}`);
        }

        const res = await api("/api/register", "POST", { role, name, phone, blood_group: byId("authBg")?.value || null, password });
        const userObj = res?.user || { role, user_id: phone, phone, name };
        saveLocalUser({ ...userObj, password });
        openRoleDashboard(userObj, "Registered successfully.");
      } else {
        const identifier = (byId("authUserId")?.value || "").trim();
        const password = byId("authPass")?.value || "";

        if (identifier === ADMIN_FIXED_ID && password === ADMIN_FIXED_PASS) {
          return openRoleDashboard({ role: "admin", user_id: ADMIN_FIXED_ID, phone: ADMIN_FIXED_ID, name: "Rakt Setu Admin" }, "");
        }

        const localMatch = loadLocalUsers().find((u) => String(u.user_id) === identifier && String(u.password) === password);
        if (localMatch) {
          if (localMatch.role === "hospital" && !isEntityVerified("hospital", localMatch.license_no)) return setText("authMsg", "Hospital License not verified by Admin.");
          if (localMatch.role === "ngo" && !isEntityVerified("ngo", localMatch.darpan_id)) return setText("authMsg", "NGO Darpan ID not verified by Admin.");
          if (localMatch.role === "blood_bank" && localMatch.bbid && !isEntityVerified("blood_bank", localMatch.bbid)) return setText("authMsg", "Blood Bank ID not verified by Admin.");
          return openRoleDashboard(localMatch, "");
        }
        const res = await api("/api/login", "POST", { user_id: identifier, phone: identifier, password });
        const userObj = res?.user || res || {};
        if (normalizeRole(userObj.role) === "blood_bank" && userObj.bbid && !isEntityVerified("blood_bank", userObj.bbid)) return setText("authMsg", "Blood Bank ID is not Admin-Verified.");
        openRoleDashboard(userObj, "");
      }
    } catch (err) { setText("authMsg", err?.message || "Authentication failed."); }
  };
}

const reqForm = byId("reqForm");
if (reqForm) {
  reqForm.onsubmit = async (e) => {
    e.preventDefault(); if (!currentUser || currentUser.role !== "patient") return; setText("reqMsg", "");
    const slipFile = byId("reqSlipFile")?.files?.[0];
    const slipBase = (byId("reqSlip")?.value || "").trim();
    const slipRef = slipBase || (slipFile ? slipFile.name : "");
    if (!slipRef) return setText("reqMsg", "Hospital slip reference or file is required.");

    let pLat = null, pLon = null, cityName = (byId("reqCity")?.value || "Patna").trim() || "Patna";
    try { const gps = await fetchBrowserGps(); pLat = gps.lat; pLon = gps.lon; if (gps.city && gps.city !== "Unknown City") { cityName = gps.city; if (byId("reqCity")) byId("reqCity").value = cityName; } } catch (_) {}

    try {
      const res = await api("/api/requests", "POST", {
        patient_id: currentUser.user_id,
        patient_user_id: currentUser.user_id,
        blood_group: byId("reqBg")?.value || "A+",
        units: Math.max(1, Number(byId("reqUnits")?.value || 1)),
        urgency: byId("reqUrgency")?.value || "Critical",
        city: cityName,
        patient_lat: pLat,
        patient_lon: pLon,
        radius_km: 5.0,
        slip_ref: slipRef,
        slip_file_name: slipFile ? slipFile.name : null,
      });

      const slipData = await readFileAsDataUrl(slipFile);
      if (slipData) {
        if (res?.request_id) saveSlipRecord(`req-${res.request_id}`, slipData);
        saveSlipRecord(slipRef, slipData);
        saveSlipRecord(slipData.name, slipData);
      }

      setText("reqMsg", `Request #${res.request_id} sent on ${res.radius_km ?? 5} km radar (${cityName}).`);
      loadRequests();
    } catch (err) { setText("reqMsg", err?.message || "Request failed."); }
  };
}

function statusBadgeClass(status) { const s = String(status || "").toLowerCase(); if (["accepted", "fulfilled", "verified", "delivered"].includes(s)) return "pill-ok"; if (["rejected", "closed"].includes(s)) return "pill-crit"; return "pill-warn"; }
function slipBadgeClass(slipStatus) { const s = String(slipStatus || "").toUpperCase(); if (s === "VERIFIED") return "tag-slip"; if (s === "REJECTED") return "tag-crit"; return "tag-emerg"; }
function urgencyClass(urgency) { const u = String(urgency || "").toLowerCase(); if (u === "critical") return "tag-crit"; if (u === "emergency") return "tag-emerg"; return "tag-soon"; }

function renderRequestCard(r) {
  const matches = Array.isArray(r.matches) ? r.matches : []; const radius = Number(r.radius_km || 5); const reqStatus = String(r.status || "PENDING").toUpperCase();
  const isClosed = ["FULFILLED", "CLOSED"].includes(reqStatus); const isPending = reqStatus === "PENDING";
  const visibleMatches = reqStatus === "ACCEPTED" || isClosed ? matches.filter((m) => String(m.status || "").toLowerCase() === "accepted") : matches.filter((m) => String(m.status || "").toLowerCase() !== "filled");
  const listToRender = visibleMatches.length ? visibleMatches : matches.filter((m) => m.status !== "Filled");
  const cityOrHospital = r.city || r.patient_location_text || "Patna";
  const rowsHtml = listToRender.length ? listToRender.map((m) => { const st = String(m.status || "Pending"); const isAccepted = st.toLowerCase() === "accepted"; const locLabel = isAccepted ? m.target_location_text || cityOrHospital : cityOrHospital; return `<div class="result-row ${isAccepted ? "accepted-row" : ""}"><div><strong>${escapeAttr(m.target_name || "Match")}</strong><div class="muted">${m.target_type === "blood_bank" ? "Blood Bank" : "Donor"} · ${escapeAttr(locLabel)}</div></div><div>${escapeAttr(r.blood_group)}</div><div>${escapeAttr(m.distance_km ?? "-")} km</div><div class="row-actions"><span class="pill ${statusBadgeClass(st)}">${escapeAttr(st)}</span>${isAccepted ? `<button type="button" class="btn-map-sm" data-map-title="${escapeAttr(m.target_name || "Match")}" data-map-sub="${escapeAttr(`Live City: ${locLabel}`)}" data-map-lat="${escapeAttr(m.target_lat ?? "")}" data-map-lon="${escapeAttr(m.target_lon ?? "")}" data-map-q="${escapeAttr(`${m.target_name || ""} ${locLabel}`)}">View Live Map</button>` : ""}</div></div>`; }).join("") : `<div class="muted">No nearby matches in ${radius} km yet.</div>`;
  return `<div class="item ${isClosed ? "item-closed" : ""}"><div class="item-head"><strong>Request #${escapeAttr(r.id)} · ${escapeAttr(r.blood_group)} (${escapeAttr(r.units)}u) · ${escapeAttr(r.urgency)} · Radar: ${radius} km</strong><div class="row-actions">${isPending && radius < 20 ? `<span class="muted">Auto-expanding...</span>` : ""}<span class="pill ${statusBadgeClass(reqStatus)}">${escapeAttr(reqStatus)}</span>${!isClosed ? `<button type="button" class="btn-close-req" data-close-id="${escapeAttr(r.id)}">Mil Gaya / Close Request</button>` : ""}</div></div>${rowsHtml}</div>`;
}
function bindPatientRequestActions() {
  document.querySelectorAll(".btn-map-sm").forEach((btn) => { btn.onclick = () => openLiveMap(btn.dataset.mapTitle, btn.dataset.mapSub, btn.dataset.mapLat || null, btn.dataset.mapLon || null, btn.dataset.mapQ); });
  document.querySelectorAll("[data-close-id]").forEach((btn) => { btn.onclick = async () => { try { clearAutoExpandTimer(); await api(`/api/requests/${btn.dataset.closeId}/close`, "POST", { reason: "FULFILLED" }); loadRequests(); } catch (_) {} }; });
}
function scheduleAutoExpand(list) { clearAutoExpandTimer(); if (!currentUser || currentUser.role !== "patient") return; const targetReq = list.find((r) => String(r.status || "").toUpperCase() === "PENDING" && Number(r.radius_km || 5) < 20); if (!targetReq) return; autoExpandTimer = setTimeout(async () => { try { await api(`/api/requests/${targetReq.id}/expand-radar`, "POST"); loadRequests(); } catch (_) {} }, AUTO_EXPAND_DELAY_MS); }
function updateStatusBar(list) { const latest = list[0]; if (!latest) return; const st = String(latest.status || "PENDING").toUpperCase(); setText("stCurrent", st); setText("stRadar", `${latest.radius_km || 5} km`); setText("stFinal", ["FULFILLED", "CLOSED"].includes(st) ? st : "NA"); setText("stSlip", String(latest.slip_status || "VERIFIED").toUpperCase()); setText("stLevel", latest.urgency || "Critical"); }

async function loadRequests() {
  let list = [];
  try { const rows = await api("/api/requests"); list = Array.isArray(rows) ? rows : []; } catch (_) {}
  latestRequests = list;
  const emptyHtml = `<div class="item muted">No requests yet.</div>`;
  if (byId("reqList")) byId("reqList").innerHTML = list.map(renderRequestCard).join("") || emptyHtml;
  if (byId("myRequestsList")) byId("myRequestsList").innerHTML = list.map(renderRequestCard).join("") || emptyHtml;

  const slipsBox = byId("patientSlipsList");
  if (slipsBox) {
    slipsBox.innerHTML = list.length
      ? list.map((r) => `<div class="item item-head"><div><strong>Request #${escapeAttr(r.id)}</strong> · <span class="tag-bg">${escapeAttr(r.blood_group)}</span> · <strong>${escapeAttr(r.units)} units</strong><div class="muted">Slip: <strong>${escapeAttr(r.slip_ref || r.slip_id || "SLIP-ATTACHED")}</strong> · City: ${escapeAttr(r.city || "Patna")}</div></div><div class="row-actions"><span class="pill ${statusBadgeClass(r.status)}">${escapeAttr(r.status || "PENDING")}</span><button type="button" class="btn-map-sm" data-open-slip="${escapeAttr(r.id)}">Open Slip</button></div></div>`).join("")
      : `<div class="item muted">No uploaded slips yet.</div>`;
    slipsBox.querySelectorAll("[data-open-slip]").forEach((btn) => { btn.onclick = () => { const reqObj = list.find((x) => String(x.id) === String(btn.dataset.openSlip)); if (reqObj) openSlipModal(reqObj); }; });
  }

  bindPatientRequestActions();
  const notifs = list.flatMap((r) => (r.matches || []).filter((m) => m.status !== "Filled").map((m) => `<div class="item">Request #${escapeAttr(r.id)} (${escapeAttr(r.blood_group)}) → ${escapeAttr(m.target_name)}: <strong>${escapeAttr(m.status)}</strong></div>`));
  if (byId("patientNotifList")) byId("patientNotifList").innerHTML = notifs.join("") || `<p class="muted">No notifications yet.</p>`;
  updateStatusBar(list); scheduleAutoExpand(list);
}

async function loadDonor() {
  const lockInfo = getDonorLockInfo(); let list = [];
  try { const rows = await api("/api/requests"); list = Array.isArray(rows) ? rows : []; } catch (_) {}
  const box = byId("donorList"); if (!box) return; box.innerHTML = "";
  const myId = String(currentUser?.user_id || "").trim(); const myName = String(currentUser?.name || "").trim().toLowerCase(); const items = [];
  list.forEach((r) => { if (["FULFILLED", "CLOSED"].includes(String(r.status || "").toUpperCase())) return; const myMatches = (r.matches || []).filter((m) => m.target_type === "donor" && m.status !== "Filled" && ((!myId || !m.target_user_id || String(m.target_user_id) === myId) && (!myName || !m.target_name || String(m.target_name).trim().toLowerCase() === myName))); if (myMatches.length) items.push({ r, m: myMatches[0] }); });
  if (!items.length) { box.innerHTML = `<div class="donor-req-card border-soon"><div class="muted">🩸 No incoming verified requests right now.</div></div>`; return; }
  items.forEach(({ r, m }) => {
    const urg = r.urgency || "Emergency"; const isAccepted = String(m.status || "").toLowerCase() === "accepted"; const borderCls = urg.toLowerCase() === "critical" ? "border-crit" : urg.toLowerCase() === "emergency" ? "border-emerg" : "border-soon";
    const cityOrHospital = r.city || lockInfo.profile.address || "Patna"; const livePatientLoc = r.patient_location_text || cityOrHospital; const recipientName = r.patient_name || `Patient #${r.id}`;
    const card = document.createElement("div"); card.className = `donor-req-card ${borderCls}`;
    card.innerHTML = `<div class="donor-req-top"><div><strong class="donor-req-name">${escapeAttr(recipientName)}</strong><div class="muted">ID: #${escapeAttr(r.id)} · Requested On: <strong>${escapeAttr(formatDateTime(r.created_at))}</strong></div><div class="muted">City/Hospital: <strong>${escapeAttr(cityOrHospital)}</strong> · Distance: <strong>${escapeAttr(m.distance_km ?? 2.1)} km</strong></div><div class="muted">${isAccepted ? `Patient Live Location: <strong>${escapeAttr(livePatientLoc)}</strong>` : "Live Location: Hidden until accepted"}</div></div><div class="donor-tags"><span class="tag-bg">${escapeAttr(r.blood_group || "A+")}</span><span class="tag-urg ${urgencyClass(urg)}">${escapeAttr(urg)}</span><span class="tag-urg ${slipBadgeClass(r.slip_status)}">${escapeAttr(r.slip_status || "PENDING_REVIEW")}</span></div></div><div class="donor-req-actions">${!isAccepted ? `<button type="button" class="btn-accept" data-act="accept" ${lockInfo.locked ? "disabled" : ""}>${lockInfo.locked ? `LOCKED (${lockInfo.daysLeft}d)` : "ACCEPT"}</button><button type="button" class="btn-reject" data-act="reject">REJECT</button>` : `<button type="button" class="btn-map-sm" data-act="map">View Patient Live Map</button><button type="button" class="btn-close-req" data-act="done">Donated & Lock ID</button>`}</div>`;
    card.querySelector('[data-act="accept"]')?.addEventListener("click", () => openAcceptLocationModal({ matchId: m.id, onDone: () => loadDonor() }));
    card.querySelector('[data-act="reject"]')?.addEventListener("click", async () => { try { await api(`/api/matches/${m.id}/respond`, "POST", { action: "reject" }); } catch (_) {} loadDonor(); });
    card.querySelector('[data-act="map"]')?.addEventListener("click", () => openLiveMap(`Patient #${r.id} Live Location`, `City: ${livePatientLoc}`, r.patient_lat, r.patient_lon, livePatientLoc));
    card.querySelector('[data-act="done"]')?.addEventListener("click", async () => { triggerDonorAutoLock(`Request #${r.id} donated`, { recipient: recipientName, bloodGroup: r.blood_group, units: r.units, city: cityOrHospital }); try { await api(`/api/requests/${r.id}/close`, "POST", { reason: "FULFILLED" }); } catch (_) {} loadDonor(); });
    box.appendChild(card);
  });
}

function defaultExpiryDate(daysAhead = 14) { return new Date(Date.now() + daysAhead * 86400000).toISOString().slice(0, 10); }
function computeExpiringSoonUnits() { const limit = new Date(Date.now() + 7 * 86400000); let sum = 0; const alerts = []; const items = []; ALL_GROUPS.forEach((bg) => { const expStr = bbExpiryMap[bg] || defaultExpiryDate(20); const expDate = new Date(`${expStr}T00:00:00`); const units = Number(bbStockMap[bg] ?? DEFAULT_UNITS[bg] ?? 0); if (!Number.isNaN(expDate.getTime()) && expDate <= limit && units > 0) { const alertUnits = Math.min(units, 6); sum += alertUnits; alerts.push(`${bg}: ${alertUnits}u (Exp ${expStr})`); items.push({ bloodGroup: bg, units: alertUnits, expiryDate: expStr }); } }); return { sum, alerts, items }; }
function syncStockStorageKey() { return `raktsetu_bb_meta_${currentUser?.bbid || "BB-10234"}`; }
function loadLocalBbMeta() { const parsed = readJson(syncStockStorageKey(), null); if (!parsed) return; if (parsed.stock) bbStockMap = { ...bbStockMap, ...parsed.stock }; if (parsed.expiry) bbExpiryMap = { ...bbExpiryMap, ...parsed.expiry }; if (parsed.reqStates) bbRequestStates = { ...bbRequestStates, ...parsed.reqStates }; }
function saveLocalBbMeta() { writeJson(syncStockStorageKey(), { stock: bbStockMap, expiry: bbExpiryMap, reqStates: bbRequestStates }); }
async function applyStockDelta(bg, delta, explicitSetValue = null) { const bbid = currentUser?.bbid || "BB-10234"; const current = Number(bbStockMap[bg] ?? DEFAULT_UNITS[bg] ?? 0); const rawTarget = explicitSetValue !== null ? Number(explicitSetValue) : current + Number(delta || 0); const nextVal = Number.isFinite(rawTarget) ? Math.max(0, Math.round(rawTarget)) : current; const actualDelta = nextVal - current; bbStockMap[bg] = nextVal; saveLocalBbMeta(); if (actualDelta !== 0) { try { await api("/api/stock/adjust", "POST", { bbid, blood_group: bg, delta: actualDelta }); } catch (_) {} } setText("bbActionMsg", `${bg} stock updated to ${nextVal} units.`); renderStockGrid(); }
function renderStockGrid() { const grid = byId("stockGrid"); if (!grid) return; grid.innerHTML = ""; let totalUnits = 0; ALL_GROUPS.forEach((bg) => { const units = Number(bbStockMap[bg] ?? DEFAULT_UNITS[bg] ?? 0); const expDate = bbExpiryMap[bg] || defaultExpiryDate(bg === "A-" || bg === "AB-" ? 5 : 21); bbExpiryMap[bg] = expDate; totalUnits += units; const isLow = units < 7; const card = document.createElement("div"); card.className = `bb-group-card ${isLow ? "low" : "ok"} ${selectedStockGroup === bg ? "selected" : ""}`; card.innerHTML = `<div class="bb-bg-head" data-select="${bg}"><span class="bb-bg-title">${bg}</span>${isLow ? '<span class="low-tag">LOW</span>' : ""}</div><div class="bb-bg-units"><strong>${units}</strong> units</div><div class="bb-card-controls"><button type="button" class="bb-mini-btn minus" data-delta="-1">−</button><input type="number" min="0" max="999" class="bb-inline-input" value="${units}" /><button type="button" class="bb-mini-btn plus" data-delta="1">+</button><button type="button" class="bb-mini-btn set" data-set="1">Save</button></div><label class="bb-exp-label">Expiry <input type="date" class="bb-exp-input" value="${expDate}" /></label>`; card.querySelector("[data-select]").onclick = () => { selectedStockGroup = bg; renderStockGrid(); }; card.querySelector('[data-delta="-1"]').onclick = () => applyStockDelta(bg, -1); card.querySelector('[data-delta="1"]').onclick = () => applyStockDelta(bg, 1); const numInput = card.querySelector(".bb-inline-input"); card.querySelector('[data-set="1"]').onclick = () => { if (numInput.value !== "") applyStockDelta(bg, 0, Number(numInput.value)); }; const expInput = card.querySelector(".bb-exp-input"); expInput.onchange = () => { if (expInput.value) { bbExpiryMap[bg] = expInput.value; saveLocalBbMeta(); renderExpirySummary(); } }; grid.appendChild(card); }); setText("bbTotalUnits", String(totalUnits)); renderExpirySummary(); }
function renderExpirySummary() { const { sum, alerts } = computeExpiringSoonUnits(); setText("bbExpiryUnits", `${sum} units`); const expBox = byId("expiryList"); if (expBox) expBox.innerHTML = alerts.length ? alerts.map((a) => `<div class="item">${escapeAttr(a)}</div>`).join("") : `<div class="item">No units expiring in the next 7 days.</div>`; }
function renderBloodBankHospitalAlerts() { const box = byId("bbHospitalAlertsList"); if (!box) return; const bankName = loadBbAccount().name || currentUser?.name || "City Blood Bank"; const alerts = loadHospitalExpiryAlerts().filter((a) => !a.bankName || String(a.bankName).toLowerCase() === String(bankName).toLowerCase()); if (!alerts.length) { box.innerHTML = `<div class="bb-alert-card"><span class="muted">No hospital responses yet.</span></div>`; return; } box.innerHTML = alerts.map((a) => { const st = String(a.status || "PENDING").toUpperCase(); const cardCls = st === "DELIVERED" ? "delivered" : st === "REJECTED" ? "rejected" : ""; return `<div class="bb-alert-card ${cardCls}"><div class="bb-req-info"><div><strong>${escapeAttr(a.respondedBy || "Registered Hospital")}</strong> · <span class="tag-bg">${escapeAttr(a.bloodGroup)}</span> · <strong>${escapeAttr(a.units)}u</strong></div><div class="muted">Expiry: ${escapeAttr(a.expiryDate)} · Status: <strong>${escapeAttr(st)}</strong>${a.respondedAt ? ` · ${escapeAttr(a.respondedAt)}` : ""}</div></div><div class="row-actions"><span class="pill ${statusBadgeClass(st)}">${escapeAttr(st)}</span>${st === "ACCEPTED" ? `<button type="button" class="btn-deliver" data-deliver-alert="${escapeAttr(a.id)}">Deliver & Deduct (-${escapeAttr(a.units)}u)</button>` : ""}</div></div>`; }).join(""); box.querySelectorAll("[data-deliver-alert]").forEach((btn) => { btn.onclick = async () => { const id = btn.dataset.deliverAlert; const all = loadHospitalExpiryAlerts(); const target = all.find((x) => x.id === id); if (!target || String(target.status).toUpperCase() !== "ACCEPTED") return; await applyStockDelta(target.bloodGroup, -Number(target.units || 0)); saveHospitalExpiryAlerts(all.map((x) => (x.id === id ? { ...x, status: "DELIVERED", deliveredAt: formatDateTime(new Date().toISOString()) } : x))); renderBloodBankHospitalAlerts(); }; }); }
if (byId("bbAlertHospitalsBtn")) byId("bbAlertHospitalsBtn").onclick = () => { byId("bbExpiryPanel")?.classList.remove("hidden"); const { items } = computeExpiringSoonUnits(); if (!items.length) return setText("bbActionMsg", "No units expiring within 7 days."); const bankName = loadBbAccount().name || currentUser?.name || "City Blood Bank"; const existing = loadHospitalExpiryAlerts(); let pushedCount = 0; items.forEach((it) => { if (!existing.some((e) => e.bankName === bankName && e.bloodGroup === it.bloodGroup && e.expiryDate === it.expiryDate && e.status === "PENDING")) { existing.unshift({ id: `exp-${Date.now()}-${it.bloodGroup}`, bankName, bloodGroup: it.bloodGroup, units: it.units, expiryDate: it.expiryDate, status: "PENDING" }); pushedCount++; } }); saveHospitalExpiryAlerts(existing); setText("bbActionMsg", pushedCount > 0 ? `Sent ${pushedCount} expiry alert(s) to hospitals.` : "Expiry alerts already active."); renderBloodBankHospitalAlerts(); };

async function loadStock() {
  const bbid = currentUser?.bbid || "BB-10234"; bbStockMap = { ...DEFAULT_UNITS }; loadLocalBbMeta();
  try { const rows = await api(`/api/stock?bbid=${encodeURIComponent(bbid)}`); if (Array.isArray(rows)) rows.forEach((s) => { if (s?.blood_group) bbStockMap[s.blood_group] = Number(s.units ?? 0); }); } catch (_) {}
  renderStockGrid(); renderBloodBankHospitalAlerts();
  let reqList = []; try { const reqs = await api("/api/requests"); reqList = Array.isArray(reqs) ? reqs : []; } catch (_) {}
  const openReqs = reqList.filter((r) => { const match = (r.matches || []).find((m) => m.target_type === "blood_bank") || (r.matches || [])[0]; return !(match && match.status === "Filled") && !["FULFILLED", "CLOSED"].includes(String(r.status || "").toUpperCase()) && (bbRequestStates[r.id] || "Pending") !== "Delivered"; });
  setText("bbOpenReqCount", String(openReqs.length));
  const rBox = byId("bbRequestsList"); if (!rBox) return; rBox.innerHTML = "";
  if (!reqList.length) { rBox.innerHTML = `<div class="bb-req-row"><span class="muted">No verified requests right now.</span></div>`; return; }
  reqList.forEach((r) => {
    const match = (r.matches || []).find((m) => m.target_type === "blood_bank") || (r.matches || [])[0]; if (match && match.status === "Filled") return;
    const bg = String(r.blood_group || "A+").toUpperCase(); const units = Math.max(1, Number(r.units || 1)); const urg = r.urgency || "Emergency"; const dist = match?.distance_km ?? 2.4;
    const isClosed = ["FULFILLED", "CLOSED"].includes(String(r.status || "").toUpperCase()); const reqState = isClosed ? r.status : bbRequestStates[r.id] || match?.status || "Pending";
    const isAccepted = String(reqState).toLowerCase() === "accepted"; const cityOrHospital = r.city || "Patna"; const patientLoc = isAccepted ? r.patient_location_text || cityOrHospital : cityOrHospital;
    const row = document.createElement("div"); row.className = "bb-req-row";
    row.innerHTML = `<div class="bb-req-info"><div><strong>ID #${escapeAttr(r.id)}</strong> · <strong>${escapeAttr(r.patient_name || r.patient_user_id || "Patient")}</strong></div><div class="muted">Requested On: <strong>${escapeAttr(formatDateTime(r.created_at))}</strong></div><div class="muted">Group: <strong>${escapeAttr(bg)}</strong> · Needed: <strong>${units} units</strong> · City/Hospital: <strong>${escapeAttr(cityOrHospital)}</strong> · Distance: <strong>${escapeAttr(dist)} km</strong></div></div><div class="donor-tags"><span class="tag-bg">${escapeAttr(bg)}</span><span class="tag-urg ${urgencyClass(urg)}">${escapeAttr(urg)}</span>${!isClosed ? `${!isAccepted ? `<button type="button" class="btn-accept" data-act="accept">Accept</button>` : `<button type="button" class="btn-map-sm" data-act="map">View Live Map</button>`}<button type="button" class="btn-deliver" data-act="deliver">Deliver & Close (-${units}u)</button><button type="button" class="btn-reject" data-act="reject">Reject</button>` : `<span class="pill pill-ok">${escapeAttr(reqState)}</span>`}</div>`;
    row.querySelector('[data-act="accept"]')?.addEventListener("click", () => openAcceptLocationModal({ matchId: match?.id, onDone: (cityName) => { bbRequestStates[r.id] = "Accepted"; saveLocalBbMeta(); setText("bbActionMsg", `Request #${r.id} accepted (${cityName}).`); loadStock(); } }));
    row.querySelector('[data-act="map"]')?.addEventListener("click", () => openLiveMap(`Patient #${r.id} Live Location`, `City: ${patientLoc}`, r.patient_lat, r.patient_lon, patientLoc));
    row.querySelector('[data-act="deliver"]')?.addEventListener("click", async () => { if (bbRequestStates[r.id] === "Delivered") return; bbRequestStates[r.id] = "Delivered"; saveLocalBbMeta(); await applyStockDelta(bg, -units); try { await api(`/api/requests/${r.id}/close`, "POST", { reason: "FULFILLED" }); } catch (_) {} loadStock(); });
    row.querySelector('[data-act="reject"]')?.addEventListener("click", async () => { if (match) { try { await api(`/api/matches/${match.id}/respond`, "POST", { action: "reject" }); } catch (_) {} } bbRequestStates[r.id] = "Rejected"; saveLocalBbMeta(); loadStock(); });
    rBox.appendChild(row);
  });
}

function refreshRoleData() {
  if (!currentUser) return;
  if (currentUser.role === "patient") loadRequests();
  if (currentUser.role === "donor") loadDonor();
  if (currentUser.role === "blood_bank") loadStock();
  if (currentUser.role === "hospital") renderHospitalDashboard();
  if (currentUser.role === "ngo") renderNgoDashboard();
  if (currentUser.role === "admin") renderAdminSubPages();
}

showWelcome();