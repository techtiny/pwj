import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from "react";
import { hashModule, moduleHref, inPlace } from "./nav";
import html2pdf from "html2pdf.js";
import AccountSection from "./account/AccountSection";
import { Search, FileText, Building2, FolderKanban, BarChart2, Home, Users, UserCog, Settings2, Bot, TrendingUp, HardHat, Handshake, IndianRupee, ShoppingCart, Building, LayoutGrid, Download, Clock, FileCheck, Database, Plus, LogOut, Bug, Info, Lock, Mail, Upload, ChevronDown, Check, X, Pause, Bell, ChevronRight } from "lucide-react";
import SalesPage from "./account/SalesPage";
import HRSection from "./hr/HRSection";
import { AttendanceIconButton, TodayAttendanceCard, EXCLUDED_USERNAMES as ATTENDANCE_EXEMPT_USERNAMES } from "./hr/AttendancePage";
import { attendanceApi } from "./hr/hrApi";
import LeavePage from "./hr/LeavePage";
import OemDatabasePage from "./procurement/OemDatabasePage";
import BugTrackerPage from "./bugs/BugTrackerPage";
import AiAssistant from "./assistant/AiAssistant";
import OperationsSection, { loadBoqGroups, boqGroupToItem, boqSpecLine, loadBoqRequested, computeBoqRequested, roundQty } from "./operations/OperationsSection";
import { PROJECT_TYPES } from "./operations/operationsApi";
import HolidaysPage from "./hr/HolidaysPage";
import CompanyDocumentsPage from "./hr/CompanyDocumentsPage";
import { ApproveBtn, DeleteBtn, RejectBtn } from "./ActionButtons";

// ── OCR via ocr.space free API (no worker, no installation) ────────
async function ocrExtractBankFields(imageFile, onProgress) {
  if (onProgress) onProgress(20);

  const form = new FormData();
  form.append("file",       imageFile);
  form.append("apikey",     "K85821541288957");   // free demo key
  form.append("language",   "eng");
  form.append("OCREngine",  "2");                 // engine 2 = better for printed text
  form.append("scale",      "true");
  form.append("detectOrientation", "true");
  form.append("isOverlayRequired", "false");

  const res  = await fetch("https://api.ocr.space/parse/image", { method: "POST", body: form });
  if (onProgress) onProgress(80);
  const json = await res.json();
  if (onProgress) onProgress(100);

  console.log("[OCR] full response:", JSON.stringify(json));

  // Check for API-level errors (rate limit, invalid key, etc.)
  if (json?.IsErroredOnProcessing) {
    const errMsg = json?.ErrorMessage?.[0] || json?.ErrorDetails || "OCR processing error";
    throw new Error(errMsg);
  }
  if (!json?.ParsedResults || json.ParsedResults.length === 0) {
    throw new Error("No results from OCR service — image may be too small or unclear");
  }

  const text = json.ParsedResults[0]?.ParsedText || "";
  console.log("[OCR] raw text:\n", text);

  const t = text;

  // ── Bank Name ──────────────────────────────────────────────────────
  const knownBanks = [
    "State Bank of India", "HDFC Bank", "ICICI Bank", "Axis Bank",
    "Canara Bank", "Bank of Baroda", "Punjab National Bank",
    "Union Bank of India", "Kotak Mahindra Bank", "Indian Bank",
    "Bank of India", "Central Bank of India", "Indian Overseas Bank",
    "UCO Bank", "Yes Bank", "Bandhan Bank", "Federal Bank",
    "South Indian Bank", "Karur Vysya Bank", "City Union Bank",
  ];
  let bankName = "";
  for (const b of knownBanks) {
    if (new RegExp(b.replace(/\s+/g, "\\s*"), "i").test(t)) { bankName = b; break; }
  }
  if (!bankName && /\bSBI\b/i.test(t))  bankName = "State Bank of India";
  if (!bankName && /\bPNB\b/i.test(t))  bankName = "Punjab National Bank";
  if (!bankName) {
    const line = t.split("\n").map(l => l.trim())
      .find(l => /bank|savings|cooperative/i.test(l) && l.length > 4 && l.length < 80);
    if (line) bankName = line.replace(/[^A-Za-z0-9\s\-&.,]/g, "").trim();
  }
  const branchM = t.match(/([A-Za-z][A-Za-z\s]{2,25}?)\s+[Bb]ranch/);
  if (branchM) {
    const br = branchM[1].trim();
    if (bankName && br.length > 2 && !bankName.toLowerCase().includes(br.toLowerCase()))
      bankName += ` - ${br} Branch`;
    else if (!bankName) bankName = `${br} Branch`;
  }

  // ── Account Number ────────────────────────────────────────────────
  let accountNumber = "";
  for (const re of [
    /[Aa]ccount\s*(?:[Nn]o|[Nn]umber|[Nn]o\.?)[.:\s)\-#]*(\d{9,18})/,
    /[Aa]\/[Cc]\.?\s*[Nn]o\.?[.:\s)\-#]*(\d{9,18})/,
    /[Aa]cct\.?\s*[Nn]o\.?[.:\s)\-#]*(\d{9,18})/,
    /[Ss]avings\s*[Aa]ccount[^0-9]*(\d{9,18})/,
    /\b(\d{11,18})\b/,
  ]) {
    const m = t.match(re);
    if (m?.[1]) { accountNumber = m[1]; break; }
  }

  // ── IFSC Code ────────────────────────────────────────────────────
  let ifscCode = "";
  for (const re of [
    /IFSC\s*[:\s]\s*([A-Za-z]{4}0[A-Za-z0-9]{6})/i,
    /IFSC\s*[:\s]\s*([A-Za-z0-9]{8,11})/i,
    /\b([A-Z]{4}0[A-Z0-9]{6})\b/,
    /\b([A-Z]{4}0[A-Z0-9]{3,6})\b/,
  ]) {
    const m = t.match(re);
    if (m?.[1]) { ifscCode = m[1].toUpperCase().trim(); break; }
  }

  const bankDetails = [
    bankName,
    accountNumber && `A/c No: ${accountNumber}`,
    ifscCode      && `IFSC: ${ifscCode}`,
  ].filter(Boolean).join(" | ");

  return { bankName, accountNumber, ifscCode, bankDetails };
}

// ── OCR for statutory documents (GST / MSME / TAN / PAN) ───────────
async function ocrExtractStatutoryField(imageFile, fieldType) {
  const form = new FormData();
  form.append("file",       imageFile);
  form.append("apikey",     "K85821541288957");
  form.append("language",   "eng");
  form.append("OCREngine",  "2");
  form.append("scale",      "true");
  form.append("detectOrientation", "true");
  form.append("isOverlayRequired", "false");

  const res  = await fetch("https://api.ocr.space/parse/image", { method: "POST", body: form });
  const json = await res.json();
  if (json?.IsErroredOnProcessing) throw new Error(json?.ErrorMessage?.[0] || "OCR error");
  const t = json?.ParsedResults?.[0]?.ParsedText || "";

  const PATTERNS = {
    gstNumber:  [/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/i],
    msmeNumber: [/UDYAM[-\s]?[A-Z]{2}[-\s]?\d{2}[-\s]?\d{7}/i, /\bUDYAM[A-Z0-9\-]{5,14}\b/i],
    tanNumber:  [/\b[A-Z]{4}[0-9]{5}[A-Z]\b/],
    panNumber:  [/\b[A-Z]{5}[0-9]{4}[A-Z]\b/],
  };

  for (const re of (PATTERNS[fieldType] || [])) {
    const m = t.match(re);
    if (m?.[0]) return m[0].replace(/\s/g, "").toUpperCase();
  }
  return "";
}

// ─── API CONFIG ────────────────────────────────────────────────────
const BACKEND_BASE  = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const API_BASE      = `${BACKEND_BASE}/api/v1/pwj`;
const VENDOR_BASE   = `${BACKEND_BASE}/api/v1/vendors`;
const AUTH_BASE     = `${BACKEND_BASE}/api/v1/auth`;
const PROJECT_BASE  = `${BACKEND_BASE}/api/v1/projects`;
const REPORT_BASE   = `${BACKEND_BASE}/api/v1/report`;
const EXPENSE_BASE  = `${BACKEND_BASE}/api/expenses`;
const PAYREQ_BASE   = `${BACKEND_BASE}/api/payment-requests`;

const getSessionToken = () => {
  try { return JSON.parse(localStorage.getItem("pwj_user"))?.token || ""; } catch { return ""; }
};

// Identifies the logged-in user to the backend so test-account data can be
// kept separate from production data/views.
const userHeaders = () => {
  try {
    const u = JSON.parse(localStorage.getItem("pwj_user"));
    const name = u?.fullName || u?.username;
    return name ? { "X-User-Name": name } : {};
  } catch { return {}; }
};

const api = {
  login: (body) =>
    fetch(`${AUTH_BASE}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(r => r.json()),
  logout: (token) =>
    fetch(`${AUTH_BASE}/logout`, {
      method: "POST",
      headers: { "X-Session-Token": token ?? getSessionToken() },
    }).then(r => r.json()).catch(() => {}),
  validateSession: () =>
    fetch(`${AUTH_BASE}/validate`, {
      headers: { "X-Session-Token": getSessionToken() },
    }).then(async r => {
      const body = await r.json().catch(() => ({}));
      return { ...body, httpStatus: r.status };
    }),
  getEntries: (params) => {
    const q = new URLSearchParams(params).toString();
    return fetch(`${API_BASE}/entries?${q}`, { headers: userHeaders() }).then(r => r.json());
  },
  getMyEntries: (raisedBy, params) => {
    const q = new URLSearchParams({ ...params, raisedBy }).toString();
    return fetch(`${API_BASE}/entries/my?${q}`, { headers: userHeaders() }).then(r => r.json());
  },
  getProjects: () => fetch(`${API_BASE}/projects`).then(r => r.json()),
  getPending: () => fetch(`${API_BASE}/pending-approvals`, { headers: userHeaders() }).then(r => r.json()),
  updateApproval: (id, body) =>
    fetch(`${API_BASE}/entries/${id}/approval`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(r => r.json()),
  procurementUpdate: (id, body) =>
    fetch(`${API_BASE}/entries/${id}/procurement`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(r => r.json()),
  getApprovedVendors: () => fetch(`${VENDOR_BASE}`).then(r => r.json()),
  createEntry: (body, userName) =>
    fetch(`${API_BASE}/entries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(userName ? { "X-User-Name": userName } : {}) },
      body: JSON.stringify(body),
    }).then(r => r.json()),
  deleteEntry: (id) =>
    fetch(`${API_BASE}/entries/${id}`, { method: "DELETE" }).then(r => r.json()),
  getAllEntries: (params) => {
    const q = new URLSearchParams({ ...params, size: 9999, page: 0 }).toString();
    return fetch(`${API_BASE}/entries?${q}`, { headers: userHeaders() }).then(r => r.json());
  },
  uploadImage: (file) => {
    const form = new FormData();
    form.append("file", file);
    return fetch(`${BACKEND_BASE}/api/v1/upload/image`, { method: "POST", body: form }).then(r => r.json());
  },
  createVendor: (body) =>
    fetch(VENDOR_BASE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(r => r.json()),
  getPendingVendors: () => fetch(`${VENDOR_BASE}/pending`).then(r => r.json()),
  getAllVendorsWithStatus: () => fetch(`${VENDOR_BASE}/all`).then(r => r.json()),
  approveVendor: (id) => fetch(`${VENDOR_BASE}/${id}/approve`, { method: "PUT" }).then(r => r.json()),
  rejectVendor: (id) => fetch(`${VENDOR_BASE}/${id}/reject`, { method: "PUT" }).then(r => r.json()),
  resubmitVendor: (id) => fetch(`${VENDOR_BASE}/${id}/resubmit`, { method: "PUT" }).then(r => r.json()),
  deleteVendor: (id) => fetch(`${VENDOR_BASE}/${id}`, { method: "DELETE" }).then(r => r.json()),
  updateVendor: (id, body) =>
    fetch(`${VENDOR_BASE}/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(r => r.json()),
  getUsers: () => fetch(`${AUTH_BASE.replace("/auth", "/users")}`).then(r => r.json()),
  createUser: (body) => fetch(`${AUTH_BASE.replace("/auth", "/users")}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).then(r => r.json()),
  deactivateUser: (id) => fetch(`${AUTH_BASE.replace("/auth", "/users")}/${id}`, { method: "DELETE" }).then(r => r.json()),
  updateUserPhone: (id, phone) => fetch(`${AUTH_BASE.replace("/auth", "/users")}/${id}/phone`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }) }).then(r => r.json()),
  updateUserName:     (id, fullName) => fetch(`${AUTH_BASE.replace("/auth", "/users")}/${id}/name`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fullName }) }).then(r => r.json()),
  updateUsername:     (id, username) => fetch(`${AUTH_BASE.replace("/auth", "/users")}/${id}/username`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username }) }).then(r => r.json()),
  changeUserPassword:    (id, newPassword)  => fetch(`${AUTH_BASE.replace("/auth", "/users")}/${id}/password`,    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ newPassword }) }).then(r => r.json()),
  updateUserDesignation: (id, designation) => fetch(`${AUTH_BASE.replace("/auth", "/users")}/${id}/designation`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ designation }) }).then(r => r.json()),
  getVendorByName: (name) => fetch(`${VENDOR_BASE}/by-name?name=${encodeURIComponent(name)}`).then(r => r.json()),
  updateEntry: (id, body) => fetch(`${API_BASE}/entries/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()),
  submitDoc: (id) => fetch(`${API_BASE}/entries/${id}/submit-doc`, { method: "PATCH" }).then(r => r.json()),
  approveDoc: (id, comment) => fetch(`${API_BASE}/entries/${id}/doc-approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ comment: comment || "" }) }).then(r => r.json()),
  revokeDoc:  (id, reason)  => fetch(`${API_BASE}/entries/${id}/doc-revoke`,  { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: reason || "" }) }).then(r => r.json()),
  rejectDoc: (id, comment) => fetch(`${API_BASE}/entries/${id}/doc-reject`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ comment: comment || "" }) }).then(r => r.json()),
  getPwjPaymentAvailability: (pwjEntryId, docNumber) =>
    fetch(`${EXPENSE_BASE}/pwj-entry/${pwjEntryId}/payment-availability${docNumber ? `?docNumber=${encodeURIComponent(docNumber)}` : ""}`)
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null),
  // Payment requests on PO / WO: the PR's engineer raises, the allocated procurement person approves → then Accounts → Send for Payment.
  // HR items waiting on this user (leave, claims, advances, salary, performance feedback) — shown on the Home page.
  getHrNotifications: (username) =>
    fetch(`${BACKEND_BASE}/api/v1/hr/notifications?username=${encodeURIComponent(username)}`)
      .then(r => (r.ok ? r.json() : null)).then(d => d?.data || []).catch(() => []),
  requestPwjPayment: (username, pwjEntryId, amount, remarks, paymentMadeAgainst, paymentStage, docNumber, requiredByDate, itemDescription) =>
    fetch(PAYREQ_BASE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, pwjEntryId, amount, remarks: remarks || "", paymentMadeAgainst: paymentMadeAgainst || "", paymentStage: paymentStage || "", docNumber: docNumber || "", requiredByDate: requiredByDate || "", itemDescription: itemDescription || "" }),
    }).then(async r => {
      const data = await r.json().catch(() => null);
      return r.ok ? { success: true, data } : { success: false, message: data?.error || data?.message || "Failed to request payment" };
    }),
  getPaymentRequests: (username) =>
    fetch(`${PAYREQ_BASE}?username=${encodeURIComponent(username)}`).then(r => (r.ok ? r.json() : [])).catch(() => []),
  decidePaymentRequest: (id, action, body) =>
    fetch(`${PAYREQ_BASE}/${id}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(async r => {
        const data = await r.json().catch(() => null);
        return r.ok ? { success: true, data } : { success: false, message: data?.error || data?.message || "Could not update the request" };
      }),
  allocatePr: (id, body) =>
    fetch(`${API_BASE}/entries/${id}/allocate`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()),
  requestManualClosure: (id, body) =>
    fetch(`${API_BASE}/entries/${id}/manual-close/request`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()),
  decideManualClosure: (id, body) =>
    fetch(`${API_BASE}/entries/${id}/manual-close/decision`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()),
  getPendingClosures: () => fetch(`${API_BASE}/pending-closures`, { headers: userHeaders() }).then(r => r.json()),
  getPendingDocApprovals: () => fetch(`${API_BASE}/pending-doc-approvals`, { headers: userHeaders() }).then(r => r.json()),
  sendVendorDoc: (id, htmlContent) => fetch(`${API_BASE}/entries/${id}/send-vendor-doc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ htmlContent }),
  }).then(r => r.json()),
  toggleVendorEmail: (id) => fetch(`${API_BASE}/entries/${id}/toggle-vendor-email`, { method: "PATCH" }).then(r => r.json()),
  updateVisibility: (id, visibility) => fetch(`${API_BASE}/entries/${id}/visibility`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ visibility }),
  }).then(r => r.json()),
  updateSharedEngineers: (id, engineers) => fetch(`${API_BASE}/entries/${id}/shared-engineers`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ engineers }),
  }).then(r => r.json()),
  triggerBackup: () => fetch(`${REPORT_BASE}/trigger-backup`, { method: "POST" }).then(r => r.json()),
  downloadBackup: () => fetch(`${REPORT_BASE}/download-backup`),
  restoreBackup: (file) => { const fd = new FormData(); fd.append("file", file); return fetch(`${REPORT_BASE}/restore`, { method: "POST", body: fd }).then(r => r.json()); },
  uploadDocument: (file) => {
    const form = new FormData();
    form.append("file", file);
    return fetch(`${BACKEND_BASE}/api/v1/upload/document`, { method: "POST", body: form }).then(r => r.json());
  },
  processVendorImage: (imageUrl) => fetch(`${VENDOR_BASE}/process-image`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageUrl }),
  }).then(r => r.json()),
  deliveryUpdate: (id, body) =>
    fetch(`${API_BASE}/entries/${id}/delivery`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(r => r.json()),
  splitByVendor: (id, splits) =>
    fetch(`${API_BASE}/entries/${id}/split-by-vendor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(splits),
    }).then(r => r.json()),
  getManagedProjects: () => fetch(PROJECT_BASE).then(r => r.json()),
  getBudgetSummary: () => fetch(`${API_BASE}/pwj/budget-summary`, { headers: userHeaders() }).then(r => r.json()),
  getActiveProjects: () => fetch(`${PROJECT_BASE}/active`).then(r => r.json()),
  getProjectClients: () => fetch(`${PROJECT_BASE}/clients`).then(r => r.json()),
  createProject: (body) => fetch(PROJECT_BASE, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()),
  updateProject: (id, body) => fetch(`${PROJECT_BASE}/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()),
  deleteProject: (id) => fetch(`${PROJECT_BASE}/${id}`, { method: "DELETE" }).then(r => r.json()),
  permanentDeleteProject: (id) => fetch(`${PROJECT_BASE}/${id}/permanent`, { method: "DELETE" }).then(r => r.json()),
  toggleProjectEligible: (id, eligible) => fetch(`${PROJECT_BASE}/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eligibleForAccounts: eligible }) }).then(r => r.json()),
};

// ─── HAPPIZO DOCUMENT CONSTANTS ────────────────────────────────────
const HAPPIZO_LOGO_URL = "/happizo-logo.png";

const PROCUREMENT_SIGNATURE_URL = "/procurement-signature.png";   // Aakash — Procurement Executive (default)
// Whose signature goes in the document's procurement box: the procurement person the entry is allocated to.
// Matched on login username / name, so each signer gets their own signature and title.
const PROCUREMENT_SIGNERS = [
  { match: /suresh/i, url: "/procurement-signature-suresh.png", title: "Procurement Executive" },
  { match: /aakash/i, url: PROCUREMENT_SIGNATURE_URL, title: "Procurement Executive" },
];
const procurementSignerOf = (entry) => {
  const who = [entry?.allocatedTo, entry?.allocatedToName].filter(Boolean).join(" ");
  return PROCUREMENT_SIGNERS.find(sg => sg.match.test(who)) || PROCUREMENT_SIGNERS[PROCUREMENT_SIGNERS.length - 1];
};
const VP_SIGNATURE_URL = "/vp-signature.png";

const COMPANY_INFO = {
  name: "Happizo Infrastructure and Solutions",
  addr1: "No.11/ 20, Ground floor, 2nd cross street",
  addr2: "Indira nagar, Adyar, Chennai 600020.",
  gst:   "33EKIPS2810E1ZD",
};

const PO_TERMS = [
  "Proof of material delivery should be signed and approved by our site engineer along with DC copy for payment process",
  "Any material, if found unsuitable or bad quality or damaged during supply, shall be re-supplied at no extra cost",
  "Destination detail, PO reference and all details to be mentioned clearly on the invoice",
  "Billing will be as per actuals",
  "Billing qty change: Invoice value cannot exceed PO value. If exceeding, invoice will not be processed. Final value if found exceeding to PO received, invoice it only with another additional PO.",
  "Transport/ loading/unloading at vendor scope and not included in the above cost",
  "In case of any delay in supply / work thereby causing delay in work completion, the same will be outsourced and the amount incurred will be debited",
  "GST : The tax amount will be paid only after the vendor has filed on GST and reflected in our portal. Incase vendor fails to pay the same, payments shall be withheld for subsequent stages, next projects",
];

const WO_TERMS = [
  "Proof of work delivery should be signed and approved by our site engineer along with measurement sheet, for payment process",
  "Any work, if found unsuitable or bad quality or damaged during supply, shall be re-supplied /re-installed/ redone, at no extra cost",
  "Destination detail, WO reference and all details to be mentioned clearly on the invoice",
  "Billing will be as per actuals",
  "Billing qty change: Invoice value cannot exceed WO value. If exceeding, invoice will not be processed. Final value if found exceeding to WO received, invoice it only with another additional WO.",
  "Transport/ loading/unloading at vendor scope and not included in the above cost",
  "In case of any delay in supply / work thereby causing delay in work completion, the same will be outsourced and the amount incurred will be debited",
  "GST : The tax amount will be paid only after the vendor has filed on GST and reflected in our portal. Incase vendor fails to pay the same, payments shall be withheld for subsequent stages, next projects",
];

const JO_TERMS = [
  "Proof of work delivery should be signed and approved by our site engineer along with measurement sheet, for payment process",
  "Any work, if found unsuitable or bad quality or damaged during supply, shall be re-supplied /re-installed/ redone, at no extra cost",
  "Destination detail, JO reference and all details to be mentioned clearly on the invoice",
  "Billing will be as per actuals",
  "Billing qty change: Invoice value cannot exceed JO value. If exceeding, invoice will not be processed. Final value if found exceeding to JO received, invoice it only with another additional JO.",
  "Transport/ loading/unloading at vendor scope and not included in the above cost",
  "In case of any delay in supply / work thereby causing delay in work completion, the same will be outsourced and the amount incurred will be debited",
  "GST : The tax amount will be paid only after the vendor has filed on GST and reflected in our portal. Incase vendor fails to pay the same, payments shall be withheld for subsequent stages, next projects",
];

function parseImageRefs(ref) {
  if (!ref) return [];
  try { const p = JSON.parse(ref); return Array.isArray(p) ? p : [ref]; }
  catch { return [ref]; }
}

// Shows image thumbnail; falls back to a clickable "View Image" link if the image fails to load.
// This handles Railway's ephemeral storage (files wiped on redeploy) and any network issue.
function ImageOrLink({ src, label, thumbStyle = {} }) {
  const [failed, setFailed] = useState(false);
  const isPdf = src && src.toLowerCase().endsWith(".pdf");
  if (isPdf || failed) {
    return (
      <a href={src} target="_blank" rel="noreferrer"
        style={{ display:"inline-flex", flexDirection:"column", alignItems:"center", justifyContent:"center",
          gap:4, padding:"12px 16px", background:"#fef2f2", borderRadius:8, color:"#ef4444",
          fontSize:"var(--hz-text-sm)", fontWeight:700, textDecoration:"none", border:"1.5px solid #fecaca",
          minWidth:72, cursor:"pointer", ...thumbStyle }}>
        <span style={{ fontSize:"var(--hz-text-2xl)" }}>📄</span>
        <span>PDF</span>
      </a>
    );
  }
  return (
    <img src={src} alt={label}
      style={{ maxHeight:180, maxWidth:"100%", borderRadius:8,
        border:"1px solid #e2eaf5", objectFit:"contain", cursor:"pointer", ...thumbStyle }}
      onClick={() => window.open(src, "_blank")}
      onError={() => setFailed(true)} />
  );
}

function fmtDate(val) {
  if (!val) return "—";
  const s = String(val).substring(0, 10); // take YYYY-MM-DD part
  const [y, m, d] = s.split("-");
  if (!y || !m || !d) return val;
  return `${d}/${m}/${y}`;
}

// Converts a YYYY-MM-DD value (e.g. from <input type="date">) to DD-MM-YYYY for display
function fmtDateDash(val) {
  if (!val) return "";
  const s = String(val).substring(0, 10);
  const [y, m, d] = s.split("-");
  return (!y || !m || !d) ? s : `${d}-${m}-${y}`;
}

// A doc that's been issued (VP_APPROVED) but neither delivered yet nor issued
// today — the Status badge shows this in red instead of the normal OPEN
// yellow. Shared by the Status cell render and the Open-kind filter so the
// two can never drift apart.
function isIssuedStale(row) {
  if (row.docStatus !== "VP_APPROVED" || row.deliveredDate) return false;
  const issuedAt = (() => { try { return JSON.parse(row.docData || "{}").vpApprovedAt || row.approvedAt; } catch { return row.approvedAt; } })();
  if (!issuedAt) return false;
  // Completion date (WO/JO) / Date of Supply (PO) — all stored as completionDate.
  // Still ahead (or today) → not overdue yet, stays yellow. For multi-doc entries
  // (split vendors / additional POs) the earliest date decides.
  const completion = (() => {
    try {
      const d = JSON.parse(row.docData || "{}");
      const dates = (Array.isArray(d.docs) && d.docs.length ? d.docs.map(x => x.completionDate) : [d.completionDate])
        .filter(Boolean).map(x => String(x).substring(0, 10)).sort();
      return dates[0] || row.dateOfRequirement;
    } catch { return row.dateOfRequirement; }
  })();
  if (completion) {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (String(completion).substring(0, 10) >= today) return false;
  }
  return new Date(issuedAt).toISOString().split("T")[0] !== new Date().toISOString().split("T")[0];
}

function fmtDateTime(val) {
  if (!val) return "—";
  const iso = typeof val === "string" && !val.endsWith("Z") && !val.includes("+") ? val + "Z" : val;
  return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
}

// Small red notification badge — shows a pending-approval count on tabs/tiles
function CountBadge({ count }) {
  if (!count) return null;
  return (
    <span style={{
      minWidth: 17, height: 17,
      background: "#ef4444", color: "var(--hz-on-dark)", borderRadius: 999, fontSize: "var(--hz-text-xs)", fontWeight: 800,
      display: "flex", alignItems: "center", justifyContent: "center", padding: "0 5px",
      lineHeight: 1,
    }}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

// Which login roles can open each module — the single source of truth for BOTH the home-screen tiles and the
// #module routing, so a role is never shown a tile it can't open (or can open a module it has no tile for).
// When adding a role or a module, update this table. (Procurement Entries, HR, Chat Bot and Happizo Info are open to all.)
const MODULE_ROLES = {
  vendors:    ["ADMIN", "PROCUREMENT", "VP", "OH", "CEO", "PROJECT_MANAGER", "PROCUREMENT_ENGINEER", "COSTING_PLANNING_ENGINEER"],
  oem:        ["ADMIN", "PROCUREMENT", "VP", "OH", "CEO", "PROJECT_MANAGER", "PROCUREMENT_ENGINEER", "COSTING_PLANNING_ENGINEER"], // OEM Database tab inside Procurement
  projects:   ["ADMIN", "VP", "OH", "CEO", "PROJECT_MANAGER"],
  account:    ["ADMIN", "VP", "OH", "CEO", "PROJECT_MANAGER", "PROCUREMENT", "PROCUREMENT_ENGINEER"], // Procurement roles only get Send for Payment → Vendor Payments (read-only)
  sales:      ["ADMIN", "OH", "VP", "CEO", "BILLING_ENGINEER", "COSTING_PLANNING_ENGINEER"],
  operations: ["OH", "VP", "CEO", "ENGINEER", "COSTING_PLANNING_ENGINEER", "BILLING_ENGINEER", "ADMIN"], // engineers raise PRs + Additional Items (the latter need OH approval); ADMIN (accounts) sees only each project's Budget tab
  bugs:       ["ADMIN", "VP", "OH", "CEO"],
};
const canOpenModule = (key, role) => !MODULE_ROLES[key] || MODULE_ROLES[key].includes(role);

// The modules in the order they appear on the Home screen and in the top-bar module switcher, with the
// icon and colour used for each in both places. Visibility per role comes from MODULE_ROLES above.
const MODULE_NAV = [
  { key: "entries",      label: "Procurement", icon: ShoppingCart, color: "#2563eb", grad: ["#1e3a5f", "#2563eb"] },
  { key: "projects",     label: "Projects",    icon: Building,     color: "#7c3aed", grad: ["#4c1d95", "#8b5cf6"] },
  { key: "account",      label: "Account",     icon: IndianRupee,  color: "#d97706", grad: ["#92400e", "#f59e0b"] },
  { key: "sales",        label: "Sales",       icon: Handshake,    color: "#059669", grad: ["#065f46", "#10b981"] },
  { key: "hr",           label: "HR",          icon: Users,        color: "#db2777", grad: ["#be185d", "#ec4899"] },
  { key: "operations",   label: "Operations",  icon: HardHat,      color: "#0d9488", grad: ["#0f766e", "#14b8a6"] },
  { key: "bugs",         label: "Bug Tracker", icon: Bug,          color: "#dc2626", grad: ["#991b1b", "#ef4444"] },
  { key: "chatbot",      label: "Chat Bot",    icon: Bot,          color: "#6d28d9", grad: ["#4f46e5", "#7c3aed"] },
  { key: "happizo-info", label: "Happizo Info", icon: Info,        color: "#0284c7", grad: ["#0369a1", "#0ea5e9"] },
];
const NAV_BY_KEY = Object.fromEntries(MODULE_NAV.map(m => [m.key, m]));
// "vendors" / "oem" live inside Procurement.
const navKeyOf = (tab) => (tab === "vendors" || tab === "oem" ? "entries" : tab);

const UNITS = ["SqFt","SqM","RFt","RM","Ls","Nos","CuM","Set","Kg","Box","Roll","Bag","CFt","Litre","Ton","Bundle","Job","Load","Lot","EA"];

// PR → PWJ line items. A PR raised from several BOQ items carries them as docData.boqItems,
// so each becomes its own PWJ row with its own spec/unit/qty. If the PR's specification was
// edited afterward (no longer matches the snapshot) fall back to one row from the PR fields.
function entryItems(entry) {
  try {
    const d = JSON.parse(entry.docData || "{}");
    if (Array.isArray(d.boqItems) && d.boqItems.length && d.boqSpec === (entry.specification || "")) {
      return d.boqItems.map(b => ({ item: b.item || "", unit: b.unit || "", qty: b.qty != null && b.qty !== "" ? String(b.qty) : "", rate: "", spec: b.spec || "" }));
    }
  } catch (_) {}
  return [{ item: entry.materialRequired || "", unit: entry.unit || "", qty: entry.quantity != null ? String(entry.quantity) : "", rate: "", spec: entry.specification || "" }];
}

// Wraps every case-insensitive occurrence of `query` in <mark> so a search term stands out in results.
function highlightText(text, query) {
  const str = String(text ?? "");
  const q = (query || "").trim();
  if (!q) return str;
  const lower = str.toLowerCase(), ql = q.toLowerCase();
  const out = []; let i = 0, k = 0;
  while (i < str.length) {
    const j = lower.indexOf(ql, i);
    if (j === -1) { out.push(str.slice(i)); break; }
    if (j > i) out.push(str.slice(i, j));
    out.push(<mark key={k++} style={{ background: "#fde047", color: "var(--hz-ink)", borderRadius: 3, padding: "0 1px" }}>{str.slice(j, j + q.length)}</mark>);
    i = j + q.length;
  }
  return out;
}

// Payment Terms: at least one stage (Stage 1 / 2 / 3 / Final) must be filled in.
const hasPaymentStage = (d) => ["stage1", "stage2", "stage3", "stageF"].some(k => String(d?.[k] || "").trim());
const PAYMENT_STAGE_MSG = "Fill in at least one payment stage (Stage 1 / 2 / 3 / Final stage) under Payment Terms";

function parseDocData(entry) {
  const first = entryItems(entry);
  const base = {
    items: [
      ...first,
      ...Array.from({ length: Math.max(0, 4 - first.length) }, () => ({ item: "", unit: "", qty: "", rate: "", spec: "" })),
    ],
    amountInWords: "", cgstPct: "9", sgstPct: "9", igstPct: "0",
    completionDate: "", supplyDate: "", installationDate: "",   // no default — the user must enter the Date of Completion / Supply
    deliveryAddress: "", contactDetails: "", kindAttn: "", kindAttnSalutation: "", msme: "", panNumber: "", gstNumber: "",
    vendorAddress1: "", vendorAddress2: "",
    stage1: "", stage2: "", stage3: "", stageF: "",
    advanceAmount: "", finalDueDays: "", finalPct: "", finalAmount: "",
    vendorInvoices: [], deliveryDocs: [],
    signatureEnabled: false, signatureUrl: "",
  };
  if (entry.docData) {
    try {
      const parsed = JSON.parse(entry.docData);
      // Keep only the saved items — don't pad with empty rows
      const mergedItems = (parsed.items || []).length > 0 ? parsed.items : base.items;
      return { ...base, ...parsed, items: mergedItems };
    } catch (_) {}
  }
  return base;
}

// Counts individual pending doc-approval items — a multi-vendor entry contributes
// one item per vendor sub-doc still PENDING_VP_APPROVAL, not one per entry — so this
// matches what the pending-approvals list actually renders row by row.
function countPendingDocItems(list) {
  return (list || []).reduce((sum, d) => {
    try {
      const pd = JSON.parse(d.docData || "{}");
      if (pd.multiVendor && Array.isArray(pd.docs)) {
        return sum + pd.docs.filter(sd => sd.docStatus === "PENDING_VP_APPROVAL").length;
      }
    } catch {}
    return sum + 1;
  }, 0);
}

// Returns an error message if any used item row (has an item name) is missing
// unit/qty/rate — those blank cells otherwise print straight into the PO/WO/JO PDF.
// Returns null when every used row is complete (or there are no used rows at all).
function findEmptyItemFieldError(items) {
  const used = (items || []).filter(row => row.item?.trim());
  if (used.length === 0) return "Add at least one item before submitting.";
  for (const row of used) {
    const missing = [];
    if (!row.unit?.trim()) missing.push("Unit");
    if (!(parseFloat(row.qty) > 0)) missing.push("Qty");
    if (!(parseFloat(row.rate) > 0)) missing.push("Rate");
    if (missing.length) return `"${row.item.trim()}" is missing ${missing.join(", ")} — these fields cannot be empty.`;
  }
  return null;
}

function autoDocNumber(entry) {
  const now = new Date();
  const m = now.getMonth() + 1;
  const y = now.getFullYear();
  const fyStart = m >= 4 ? y : y - 1;
  const fy = String(fyStart % 100).padStart(2, "0") + String((fyStart + 1) % 100).padStart(2, "0");
  const seq = String(entry.id).padStart(4, "0");
  return `${entry.pwjType}-${fy}-${seq}`;
}

function amountToWords(amount) {
  const ones = ["","One","Two","Three","Four","Five","Six","Seven","Eight","Nine",
                 "Ten","Eleven","Twelve","Thirteen","Fourteen","Fifteen","Sixteen",
                 "Seventeen","Eighteen","Nineteen"];
  const tens = ["","","Twenty","Thirty","Forty","Fifty","Sixty","Seventy","Eighty","Ninety"];
  const twoDigits = n => n < 20 ? ones[n] : tens[Math.floor(n/10)] + (n%10 ? " "+ones[n%10] : "");
  const threeDigits = n => n >= 100
    ? ones[Math.floor(n/100)]+" Hundred"+(n%100 ? " and "+twoDigits(n%100) : "")
    : twoDigits(n);
  const convert = n => {
    if (n === 0) return "Zero";
    let r = "", rem = n;
    const cr  = Math.floor(rem/10000000); rem %= 10000000;
    const lk  = Math.floor(rem/100000);   rem %= 100000;
    const th  = Math.floor(rem/1000);     rem %= 1000;
    if (cr)  r += twoDigits(cr)  + " Crore ";
    if (lk)  r += twoDigits(lk)  + " Lakh ";
    if (th)  r += twoDigits(th)  + " Thousand ";
    if (rem) r += threeDigits(rem);
    return r.trim();
  };
  const total   = Math.round(amount * 100) / 100;
  const rupees  = Math.floor(total);
  const paise   = Math.round((total - rupees) * 100);
  const rWords  = convert(rupees);
  return paise
    ? `Indian Rupees ${rWords} and Paise ${twoDigits(paise)} Only`
    : `Indian Rupees ${rWords} Only`;
}

function calcTotals(items, cgstPct, sgstPct, igstPct) {
  const subTotal = items.reduce((s, r) => s + (parseFloat(r.qty) || 0) * (parseFloat(r.rate) || 0), 0);
  const cgst = subTotal * (parseFloat(cgstPct) || 0) / 100;
  const sgst = subTotal * (parseFloat(sgstPct) || 0) / 100;
  const igst = subTotal * (parseFloat(igstPct) || 0) / 100;
  const rawTotal = subTotal + cgst + sgst + igst;
  const total = Math.round(rawTotal);
  return { subTotal, cgst, sgst, igst, total };
}

// ─── ROLE HELPERS ──────────────────────────────────────────────────
const ROLE_META = {
  ADMIN:                     { label: "Admin",                       color: "#7c3aed", bg: "#ede9fe" },
  ENGINEER:                  { label: "Engineer",                    color: "#0369a1", bg: "#e0f2fe" },
  PROCUREMENT:               { label: "Procurement",                 color: "#065f46", bg: "#d1fae5" },
  VP:                        { label: "VP",                          color: "#b45309", bg: "#fef3c7" },
  OH:                        { label: "OH",                          color: "#be185d", bg: "#fce7f3" },
  CEO:                       { label: "CEO",                         color: "var(--hz-danger)", bg: "#fee2e2" },
  PROJECT_MANAGER:           { label: "Project Manager",             color: "#0f766e", bg: "#ccfbf1" },
  PROCUREMENT_ENGINEER:      { label: "Procurement Engineer",        color: "#9333ea", bg: "#f3e8ff" },
  COSTING_PLANNING_ENGINEER: { label: "Costing & Planning Engineer", color: "#0d9488", bg: "#ccfbf1" },
  BILLING_ENGINEER:          { label: "Billing Engineer",            color: "#b45309", bg: "#fef3c7" },
  OFFICE_STAFF:              { label: "Office Staff",                color: "#475569", bg: "#f1f5f9" },
};

// ─── ENGINEER UPLOAD SECTION (top-level to keep stable reference) ──
function EngUploadSection({ title, icon, type, files, setFiles, uploading, stored, onUpload, canUpload }) {
  return (
    <div style={{ padding: "16px 24px", borderBottom: "1px solid #e2e8f0" }}>
      <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 10 }}>
        {icon} {title}
      </div>
      {stored.length > 0 && (
        <div style={{ marginBottom: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          {stored.map((f, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, background: "#f0fdf4", borderRadius: 8, padding: "6px 12px" }}>
              <span style={{ fontSize: "var(--hz-text-lg)" }}>📄</span>
              <a href={`${BACKEND_BASE}${f.url}`} target="_blank" rel="noreferrer"
                style={{ flex: 1, fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {f.name || `File ${i + 1}`}
              </a>
              <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", whiteSpace: "nowrap" }}>{f.uploadedAt || ""}</span>
            </div>
          ))}
        </div>
      )}
      {canUpload && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ flex: 1, minWidth: 200, border: "1.5px dashed #94a3b8", borderRadius: 10, padding: "9px 14px", cursor: "pointer", background: "#fff", display: "flex", alignItems: "center", gap: 8, fontSize: "var(--hz-text-md)", color: files.length ? "var(--hz-ink)" : "var(--hz-faint)" }}>
            <input type="file" multiple accept="image/*,.pdf,.doc,.docx" style={{ display: "none" }}
              onChange={ev => setFiles(Array.from(ev.target.files))} />
            {files.length ? `${files.length} file(s) selected` : "Choose files (image, PDF, Word)…"}
          </label>
          <button onClick={() => onUpload(type, files)} disabled={!files.length || uploading}
            style={{ background: files.length ? "linear-gradient(135deg,#0369a1,#0ea5e9)" : "#e2e8f0", border: "none", borderRadius: 10, padding: "9px 18px", color: files.length ? "var(--hz-on-dark)" : "var(--hz-faint)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: files.length ? "pointer" : "default", fontFamily: "inherit", whiteSpace: "nowrap" }}>
            {uploading ? "Uploading…" : "📤 Upload"}
          </button>
        </div>
      )}
    </div>
  );
}

// ─── LOGIN PAGE ────────────────────────────────────────────────────
function LoginPage({ onLogin, logoutMessage }) {
  const [form, setForm]               = useState({ username: "", password: "" });
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState(null);
  const [showPw, setShowPw]           = useState(false);
  const [focused, setFocused]         = useState(null);
  // browserConflict = different user already logged in this browser (localStorage)
  const [browserConflict, setBrowserConflict] = useState(null); // {username, fullName}
  // deviceConflict = same user already logged in on another device (backend ALREADY_LOGGED_IN)
  const [deviceConflict,  setDeviceConflict]  = useState(false);

  const getLocalSession = () => { try { return JSON.parse(localStorage.getItem("pwj_user")); } catch { return null; } };

  // Core login call — force=true overrides backend active-session block (same user, different device)
  const doLogin = async (force) => {
    setLoading(true); setError(null); setBrowserConflict(null); setDeviceConflict(false);
    try {
      const res = await api.login({ ...form, force });
      if (res.success) { onLogin(res.data); }
      else if (res.message === "ALREADY_LOGGED_IN") { setDeviceConflict(true); }
      else { setError(res.message || "Invalid credentials"); }
    } catch { setError("Cannot connect to server"); }
    finally { setLoading(false); }
  };

  // Normal submit — checks browser conflict first
  const submit = async (e) => {
    if (e) e.preventDefault();
    if (!form.username || !form.password) { setError("Please enter username and password"); return; }
    const local = getLocalSession();
    if (local && local.username !== form.username) {
      setBrowserConflict({ username: local.username, fullName: local.fullName || local.username });
      return;
    }
    await doLogin(false);
  };

  // Force-replace another browser user: cleanly log them out first, then log this user in
  const forceBrowserLogin = async () => {
    const local = getLocalSession();
    if (local?.token) await api.logout(local.token); // cleanly end their backend session
    localStorage.removeItem("pwj_user");             // clear before new login (storage event → other tabs ignore !newValue)
    await doLogin(false);
  };

  // Force-kick same user from another device
  const forceDeviceLogin = async () => { await doLogin(true); };

  // Esc and Backspace both dismiss whichever conflict overlay is showing, back
  // to the plain login form — same "go back" shortcut as the rest of the app.
  // Backspace is skipped while typing in the username/password fields so it
  // keeps deleting characters normally.
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== "Escape" && e.key !== "Backspace") return;
      const el = document.activeElement;
      const isEditable = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if (e.key === "Backspace" && isEditable) return;
      if (browserConflict) { e.preventDefault(); setBrowserConflict(null); return; }
      if (deviceConflict)  { e.preventDefault(); setDeviceConflict(false); return; }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [browserConflict, deviceConflict]);

  // One-point-perspective interior (vanishing point 400,430; back wall 230-570 × 300-560).
  // A point on a side/floor/ceiling plane at depth factor f maps to VP + (backPoint − VP) × f.
  const VX = 400, VY = 430;
  // Ceiling grid cells holding LED panels: [x1, x2, depth1, depth2]
  const LG_PANELS = [[290,345,1.64,1.93],[455,510,1.64,1.93],[345,400,2.21,2.5],[400,455,2.21,2.5],[290,345,2.21,2.5],[455,510,2.21,2.5]];
  const P = (bx, by, f) => `${VX + (bx - VX) * f},${VY + (by - VY) * f}`;

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700;800&display=swap');
        @keyframes spin { to{transform:rotate(360deg)} }
        @keyframes lgFade { from{opacity:0;transform:translateY(16px)} to{opacity:1;transform:translateY(0)} }
        @keyframes lgGlow { 0%,100%{opacity:.55} 50%{opacity:.95} }
        @keyframes lgDraw { to { stroke-dashoffset:0 } }
        @keyframes lgIn { from{opacity:0} to{opacity:1} }
        @keyframes lgDrift { 0%{transform:scale(1) translate(0,0)} 100%{transform:scale(1.07) translate(-1.5%,-1%)} }
        @keyframes lgSway { 0%,100%{transform:rotate(-1.6deg)} 50%{transform:rotate(1.6deg)} }
        @keyframes lgDust { 0%{transform:translateY(0);opacity:0} 15%{opacity:.8} 100%{transform:translateY(-260px);opacity:0} }
        @keyframes lgCurL { 0%,10%{transform:scaleX(1)} 22%,82%{transform:scaleX(.24)} 94%,100%{transform:scaleX(1)} }
        @keyframes lgCurR { 0%,10%{transform:scaleX(1)} 22%,82%{transform:scaleX(.24)} 94%,100%{transform:scaleX(1)} }
        @keyframes lgSashL { 0%,26%{transform:scaleX(1) skewY(0)} 36%,70%{transform:scaleX(.42) skewY(-9deg)} 80%,100%{transform:scaleX(1) skewY(0)} }
        @keyframes lgSashR { 0%,26%{transform:scaleX(1) skewY(0)} 36%,70%{transform:scaleX(.42) skewY(9deg)} 80%,100%{transform:scaleX(1) skewY(0)} }
        @keyframes lgDoorGlow { 0%,34%{opacity:0} 46%,62%{opacity:1} 72%,100%{opacity:0} }
        @keyframes lgDoorOpen { 0%,34%{transform:scaleX(1)} 46%,62%{transform:scaleX(.07)} 72%,100%{transform:scaleX(1)} }
        @keyframes lgDay { 0%,14%{opacity:0} 34%,70%{opacity:1} 90%,100%{opacity:0} }
        @keyframes lgNight { 0%,14%{opacity:1} 34%,70%{opacity:0} 90%,100%{opacity:1} }
        @keyframes lgLamp { 0%,14%{opacity:1} 30%,74%{opacity:.12} 90%,100%{opacity:1} }
        .lg-cycle { animation-duration:20s; animation-timing-function:cubic-bezier(.65,0,.35,1); animation-delay:1.5s; animation-iteration-count:infinite; animation-fill-mode:both; }
        .lg-doorleaf { transform-box:view-box; transform-origin:102.5px 491px; animation-name:lgDoorOpen; }
        @keyframes lgWinLight { 0%,10%{opacity:.15} 22%,26%{opacity:.6} 36%,70%{opacity:1} 80%,82%{opacity:.6} 94%,100%{opacity:.15} }
        .lg-sash { transform-box:fill-box; animation:20s cubic-bezier(.65,0,.35,1) 1.5s infinite both; }
        .lg-sash.l { transform-origin:0% 50%; animation-name:lgSashL; }
        .lg-sash.r { transform-origin:100% 50%; animation-name:lgSashR; }
        .lg-curtain { transform-box:fill-box; animation-duration:20s; animation-timing-function:cubic-bezier(.65,0,.35,1); animation-iteration-count:infinite; animation-delay:1.5s; }
        .lg-curtain.l { transform-origin:0% 50%; animation-name:lgCurL; }
        .lg-curtain.r { transform-origin:100% 50%; animation-name:lgCurR; }
        @keyframes lgRise { from{opacity:0;transform:translateY(22px)} to{opacity:1;transform:translateY(0)} }
        .lg-scene { transform-origin:50% 45%; animation:lgDrift 26s ease-in-out infinite alternate; }
        .lg-draw path, .lg-draw rect { stroke-dasharray:2400; stroke-dashoffset:2400; animation:lgDraw 2.8s cubic-bezier(.65,0,.35,1) forwards; }
        .lg-draw .d2 path, .lg-draw .d2 rect, .lg-draw path.d2, .lg-draw rect.d2 { animation-delay:.6s; }
        .lg-draw .d3 path, .lg-draw .d3 rect, .lg-draw path.d3, .lg-draw rect.d3 { animation-delay:1.2s; }
        .lg-late { opacity:0; animation:lgIn 1.2s ease 2s forwards; }
        .lg-rise { opacity:0; animation:lgRise .9s cubic-bezier(.22,1,.36,1) forwards; }
        @media (prefers-reduced-motion: reduce) {
          .lg-title, .lg-scene, .lg-draw path, .lg-draw rect, .lg-late, .lg-rise, .lg-sway, .lg-dust, .lg-curtain, .lg-doorglow, .lg-winlight, .lg-sash, .lg-cycle { animation:none !important; stroke-dashoffset:0 !important; opacity:1 !important; }
        }
        .lg-wrap { min-height:100vh; display:flex; font-family:'DM Sans',sans-serif; background:#f6f8fb; }
        .lg-art { flex:1; position:relative; overflow:hidden; color:#fff;
          background:radial-gradient(120% 90% at 50% 40%, #12305a 0%, #0a1c36 55%, #061226 100%); }
        .lg-side { flex:0 0 clamp(480px, 39vw, 580px); display:flex; align-items:center; justify-content:center; padding:36px 32px; box-shadow:-24px 0 60px rgba(6,18,38,.25); position:relative; z-index:1; overflow:hidden;
          background:radial-gradient(120% 70% at 100% 0%, rgba(56,189,248,.20) 0%, rgba(56,189,248,0) 55%), radial-gradient(90% 60% at 0% 100%, rgba(99,102,241,.16) 0%, rgba(99,102,241,0) 60%), linear-gradient(160deg,#f4f8fd 0%,#e8f0fa 100%); }
        .lg-glass { position:relative; padding:34px 34px 28px; border-radius:26px;
          background:linear-gradient(145deg, rgba(255,255,255,.82) 0%, rgba(255,255,255,.55) 100%);
          backdrop-filter:blur(18px) saturate(160%); -webkit-backdrop-filter:blur(18px) saturate(160%);
          border:1px solid rgba(255,255,255,.9);
          box-shadow:0 24px 60px rgba(15,47,87,.16), 0 2px 6px rgba(15,47,87,.06), inset 0 1px 0 rgba(255,255,255,.95), inset 0 -1px 0 rgba(15,47,87,.05); }
        .lg-glass::before { content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
          background:linear-gradient(115deg, rgba(255,255,255,.55) 0%, rgba(255,255,255,0) 38%); }
        /* frosted-glass lettering: pale ice-blue gradient fill, bright top edge, soft depth */
        .lg-glass-title { font-family:'Plus Jakarta Sans','Inter',sans-serif; font-size:clamp(22px, 5.4cqw, 50px); white-space:nowrap; font-weight:700; line-height:1.3; padding-bottom:.14em; letter-spacing:-.02em; word-spacing:.06em;
          background:linear-gradient(180deg,#ffffff 0%,#e6f4ff 38%,#a9d8f7 72%,#7fb9e6 100%);
          -webkit-background-clip:text; background-clip:text; color:transparent; -webkit-text-fill-color:transparent;
          filter:drop-shadow(0 1px 0 rgba(255,255,255,.55)) drop-shadow(0 6px 18px rgba(56,189,248,.28)) drop-shadow(0 2px 3px rgba(2,8,23,.55)); }
        .lg-glass-sub { font-family:'Plus Jakarta Sans','Inter',sans-serif; font-size:clamp(11px, 2.3cqw, 19px); white-space:nowrap; font-weight:400; line-height:1.6; letter-spacing:0; margin-top:16px;
          padding-left:16px; border-left:2px solid rgba(125,211,252,.55); color:rgba(226,240,255,.82); text-shadow:0 1px 8px rgba(2,8,23,.5); }
        @keyframes lgShine { 0%{background-position:0% 50%} 100%{background-position:200% 50%} }
        .lg-title { font-family:'Plus Jakarta Sans',sans-serif; font-size:44px; font-weight:800; letter-spacing:-1px; line-height:1.1;
          background:linear-gradient(100deg,#0f2f57 0%,#1d6fc4 18%,#38bdf8 34%,#6366f1 50%,#1d6fc4 66%,#38bdf8 82%,#0f2f57 100%);
          background-size:200% auto; -webkit-background-clip:text; background-clip:text; color:transparent; -webkit-text-fill-color:transparent;
          filter:drop-shadow(0 1px 1px rgba(255,255,255,.9)) drop-shadow(0 3px 8px rgba(29,111,196,.18)); animation:lgShine 8s linear infinite; padding-bottom:4px; }
        .lg-brand { background:linear-gradient(90deg,#1d6fc4,#38bdf8 55%,#6366f1); -webkit-background-clip:text; background-clip:text; color:transparent; -webkit-text-fill-color:transparent; font-weight:800; }
        .lg-glass .lg-input { background:rgba(255,255,255,.85); }
        .lg-form { width:100%; max-width:440px; animation:lgFade .5s cubic-bezier(.22,1,.36,1) both; }
        .lg-input {
          width:100%; background:#fff; border:1.5px solid #dbe3ee; border-radius:12px;
          padding:19px 16px 19px 58px; font-size:24px; outline:none; font-family:inherit;
          box-sizing:border-box; color:#0f172a; transition:border-color .2s, box-shadow .2s;
        }
        .lg-input::placeholder { color:#9aa8bb; }
        .lg-input:focus { border-color:#1d6fc4; box-shadow:0 0 0 4px rgba(29,111,196,.12); }
        .lg-input:-webkit-autofill { -webkit-box-shadow:0 0 0 1000px #fff inset !important; -webkit-text-fill-color:#0f172a !important; }
        .lg-btn {
          width:100%; border:none; border-radius:12px; padding:15px; font-weight:700; font-size:19px;
          cursor:pointer; font-family:inherit; letter-spacing:.3px; color:#fff;
          background:linear-gradient(135deg,#0f2f57,#1d6fc4); box-shadow:0 8px 22px rgba(15,47,87,.25);
          transition:transform .15s, box-shadow .15s;
        }
        .lg-btn:hover:not(:disabled) { transform:translateY(-1px); box-shadow:0 12px 28px rgba(15,47,87,.32); }
        .lg-btn:disabled { opacity:.65; cursor:not-allowed; }
        .lg-label { font-size:22.5px; font-weight:700; color:#334155; display:block; margin-bottom:8px; }
        .lg-ghost { flex:1; background:#fff; border:1px solid #dbe3ee; border-radius:8px; padding:9px; color:#475569; font-weight:600; font-size:13px; cursor:pointer; font-family:inherit; }
        @media (max-width: 900px) {
          .lg-wrap { flex-direction:column; }
          .lg-art { flex:none; height:max(40vw, 180px); }
          .lg-art-copy { display:none !important; }
          .lg-art-svg { inset:auto !important; left:0; top:-11vw; width:100% !important; height:auto !important; aspect-ratio:4/3; }
          .lg-side { flex:1; box-shadow:none; align-items:flex-start; padding:0 20px 28px; margin-top:-34px; position:relative; z-index:2; }
          .lg-side { background:linear-gradient(160deg,#f4f8fd 0%,#e8f0fa 100%); overflow:visible; }
          .lg-glass { padding:24px 20px 22px; border-radius:22px; }
          .lg-title { font-size:36px; }
          .lg-logo-row { margin:-18px 0 -14px !important; }
          .lg-logo-row img { width:190px !important; }
        }
      `}</style>

      <div className="lg-wrap">
        {/* ── Left: brand panel with interior perspective drawing ── */}
        <div className="lg-art">
          <svg className="lg-art-svg" viewBox="-200 0 1200 900" preserveAspectRatio="xMidYMid slice" style={{ position:"absolute", inset:0, width:"100%", height:"100%" }}
            fill="none" stroke="rgba(186,230,253,.42)" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round">
            <defs>
              <linearGradient id="lgWash" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="rgba(253,224,171,.22)" /><stop offset="100%" stopColor="rgba(253,224,171,0)" /></linearGradient>
              <radialGradient id="lgHalo"><stop offset="0%" stopColor="rgba(253,224,171,.45)" /><stop offset="100%" stopColor="rgba(253,224,171,0)" /></radialGradient>
              <linearGradient id="lgBeam" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="rgba(255,236,190,.30)" /><stop offset="70%" stopColor="rgba(255,236,190,.08)" /><stop offset="100%" stopColor="rgba(255,236,190,0)" /></linearGradient>
              <linearGradient id="lgSkyDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="rgba(125,211,252,.55)" /><stop offset="100%" stopColor="rgba(254,243,199,.45)" /></linearGradient>
              <linearGradient id="lgSkyNight" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="rgba(15,30,60,.9)" /><stop offset="100%" stopColor="rgba(30,58,100,.6)" /></linearGradient>
              <radialGradient id="lgPatch" cx="50%" cy="40%" r="70%"><stop offset="0%" stopColor="rgba(255,236,190,.34)" /><stop offset="100%" stopColor="rgba(255,236,190,.04)" /></radialGradient>
              <linearGradient id="lgLamp" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="rgba(253,224,171,.32)" /><stop offset="100%" stopColor="rgba(253,224,171,0)" /></linearGradient>
              <linearGradient id="lgWin" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="rgba(56,189,248,.22)" /><stop offset="100%" stopColor="rgba(56,189,248,.04)" /></linearGradient>
              <linearGradient id="lgFadeB" x1="0" y1="0" x2="0" y2="1"><stop offset="45%" stopColor="rgba(6,18,38,0)" /><stop offset="100%" stopColor="rgba(6,18,38,.95)" /></linearGradient>
            </defs>

            <g className="lg-scene">
            {/* lines draw themselves in: structure → furnishings → details */}
            <g className="lg-draw">
              {/* room edges */}
              <rect x="230" y="300" width="340" height="260" stroke="rgba(186,230,253,.6)" />
              <path d={`M230 300 L${P(230,300,2.6)} M570 300 L${P(570,300,2.6)} M230 560 L${P(230,560,3.7)} M570 560 L${P(570,560,3.7)}`} />

              {/* floor grid */}
              <g className="d2" stroke="rgba(186,230,253,.18)">
                {[298,366,434,502].map(x => <path key={x} d={`M${x} 560 L${P(x,560,3.7)}`} />)}
                {[1.22,1.5,1.9,2.5,3.3].map(f => <path key={f} d={`M${P(230,560,f)} L${P(570,560,f)}`} />)}
              </g>

              {/* recessed ceiling panel */}
              <path className="d2" d={`M${P(290,300,1.35)} L${P(510,300,1.35)} L${P(510,300,2.5)} L${P(290,300,2.5)} Z`} />

              {/* back wall: window with mullions */}
              <rect className="d2" x="290" y="325" width="220" height="130" fill="url(#lgWin)" stroke="rgba(186,230,253,.65)" />

              {/* office grid ceiling (600×600 tiles) */}
              <g className="d3" stroke="rgba(186,230,253,.22)">
                {[345,400,455].map(x => <path key={x} d={`M${P(x,300,1.35)} L${P(x,300,2.5)}`} />)}
                {[1.64,1.93,2.21].map(f => <path key={f} d={`M${P(290,300,f)} L${P(510,300,f)}`} />)}
              </g>

              {/* workstation: desk against the window wall */}
              <path className="d2" d={`M280 505 L520 505 L${P(520,505,1.18)} L${P(280,505,1.18)} Z`} fill="rgba(12,34,64,.9)" stroke="rgba(186,230,253,.65)" />
              <path className="d3" d={`M${P(280,505,1.18)} l0 4 L${P(520,509,1.18)} l0 -4 M${P(288,509,1.18)} L${P(288,560,1.18)} M${P(512,509,1.18)} L${P(512,560,1.18)} M282 509 L282 560 M518 509 L518 560`} />

              {/* office chair (seen from behind, pulled up to the desk) */}
              <g className="d3" stroke="rgba(186,230,253,.6)">
                <rect x="374" y="516" width="52" height="50" rx="10" fill="rgba(12,34,64,.92)" />
                <path d="M384 528 H416 M384 540 H416" stroke="rgba(186,230,253,.25)" />
                <ellipse cx="400" cy="574" rx="34" ry="7" fill="rgba(12,34,64,.92)" />
                <path d="M400 581 V600 M400 600 L368 607 M400 600 L432 607 M400 600 L384 614 M400 600 L416 614" />
              </g>

              {/* right wall: wall-mounted project dashboard screen */}
              <path className="d2" d={`M${P(570,350,1.22)} L${P(570,350,1.9)} L${P(570,470,1.9)} L${P(570,470,1.22)} Z`} fill="rgba(12,34,64,.85)" stroke="rgba(186,230,253,.65)" />

              {/* plant in the back-left corner */}
              <g className="d3" stroke="rgba(134,239,172,.55)">
                <path d="M238 560 L242 536 H262 L266 560 Z" fill="rgba(12,34,64,.9)" stroke="rgba(186,230,253,.55)" />
                <path d="M252 536 C246 516 236 506 228 498 M252 536 C254 512 262 500 272 494 M252 536 C250 514 252 498 250 484 M252 536 C244 522 240 514 236 514 M252 536 C260 524 266 518 272 518" />
              </g>
            </g>

            {/* details that fade in once the drawing is done */}
            <g className="lg-late">

              {/* view outside: night sky & moon while closed → daylight & sun once opened */}
              <g>
                <rect x="290" y="325" width="220" height="130" fill="url(#lgSkyNight)" stroke="none" />
                <circle className="lg-cycle" cx="466" cy="350" r="7" fill="rgba(226,232,240,.85)" stroke="none" style={{ animationName:"lgNight" }} />
                <g className="lg-cycle" style={{ animationName:"lgDay" }}>
                  <rect x="290" y="325" width="220" height="130" fill="url(#lgSkyDay)" stroke="none" />
                  <circle cx="462" cy="352" r="11" fill="rgba(254,240,138,.95)" stroke="none" />
                  <circle cx="462" cy="352" r="20" fill="rgba(254,240,138,.25)" stroke="none" />
                </g>
                <path d="M290 455 V430 H304 V410 H320 V424 H334 V396 H350 V416 H366 V404 H382 V428 H396 V388 H412 V414 H428 V400 H444 V424 H458 V410 H474 V430 H490 V416 H510 V455 Z" fill="rgba(30,64,110,.65)" stroke="rgba(186,230,253,.35)" />
                <path d="M338 404 h3 M344 404 h3 M338 412 h3 M400 396 h3 M406 396 h3 M400 404 h3 M406 412 h3 M432 408 h3 M352 424 h3 M462 418 h3" stroke="rgba(253,224,171,.7)" strokeWidth="2" />
              </g>

              {/* casement windows — two sashes hinged at the outer frame that swing open */}
              {[["l",290],["r",400]].map(([side,x]) => (
                <g key={side} className={`lg-sash ${side}`}>
                  <rect x={x} y="325" width="110" height="130" fill="rgba(56,189,248,.10)" stroke="rgba(186,230,253,.7)" />
                  <path d={`M${x} 390 H${x+110} M${x+55} 325 V455`} stroke="rgba(186,230,253,.4)" />
                  <path d={side === "l" ? `M${x+100} 382 v16` : `M${x+10} 382 v16`} stroke="rgba(186,230,253,.8)" strokeWidth="2.2" />
                </g>
              ))}

              {/* daylight: beam through the window and the light patch it casts on the floor (with window-bar shadows) */}
              <g className="lg-cycle" style={{ animationName:"lgDay" }}>
                <path d={`M290 330 L510 330 L${P(470,560,2.05)} L${P(262,560,2.05)} Z`} fill="url(#lgBeam)" stroke="none" />
                <path d={`M${P(280,560,1.18)} L${P(496,560,1.18)} L${P(470,560,2.05)} L${P(262,560,2.05)} Z`} fill="url(#lgPatch)" stroke="none" />
                <path d={`M${P(388,560,1.18)} L${P(366,560,2.05)} M${P(272,560,1.58)} L${P(484,560,1.58)}`} stroke="rgba(6,18,38,.35)" strokeWidth="5" />
                <rect x="230" y="300" width="340" height="260" fill="rgba(255,236,190,.05)" stroke="none" />
              </g>

              {/* vertical blinds — head rail and two stacks of slats that draw open and closed */}
              <path d="M272 318 H528" stroke="rgba(186,230,253,.7)" strokeWidth="2.5" />
              {[["l",290],["r",400]].map(([side,x]) => (
                <g key={side} className={`lg-curtain ${side}`}>
                  <path d={`M${x} 320 H${x+110} V458 H${x} Z`} fill="rgba(160,200,240,.16)" stroke="rgba(186,230,253,.5)" />
                  <path d={Array.from({length:13}, (_, k) => `M${x + 8 + k * 8} 320 V458`).join(" ")} stroke="rgba(186,230,253,.32)" />
                </g>
              ))}

              {/* dual monitors on the desk — screens glow with work */}
              <g>
                {[330,410].map((x, i) => (
                  <g key={x}>
                    <rect x={x} y="462" width="60" height="36" rx="2" fill="rgba(8,24,48,.95)" stroke="rgba(186,230,253,.75)" />
                    <rect x={x + 3} y="465" width="54" height="30" fill={i ? "rgba(56,189,248,.18)" : "rgba(129,140,248,.18)"} stroke="none" />
                    {i
                      ? <path d={`M${x+8} 489 V483 M${x+16} 489 V476 M${x+24} 489 V480 M${x+32} 489 V471 M${x+40} 489 V474 M${x+48} 489 V468`} stroke="rgba(125,211,252,.85)" strokeWidth="3" />
                      : <path d={`M${x+7} 471 h26 M${x+7} 477 h38 M${x+7} 483 h20 M${x+7} 489 h32`} stroke="rgba(199,210,254,.7)" strokeWidth="1.6" />}
                    <path d={`M${x+30} 498 V505 M${x+20} 505 H${x+40}`} stroke="rgba(186,230,253,.7)" />
                  </g>
                ))}
                <path d="M372 503 H428" stroke="rgba(186,230,253,.55)" strokeWidth="2" />
              </g>

              {/* dashboard content on the right-wall screen: progress bars + trend line */}
              <g>
                <path d={`M${P(570,358,1.25)} L${P(570,358,1.87)} L${P(570,462,1.87)} L${P(570,462,1.25)} Z`} fill="rgba(56,189,248,.12)" stroke="none" />
                {[[1.32,40],[1.42,62],[1.52,48],[1.62,78],[1.72,66],[1.8,90]].map(([f,h]) => (
                  <path key={f} d={`M${P(570,455,f)} L${P(570,455-h,f)}`} stroke="rgba(125,211,252,.8)" strokeWidth="5" />
                ))}
                <path d={`M${P(570,400,1.3)} L${P(570,388,1.45)} L${P(570,392,1.58)} L${P(570,372,1.72)} L${P(570,366,1.84)}`} stroke="rgba(253,224,171,.85)" strokeWidth="1.8" />
              </g>

              {/* door on the left wall: swings out on its near-side hinge, revealing a lit hallway */}
              {(() => {
                const doorway = `M${P(230,560,1.3)} L${P(230,370,1.3)} L${P(230,370,1.75)} L${P(230,560,1.75)} Z`;
                const spill   = `M${P(230,560,1.3)} L${P(230,560,1.75)} L${P(330,560,2.1)} L${P(300,560,1.4)} Z`;
                return (
                  <g>
                    <path d={doorway} fill="rgba(6,18,38,.9)" stroke="none" />
                    <g className="lg-cycle" style={{ animationName:"lgDoorGlow", opacity:0 }}>
                      <path d={doorway} fill="rgba(253,224,171,.5)" stroke="none" />
                      <path d={spill} fill="rgba(253,224,171,.16)" stroke="none" />
                    </g>
                    <g className="lg-cycle lg-doorleaf">
                      <path d={doorway} fill="rgba(125,180,235,.22)" stroke="rgba(186,230,253,.85)" strokeWidth="2.4" />
                      <path d={`M${P(230,450,1.3)} L${P(230,450,1.75)} L${P(230,468,1.75)} L${P(230,468,1.3)} Z`} fill="rgba(226,232,240,.28)" stroke="none" />
                      <path d={`M${P(230,425,1.37)} L${P(230,505,1.37)}`} stroke="rgba(226,232,240,.9)" strokeWidth="2.6" />
                    </g>
                    <path d={doorway} stroke="rgba(186,230,253,.55)" fill="none" />
                  </g>
                );
              })()}

              {/* office lighting: LED cove + square LED ceiling panels + wall wash — dims in daylight */}
              <g className="lg-cycle" style={{ animationName:"lgLamp" }}>
                <path d={`M${P(290,300,1.35)} L${P(510,300,1.35)} L${P(510,300,2.5)} L${P(290,300,2.5)} Z`} fill="none" stroke="rgba(253,224,171,.55)" strokeWidth="2.5" style={{ filter:"blur(1.5px)" }} />
                <rect x="230" y="300" width="340" height="90" fill="url(#lgWash)" stroke="none" />
                {LG_PANELS.map(([x1,x2,f1,f2]) => {
                  const ix = (x2 - x1) * .14, jf = (f2 - f1) * .14;
                  const q = `M${P(x1+ix,300,f1+jf)} L${P(x2-ix,300,f1+jf)} L${P(x2-ix,300,f2-jf)} L${P(x1+ix,300,f2-jf)} Z`;
                  const cx = VX + ((x1 + x2) / 2 - VX) * ((f1 + f2) / 2), cy = VY + (300 - VY) * ((f1 + f2) / 2);
                  return (
                    <g key={`${x1}-${f1}`}>
                      <path d={q} fill="rgba(255,248,230,.92)" stroke="none" />
                      <ellipse cx={cx} cy={cy + 6} rx={34} ry={16} fill="url(#lgHalo)" stroke="none" />
                    </g>
                  );
                })}
              </g>
              {/* panel fittings stay visible (unlit) during the day */}
              {LG_PANELS.map(([x1,x2,f1,f2]) => {
                const ix = (x2 - x1) * .14, jf = (f2 - f1) * .14;
                return <path key={`f${x1}-${f1}`} d={`M${P(x1+ix,300,f1+jf)} L${P(x2-ix,300,f1+jf)} L${P(x2-ix,300,f2-jf)} L${P(x1+ix,300,f2-jf)} Z`} fill="rgba(186,230,253,.06)" stroke="rgba(186,230,253,.5)" />;
              })}

              {/* dust in the light */}
              {[[300,520,0],[352,560,3],[455,540,1.5],[490,590,4.5],[400,600,6],[330,610,7.5]].map(([x,y,d], k) => (
                <circle key={k} className="lg-dust" cx={x} cy={y} r={k % 2 ? 1.6 : 1.1} fill="rgba(253,224,171,.85)" stroke="none"
                  style={{ animation:`lgDust ${9 + (k % 3) * 2}s linear ${d}s infinite` }} />
              ))}
            </g>
            </g>

            <rect x="-200" y="0" width="1200" height="900" fill="url(#lgFadeB)" stroke="none" />
          </svg>

          {/* brand + message */}
          <div style={{ position:"relative", zIndex:1, height:"100%", display:"flex", flexDirection:"column", justifyContent:"space-between", padding:"44px 52px" }}>
            <div />
            <div className="lg-art-copy" style={{ width:"100%", containerType:"inline-size" }}>
              <div className="lg-rise lg-glass-title" style={{ animationDelay:"1.6s" }}>
                Designing spaces. Delivering on time.
              </div>
              <div className="lg-rise lg-glass-sub" style={{ animationDelay:"1.85s" }}>
                Projects, procurement, planning and people — one workspace for every Happizo site.
              </div>
            </div>
          </div>
        </div>

        {/* ── Right: sign-in ── */}
        <div className="lg-side">
          <div className="lg-form lg-glass">
            <div className="lg-logo-row" style={{ display:"flex", justifyContent:"center", margin:"-26px 0 -18px" }}>
              <img src="/happizo-logo.png" alt="Happizo" style={{ width:240, maxWidth:"80%", height:"auto" }} />
            </div>

            <div className="lg-title">Welcome back</div>
            <div style={{ fontSize:"var(--hz-text-xl)", color:"var(--hz-ink-2)", marginTop:8, marginBottom:28 }}>Sign in to <span className="lg-brand">Happizo CloudDesk</span></div>

            {error && (
              <div style={{ background:"#fef2f2", border:"1px solid #fecaca", color:"#b91c1c", borderRadius:10, padding:"11px 14px", fontSize:"var(--hz-text-md)", marginBottom:20, display:"flex", alignItems:"center", gap:8 }}>
                <span style={{ flexShrink:0 }}>⚠</span> {error}
              </div>
            )}

            {/* Signed out by session conflict — shown instead of alert() */}
            {logoutMessage && (
              <div style={{ background:"#eff6ff", border:"1px solid #bfdbfe", color:"#1e40af", borderRadius:10, padding:"11px 14px", fontSize:"var(--hz-text-md)", marginBottom:20, display:"flex", alignItems:"center", gap:8 }}>
                <span style={{ flexShrink:0 }}>ℹ</span> {logoutMessage}
              </div>
            )}

            {/* Different user already logged in this browser (same localStorage) */}
            {browserConflict && (
              <div style={{ background:"#fef2f2", border:"1px solid #fecaca", borderRadius:10, padding:"14px 16px", marginBottom:20 }}>
                <div style={{ color:"#b91c1c", fontWeight:700, fontSize:"var(--hz-text-md)", marginBottom:6 }}>Another User is Active on this Browser</div>
                <div style={{ color:"var(--hz-ink-2)", fontSize:"var(--hz-text-sm)", marginBottom:12 }}>
                  <b>{browserConflict.fullName}</b> is currently logged in on this browser. Only one user can be active at a time. Sign in to take over and end their session.
                </div>
                <div style={{ display:"flex", gap:8 }}>
                  <button type="button" onClick={forceBrowserLogin} disabled={loading}
                    style={{ flex:1, background:"#dc2626", border:"none", borderRadius:8, padding:"9px", color:"var(--hz-on-dark)", fontWeight:700, fontSize:"var(--hz-text-sm)", cursor:"pointer", fontFamily:"inherit", opacity: loading ? 0.6 : 1 }}>
                    {loading ? "Signing in…" : "Sign In & End Their Session"}
                  </button>
                  <button type="button" className="lg-ghost" onClick={() => setBrowserConflict(null)} disabled={loading}>Cancel</button>
                </div>
              </div>
            )}

            {/* Same user already logged in on another device (backend ALREADY_LOGGED_IN) */}
            {deviceConflict && (
              <div style={{ background:"#fffbeb", border:"1px solid #fde68a", borderRadius:10, padding:"14px 16px", marginBottom:20 }}>
                <div style={{ color:"#92400e", fontWeight:700, fontSize:"var(--hz-text-md)", marginBottom:6 }}>Already Signed In on Another Device</div>
                <div style={{ color:"var(--hz-ink-2)", fontSize:"var(--hz-text-sm)", marginBottom:12 }}>
                  Your account is currently active on another device or browser tab. Signing in here will end that session immediately.
                </div>
                <div style={{ display:"flex", gap:8 }}>
                  <button type="button" onClick={forceDeviceLogin} disabled={loading}
                    style={{ flex:1, background:"#d97706", border:"none", borderRadius:8, padding:"9px", color:"var(--hz-on-dark)", fontWeight:700, fontSize:"var(--hz-text-sm)", cursor:"pointer", fontFamily:"inherit", opacity: loading ? 0.6 : 1 }}>
                    {loading ? "Signing in…" : "Sign In & End Other Session"}
                  </button>
                  <button type="button" className="lg-ghost" onClick={() => setDeviceConflict(false)} disabled={loading}>Cancel</button>
                </div>
              </div>
            )}

            <form onSubmit={submit}>
              <div style={{ marginBottom:18 }}>
                <label className="lg-label">Username</label>
                <div style={{ position:"relative" }}>
                  <svg style={{ position:"absolute", left:19, top:"50%", transform:"translateY(-50%)", width:24, height:24 }} viewBox="0 0 24 24" fill="none" stroke={focused === "u" ? "#1d6fc4" : "#94a3b8"} strokeWidth="2" strokeLinecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                  <input className="lg-input" type="text" placeholder="Enter your username"
                    value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))}
                    onFocus={() => setFocused("u")} onBlur={() => setFocused(null)} autoComplete="username" />
                </div>
              </div>

              <div style={{ marginBottom:26 }}>
                <label className="lg-label">Password</label>
                <div style={{ position:"relative" }}>
                  <svg style={{ position:"absolute", left:19, top:"50%", transform:"translateY(-50%)", width:24, height:24 }} viewBox="0 0 24 24" fill="none" stroke={focused === "p" ? "#1d6fc4" : "#94a3b8"} strokeWidth="2" strokeLinecap="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                  <input className="lg-input" type={showPw ? "text" : "password"} placeholder="Enter your password"
                    value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
                    onFocus={() => setFocused("p")} onBlur={() => setFocused(null)}
                    autoComplete="current-password" style={{ paddingRight:48 }} />
                  <button type="button" onClick={() => setShowPw(v => !v)} style={{ position:"absolute", right:12, top:"50%", transform:"translateY(-50%)", background:"none", border:"none", cursor:"pointer", padding:4, color:"var(--hz-faint)", display:"flex", alignItems:"center", lineHeight:1 }}>
                    {showPw
                      ? <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                      : <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                    }
                  </button>
                </div>
              </div>

              <button className="lg-btn" type="submit" disabled={loading}>
                {loading
                  ? <span style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:10 }}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" style={{ animation:"spin .8s linear infinite" }}><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
                      Signing in…
                    </span>
                  : <span style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:8 }}>
                      Sign In
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                    </span>
                }
              </button>
            </form>

            <div style={{ marginTop:28, fontSize:"var(--hz-text-sm)", color:"var(--hz-faint)", textAlign:"center", whiteSpace:"nowrap" }}>
              © {new Date().getFullYear()} Happizo Infrastructure & Solutions · Internal Tool
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

// ─── CONSTANTS ────────────────────────────────────────────────────
const APPROVAL_META = {
  PROCEED:      { label: "Proceed",      bg: "#dbeafe", color: "#1d4ed8", dot: "#3b82f6" },
  HOLD:         { label: "Hold",         bg: "#fef3c7", color: "#d97706", dot: "#f59e0b" },
  NOT_APPROVED: { label: "Not Approved", bg: "#fee2e2", color: "var(--hz-danger)", dot: "#ef4444" },
};
// OH Approval column: solid circle + white icon, matching the Send for Payment approve/reject buttons
const APPROVAL_ICON = {
  PROCEED:      { Icon: Check, bg: "#15803d" },
  HOLD:         { Icon: Pause, bg: "#d97706" },
  NOT_APPROVED: { Icon: X,     bg: "#b91c1c" },
};
function ApprovalIcon({ status }) {
  const cfg = APPROVAL_ICON[status] || { Icon: Clock, bg: "#94a3b8" };
  const label = APPROVAL_META[status]?.label || "Pending";
  return (
    <span title={label} aria-label={label}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, borderRadius: "50%", background: cfg.bg, color: "var(--hz-on-dark)" }}>
      <cfg.Icon size={14} strokeWidth={2.5} />
    </span>
  );
}
// Mobile only: everything through "Item" stays pinned in place (position:sticky) while the
// rest of the entries table (Req Date onward) scrolls underneath — see the .freeze-* rules below.
const FREEZE_COL_CLASS = {
  "#": "freeze-col freeze-2", "Created": "freeze-col freeze-3", "Raised By": "freeze-col freeze-4",
  "Project": "freeze-col freeze-5", "Item": "freeze-col freeze-6",
};
const DEPENDENCY_COLOR = { bg: "#eff6ff", color: "#1d4ed8", dot: "#3b82f6" };
const DEPENDENCY_NAMES = ["OH Approval", "VP Approval", "Procurement", "Site team", "Vendor", "DIP"];
const DEPENDENCY_META = {
  "OH Approval": DEPENDENCY_COLOR,
  "VP Approval": DEPENDENCY_COLOR,
  "Procurement": DEPENDENCY_COLOR,
  "Site team":   DEPENDENCY_COLOR,
  "Vendor":      DEPENDENCY_COLOR,
  "DIP":         DEPENDENCY_COLOR,
};
const STATUS_META = {
  CLOSED: { bg: "#dcfce7", color: "#15803d", dot: "#22c55e" },
  OPEN:   { bg: "#fef9c3", color: "#b45309", dot: "#f59e0b" },
};

const FONT = `@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap');`;

// ─── LAUNCH DATE — change this to your actual launch date/time ─────
const LAUNCH_DATE = new Date("2026-04-14T17:15:00");

// ─── COUNTDOWN PAGE ────────────────────────────────────────────────
function CountdownPage({ onLaunched }) {
  const calc = () => {
    const diff = LAUNCH_DATE - Date.now();
    if (diff <= 0) return null;
    return {
      days:    Math.floor(diff / 86400000),
      hours:   Math.floor((diff % 86400000) / 3600000),
      minutes: Math.floor((diff % 3600000)  / 60000),
      seconds: Math.floor((diff % 60000)    / 1000),
    };
  };

  const [time, setTime] = useState(calc);

  useEffect(() => {
    // Pre-unlock AudioContext on first user interaction so music auto-plays at launch
    const unlock = () => getAudioCtx();
    window.addEventListener("click",      unlock, { once: true });
    window.addEventListener("touchstart", unlock, { once: true });
    window.addEventListener("keydown",    unlock, { once: true });
    window.addEventListener("mousemove",  unlock, { once: true });

    if (!time) { onLaunched(); return; }
    const id = setInterval(() => {
      const t = calc();
      if (!t) { clearInterval(id); onLaunched(); }
      else setTime(t);
    }, 1000);
    return () => {
      clearInterval(id);
      window.removeEventListener("click",      unlock);
      window.removeEventListener("touchstart", unlock);
      window.removeEventListener("keydown",    unlock);
      window.removeEventListener("mousemove",  unlock);
    };
  }, []);

  const pad = (n) => String(n).padStart(2, "0");

  const unit = (value, label) => (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", minWidth: 90 }}>
      <div style={{
        fontSize: 64, fontWeight: 800, lineHeight: 1,
        fontFamily: "var(--hz-font-display)",
        background: "linear-gradient(135deg, #fff 30%, #bae6fd)",
        WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent",
        textShadow: "none", letterSpacing: -2,
      }}>
        {pad(value)}
      </div>
      <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, letterSpacing: 3, color: "var(--hz-ink-2)", textTransform: "uppercase", marginTop: 6 }}>
        {label}
      </div>
    </div>
  );

  return (
    <>
      <style>{`
        ${FONT}
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: #020818; }
        @keyframes floatOrb {
          0%, 100% { transform: translateY(0) scale(1); }
          50% { transform: translateY(-40px) scale(1.08); }
        }
        @keyframes pulseRing {
          0% { transform: scale(0.95); opacity: 0.7; }
          50% { transform: scale(1.05); opacity: 1; }
          100% { transform: scale(0.95); opacity: 0.7; }
        }
        @keyframes shimmer {
          0% { background-position: -200% center; }
          100% { background-position: 200% center; }
        }
        @keyframes fadeUp {
          from { opacity: 0; transform: translateY(24px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        .cd-card { animation: fadeUp 0.8s ease both; }
        .cd-sep { width: 4px; height: 64px; background: rgba(255,255,255,0.12); border-radius: 4px; align-self: flex-start; margin-top: 6px; }
      `}</style>

      {/* background */}
      <div style={{ minHeight: "100vh", background: "linear-gradient(135deg, #020818 0%, #0a1628 50%, #050d1a 100%)", display: "flex", alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden", fontFamily: "var(--hz-font)" }}>

        {/* animated orbs */}
        <div style={{ position: "absolute", width: 500, height: 500, borderRadius: "50%", background: "radial-gradient(circle, rgba(14,165,233,0.18) 0%, transparent 70%)", top: "-10%", left: "-10%", animation: "floatOrb 8s ease-in-out infinite" }} />
        <div style={{ position: "absolute", width: 400, height: 400, borderRadius: "50%", background: "radial-gradient(circle, rgba(99,102,241,0.15) 0%, transparent 70%)", bottom: "-5%", right: "-5%", animation: "floatOrb 10s ease-in-out infinite reverse" }} />
        <div style={{ position: "absolute", width: 300, height: 300, borderRadius: "50%", background: "radial-gradient(circle, rgba(14,165,233,0.1) 0%, transparent 70%)", bottom: "20%", left: "10%", animation: "floatOrb 12s ease-in-out infinite 2s" }} />

        {/* card */}
        <div className="cd-card" style={{ position: "relative", zIndex: 10, textAlign: "center", padding: "52px 56px", borderRadius: 28, background: "rgba(255,255,255,0.04)", backdropFilter: "blur(24px)", border: "1px solid rgba(255,255,255,0.1)", boxShadow: "0 32px 80px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.08)", maxWidth: 600, width: "90vw" }}>

          {/* partner logos */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 32, marginBottom: 36, flexWrap: "wrap" }}>
            {/* Happizo logo */}
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, opacity: 0.9 }}>
              <svg width="52" height="52" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
                <rect x="18" y="8" width="22" height="84" rx="4" fill="#29b6e8" opacity="0.55"/>
                <rect x="60" y="8" width="22" height="84" rx="4" fill="#29b6e8" opacity="0.55"/>
                <polygon points="18,38 82,56 82,66 18,48" fill="#29b6e8"/>
              </svg>
              <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 800, letterSpacing: 3, color: "#29b6e8", textTransform: "uppercase", fontFamily: "var(--hz-font-display)" }}>HAPPIZO<sup style={{fontSize:"var(--hz-text-2xs)"}}>®</sup></span>
            </div>

            <div style={{ width: 1, height: 40, background: "rgba(255,255,255,0.1)" }} />

            {/* Techtiny logo */}
            <div style={{ display: "flex", alignItems: "center", gap: 10, opacity: 0.9 }}>
              <div style={{ width: 44, height: 44, borderRadius: 12, background: "#3ab4e8", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <svg width="30" height="30" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
                  {/* Left hemisphere */}
                  <path d="M50 18 C47 18 44 19 41 21 C37 23 34 27 33 31 C29 28 24 29 21 33 C17 37 17 44 20 49 C16 51 14 56 15 61 C16 66 20 70 25 70 C26 73 28 77 32 79 L50 79 L50 18 Z" fill="white"/>
                  {/* Right hemisphere */}
                  <path d="M50 18 C53 18 56 19 59 21 C63 23 66 27 67 31 C71 28 76 29 79 33 C83 37 83 44 80 49 C84 51 86 56 85 61 C84 66 80 70 75 70 C74 73 72 77 68 79 L50 79 L50 18 Z" fill="white"/>
                  {/* Center divider */}
                  <line x1="50" y1="22" x2="50" y2="77" stroke="#3ab4e8" strokeWidth="3"/>
                  {/* Left fold lines */}
                  <path d="M34 41 Q41 37 46 42" stroke="#3ab4e8" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
                  <path d="M32 57 Q40 53 45 58" stroke="#3ab4e8" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
                  {/* Right fold lines */}
                  <path d="M66 41 Q59 37 54 42" stroke="#3ab4e8" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
                  <path d="M68 57 Q60 53 55 58" stroke="#3ab4e8" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
                </svg>
              </div>
              <div style={{ lineHeight: 1 }}>
                <span style={{ fontSize: "var(--hz-text-xl)", fontWeight: 600, color: "#3ab4e8", fontFamily: "var(--hz-font-display)" }}>Tech</span><span style={{ fontSize: "var(--hz-text-xl)", fontWeight: 800, color: "var(--hz-ink-2)", fontFamily: "var(--hz-font-display)" }}>tiny</span>
              </div>
            </div>
          </div>

          {/* badge */}
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, background: "rgba(14,165,233,0.15)", border: "1px solid rgba(14,165,233,0.3)", borderRadius: 100, padding: "6px 18px", marginBottom: 28 }}>
            <div style={{ width: 7, height: 7, borderRadius: "50%", background: "#38bdf8", animation: "pulseRing 2s ease-in-out infinite" }} />
            <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, letterSpacing: 3, color: "#7dd3fc", textTransform: "uppercase" }}>Launching Soon</span>
          </div>

          {/* logo / title */}
          <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 700, letterSpacing: 4, color: "var(--hz-ink-2)", textTransform: "uppercase", marginBottom: 10 }}>Happizo CloudDesk</div>
          <h1 style={{
            fontSize: 38, fontWeight: 800, lineHeight: 1.15,
            fontFamily: "var(--hz-font-display)",
            background: "linear-gradient(135deg, #f8fafc 0%, #7dd3fc 50%, #818cf8 100%)",
            backgroundSize: "200% auto",
            WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent",
            animation: "shimmer 4s linear infinite",
            marginBottom: 12,
          }}>
            Happizo CloudDesk
          </h1>
          <p style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginBottom: 44, lineHeight: 1.6 }}>
            A smarter way to track, approve &amp; manage procurement workflows.
          </p>

          {/* countdown */}
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "center", gap: 20, marginBottom: 44, flexWrap: "wrap" }}>
            {unit(time?.days    ?? 0, "Days")}
            <div className="cd-sep" />
            {unit(time?.hours   ?? 0, "Hours")}
            <div className="cd-sep" />
            {unit(time?.minutes ?? 0, "Minutes")}
            <div className="cd-sep" />
            {unit(time?.seconds ?? 0, "Seconds")}
          </div>

          {/* launch date line */}
          <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", letterSpacing: 1 }}>
            🚀 &nbsp;Going live on&nbsp;
            <span style={{ color: "#7dd3fc", fontWeight: 600 }}>
              {LAUNCH_DATE.toLocaleString("en-IN", { dateStyle: "long", timeStyle: "short" })}
            </span>
          </div>
        </div>
      </div>
    </>
  );
}

// ─── CELEBRATION PAGE ──────────────────────────────────────────────
const CONFETTI_COLORS = ["#38bdf8","#818cf8","#f472b6","#34d399","#fbbf24","#f87171","#a78bfa","#fff"];
const CONFETTI_COUNT  = 60;

// Module-level AudioContext unlocked by any user interaction on CountdownPage
let _audioCtx = null;
function getAudioCtx() {
  if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (_audioCtx.state === "suspended") _audioCtx.resume();
  return _audioCtx;
}

function playCelebrationMusic() {
  const ctx = getAudioCtx();
  const t   = ctx.currentTime;

  const playNote = (freq, start, dur, vol = 0.28, type = "sine") => {
    const osc  = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t + start);
    gain.gain.setValueAtTime(0, t + start);
    gain.gain.linearRampToValueAtTime(vol, t + start + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, t + start + dur);
    osc.start(t + start);
    osc.stop(t + start + dur + 0.05);
  };

  // ── Melody (sine) ────────────────────────────────────────────────
  const melody = [
    // Fanfare opener — ascending C major
    [523.25, 0.00, 0.14], [659.25, 0.14, 0.14], [783.99, 0.28, 0.14],
    [1046.5, 0.42, 0.38],
    // Quick flourish
    [880.00, 0.85, 0.10], [783.99, 0.95, 0.10], [659.25, 1.05, 0.10],
    // Second rise
    [783.99, 1.20, 0.12], [880.00, 1.32, 0.12], [1046.5, 1.44, 0.12],
    [1174.7, 1.56, 0.12], [1318.5, 1.68, 0.45],   // E6 climax
    // Resolution back down
    [1174.7, 2.18, 0.14], [1046.5, 2.32, 0.14],
    [880.00, 2.46, 0.14], [783.99, 2.60, 0.14],
    [659.25, 2.74, 0.14], [523.25, 2.88, 0.55],   // C5 final hold
    // Celebratory repeat tag
    [523.25, 3.50, 0.10], [659.25, 3.60, 0.10],
    [783.99, 3.70, 0.10], [1046.5, 3.80, 0.80],
  ];
  melody.forEach(([f, s, d]) => playNote(f, s, d, 0.30, "sine"));

  // ── Harmony a third below (triangle — warmer) ────────────────────
  const harmony = [
    [392.00, 0.00, 0.14], [523.25, 0.14, 0.14], [659.25, 0.28, 0.14],
    [783.99, 0.42, 0.38],
    [659.25, 1.20, 0.12], [783.99, 1.32, 0.12], [880.00, 1.44, 0.12],
    [1046.5, 1.68, 0.45],
    [783.99, 2.88, 0.55],
    [783.99, 3.80, 0.80],
  ];
  harmony.forEach(([f, s, d]) => playNote(f, s, d, 0.14, "triangle"));

  // ── Bass kick (low sine burst) ───────────────────────────────────
  [[65.41, 0.0], [65.41, 0.42], [65.41, 1.20], [65.41, 1.68], [65.41, 3.50]].forEach(([f, s]) => {
    playNote(f, s, 0.18, 0.4, "sine");
  });
}

function CelebrationPage({ onDone }) {
  useEffect(() => {
    playCelebrationMusic();
    const id = setTimeout(onDone, 10000);
    return () => clearTimeout(id);
  }, []);

  const pieces = Array.from({ length: CONFETTI_COUNT }, (_, i) => ({
    id:    i,
    color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
    left:  `${Math.random() * 100}%`,
    delay: `${(Math.random() * 2).toFixed(2)}s`,
    dur:   `${(2.5 + Math.random() * 2).toFixed(2)}s`,
    size:  `${6 + Math.floor(Math.random() * 8)}px`,
    rot:   `${Math.floor(Math.random() * 360)}deg`,
    shape: Math.random() > 0.5 ? "50%" : "2px",
  }));

  return (
    <>
      <style>{`
        ${FONT}
        @keyframes confettiFall {
          0%   { transform: translateY(-20px) rotate(0deg);   opacity: 1; }
          100% { transform: translateY(100vh) rotate(720deg); opacity: 0; }
        }
        @keyframes popIn {
          0%   { transform: scale(0.4); opacity: 0; }
          60%  { transform: scale(1.1); opacity: 1; }
          100% { transform: scale(1);   opacity: 1; }
        }
        @keyframes glow {
          0%, 100% { text-shadow: 0 0 20px rgba(56,189,248,0.6), 0 0 60px rgba(129,140,248,0.4); }
          50%       { text-shadow: 0 0 40px rgba(56,189,248,0.9), 0 0 100px rgba(129,140,248,0.7); }
        }
        @keyframes fadeOut {
          0%   { opacity: 1; }
          80%  { opacity: 1; }
          100% { opacity: 0; }
        }
        .cel-wrap  { animation: fadeOut 10s ease forwards; }
        .cel-card  { animation: popIn 0.7s cubic-bezier(.34,1.56,.64,1) both; }
        .cel-title { animation: glow 2s ease-in-out infinite; }
      `}</style>

      <div className="cel-wrap" style={{ minHeight: "100vh", background: "linear-gradient(135deg,#020818 0%,#0a1628 50%,#050d1a 100%)", display: "flex", alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden", fontFamily: "var(--hz-font)" }}>

        {/* confetti */}
        {pieces.map(p => (
          <div key={p.id} style={{
            position: "absolute", top: "-10px", left: p.left,
            width: p.size, height: p.size, borderRadius: p.shape,
            background: p.color, transform: `rotate(${p.rot})`,
            animation: `confettiFall ${p.dur} ${p.delay} ease-in forwards`,
            pointerEvents: "none",
          }} />
        ))}

        {/* card */}
        <div className="cel-card" style={{ position: "relative", zIndex: 10, textAlign: "center", padding: "56px 64px", borderRadius: 28, background: "rgba(255,255,255,0.05)", backdropFilter: "blur(24px)", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 32px 80px rgba(0,0,0,0.5)", maxWidth: 540, width: "90vw" }}>

          <div style={{ fontSize: 72, marginBottom: 16, lineHeight: 1 }}>🎉</div>

          <div className="cel-title" style={{ fontSize: 42, fontWeight: 800, fontFamily: "var(--hz-font-display)", background: "linear-gradient(135deg,#f8fafc,#7dd3fc,#818cf8)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", marginBottom: 12 }}>
            We're Live!
          </div>

          <div style={{ fontSize: "var(--hz-text-lg)", color: "var(--hz-ink-2)", marginBottom: 32, lineHeight: 1.7 }}>
            Happizo CloudDesk is officially launched.<br/>
            <span style={{ color: "#38bdf8", fontWeight: 600 }}>Happizo × Techtiny</span> — smarter workflows, every day.
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)" }}>
            <div style={{ width: 7, height: 7, borderRadius: "50%", background: "#34d399", boxShadow: "0 0 8px #34d399" }} />
            Taking you to the dashboard…
          </div>
        </div>
      </div>
    </>
  );
}

// ─── MAIN COMPONENT ────────────────────────────────────────────────
export default function PWJTracker() {
  const [user, setUser] = useState(() => {
    try {
      const u = JSON.parse(localStorage.getItem("pwj_user"));
      if (u) document.title = "Happizo CloudDesk";
      return u;
    } catch { return null; }
  });
  const [logoutMessage, setLogoutMessage] = useState(null);

  // userRef — always has the latest user value, usable inside stable callbacks
  const userRef       = useRef(user);
  const loggingOutRef = useRef(false); // idempotency: prevents duplicate logout calls
  const lastCheckRef  = useRef(0);     // throttle: timestamp of last validate call

  useEffect(() => { userRef.current = user; }, [user]);

  // ── doLogout: stable callback (no deps), reads user via ref ──────
  const doLogout = useCallback(async (msg) => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    const token = userRef.current?.token; // read token from ref BEFORE clearing localStorage
    await api.logout(token);             // explicit token — localStorage may already be overwritten
    localStorage.removeItem("pwj_user");
    document.title = "Happizo CloudDesk — Login";
    if (msg) setLogoutMessage(msg);
    setUser(null);
  }, []); // intentionally empty deps — stable for life of component

  // ── handleLogin ──────────────────────────────────────────────────
  const handleLogin = (userData) => {
    loggingOutRef.current = false;
    lastCheckRef.current  = 0;
    setLogoutMessage(null);
    localStorage.setItem("pwj_user", JSON.stringify(userData));
    document.title = "Happizo CloudDesk";
    setUser(userData);
  };

  // ── Cross-tab detection: different user logs in on same browser ──
  // Registered once. Uses userRef so it's always reading the latest user
  // without needing the effect to re-run (which would cause listener churn).
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== "pwj_user") return;
      if (!e.newValue) return;       // other tab logged OUT — ignore; do NOT cascade logouts
      if (!userRef.current) return;  // this tab is already on login page
      try {
        const newSession = JSON.parse(e.newValue);
        if (newSession?.username && newSession.username !== userRef.current.username) {
          // A different user took over this browser — silently kick current user.
          // forceBrowserLogin in LoginPage already called api.logout with the current token,
          // so we don't need to call it again here.
          loggingOutRef.current = true;
          document.title = "Happizo CloudDesk — Login";
          setLogoutMessage("Another user signed in on this browser. You have been signed out.");
          setUser(null);
          // Do NOT remove localStorage — it belongs to the new user who just logged in.
        } else if (newSession?.username && newSession.token && newSession.token !== userRef.current.token) {
          // Same user re-logged in on another tab of this same browser (e.g. resolved a
          // "signed in elsewhere" prompt with force login) — the DB session token moved,
          // so silently adopt it here too instead of getting kicked on the next poll.
          setUser(newSession);
        }
      } catch {}
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []); // runs once — stable via userRef

  // ── Backend session validation ────────────────────────────────────
  // Kicks this tab if the same account signs in elsewhere (different device/browser).
  useEffect(() => {
    if (!user) return; // stop polling when logged out
    const check = async () => {
      if (loggingOutRef.current) return;
      const now = Date.now();
      if (now - lastCheckRef.current < 10_000) return; // throttle: once per 10s max
      lastCheckRef.current = now;
      try {
        const res = await api.validateSession();
        // Only a genuine 401 (token no longer matches — someone else logged in, or this
        // session was explicitly ended) means "log out". Any other failure — a transient
        // 5xx, a DB hiccup, a malformed response — is not proof the session is invalid,
        // so leave the user logged in and just retry on the next poll.
        if (res.httpStatus === 401) {
          // A single 401 could still be a one-off blip (a proxy hiccup, a momentary DB read
          // glitch) rather than an actual second login — confirm with one more check a couple
          // seconds later before actually kicking the user. A real takeover still fails this
          // recheck too, so genuine conflicts are still caught almost immediately.
          await new Promise(r => setTimeout(r, 2500));
          if (loggingOutRef.current) return;
          const recheck = await api.validateSession();
          if (recheck.httpStatus === 401) {
            doLogout("This account was signed in from another device. You have been signed out.");
          }
        }
      } catch {} // network errors don't log out
    };
    const interval  = setInterval(check, 30_000);
    const onFocus   = () => check();
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, doLogout]); // restarts when user changes (login/logout)

  const [launched,    setLaunched]    = useState(() => Date.now() >= LAUNCH_DATE.getTime());
  const [celebrating, setCelebrating] = useState(false);

  if (!user) {
    if (!launched)    return <CountdownPage   onLaunched={() => { setLaunched(true); setCelebrating(true); }} />;
    if (celebrating)  return <CelebrationPage onDone={() => setCelebrating(false)} />;
    return <LoginPage onLogin={handleLogin} logoutMessage={logoutMessage} />;
  }

  return <Dashboard user={user} onLogout={() => doLogout(null)} />;
}

// ─── HOME DASHBOARD ───
function HomeDashboard({ user, isAdmin, isProcurement, isEngineer, isVP, isOH, isCeo, isProjectManager, isProcurementEngineer, isCostingPlanningEngineer, isBillingEngineer, onNavigate, onOpenHr, onManageUsers, notifs, procurementPending = 0 }) {
  // Pending count per module tile (key = n.module) — shown as a red number on the tile's icon.
  const tileCounts = notifs.reduce((m, n) => { const k = n.module === "vendors" ? "entries" : n.module; m[k] = (m[k] || 0) + Number(n.count || 0); return m; }, { entries: procurementPending });
  // Plain click = navigate in place. Ctrl / ⌘ / Shift / middle click = let the browser
  // open …/#<module> in a new tab or window (session is shared via localStorage).
  const modClick = (e, key) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
    e.preventDefault();
    onNavigate(key);
  };
  const modules = [
    {
      key: "entries",
      label: "Procurement Entries",
      desc: "Track purchase requests, work orders & job orders",
      icon: NAV_BY_KEY["entries"].icon,
      gradient: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)",
      shadow: "rgba(37,99,235,0.35)",
      visible: true,
    },
    {
      key: "vendors",
      label: "Vendors",
      desc: "Manage vendor profiles, bank details & approvals",
      icon: Building2,
      gradient: "linear-gradient(135deg, #065f46 0%, #10b981 100%)",
      shadow: "rgba(16,185,129,0.35)",
      visible: false, // Vendors now lives inside Procurement Entries (tab next to Entries)
    },
    {
      key: "projects",
      label: "Projects",
      desc: "Monitor active projects, BOQ & payment milestones",
      icon: NAV_BY_KEY["projects"].icon,
      gradient: "linear-gradient(135deg, #4c1d95 0%, #8b5cf6 100%)",
      shadow: "rgba(139,92,246,0.35)",
      visible: canOpenModule("projects", user?.role),
    },
    {
      key: "account",
      label: "Account",
      desc: "Financial dashboard, expenses & fund transfers",
      icon: NAV_BY_KEY["account"].icon,
      gradient: "linear-gradient(135deg, #92400e 0%, #f59e0b 100%)",
      shadow: "rgba(245,158,11,0.35)",
      visible: canOpenModule("account", user?.role),
    },
    {
      key: "sales",
      label: "Sales",
      desc: "Pipeline, leads, deal tracking & conversion analytics",
      icon: NAV_BY_KEY["sales"].icon,
      gradient: "linear-gradient(135deg, #065f46 0%, #10b981 100%)",
      shadow: "rgba(16,185,129,0.35)",
      visible: canOpenModule("sales", user?.role),
    },
    {
      key: "hr",
      label: "HR",
      desc: "Human resources, attendance, payroll & team management",
      icon: NAV_BY_KEY["hr"].icon,
      gradient: "linear-gradient(135deg, #be185d 0%, #ec4899 100%)",
      shadow: "rgba(236,72,153,0.35)",
      visible: true,
    },
    {
      key: "operations",
      label: "Operations",
      desc: "Operational workflows, scheduling & process management",
      icon: NAV_BY_KEY["operations"].icon,
      gradient: "linear-gradient(135deg, #0f766e 0%, #14b8a6 100%)",
      shadow: "rgba(20,184,166,0.35)",
      visible: canOpenModule("operations", user?.role),
    },
    {
      key: "bugs",
      label: "Bug Tracker",
      desc: "Report issues and track their resolution",
      icon: Bug,
      gradient: "linear-gradient(135deg, #991b1b 0%, #ef4444 100%)",
      shadow: "rgba(239,68,68,0.35)",
      visible: canOpenModule("bugs", user?.role),
    },
    {
      key: "chatbot",
      label: "Happizo Chat Bot",
      desc: "AI-powered assistant for instant answers & support",
      icon: Bot,
      gradient: "linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%)",
      shadow: "rgba(124,58,237,0.35)",
      visible: true,
    },
    {
      key: "happizo-info",
      label: "Happizo Info",
      desc: "Company holidays & general information",
      icon: Info,
      gradient: "linear-gradient(135deg, #0369a1 0%, #0ea5e9 100%)",
      shadow: "rgba(14,165,233,0.35)",
      visible: true,
    },
    {
      key: "users",
      label: "Manage Users",
      desc: "Create users, assign roles & manage access",
      icon: UserCog,
      gradient: "linear-gradient(135deg, #0f4c81 0%, #0ea5e9 100%)",
      shadow: "rgba(14,165,233,0.35)",
      visible: isAdmin || isVP || isOH,
      action: onManageUsers,
    },
  ].filter(m => m.visible);

  return (
    <div style={{ minHeight: "calc(100vh - 108px)", background: "#f1f5f9", display: "flex", flexDirection: "column", alignItems: "center", padding: "24px 16px 40px" }}>
      <div style={{ marginBottom: 32, textAlign: "center", padding: "0 8px" }}>
        <div className="home-welcome" style={{ fontSize: 40, fontWeight: 800, color: "var(--hz-ink)", letterSpacing: -0.8, lineHeight: 1.15 }}>Welcome to Happizo CloudDesk</div>
        <div style={{ fontSize: "var(--hz-text-lg)", color: "var(--hz-ink-2)", marginTop: 10 }}>Select a module to get started</div>
      </div>

      {/* Every module in two rows: half the modules per row (rounded up). Phones keep two per row (mobile.css). */}
      <div className="home-module-grid" style={{
        display: "grid",
        gridTemplateColumns: `repeat(${Math.max(1, Math.ceil(modules.length / 2))}, minmax(0, 1fr))`,
        gap: 22,
        width: "100%",
        maxWidth: Math.max(1100, Math.ceil(modules.length / 2) * 310),
      }}>
        {modules.map(({ key, label, desc, icon: Icon, gradient, shadow, action }) => {
          const cardStyle = {
            width: "100%", boxSizing: "border-box",
            background: "#fff",
            border: "1.5px solid #e2e8f0",
            borderRadius: 20,
            padding: "34px 18px 28px",
            cursor: "pointer",
            textAlign: "center",
            textDecoration: "none",
            fontFamily: "inherit",
            transition: "transform .18s, box-shadow .18s",
            boxShadow: "0 2px 12px rgba(15,23,42,.07)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 16,
          };
          const hoverIn  = e => { e.currentTarget.style.transform = "translateY(-6px)"; e.currentTarget.style.boxShadow = `0 16px 40px ${shadow}`; };
          const hoverOut = e => { e.currentTarget.style.transform = ""; e.currentTarget.style.boxShadow = "0 2px 12px rgba(15,23,42,.07)"; };
          const inner = (
            <>
              <div style={{ position: "relative", width: 132, height: 132, borderRadius: 34, background: gradient, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: tileCounts[key] ? `0 0 0 4px #fecaca, 0 8px 24px ${shadow}` : `0 8px 24px ${shadow}` }}>
                <Icon size={68} color="#fff" strokeWidth={1.6} />
                {tileCounts[key] > 0 && (
                  <span title={`${tileCounts[key]} waiting on you`} style={{ position: "absolute", top: -10, right: -10, minWidth: 34, height: 34, padding: "0 7px", boxSizing: "border-box", borderRadius: 999, background: "#dc2626", color: "var(--hz-on-dark)", border: "2.5px solid #fff", fontSize: "var(--hz-text-md)", fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 1, boxShadow: "0 2px 8px rgba(220,38,38,.5)" }}>
                    {tileCounts[key] > 99 ? "99+" : tileCounts[key]}
                  </span>
                )}
              </div>
              <div>
                <div className="mod-label" style={{ fontSize: "var(--hz-text-xl)", fontWeight: 800, color: "var(--hz-ink)", marginBottom: 6 }}>{label}</div>
                <div className="mod-desc" style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", lineHeight: 1.5 }}>{desc}</div>
              </div>
              <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 700, color: "#6366f1", marginTop: 2 }}>Open →</div>
            </>
          );
          // Route modules are real links to …/#<key> — Ctrl/⌘/middle/Shift-click opens a
          // new tab natively; a plain click navigates in place.
          return action ? (
            <button key={key} onClick={() => action()} style={cardStyle} onMouseEnter={hoverIn} onMouseLeave={hoverOut}>
              {inner}
            </button>
          ) : (
            <a key={key} href={`#${key}`} onClick={e => modClick(e, key)} style={cardStyle} onMouseEnter={hoverIn} onMouseLeave={hoverOut}>
              {inner}
            </a>
          );
        })}
      </div>
    </div>
  );
}

// ─── DASHBOARD (always mounted when user is set — no conditional hooks) ───
function Dashboard({ user, onLogout: handleLogout }) {
  const isAdmin                    = user?.role === "ADMIN";
  const isProcurement              = user?.role === "PROCUREMENT";
  // Procurement functions on a PR are limited to the person it is assigned to; everyone else (Admin, other
  // procurement users, VP…) gets view-only. Unassigned PRs are view-only until Admin/VP assigns them.
  const canProc = (r) => !!r?.allocatedTo && !!user?.username && r.allocatedTo.toLowerCase() === user.username.toLowerCase();
  // Costing & Planning and Billing engineers hold every access the (site) Engineer has: own PRs only, edit/delete own PR, uploads, etc.
  const isEngineer                 = ["ENGINEER", "COSTING_PLANNING_ENGINEER", "BILLING_ENGINEER"].includes(user?.role);
  const isVP                       = user?.role === "VP";
  const isOH                       = user?.role === "OH";
  const isCeo                      = user?.role === "CEO";
  const isProjectManager           = user?.role === "PROJECT_MANAGER";
  const isProcurementEngineer      = user?.role === "PROCUREMENT_ENGINEER";
  const isCostingPlanningEngineer  = user?.role === "COSTING_PLANNING_ENGINEER";
  const isBillingEngineer          = user?.role === "BILLING_ENGINEER";

  const roleMeta = ROLE_META[user.role] || ROLE_META.ENGINEER;

  // Previous-day check-out gate: if an earlier day was left without a check-out, the employee must check out for it
  // before using the dashboard (VP / CEO / OH never). Fails open if attendance can't be read.
  const [pendingPrev, setPendingPrev] = useState([]);
  const [prevBusy, setPrevBusy] = useState(false);
  // Leave can be applied from the check-in / check-out screens, without checking in or out first.
  const [gateLeaveOpen, setGateLeaveOpen] = useState(false);
  const checkInExempt = isVP || isOH || isCeo || ATTENDANCE_EXEMPT_USERNAMES.has((user?.username || "").toLowerCase());
  useEffect(() => {
    if (!user?.username || checkInExempt) { setPendingPrev([]); return; }
    let live = true;
    const refresh = async () => {
      try {
        const r = await attendanceApi.getPendingCheckout(user.username);
        if (live) setPendingPrev(r.data?.data || []);
      } catch { if (live) setPendingPrev([]); }
    };
    refresh();
    window.addEventListener("attendance-changed", refresh);
    return () => { live = false; window.removeEventListener("attendance-changed", refresh); };
  }, [user?.username, checkInExempt]);
  // Today's check-in gate: everyone except VP / CEO / OH must be checked in for today before using the dashboard.
  // todayAtt === undefined while loading; the gate fails open if attendance can't be read.
  const [todayAtt, setTodayAtt] = useState(undefined);
  useEffect(() => {
    if (!user?.username || checkInExempt) { setTodayAtt(undefined); return; }
    let live = true;
    const refresh = async () => {
      try {
        const r = await attendanceApi.getToday(user.username);
        if (live) setTodayAtt(r.data?.data || null);
      } catch { if (live) setTodayAtt(undefined); }
    };
    refresh();
    window.addEventListener("attendance-changed", refresh);
    return () => { live = false; window.removeEventListener("attendance-changed", refresh); };
  }, [user?.username, checkInExempt]);
  const needsCheckIn = !checkInExempt && pendingPrev.length === 0 && todayAtt !== undefined
    && !todayAtt?.checkInTime && todayAtt?.status !== "ON_LEAVE";
  const checkOutPreviousDay = async () => {
    setPrevBusy(true);
    try { await attendanceApi.checkOutPrevious({ username: user.username }); setPendingPrev([]); window.dispatchEvent(new Event("attendance-changed")); }
    catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setPrevBusy(false); }
  };

  const [entries, setEntries]         = useState([]);
  const [stats, setStats]             = useState({});
  const [projects, setProjects]       = useState([]);
  const [loading, setLoading]         = useState(true);
  const [error, setError]             = useState(null);
  const [totalElements, setTotal]     = useState(0);
  const [totalPages, setTotalPages]   = useState(1);

  // Filters
  const [search, setSearch]           = useState("");
  const [statusF, setStatusF]         = useState("ALL");
  const [approvalF, setApprovalF]     = useState("ALL");
  const [dependencyF, setDependencyF] = useState("");
  const [allocF, setAllocF]       = useState("");   // "" all | "__none__" unallocated | procurement username
  const [projectF, setProjectF]       = useState("");
  const [raisedByF, setRaisedByF]     = useState("");
  const [datePreset, setDatePreset]   = useState("");   // today | week | month | custom | ""
  const [dateFrom,   setDateFrom]     = useState("");
  const [dateTo,     setDateTo]       = useState("");
  const [page, setPage]               = useState(0);
  const [sortBy, setSortBy]           = useState("createdAt");
  const [sortDir, setSortDir]         = useState("desc");
  const PAGE_SIZE = 15;
  // Upper bound for "load everything matching the other filters" when the
  // Yellow/Red(Stale) color filter is active (see colorFilterActive below) —
  // comfortably above any realistic result-set size for this app.
  const COLOR_FETCH_SIZE = 5000;
  // "Open" rows can look yellow (normal) or red (issued but stale/undelivered —
  // see isIssuedStale below). This splits that visual distinction into a filter.
  // The backend has no column for it, so it's computed client-side — but unlike
  // a true per-page filter, fetchEntries loads every entry matching the other
  // filters in one shot (COLOR_FETCH_SIZE below) whenever this is active, so the
  // Yellow/Red split applies across the whole result set, not just whatever 15
  // rows happened to land on the currently-viewed server page.
  const [openKindF, setOpenKindF]     = useState("ALL"); // ALL | NORMAL | STALE
  const colorFilterActive = openKindF !== "ALL";
  // When a sort or any filter is applied, show every matching row on one page instead of splitting
  // the results across pages (default view — newest first, no filters — stays paginated).
  const sortApplied   = sortBy !== "createdAt" || sortDir !== "desc";
  const filterApplied = !!search || statusF !== "ALL" || approvalF !== "ALL" || !!dependencyF || !!projectF
    || (!isEngineer && !!raisedByF) || !!dateFrom || !!dateTo || colorFilterActive || !!allocF;
  const showAll = sortApplied || filterApplied;
  const colorFilteredAll = useMemo(() => {
    if (!colorFilterActive) return null;
    // isIssuedStale only ever distinguishes VP_APPROVED-but-undelivered docs —
    // it's false for CLOSED rows too, not just normal-yellow OPEN ones — so the
    // Yellow/Red(Stale) options must also check status === "OPEN" themselves,
    // or a Yellow filter silently lets CLOSED rows through.
    return entries.filter(row =>
      row.status === "OPEN" && (openKindF === "STALE" ? isIssuedStale(row) : !isIssuedStale(row))
    );
  }, [entries, openKindF, colorFilterActive]);
  const allocMatch = (row) => !allocF || (allocF === "__none__" ? !row.allocatedTo : row.allocatedTo === allocF);
  const visibleEntries = (colorFilteredAll ? colorFilteredAll : entries).filter(allocMatch);
  // Pagination UI reflects the filtered count/page total while the color filter
  // is active, instead of the server's unfiltered-by-color totals.
  const colorTotalElements = (colorFilteredAll || allocF) ? visibleEntries.length : totalElements;
  const colorTotalPages    = colorFilteredAll ? Math.max(1, Math.ceil(colorFilteredAll.length / PAGE_SIZE)) : totalPages;

  // ── Module routing via URL hash — lets each browser tab hold its own
  //    module (e.g. …/#hr) while every tab shares the one login session ──
  const allowedTabs = useMemo(() => {
    const t = new Set(["home", "entries", "hr", "chatbot", "happizo-info"]);
    Object.keys(MODULE_ROLES).forEach(m => { if (canOpenModule(m, user?.role)) t.add(m); });
    return t;
  }, [user?.role]);

  const readTabFromHash = useCallback(() => {
    const h = typeof window !== "undefined" ? hashModule() : "";   // module part only — "?…" holds the screen inside it
    const normalized = h === "happizo info" ? "happizo-info" : h;
    return allowedTabs.has(normalized) ? normalized : "home";
  }, [allowedTabs]);

  const [mainTab, setMainTab] = useState(readTabFromHash);
  const [projSearch, setProjSearch] = useState("");          // Project Management table search
  const [projShowInactive, setProjShowInactive] = useState(false);
  const [happizoInfoTab, setHappizoInfoTab] = useState("general"); // "general" | "policies" | "sop"
  // Pending HR / Accounts approvals waiting on this user — drives the red counts on the Home tiles and on the matching
  // tabs inside HR and Account. Loaded after login, refreshed on every module switch and every couple of minutes.
  const [notifs, setNotifs] = useState([]);
  useEffect(() => {
    if (!user?.username) return;
    let live = true;
    api.getHrNotifications(user.username).then(d => { if (live) setNotifs(d); });
    const t = setInterval(() => api.getHrNotifications(user.username).then(d => { if (live) setNotifs(d); }), 120000);
    return () => { live = false; clearInterval(t); };
  }, [user?.username, mainTab]);
  const [hrInitialTab, setHrInitialTab] = useState(null); // forces HRSection to a sub-tab once, e.g. from the header avatar

  // hash → state (deep link, browser back/forward, editing the URL)
  useEffect(() => {
    const onHash = () => setMainTab(readTabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [readTabFromHash]);

  // state → hash. Only the module part is compared: the "?…" after it belongs to the screen inside the module
  // (tabs, open project — see nav.js) and is kept. A layout effect, so a new module's hash is in place before
  // that module's own (passive) effects write their params.
  useLayoutEffect(() => {
    const current = hashModule() === "happizo info" ? "happizo-info" : hashModule();
    if ((mainTab === "home" ? "" : mainTab) !== current) {
      // pushState so the browser Back button walks modules; hashchange stays in sync either way
      const desired = mainTab === "home" ? "" : moduleHref(mainTab);
      window.history.pushState(null, "", desired || window.location.pathname + window.location.search);
    }
  }, [mainTab]);

  // per-tab data load + tab title (so each browser tab is identifiable)
  useEffect(() => {
    if (mainTab === "vendors") loadVendorsTab();
    if (mainTab === "projects") fetchManagedProjects();
    const LABEL = { entries: "Procurement", vendors: "Vendors", oem: "OEM Database", projects: "Projects", account: "Account", sales: "Sales", hr: "HR", operations: "Operations", chatbot: "Chat Bot", bugs: "Bug Tracker", "happizo-info": "Happizo Info" };
    document.title = mainTab === "home" ? "Happizo CloudDesk" : `${LABEL[mainTab] || mainTab} · Happizo CloudDesk`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainTab]);

  // Modals
  const [detailRow, setDetailRow]         = useState(null);
  const [approvalModal, setApprovalModal] = useState(null); // { entry }
  const [sendPaymentModal, setSendPaymentModal] = useState(null); // { entry, docOptions }
  const [paymentRequests, setPaymentRequests] = useState([]); // payment requests this user raised / must decide / (oversight) all
  const [sendPaymentDocNumber, setSendPaymentDocNumber] = useState(""); // selected sub-doc for a multi-vendor/multi-PO entry
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentRemarks, setPaymentRemarks] = useState("");
  const [paymentRequiredBy, setPaymentRequiredBy] = useState("");
  const [paymentItemDesc, setPaymentItemDesc] = useState("");
  // Item description for a payment request: the document's item lines (for the chosen vendor doc), else the PR's material text.
  const payItemDescFor = (row, docNumber) => {
    try {
      const pd = JSON.parse(row.docData || "{}");
      const d = pd.multiVendor && Array.isArray(pd.docs) ? (pd.docs.find(x => x.docNumber === docNumber) || pd.docs[0]) : pd;
      const lines = (d?.items || []).filter(r => r.item?.trim()).map(r => r.item.trim() + (r.spec?.trim() ? ` (${r.spec.trim()})` : ""));
      if (lines.length) return lines.join("\n");
    } catch {}
    return row.materialRequired || "";
  };
  const [paymentAgainstSel, setPaymentAgainstSel] = useState(""); // one of PO/WO/JO/VENDOR_INVOICE
  const [paymentStage, setPaymentStage] = useState(""); // ADVANCE/STAGE_1/STAGE_2/STAGE_3/FINAL
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentAvail, setPaymentAvail] = useState(null); // "loading" | "error" | { poValue, alreadySent, available, resolved }

  useEffect(() => {
    if (!sendPaymentModal) { setPaymentAvail(null); return; }
    let cancelled = false;
    setPaymentAvail("loading");
    api.getPwjPaymentAvailability(sendPaymentModal.entry.id, sendPaymentDocNumber || undefined)
      .then(d => { if (!cancelled) setPaymentAvail(d && typeof d === "object" ? d : "error"); });
    return () => { cancelled = true; };
  }, [sendPaymentModal, sendPaymentDocNumber]);
  const [createModal, setCreateModal]     = useState(false);
  const [createLoading, setCreateLoading] = useState(false);
  const [editingEntry, setEditingEntry]   = useState(null); // holds entry being edited by engineer
  const [pendingModal, setPendingModal]     = useState(false);
  const [pendingList, setPendingList]       = useState([]);
  const [pendingSearch, setPendingSearch]   = useState("");
  const [pendingOHActionMap, setPendingOHActionMap] = useState({}); // { [id]: { status, comment, saving } }

  // Notification badge counts — pending-approval counters shown on tabs/tiles
  const [pendingOHCount, setPendingOHCount]         = useState(0);
  const [pendingDocCount, setPendingDocCount]       = useState(0);
  // Manual PR closure: Admin requests (with a reason), VP approves/rejects
  const [allocBusy, setAllocBusy] = useState(null);
  // Issued-items lookup: search the item lines of issued PRs (PO/WO/JO) of a project
  const [issuedModal, setIssuedModal]   = useState(false);
  const [issuedProject, setIssuedProject] = useState("");
  const [issuedQuery, setIssuedQuery]   = useState("");
  const [issuedEntries, setIssuedEntries] = useState([]);
  const [issuedLoading, setIssuedLoading] = useState(false);
    const [headerMenu, setHeaderMenu] = useState(null);   // "data" | "user" | "modules" | null — header dropdowns
    const [modAnchor, setModAnchor] = useState(null);     // where the module switcher button is, so its menu can sit under it
    // The module menu is pinned to the screen; close it if the page scrolls away underneath.
    useEffect(() => {
      if (headerMenu !== "modules") return;
      const close = () => setHeaderMenu(null);
      window.addEventListener("scroll", close, true); window.addEventListener("resize", close);
      return () => { window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); };
    }, [headerMenu]);
  const downloadBackup = async () => {
                showToast("Preparing backup…", "info");
                try {
                  const res = await api.downloadBackup();
                  if (!res.ok) { showToast("Backup download failed", "error"); return; }
                  const blob = await res.blob();
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `PWJ-FullBackup-${new Date().toISOString().substring(0,10)}.zip`;
                  a.click();
                  URL.revokeObjectURL(url);
                  showToast("Backup downloaded ✅");
                } catch { showToast("Backup download failed", "error"); }
              };
  const emailBackup = async () => {
                showToast("Sending backup email…", "info");
                try {
                  const r = await api.triggerBackup();
                  if (r.success) showToast("Backup emailed to admin ✅");
                  else showToast(r.message || "Backup failed", "error");
                } catch { showToast("Backup email failed", "error"); }
              };
  const restoreBackup = () => {
                const input = document.createElement("input");
                input.type = "file"; input.accept = ".zip";
                input.onchange = async (e) => {
                  const file = e.target.files[0];
                  if (!file) return;
                  if (!window.confirm(`Restore from "${file.name}"?\n\nThis will OVERWRITE the current database and uploaded files. Make sure you have a recent backup before proceeding.`)) return;
                  showToast("Restoring…", "info");
                  try {
                    const r = await api.restoreBackup(file);
                    if (r.success) {
                      showToast(`Restore complete — DB restored, ${r.data?.filesRestored || 0} file(s) recovered ✅`);
                      setTimeout(() => window.location.reload(), 2000);
                    } else showToast(r.message || "Restore failed", "error");
                  } catch { showToast("Restore failed", "error"); }
                };
                input.click();
              };
  const [reassignModal, setReassignModal] = useState(null);   // { row, username } — taking a PR from its current assignee needs a comment
  const [reassignComment, setReassignComment] = useState("");
  const [closureReqModal, setClosureReqModal] = useState(null);   // the entry being closed
  const [closureReason, setClosureReason]     = useState("");
  const [closureBusy, setClosureBusy]         = useState(false);
  const [closuresModal, setClosuresModal]     = useState(false);  // VP's pending list
  const [pendingClosures, setPendingClosures] = useState([]);
  const [closuresLoading, setClosuresLoading] = useState(false);
  const [closureComment, setClosureComment]   = useState({});
  const [closureActing, setClosureActing]     = useState(null);
  const [pendingVendorCount, setPendingVendorCount] = useState(0);
  const [toast, setToast]                 = useState(null);

  // Approval form
  const [approvalForm, setApprovalForm] = useState({ approvalStatus: "PROCEED", comment: "", approvedBy: "OH" });
  const [approvalLoading, setApprovalLoading] = useState(false);

  // Create form
  const [createForm, setCreateForm] = useState({ raisedBy: "", onBehalf: "", projectName: "", boqNo: "", materialRequired: "", specification: "", brand: "", unit: "", quantity: "", vendor: "", pwjType: "", approvalStatus: "PROCEED", status: "OPEN", visibility: "PRIVATE", sharedWithEngineers: [] });

  // VP vendor approvals
  const [vpPendingModal, setVpPendingModal] = useState(false);
  const [allVendorsStatus, setAllVendorsStatus] = useState([]);
  const [viewVendor, setViewVendor]             = useState(null);
  const [vpLoading, setVpLoading]               = useState(false);
  const [vendorStatusTab, setVendorStatusTab]   = useState("ALL");
  const [vendorSearch, setVendorSearch]         = useState("");
  const [vendorCategoryFilter, setVendorCategoryFilter] = useState("");

  // Vendor modal
  const [vendorModal, setVendorModal]     = useState(false);
  const [vendorForm, setVendorForm]       = useState({
    name: "", gstNumber: "", ratings: 0, contactPerson: "", phoneNumber: "", email: "", category: "", tags: "",
    vendorCode: "", website: "", currency: "INR", language: "", country: "India", state: "", city: "", zipCode: "", street: "",
    bankName: "", accountNumber: "", ifscCode: "", bankDetails: "", paymentDetails: "", deliveryTerms: "", joiningDate: "",
    sameAddressForBillingShipping: false,
    contacts: [],
    maximumReturnDays: "", returnFees: "", listVendorPolicies: "", vendorPaysReturnShipping: false,
  });
  const [vendorSec, setVendorSec]         = useState({ details: true, profile: true, contacts: true, bank: true, policies: true });
  const [vendorDocFile, setVendorDocFile] = useState(null);
  const [vendorDocPreview, setVendorDocPreview] = useState(null);
  const [vendorOcrLoading, setVendorOcrLoading] = useState(false);
  const [vendorOcrProgress, setVendorOcrProgress] = useState(0);
  const [vendorLoading, setVendorLoading] = useState(false);
  const [assignModal, setAssignModal]     = useState(null);  // holds the PWJ row being edited
  const [assignForm, setAssignForm]       = useState({ vendors: [""], pwjType: "" });
  const [assignVendorSearches, setAssignVendorSearches] = useState([""]);
  const [showAssignVendorDrops, setShowAssignVendorDrops] = useState([false]);
  // Parallel to assignForm.vendors — true for a slot whose sub-doc is already
  // VP-approved, so its name/removal is locked in the Assign modal (adding an
  // "Additional PO" must never let an issued PO be silently dropped/renamed).
  const [assignVendorLocked, setAssignVendorLocked] = useState([false]);
  const [approvedVendors, setApprovedVendors] = useState([]);
  const [assignLoading, setAssignLoading] = useState(false);
  const [userMgmtModal, setUserMgmtModal] = useState(false);
  const [allUsers, setAllUsers]           = useState([]);
  // Manage Users list intentionally excludes VP/OH — they're approval roles, not
  // tracked as regular employees in this employee-details view.
  const visibleUsers = useMemo(() => allUsers.filter(u => u.role !== "VP" && u.role !== "OH"), [allUsers]);
  const [userMgmtLoading, setUserMgmtLoading] = useState(false);
  const [newUserForm, setNewUserForm]     = useState({ username: "", password: "", fullName: "", email: "", phone: "", designation: "", role: "ENGINEER" });
  const [docModal, setDocModal]           = useState(null);   // { entry, vendor }
  const [docLoading, setDocLoading]       = useState(false);
  const [docEditMode, setDocEditMode]     = useState(false);
  const [docViewIndex, setDocViewIndex]   = useState(0);     // active PO index in multi-vendor
  const [docEditForm, setDocEditForm]     = useState({});
  const [docSaving, setDocSaving]         = useState(false);
  const [selectedIds, setSelectedIds]       = useState(new Set());
  const [genDocModal, setGenDocModal]         = useState(false);
  const [genDocPwjType, setGenDocPwjType]     = useState("PO");
  const [genDocItemVendors, setGenDocItemVendors] = useState({}); // { [entryId]: vendorName }
  const [genDocApplyAll, setGenDocApplyAll]   = useState("");     // first vendor (kept for the single-vendor path)
  const [genDocVendors, setGenDocVendors]       = useState([""]);   // one or more vendors — 2+ makes a multi-vendor entry
  const [genDocSaving, setGenDocSaving]       = useState(false);
  const [pendingDocs, setPendingDocs]         = useState([]);
  const [pendingDocsModal, setPendingDocsModal] = useState(false);
  const [pendingDocsLoading, setPendingDocsLoading] = useState(false);
  const [docApprovalSearch, setDocApprovalSearch] = useState("");
  const [vpCommentMap, setVpCommentMap]         = useState({});  // docId → comment text
  const [managedProjects, setManagedProjects] = useState([]);
  const [budgetSummary, setBudgetSummary] = useState({});
  const [projectMgmtModal, setProjectMgmtModal] = useState(false);
  const BLANK_PROJECT_FORM = { name: "", location: "", description: "", clientSalutation: "Mr.", clientName: "", clientGstNo: "", clientAddress: "", billingAddress: "", billingSameAsClient: true, projectValue: "", quoteValue: "", quoteGstPct: "18", quoteDocUrl: "", additionalWoValue: "", additionalWoGstPct: "18", additionalWoDocUrl: "", additionalQuoteValue: "", additionalQuoteGstPct: "18", additionalQuoteDocUrl: "", gstPct: "18", poWoStatus: "Pending", poWoDocUrl: "", amendedPoWoStatus: "N/A", amendedPoWoDocUrl: "", projectType: "" };
  const [projectMgmtForm, setProjectMgmtForm] = useState(BLANK_PROJECT_FORM);
  const [editingProject, setEditingProject] = useState(null);
  const [projectMgmtLoading, setProjectMgmtLoading] = useState(false);
  const [projectClients, setProjectClients] = useState([]);
  const [poWoUploading, setPoWoUploading] = useState(false);
  const [amendedPoWoUploading, setAmendedPoWoUploading] = useState(false);
  const [quoteDocUploading, setQuoteDocUploading] = useState(false);
  const [addWoDocUploading, setAddWoDocUploading] = useState(false);
  const [addQuoteDocUploading, setAddQuoteDocUploading] = useState(false);

  // ── Add Vendor Page ──
  const [addVendorPage, setAddVendorPage] = useState(false);
  const [addVendorLoading, setAddVendorLoading] = useState(false);
  const [editVendorId, setEditVendorId] = useState(null);
  const [editVendorStatus, setEditVendorStatus] = useState(null);
  const BLANK_VENDOR_FORM = {
    name: "", companyType: "", ratings: 0,
    productServices: [{ category: "", items: [""] }],
    salutation: "Mr.", contactPerson: "", email: "", phoneNumber: "",
    spocSameAsCustomer: false, spocName: "", spocEmail: "", spocPhone: "",
    contacts: [],
    street: "", city: "", state: "", zipCode: "", country: "India", branch: "",
    vendorCode: "", empanelDate: "", vendorType: [],
    portfolioDocUrl: "", portfolioDocUploading: false,
    website: "", socialMedia: [""], catalogues: [],
    paymentDetails: "", deliveryTerms: "",
    gstNumber: "", tanNumber: "", panNumber: "",
    gstDocUrl: "", msmeDocUrl: "", tanDocUrl: "", panDocUrl: "",
    gstDocUploading: false, msmeDocUploading: false, tanDocUploading: false, panDocUploading: false,
    msmeRegistered: null,
    bankName: "", accountNumber: "", ifscCode: "", bankDetails: "",
    bankDocUrl: "", bankDocUploading: false, bankOcrLoading: false,
  };
  const [addVendorForm, setAddVendorForm] = useState(BLANK_VENDOR_FORM);

  const openEditVendor = (v) => {
    const safeJson = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
    setAddVendorForm({
      ...BLANK_VENDOR_FORM,
      name: v.name || "",
      companyType: v.companyType || "",
      ratings: v.ratings || 0,
      contactPerson: v.contactPerson || "",
      salutation: "",
      email: v.email || "",
      phoneNumber: v.phoneNumber || "",
      spocName: v.spocName || "",
      spocEmail: v.spocEmail || "",
      spocPhone: v.spocPhone || "",
      spocSameAsCustomer: false,
      contacts: safeJson(v.contacts, []),
      street: v.street || "",
      city: v.city || "",
      state: v.state || "",
      zipCode: v.zipCode || "",
      country: v.country || "India",
      branch: v.branch || "",
      vendorCode: v.vendorCode || "",
      empanelDate: v.empanelDate || "",
      vendorType: v.vendorType ? v.vendorType.split(",").map(s => s.trim()).filter(Boolean) : [],
      portfolioDocUrl: v.vendorDocUrl || "",
      website: v.website || "",
      socialMedia: safeJson(v.socialMedia, [""]),
      productServices: safeJson(v.productServices, [{ category: "", items: [""] }]),
      paymentDetails: v.paymentDetails || "",
      deliveryTerms: v.deliveryTerms || "",
      gstNumber: v.gstNumber || "",
      tanNumber: v.tanNumber || "",
      panNumber: v.panNumber || "",
      gstDocUrl: v.gstDocUrl || "",
      msmeDocUrl: v.msmeDocUrl || "",
      tanDocUrl: v.tanDocUrl || "",
      panDocUrl: v.panDocUrl || "",
      msmeRegistered: v.msmeNumber ? "Yes" : null,
      bankName: v.bankName || "",
      accountNumber: v.accountNumber || "",
      ifscCode: v.ifscCode || "",
      bankDetails: v.bankDetails || "",
      bankDocUrl: v.bankDocUrl || "",
    });
    setEditVendorId(v.id);
    setEditVendorStatus(v.status);
    setAddVendorPage(true);
  };

  const [engDocFile, setEngDocFile]       = useState(null);
  const [engDocUploading, setEngDocUploading] = useState(false);
  const [engInvoiceFiles, setEngInvoiceFiles]     = useState([]);
  const [engDeliveryFiles, setEngDeliveryFiles]   = useState([]);
  const [engInvoiceUploading, setEngInvoiceUploading] = useState(false);
  const [engDeliveryUploading, setEngDeliveryUploading] = useState(false);
  const [engDeliveredDate, setEngDeliveredDate]         = useState("");
  const [engDateSaving, setEngDateSaving]               = useState(false);
  const [engRemarks, setEngRemarks]                     = useState("");
  const [engRemarksSaving, setEngRemarksSaving]         = useState(false);
  const [siteRemarks, setSiteRemarks]                   = useState("");
  const [siteRemarksSaving, setSiteRemarksSaving]       = useState(false);
  // PR clarity flow — Procurement asks Site Team a question / Site Team replies
  const [prClarifyNote, setPrClarifyNote]               = useState("");
  const [prClarifySaving, setPrClarifySaving]           = useState(false);
  const [prReplyNote, setPrReplyNote]                   = useState("");
  const [prReplySaving, setPrReplySaving]               = useState(false);

  // ── Fetch data ──
  const fetchSeqRef = useRef(0);
  const fetchEntries = useCallback(async (silent = false) => {
    const seq = ++fetchSeqRef.current;
    if (!silent) setLoading(true);
    setError(null);
    try {
      // While the Yellow/Red(Stale) color filter is active, load every entry
      // matching the other filters in one page instead of just PAGE_SIZE, so
      // that client-side filter can be applied (and then re-paginated) across
      // the whole result set — see colorFilteredAll above.
      const params = showAll
        ? { page: 0, size: COLOR_FETCH_SIZE, sortBy, sortDir }
        : { page, size: PAGE_SIZE, sortBy, sortDir };
      if (search)              params.search      = search;
      if (statusF !== "ALL")   params.status      = statusF;
      if (approvalF !== "ALL") params.approval    = approvalF;
      if (projectF)            params.projectName = projectF;
      if (!isEngineer && raisedByF) params.raisedBy = raisedByF;
      if (dependencyF)         params.dependency  = dependencyF;
      if (dateFrom) params.dateFrom = dateFrom;
      if (dateTo)   params.dateTo   = dateTo;

      const res = isEngineer
        ? await api.getMyEntries(user.fullName || user.username, params)
        : await api.getEntries(params);

      if (fetchSeqRef.current !== seq) return; // stale response — a newer fetch is in flight
      if (res.success) {
        const d = res.data;
        setEntries(d.content);
        setTotal(d.totalElements);
        setTotalPages(d.totalPages);
        // "Total" must stay constant regardless of the active status filter (OPEN/CLOSED
        // toggle) — totalClosed/totalOpen are already status-filter-invariant counts,
        // unlike totalElements which shrinks to match whichever status is selected.
        setStats({ total: (d.totalClosed || 0) + (d.totalOpen || 0), closed: d.totalClosed, open: d.totalOpen, proceed: d.totalProceed, hold: d.totalHold, notApproved: d.totalNotApproved, dependencyCounts: d.dependencyCounts || {} });
      } else { setError(res.message); }
    } catch { if (fetchSeqRef.current === seq) setError("Cannot connect to backend. Make sure Spring Boot is running on port 8080."); }
    finally { if (fetchSeqRef.current === seq) setLoading(false); }
  }, [page, search, statusF, approvalF, projectF, raisedByF, dependencyF, dateFrom, dateTo, sortBy, sortDir, isEngineer, user, showAll]);

  const fetchProjects = useCallback(async () => {
    try { const r = await api.getProjects(); if (r.success) setProjects(r.data); } catch {}
  }, []);

  const fetchManagedProjects = useCallback(async () => {
    try {
      const [r, bs] = await Promise.all([api.getManagedProjects(), api.getBudgetSummary()]);
      if (r.success) setManagedProjects(r.data);
      if (bs.success) setBudgetSummary(bs.data || {});
    } catch {}
  }, []);

  const fetchUsers = useCallback(async () => {
    try { const r = await api.getUsers(); if (r.success) setAllUsers(r.data); } catch {}
  }, []);

  // ── Notification badges: pending-approval counts for the current role ──
  const fetchPendingCounts = useCallback(async () => {
    try {
      if (isAdmin || isOH || isVP || isCeo) {
        const r = await api.getPending();
        if (r.success) setPendingOHCount(r.data.length);
      }
      if (isVP) {
        const [docs, vendors] = await Promise.all([api.getPendingDocApprovals(), api.getPendingVendors()]);
        if (docs.success)    setPendingDocCount(countPendingDocItems(docs.data));
        try { const cl = await api.getPendingClosures(); if (cl.success) setPendingClosures(cl.data); } catch {}
        if (vendors.success) setPendingVendorCount(vendors.data.length);
      } else if (isAdmin) {
        const vendors = await api.getPendingVendors();
        if (vendors.success) setPendingVendorCount(vendors.data.length);
      }
    } catch {}
  }, [isAdmin, isOH, isVP, isCeo]);

  useEffect(() => { fetchEntries(); }, [fetchEntries]);
  useEffect(() => { fetchPendingCounts(); }, [fetchPendingCounts]);
  useEffect(() => { fetchProjects(); }, [fetchProjects]);
  // Sync engineer's delivered-date and remarks when the document modal opens on a new entry
  useEffect(() => {
    if (docModal?.entry) {
      setEngDeliveredDate(docModal.entry.deliveredDate || "");
      setEngRemarks(docModal.entry.remarks || "");
      setSiteRemarks("");
    }
  }, [docModal?.entry?.id]);
  useEffect(() => { fetchManagedProjects(); }, [fetchManagedProjects]);
  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  // Auto-refresh entries when user returns to this tab (catches VP approval from another session)
  useEffect(() => {
    const onFocus = () => { fetchEntries(); fetchPendingCounts(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [fetchEntries, fetchPendingCounts]);

  // Track whether user is actively editing — skip silent refresh during edits
  const editingRef = useRef(false);
  useEffect(() => {
    editingRef.current = !!(
      createModal || editingEntry || approvalModal || assignModal ||
      userMgmtModal || projectMgmtModal || addVendorPage || docEditMode
    );
  }, [createModal, editingEntry, approvalModal, assignModal, userMgmtModal, projectMgmtModal, addVendorPage, docEditMode]);

  // SSE — server pushes an event whenever any entry changes; client silently re-fetches
  useEffect(() => {
    if (!BACKEND_BASE) return;
    let es;
    let retryDelay = 3000;
    let retryTimer;
    const connect = () => {
      es = new EventSource(`${BACKEND_BASE}/api/v1/pwj/events`);
      es.addEventListener("update", () => {
        retryDelay = 3000; // reset backoff on successful message
        if (!document.hidden && !editingRef.current) { fetchEntries(true); fetchPendingCounts(); }
      });
      es.addEventListener("ping", () => { retryDelay = 3000; }); // heartbeat resets backoff
      es.onerror = () => {
        es.close();
        retryTimer = setTimeout(() => {
          retryDelay = Math.min(retryDelay * 2, 30000); // cap at 30 s
          connect();
        }, retryDelay);
      };
    };
    connect();
    return () => { es && es.close(); clearTimeout(retryTimer); };
  }, [fetchEntries, fetchPendingCounts]);

  // Fallback poll every 60 s — catches missed SSE events (tab backgrounded, network blip)
  useEffect(() => {
    const interval = setInterval(() => {
      if (!document.hidden && !editingRef.current) { fetchEntries(true); fetchPendingCounts(); }
    }, 60000);
    return () => clearInterval(interval);
  }, [fetchEntries, fetchPendingCounts]);

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => { setPage(0); fetchEntries(); }, 400);
    return () => clearTimeout(t);
  }, [search]);

  // ── Payment requests (PO / WO): engineer raises → allocated procurement person approves → Send for Payment ──
  const loadPaymentRequests = useCallback(async () => {
    if (!user?.username) return;
    setPaymentRequests(await api.getPaymentRequests(user.username));
  }, [user?.username]);
  useEffect(() => { if (mainTab === "entries" || mainTab === "home") loadPaymentRequests(); }, [mainTab, entries, loadPaymentRequests]);
  const isRaiserOf = (row) => !!row?.raisedBy && [user?.fullName, user?.username].filter(Boolean).some(n => n.toLowerCase() === row.raisedBy.toLowerCase());
  const payReqsFor = (rowId) => paymentRequests.filter(p => p.pwjEntryId === rowId);
  const payReqsToDecide = paymentRequests.filter(p => p.status === "PENDING" && p.canDecide);
  // Everything waiting on this user in Procurement — OH approvals, VP closure / doc approvals, payment requests to decide.
  const procurementPending = pendingOHCount + pendingClosures.length + pendingDocCount + payReqsToDecide.length;
  const fmtRupee = (v) => "₹" + Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const decidePayReq = async (p, action) => {
    let body = { username: user?.username };
    if (action === "approve") {
      if (!window.confirm(`Approve the payment request of ${fmtRupee(p.amount)} from ${p.requestedByName}? It then goes to Accounts → Weekly Payments.`)) return;
    } else if (action === "reject") {
      const remark = window.prompt(`Reason for rejecting ${p.requestedByName}'s payment request of ${fmtRupee(p.amount)}:`);
      if (remark === null) return;
      if (!remark.trim()) { showToast("Enter a reason for rejecting", "error"); return; }
      body = { ...body, remark: remark.trim() };
    } else if (!window.confirm("Withdraw this payment request?")) return;
    const r = await api.decidePaymentRequest(p.id, action, body);
    if (r.success) {
      showToast(action === "approve" ? "Approved — sent to Accounts ✅" : action === "reject" ? "Payment request rejected" : "Payment request withdrawn");
      loadPaymentRequests();
      fetchEntries(true);
    } else showToast(r.message, "error");
  };

  const showToast = (msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3200);
  };

  // ── Approval submit ──
  const submitApproval = async () => {
    if (isOH && approvalForm.approvalStatus !== "PROCEED" && !approvalForm.comment.trim()) {
      showToast("Remarks are mandatory when not approving", "error"); return;
    }
    setApprovalLoading(true);
    try {
      const res = await api.updateApproval(approvalModal.entry.id, approvalForm);
      if (res.success) {
        showToast(`Entry #${approvalModal.entry.id} updated to ${res.data.approvalStatus}`);
        setApprovalModal(null);
        fetchEntries();
        // Refresh pending list so approved entry disappears immediately
        api.getPending().then(r => { if (r.success) { setPendingList(r.data); setPendingOHCount(r.data.length); } });
      } else { showToast(res.message, "error"); }
    } catch { showToast("Failed to update approval", "error"); }
    finally { setApprovalLoading(false); }
  };

  // ── Operations module: open the New PWJ Entry modal pre-filled from
  //    selected BOQ rows. Reuses the exact same create-entry flow (createForm
  //    state → submitCreate → api.createEntry) as the "New Entry" button, just
  //    with values handed in instead of blank, so the resulting entry behaves
  //    identically to one typed in by hand.
  const boqTimerRef = useRef(null);
  const boqCacheRef = useRef({});
  const [boqLookup, setBoqLookup] = useState("");

  // Typing BOQ codes (e.g. "4A" or "4A, 4B") on the PR form pulls their description,
  // unit and quantity from the project's stored BOQ, so nothing is retyped by hand.
  const autofillFromBoq = async (codesStr, projectName) => {
    setBoqLookup("");
    const codes = String(codesStr || "").split(/[,;\s]+/).filter(Boolean).map(c => c.toLowerCase());
    if (!codes.length) return;
    const proj = managedProjects.find(p => p.name === projectName);
    if (!proj) { setBoqLookup("Select the project first to fetch the BOQ description."); return; }
    if (!proj.boqDocUrl) { setBoqLookup("No BOQ uploaded for this project."); return; }
    try {
      let groups = boqCacheRef.current[proj.boqDocUrl];
      if (!groups) { groups = await loadBoqGroups(proj.boqDocUrl); boqCacheRef.current[proj.boqDocUrl] = groups; }
      const picked = [], missing = [];
      codes.forEach(c => {
        const g = groups.find(x => x.label.toLowerCase() === c);
        if (!g) { missing.push(c.toUpperCase()); return; }
        if (!picked.includes(g)) picked.push(g);
        if (/^\d+$/.test(c)) groups.forEach(x => { if (new RegExp(`^${c}[a-z]$`, "i").test(x.label) && !picked.includes(x)) picked.push(x); });
      });
      if (!picked.length) { setBoqLookup(`BOQ item ${missing.join(", ")} not found in this project's BOQ.`); return; }
      // Keep the total requested across PRs within the BOQ quantity: only the balance can be requested.
      const requestedMap = await loadBoqRequested(projectName).catch(() => ({}));
      const own = editingEntry ? computeBoqRequested([editingEntry]) : {};
      const withBal = picked.map(g => {
        if (g.qty == null || !Number.isFinite(Number(g.qty))) return { g, bal: null };
        return { g, bal: Math.max(0, roundQty(g.qty - (requestedMap[g.label] || 0) + (own[g.label] || 0))) };
      });
      const usable = withBal.filter(x => x.bal !== 0);
      const full = withBal.filter(x => x.bal === 0).map(x => x.g.label);
      if (!usable.length) { setBoqLookup(`BOQ ${full.join(", ")} already fully requested in earlier PRs — nothing left to raise.`); return; }
      const sized = usable.map(({ g, bal }) => (bal == null ? g : { ...g, qty: bal }));
      const items = sized.map(boqGroupToItem);
      const specification = sized.map(boqSpecLine).filter(Boolean).join("\n");
      const first = items[0].item;
      const units = [...new Set(items.map(i => i.unit).filter(Boolean))];
      const sumOk = units.length === 1 && items.every(i => i.qty != null);
      const boqAllocations = JSON.stringify(sized.filter(g => g.qty != null && Number.isFinite(Number(g.qty))).map(g => ({ label: g.label, qty: Number(g.qty), unit: g.unit || "" })));
      setCreateForm(f => ({
        ...f,
        materialRequired: (items.length > 1 ? `${first} (+${items.length - 1} more)` : first).slice(0, 280),
        specification,
        unit: sumOk ? units[0] : f.unit,
        quantity: sumOk ? String(items.reduce((a, i) => a + i.qty, 0)) : f.quantity,
        boqAllocations,
        // When editing an existing PR keep whatever is already in its docData.
        docData: JSON.stringify({ ...(editingEntry ? (() => { try { return JSON.parse(editingEntry.docData || "{}"); } catch { return {}; } })() : {}), boqItems: items, boqSpec: specification }),
      }));
      const capped = usable.filter(x => x.bal != null && x.bal < Number(x.g.qty)).map(x => `${x.g.label} (${x.bal} left)`);
      setBoqLookup(`✓ Filled from BOQ: ${usable.map(x => x.g.label).join(", ")}${capped.length ? ` · quantity limited to the balance: ${capped.join(", ")}` : ""}${full.length ? ` · already fully requested, skipped: ${full.join(", ")}` : ""}${missing.length ? ` · not found: ${missing.join(", ")}` : ""}`);
    } catch { setBoqLookup("Could not read the project's BOQ."); }
  };

  const handleCreateFromBOQ = (prefill) => {
    setBoqLookup("");
    setEditingEntry(null);
    setCreateForm({
      raisedBy: user.fullName || user.username, onBehalf: "",
      projectName: "", boqNo: "", materialRequired: "", specification: "", brand: "",
      unit: "", quantity: "", vendor: "", pwjType: "", approvalStatus: "PROCEED", status: "OPEN",
      visibility: "PRIVATE", sharedWithEngineers: [],
      ...prefill,
    });
    setCreateModal(true);
    fetchManagedProjects();
  };

  // ── Create / Edit submit ──
  const submitCreate = async () => {
    if (!createForm.projectName || !createForm.materialRequired || !createForm.specification) {
      showToast("Project, Material and Specification are required", "error"); return;
    }
    if (!createForm.unit || !createForm.quantity || !createForm.dateOfRequirement) {
      showToast("Unit, Quantity and Date of Requirement are required", "error"); return;
    }
    // Past dates can't be picked for a new requirement; an existing entry may keep its original date.
    if (createForm.dateOfRequirement < new Date().toLocaleDateString("en-CA") && !(editingEntry && editingEntry.dateOfRequirement === createForm.dateOfRequirement)) {
      showToast("Date of Requirement can't be in the past", "error"); return;
    }
    // BOQ quantity guard: this PR can't ask for more than the BOQ balance recorded for its BOQ item(s).
    let boqAlloc = null;
    try { boqAlloc = createForm.boqAllocations ? JSON.parse(createForm.boqAllocations) : null; } catch { boqAlloc = null; }
    if (Array.isArray(boqAlloc)) {
      const wanted = new Set(String(createForm.boqNo || "").split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean));
      boqAlloc = boqAlloc.filter(a => a.additional || wanted.has(String(a.label).toLowerCase()));   // the BOQ No was edited by hand → drop what no longer applies
      const allowed = boqAlloc.reduce((t, a) => t + Number(a.qty || 0), 0);
      const qty = parseFloat(createForm.quantity);
      if (boqAlloc.length && qty > allowed + 0.0005) {
        showToast(`Quantity ${qty} is more than the BOQ balance (${roundQty(allowed)}) for ${boqAlloc.map(a => a.label).join(", ")}`, "error"); return;
      }
      if (boqAlloc.length === 1 && !boqAlloc[0].additional && qty > 0) boqAlloc = [{ ...boqAlloc[0], qty }];   // a lower quantity frees the rest for later PRs
    }
    setCreateLoading(true);
    try {
      const userName = user.fullName || user.username;
      const canOnBehalf = isVP || isOH || isAdmin || isProcurement;
      const isOnBehalf = canOnBehalf && !!createForm.onBehalf;
      const effectiveRaisedBy = isOnBehalf ? createForm.onBehalf : userName;
      const { onBehalf, ...formData } = createForm;
      const body = { ...formData, raisedBy: effectiveRaisedBy, raisedByProxy: isOnBehalf ? userName : null, quantity: createForm.quantity ? parseFloat(createForm.quantity) : null,
        boqAllocations: Array.isArray(boqAlloc) && boqAlloc.length ? JSON.stringify(boqAlloc) : undefined };
      if (editingEntry) {
        // Update existing entry
        const res = await api.updateEntry(editingEntry.id, { ...body, approvalStatus: editingEntry.approvalStatus, status: editingEntry.status, pwjIssued: editingEntry.pwjIssued });
        if (res.success) {
          showToast("Entry updated!");
          setCreateModal(false);
          setEditingEntry(null);
          setEntries(prev => prev.map(e => e.id === editingEntry.id ? res.data : e));
        } else showToast(res.message, "error");
      } else {
        // Create new entry
        const res = await api.createEntry(body, effectiveRaisedBy);
        if (res.success) {
          showToast("Entry created!");
          setCreateModal(false);
          setEntries(prev => [{ ...res.data, dependency: res.data.dependency || "OH Approval" }, ...prev]);
          setTotal(t => t + 1);
          fetchProjects();
        } else showToast(res.message, "error");
      }
    } catch { showToast(editingEntry ? "Update failed" : "Create failed", "error"); }
    finally { setCreateLoading(false); }
  };

  // ── Open edit form for engineer ──
  const openEditEntry = (row) => {
    setCreateForm({
      raisedBy: row.raisedBy || "",
      projectName: row.projectName || "",
      boqNo: row.boqNo || "",
      materialRequired: row.materialRequired || "",
      specification: row.specification || "",
      brand: row.brand || "",
      unit: row.unit || "",
      quantity: row.quantity != null ? String(row.quantity) : "",
      dateOfRequirement: row.dateOfRequirement || "",
      imageReference: row.imageReference || "",
      dependency: row.dependency || "",
      remarks: row.remarks || "",
      vendor: row.vendor || "",
      pwjType: row.pwjType || "",
      approvalStatus: row.approvalStatus || "NOT_APPROVED",
      status: row.status || "OPEN",
      visibility: row.visibility || "PRIVATE",
      sharedWithEngineers: row.sharedWithEngineers ? Array.from(row.sharedWithEngineers) : [],
    });
    setEditingEntry(row);
    setCreateModal(true);
  };

  // ── Export CSV ──
  const exportCSV = async () => {
    showToast("Preparing export…");
    try {
      const params = {};
      if (search)            params.search      = search;
      if (statusF !== "ALL") params.status      = statusF;
      if (approvalF !== "ALL") params.approval  = approvalF;
      if (projectF)          params.projectName = projectF;

      const res = await api.getAllEntries(params);
      if (!res.success) { showToast("Export failed", "error"); return; }

      const rows = res.data.content;
      const headers = ["ID","Date","Raised By","Project","BOQ No","Material","Specification","Brand","Unit","Quantity","Date of Requirement","Vendor","PWJ Issued","Approval Status","Status","Delivered Date","Remarks","Approved By","Approved At","Approval Comment"];
      const escape  = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const csv = [
        headers.join(","),
        ...rows.map(r => [
          r.id, fmtDate(r.timestamp), r.raisedBy, r.projectName,
          r.boqNo, r.materialRequired, r.specification, r.brand, r.unit,
          r.quantity, fmtDate(r.dateOfRequirement), r.vendor,
          r.pwjIssued ? "Yes" : "No", r.approvalStatus, r.status,
          fmtDate(r.deliveredDate), r.remarks, r.approvedBy,
          fmtDate(r.approvedAt), r.approvalComment,
        ].map(escape).join(","))
      ].join("\n");

      const blob = new Blob([csv], { type: "text/csv" });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement("a");
      a.href     = url;
      a.download = `pwj-export-${new Date().toISOString().substring(0,10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported ${rows.length} entries`);
    } catch { showToast("Export failed", "error"); }
  };

  // ── Auto-sync combined bankDetails whenever individual fields change ──
  useEffect(() => {
    if (!vendorModal) return;
    const { bankName, accountNumber, ifscCode } = vendorForm;
    if (!bankName && !accountNumber && !ifscCode) return;
    const combined = [
      bankName,
      accountNumber && `A/c No: ${accountNumber}`,
      ifscCode      && `IFSC: ${ifscCode}`,
    ].filter(Boolean).join(" | ");
    setVendorForm(f => ({ ...f, bankDetails: combined }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendorForm.bankName, vendorForm.accountNumber, vendorForm.ifscCode, vendorModal]);

  // ── Run OCR on a file (shared by auto-trigger and re-process button) ──
  const runVendorOcr = async (file) => {
    if (!file) return;
    setVendorOcrLoading(true);
    setVendorOcrProgress(0);
    try {
      const extracted = await ocrExtractBankFields(file, (pct) => setVendorOcrProgress(pct));
      const hasData = extracted.bankName || extracted.accountNumber || extracted.ifscCode;
      console.log("[OCR] extracted fields:", extracted);
      setVendorForm(f => ({
        ...f,
        bankName:      extracted.bankName      || f.bankName,
        accountNumber: extracted.accountNumber || f.accountNumber,
        ifscCode:      extracted.ifscCode      || f.ifscCode,
        bankDetails:   extracted.bankDetails   || f.bankDetails,
      }));
      if (hasData) {
        showToast("Bank details extracted ✅");
      } else {
        showToast("OCR ran but no bank fields found — check console or fill manually", "error");
      }
    } catch (err) {
      console.error("[OCR error]", err);
      const msg = err?.message || "";
      if (/rate|limit|quota|exceed/i.test(msg)) {
        showToast("OCR rate limit reached — try again in a minute", "error");
      } else if (/too large|file size/i.test(msg)) {
        showToast("Image too large — resize below 1MB and re-process", "error");
      } else {
        showToast(`OCR failed: ${msg || "fill fields manually"}`, "error");
      }
    } finally {
      setVendorOcrLoading(false);
      setVendorOcrProgress(0);
    }
  };

  // ── File picked → store + auto-run OCR ──
  const handleVendorDoc = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setVendorDocFile(file);
    setVendorDocPreview(URL.createObjectURL(file));
    runVendorOcr(file);
  };

  // ── Create vendor ──
  const VENDOR_FORM_RESET = {
    name: "", gstNumber: "", ratings: 0, contactPerson: "", phoneNumber: "", email: "", category: "", tags: "",
    vendorCode: "", website: "", currency: "INR", language: "", country: "India", state: "", city: "", zipCode: "", street: "",
    bankName: "", accountNumber: "", ifscCode: "", bankDetails: "", paymentDetails: "", deliveryTerms: "", joiningDate: "",
    sameAddressForBillingShipping: false, contacts: [],
    maximumReturnDays: "", returnFees: "", listVendorPolicies: "", vendorPaysReturnShipping: false,
  };

  const submitVendor = async () => {
    if (!vendorForm.name.trim()) { showToast("Vendor name is required", "error"); return; }
    setVendorLoading(true);
    try {
      const f = vendorForm;
      const payload = {
        name: f.name.trim(),
        ...(f.gstNumber       && { gstNumber:       f.gstNumber.trim() }),
        ...(f.ratings         && { ratings:          f.ratings }),
        ...(f.contactPerson   && { contactPerson:    f.contactPerson.trim() }),
        ...(f.phoneNumber     && { phoneNumber:      f.phoneNumber.trim() }),
        ...(f.email           && { email:            f.email.trim() }),
        ...(f.category        && { category:         f.category.trim() }),
        ...(f.tags            && { tags:             f.tags.trim() }),
        ...(f.vendorCode      && { vendorCode:       f.vendorCode.trim() }),
        ...(f.website         && { website:          f.website.trim() }),
        ...(f.currency        && { currency:         f.currency }),
        ...(f.language        && { language:         f.language.trim() }),
        ...(f.country         && { country:          f.country.trim() }),
        ...(f.state           && { state:            f.state.trim() }),
        ...(f.city            && { city:             f.city.trim() }),
        ...(f.zipCode         && { zipCode:          f.zipCode.trim() }),
        ...(f.street          && { street:           f.street.trim() }),
        ...(f.bankName        && { bankName:         f.bankName.trim() }),
        ...(f.accountNumber   && { accountNumber:    f.accountNumber.trim() }),
        ...(f.ifscCode        && { ifscCode:         f.ifscCode.trim() }),
        ...(f.bankDetails     && { bankDetails:      f.bankDetails.trim() }),
        ...(f.paymentDetails  && { paymentDetails:   f.paymentDetails.trim() }),
        ...(f.deliveryTerms   && { deliveryTerms:    f.deliveryTerms.trim() }),
        ...(f.joiningDate     && { joiningDate:      f.joiningDate }),
        sameAddressForBillingShipping: f.sameAddressForBillingShipping,
        ...(f.contacts.length && { contacts:         f.contacts.filter(c => c.personName || c.contactNumber) }),
        ...(f.maximumReturnDays && { maximumReturnDays: f.maximumReturnDays }),
        ...(f.returnFees      && { returnFees:       f.returnFees.trim() }),
        ...(f.listVendorPolicies && { listVendorPolicies: f.listVendorPolicies.trim() }),
        vendorPaysReturnShipping: f.vendorPaysReturnShipping,
      };
      const res = await api.createVendor(payload);
      if (res.success) {
        showToast(`Vendor "${res.data.name}" added — pending VP approval`);
        setVendorModal(false);
        setVendorForm(VENDOR_FORM_RESET);
        setVendorSec({ details: true, profile: true, contacts: true, bank: true, policies: true });
        setVendorDocFile(null);
        setVendorDocPreview(null);
        setAllVendorsStatus([]);
        if (mainTab === "vendors") { setVpLoading(true); api.getAllVendorsWithStatus().then(r => { if (r.success) setAllVendorsStatus(r.data); }).finally(() => setVpLoading(false)); }
      } else { showToast(res.message, "error"); }
    } catch { showToast("Failed to add vendor", "error"); }
    finally { setVendorLoading(false); }
  };

  // ── Load vendors for Vendors tab ──
  const loadVendorsTab = async () => {
    setVpLoading(true);
    try {
      const r = await api.getAllVendorsWithStatus();
      if (r.success) setAllVendorsStatus(r.data);
    } catch {}
    finally { setVpLoading(false); }
  };

  // ── VP vendor approvals ──

  // ── Assign Vendor / PWJ Type ──
  const openAssign = async (row) => {
    try {
      const r = await api.getApprovedVendors();
      if (r.success) setApprovedVendors(r.data);
    } catch {}
    let vendorList = row.vendor ? [row.vendor] : [""];
    let vendorLocked = [false];
    try {
      const parsed = JSON.parse(row.docData || "{}");
      if (parsed.multiVendor && Array.isArray(parsed.docs) && parsed.docs.length > 0) {
        vendorList = parsed.docs.map(d => d.vendor || "");
        vendorLocked = parsed.docs.map(d => d.docStatus === "VP_APPROVED");
      } else if (row.docStatus === "VP_APPROVED") {
        vendorLocked = [true];
      }
    } catch {}
    setAssignForm({ vendors: vendorList, pwjType: row.pwjType || "" });
    setAssignVendorSearches(vendorList.map(() => ""));
    setShowAssignVendorDrops(vendorList.map(() => false));
    setAssignVendorLocked(vendorLocked);
    setAssignModal(row);
  };

  // Normalizes an entry's docData into an array of per-vendor sub-docs — even
  // when it's still a flat single-vendor doc (not yet multiVendor) — so a
  // vendor's existing items/rates/docNumber/docStatus can be found/preserved
  // by name or index regardless of shape.
  const parseExistingDocs = (entry) => {
    try {
      const parsed = JSON.parse(entry.docData || "{}");
      if (parsed.multiVendor && Array.isArray(parsed.docs)) return parsed.docs;
      // A flat single-vendor doc has no per-doc docStatus of its own (that
      // lived at the entry level) — carry it over so this synthetic wrapper
      // doesn't read back as "DRAFT" once treated as a multi-doc array.
      if (entry.vendor && Object.keys(parsed).length > 0) return [{ ...parsed, vendor: entry.vendor, docStatus: parsed.docStatus || entry.docStatus }];
    } catch {}
    return [];
  };

  // "PO-2627-0162" + existing additional POs under it → "...0162A", then
  // "...0162B", etc. — skips any letter already in use.
  const nextAdditionalPoNumber = (baseNumber, existingDocs) => {
    if (!baseNumber) return null;
    const used = new Set(
      (existingDocs || [])
        .map(d => d.docNumber || "")
        .filter(n => n.length === baseNumber.length + 1 && n.startsWith(baseNumber))
        .map(n => n.slice(-1).toUpperCase())
    );
    for (let i = 0; i < 26; i++) {
      const letter = String.fromCharCode(65 + i);
      if (!used.has(letter)) return baseNumber + letter;
    }
    return baseNumber + "X";
  };

  // Additional PO under an already-issued entry: no vendor picker — the new
  // PO reuses the original's vendor/terms/items as a starting template (qty
  // reset to 0 for the user to fill in) and gets the original's doc number
  // plus the next free letter. Saved immediately; no Assign modal involved.
  const addAdditionalPO = async (entry) => {
    const existingDocs = parseExistingDocs(entry);
    const original = existingDocs[0];
    if (!original) { showToast("No existing PO found to copy from", "error"); return; }
    const baseNumber = original.docNumber || entry.docNumber;
    const newDoc = {
      ...original,
      // Rate always comes from the original base PO's items — qty is the
      // only thing reset to 0 so the new PO starts from the base pricing.
      items: (original.items || []).map(it => ({ ...it, rate: it.rate, qty: "0" })),
      docNumber: nextAdditionalPoNumber(baseNumber, existingDocs),
      docStatus: "DRAFT",
      vpApprovedAt: null,
      revokeReason: undefined,
      vendorInvoices: [],
      deliveryDocs: [],
    };
    const updatedDocs = [...existingDocs, newDoc];
    let parsedTop = {};
    try { parsedTop = JSON.parse(entry.docData || "{}"); } catch {}
    const newDocData = JSON.stringify({ ...parsedTop, multiVendor: true, docs: updatedDocs });
    try {
      const r = await api.procurementUpdate(entry.id, { docData: newDocData });
      if (r.success) {
        const updated = { ...entry, ...r.data };
        showToast("Additional PO created — set quantities and continue ✅");
        setDocModal({ entry: updated, vendor: null });
        setDocViewIndex(updatedDocs.length - 1);
        setDocEditMode(false);
        fetchEntries();
      } else showToast(r.message || "Failed to create additional PO", "error");
    } catch { showToast("Network error", "error"); }
  };

  const submitAssign = async () => {
    if (!assignModal) return;
    setAssignLoading(true);
    try {
      const vendors = assignForm.vendors.filter(v => v.trim());
      const firstVendor = vendors[0] || null;
      const existingDocs = parseExistingDocs(assignModal);
      const findExistingDoc = (v, i) => existingDocs.find(d => d.vendor === v) || existingDocs[i];
      let docData = null;
      // Keep the clubbing link (top-level clubbedEntryIds in docData) when turning a clubbed PR multi-vendor.
      let clubbedTop = [];
      try { clubbedTop = JSON.parse(assignModal.docData || "{}").clubbedEntryIds || []; } catch {}
      if (vendors.length > 1) {
        docData = JSON.stringify({
          multiVendor: true,
          ...(clubbedTop.length ? { clubbedEntryIds: clubbedTop } : {}),
          docs: vendors.map((v, i) => ({
            ...(findExistingDoc(v, i) || { items: [{ item: "", unit: "", qty: "", rate: "" }] }),
            vendor: v,
          }))
        });
      } else if (existingDocs.length > 0) {
        // Collapsing from multi-vendor back to a single vendor: keep that vendor's
        // previously entered items/rates instead of silently discarding docData.
        const survivor = (firstVendor && findExistingDoc(firstVendor, 0)) || existingDocs[0];
        const { vendor, docStatus, ...rest } = survivor;
        docData = JSON.stringify({ ...rest, ...(clubbedTop.length ? { clubbedEntryIds: clubbedTop } : {}) });
      }
      const r = await api.procurementUpdate(assignModal.id, {
        vendor:  firstVendor,
        pwjType: assignForm.pwjType || null,
        ...(docData ? { docData } : {}),
      });
      if (r.success) {
        const updatedEntry = { ...assignModal, vendor: firstVendor, pwjType: assignForm.pwjType, ...(docData ? { docData } : {}) };
        showToast("Vendor & PWJ Type assigned ✅");
        setAssignModal(null);
        fetchEntries();
        if (assignForm.pwjType) openDocModal(updatedEntry);
      } else showToast(r.message || "Update failed", "error");
    } catch { showToast("Network error", "error"); }
    finally { setAssignLoading(false); }
  };

  // ── Document generation ──
  const openDocModal = async (row) => {
    setDocModal({ entry: row, vendor: null });
    setDocViewIndex(0);
    setDocEditMode(false);
    if (!allUsers.length) {
      try { const ur = await api.getUsers(); if (ur.success) setAllUsers(ur.data); } catch {}
    }
    try { const r = await api.getApprovedVendors(); if (r.success) setApprovedVendors(r.data); } catch {}
    if (row.vendor) {
      try {
        const r = await api.getVendorByName(row.vendor);
        if (r.success) setDocModal({ entry: row, vendor: r.data });
      } catch {}
    }
  };

  const sendDocForApproval = async () => {
    if (!docModal) return;
    setDocLoading(true);
    try {
      const e = docModal.entry;
      let parsed = null;
      try { parsed = JSON.parse(e.docData || "{}"); } catch {}
      const isMulti = parsed?.multiVendor && Array.isArray(parsed.docs);

      const itemsToCheck = isMulti ? (parsed.docs[docViewIndex]?.items || []) : parseDocData(e).items;
      const itemError = findEmptyItemFieldError(itemsToCheck);
      if (itemError) { showToast(itemError, "error"); return; }
      const completionVal = isMulti ? parsed.docs[docViewIndex]?.completionDate : parseDocData(e).completionDate;
      if (!completionVal) { showToast(`Enter the ${e.pwjType === "PO" ? "Date of Supply" : "Date of Completion"} before sending for approval`, "error"); return; }
      if (!hasPaymentStage(isMulti ? parsed.docs[docViewIndex] : parseDocData(e))) { showToast(PAYMENT_STAGE_MSG, "error"); return; }

      if (isMulti) {
        // Update only the current sub-doc's status in docData
        const docs = parsed.docs.map((d, i) =>
          i === docViewIndex ? { ...d, docStatus: "PENDING_VP_APPROVAL" } : d
        );
        const updatedDocData = JSON.stringify({ ...parsed, docs });
        // Save docData + set entry-level to PENDING_VP_APPROVAL (so it appears in VP queue)
        const saveR = await api.updateEntry(e.id, {
          raisedBy: e.raisedBy, projectName: e.projectName,
          approvalStatus: e.approvalStatus, status: e.status,
          boqNo: e.boqNo, materialRequired: e.materialRequired,
          vendor: e.vendor, pwjType: e.pwjType, pwjIssued: e.pwjIssued,
          docData: updatedDocData, docNumber: e.docNumber || null,
        });
        if (!saveR.success) { showToast(saveR.message || "Failed", "error"); return; }
        // Also update entry-level docStatus via submitDoc (idempotent — safe to call multiple times)
        await api.submitDoc(e.id);
        // Clubbed secondary PRs move in lockstep with the entry's overall doc lifecycle,
        // regardless of which sub-doc (base PO or an Additional PO) triggered this submit.
        const clubbedIds = parsed?.clubbedEntryIds || [];
        for (const linkedId of clubbedIds) await api.submitDoc(linkedId);
        if (clubbedIds.length > 0) await fetchEntries();
        const updated = { ...e, docData: updatedDocData, docStatus: "PENDING_VP_APPROVAL", dependency: "VP Approval" };
        setDocModal(m => ({ ...m, entry: updated }));
        setEntries(es => es.map(en => en.id === e.id ? updated : en));
        showToast(`PO ${docViewIndex + 1} (${docs[docViewIndex].vendor}) sent for VP approval ✅${clubbedIds.length > 0 ? ` (+ ${clubbedIds.length} clubbed entr${clubbedIds.length > 1 ? "ies" : "y"})` : ""}`);
      } else {
        const r = await api.submitDoc(e.id);
        if (r.success) {
          // Also submit any clubbed secondary entries so they all show PENDING_VP_APPROVAL
          const clubbedIds = parsed?.clubbedEntryIds || [];
          for (const linkedId of clubbedIds) {
            await api.submitDoc(linkedId);
          }
          if (clubbedIds.length > 0) await fetchEntries();
          else setEntries(es => es.map(en => en.id === e.id ? { ...en, docStatus: r.data.docStatus, docNumber: r.data.docNumber, dependency: r.data.dependency } : en));
          showToast(`${r.data.docNumber} sent for VP approval ✅${clubbedIds.length > 0 ? ` (+ ${clubbedIds.length} clubbed entr${clubbedIds.length > 1 ? "ies" : "y"})` : ""}`);
          setDocModal(null);
        } else showToast(r.message || "Failed", "error");
      }
    } catch { showToast("Network error", "error"); }
    finally { setDocLoading(false); }
  };

  const startDocEdit = async () => {
    try { const r = await api.getApprovedVendors(); if (r.success) setApprovedVendors(r.data); } catch {}
    const e = docModal.entry;
    const v = docModal.vendor;
    const ru = allUsers.find(u => u.fullName === e.raisedBy || u.username === e.raisedBy) || null;
    const proj = managedProjects.find(p => p.name === e.projectName) || null;
    // For multi-vendor: load the active sub-doc's data so each vendor's items are independent
    let parsedFull = null;
    try { parsedFull = JSON.parse(e.docData || "{}"); } catch {}
    const isMultiEdit = parsedFull?.multiVendor && Array.isArray(parsedFull.docs);
    const sourceEntry = isMultiEdit
      ? { ...e, vendor: parsedFull.docs[docViewIndex]?.vendor, docData: JSON.stringify(parsedFull.docs[docViewIndex] || {}) }
      : e;
    const data = parseDocData(sourceEntry);
    const autoDocNum = autoDocNumber(e);
    const msmeVal = v?.msmeNumber === "MSME-REGISTERED" ? "Registered" : v?.msmeNumber || "";
    const raisedByContact = [ru?.fullName || e.raisedBy, ru?.phone].filter(Boolean).join("\n");
    const autoAddr1 = v?.street || "";
    const autoAddr2 = [v?.city, v?.state, v?.zipCode].filter(Boolean).join(", ");
    setDocEditForm({
      ...JSON.parse(JSON.stringify(data)),
      // data.docNumber (the sub-doc's own number, e.g. an Additional PO's
      // "...0004A") must win over e.docNumber — the entry's top-level field,
      // which only ever holds the original/base PO's number. Falling back to
      // e.docNumber only applies to a flat single-doc entry with no per-doc
      // docNumber of its own yet.
      docNumber:       data.docNumber || e.docNumber || autoDocNum,
      gstNumber:       data.gstNumber       || v?.gstNumber || "",
      panNumber:       data.panNumber       || v?.panNumber || "",
      msme:            data.msme            || msmeVal,
      kindAttn:        data.kindAttn        || [v?.contactPerson, v?.phoneNumber].filter(Boolean).join(" · ") || "",
      contactDetails:  data.contactDetails  || raisedByContact,
      vendorAddress1:  data.vendorAddress1  || autoAddr1,
      vendorAddress2:  data.vendorAddress2  || autoAddr2,
      deliveryAddress: data.deliveryAddress || proj?.clientAddress || "",
    });
    setDocEditMode(true);
  };

  const splitAndCreatePOs = async () => {
    if (!docModal) return;
    setDocSaving(true);
    try {
      const e = docModal.entry;
      // Group items by vendor
      const groups = {};
      for (const item of (docEditForm.items || [])) {
        const v = (item.vendor || "").trim() || "__unassigned__";
        if (!groups[v]) groups[v] = [];
        groups[v].push(item);
      }
      const vendorKeys = Object.keys(groups).filter(v => v !== "__unassigned__");
      if (vendorKeys.length < 2) { showToast("Need at least 2 vendors to split", "error"); return; }

      // Build multi-vendor docs structure — stored in the SAME entry
      const docs = vendorKeys.map(vendor => ({
        vendor,
        items: groups[vendor],
        cgstPct: docEditForm.cgstPct || "0",
        sgstPct: docEditForm.sgstPct || "0",
        igstPct: docEditForm.igstPct || "0",
        completionDate:  docEditForm.completionDate  || "",
        deliveryAddress: docEditForm.deliveryAddress || "",
        contactDetails:  docEditForm.contactDetails  || "",
        vendorAddress1:  docEditForm.vendorAddress1  || "",
        vendorAddress2:  docEditForm.vendorAddress2  || "",
        gstNumber:       docEditForm.gstNumber       || "",
        docStatus: "DRAFT",
      }));

      const multiDocData = JSON.stringify({ multiVendor: true, docs });
      const body = {
        raisedBy: e.raisedBy, projectName: e.projectName,
        approvalStatus: e.approvalStatus, status: e.status,
        boqNo: e.boqNo, materialRequired: e.materialRequired,
        specification: e.specification, brand: e.brand,
        unit: e.unit, quantity: e.quantity, remarks: e.remarks,
        vendor: vendorKeys[0],
        pwjType: e.pwjType, pwjIssued: e.pwjIssued,
        docData: multiDocData, docNumber: e.docNumber || null,
      };
      const r = await api.updateEntry(e.id, body);
      if (r.success) {
        const updated = { ...e, ...r.data, docData: multiDocData };
        setDocEditMode(false);
        setDocViewIndex(0);
        setDocModal({ entry: updated, vendor: docModal.vendor });
        await fetchEntries(true);
        showToast(`${vendorKeys.length} vendor POs saved in this entry ✅`);
      } else showToast(r.message || "Failed", "error");
    } catch { showToast("Network error", "error"); }
    finally { setDocSaving(false); }
  };

  const saveDocEdits = async (forceCombined = false) => {
    if (!docModal) return;

    // Detect multiple vendors in items
    if (!forceCombined) {
      const vendors = [...new Set((docEditForm.items || []).map(r => (r.vendor || "").trim()).filter(Boolean))];
      if (vendors.length > 1) {
        const confirmed = window.confirm(
          `Items are assigned to ${vendors.length} different vendors:\n${vendors.join(", ")}\n\nClick OK to create ${vendors.length} separate POs (one per vendor).\nClick Cancel to save as one combined document.`
        );
        if (confirmed) {
          await splitAndCreatePOs();
          return;
        }
      }
    }

    const allItems = docEditForm.items || [];
    const itemError = findEmptyItemFieldError(allItems);
    if (itemError) { showToast(itemError, "error"); return; }
    const itemNames = allItems.map(r => (r.item || "").trim().toLowerCase()).filter(Boolean);
    const dupeItems = itemNames.filter((n, i) => itemNames.indexOf(n) !== i);
    if (dupeItems.length > 0) {
      const dupeStr = [...new Set(dupeItems)].map(d => `"${d}"`).join(", ");
      if (!window.confirm(`Duplicate items found: ${dupeStr}.\n\nEach PO item must be unique. Continue anyway?`)) return;
    }

    setDocSaving(true);
    try {
      const e = docModal.entry;
      const savedTotals = calcTotals(docEditForm.items, docEditForm.cgstPct, docEditForm.sgstPct, docEditForm.igstPct);
      if (e.pwjType === "JO" && savedTotals.total > 30000) {
        showToast(`Job Order amount (₹${Number(savedTotals.total).toLocaleString("en-IN")}) cannot exceed ₹30,000`, "error");
        return;
      }
      if (!docEditForm.completionDate) {
        showToast(`Enter the ${e.pwjType === "PO" ? "Date of Supply" : "Date of Completion"} — it is mandatory`, "error");
        return;
      }
      if (!hasPaymentStage(docEditForm)) { showToast(PAYMENT_STAGE_MSG, "error"); return; }
      // For multi-vendor: merge edited sub-doc back into its slot, preserving other vendors' data
      let parsedTop = null;
      try { parsedTop = JSON.parse(e.docData || "{}"); } catch {}
      const isMultiSave = parsedTop?.multiVendor && Array.isArray(parsedTop.docs);
      const subDocData = { ...docEditForm, amountInWords: amountToWords(savedTotals.total) };
      const docDataStr = isMultiSave
        ? JSON.stringify({ ...parsedTop, docs: parsedTop.docs.map((d, i) => i === docViewIndex ? { ...d, ...subDocData } : d) })
        : JSON.stringify(subDocData);
      const body = {
        raisedBy:         e.raisedBy,
        projectName:      e.projectName,
        approvalStatus:   e.approvalStatus,
        status:           e.status,
        boqNo:            docEditForm.boqNo             || e.boqNo            || null,
        materialRequired: e.materialRequired,
        specification:    e.specification               || null,
        brand:            e.brand                       || null,
        unit:             docEditForm.items?.[0]?.unit  || e.unit             || null,
        quantity:         docEditForm.items?.[0]?.qty   ? Number(docEditForm.items[0].qty) : null,
        remarks:          e.remarks                     || null,
        dateOfRequirement: docEditForm.completionDate   || e.dateOfRequirement || null,
        vendor:           e.vendor                      || null,
        pwjType:          e.pwjType                     || null,
        pwjIssued:        e.pwjIssued,
        docData:          docDataStr,
        // The entry's top-level docNumber is the base/original PO's identity —
        // only let the base doc (index 0) update it. Editing an Additional PO
        // (docViewIndex > 0) must not overwrite it with that sub-doc's own
        // number; its number already lives correctly in docData.docs[i] above.
        docNumber:        (!isMultiSave || docViewIndex === 0) ? (docEditForm.docNumber || null) : (e.docNumber || null),
      };
      const r = await api.updateEntry(e.id, body);
      if (r.success) {
        let updated = { ...e, ...r.data };
        // Auto-resubmit for VP approval if saving after a revision request or a VP revoke
        if (e.docStatus === "REVISION_REQUESTED" || e.docStatus === "REVOKED") {
          const sr = await api.submitDoc(e.id);
          if (sr.success) {
            updated = { ...updated, docStatus: "PENDING_VP_APPROVAL", dependency: sr.data.dependency };
            showToast("Document revised & resubmitted for VP approval ✅");
          } else {
            showToast("Document updated ✅");
          }
        } else {
          showToast("Document updated ✅");
        }
        setDocModal(m => ({ ...m, entry: updated }));
        setDocEditMode(false);
        fetchEntries();
      } else showToast(r.message || "Failed to save", "error");
    } catch { showToast("Network error", "error"); }
    finally { setDocSaving(false); }
  };

  // Procurement users a PR can be allocated to.
  const procUsers = useMemo(() => allUsers
    .filter(u => (u.role === "PROCUREMENT" || u.role === "PROCUREMENT_ENGINEER") && u.active !== false && !u.isTestAccount && !u.exited)
    .sort((a, b) => (a.fullName || a.username).localeCompare(b.fullName || b.username)), [allUsers]);

  const loadIssuedFor = async (project) => {
    setIssuedProject(project); setIssuedEntries([]);
    if (!project) return;
    setIssuedLoading(true);
    try {
      const params = { page: 0, size: 5000, sortBy: "id", sortDir: "desc", projectName: project };
      const res = isEngineer ? await api.getMyEntries(user.fullName || user.username, params) : await api.getEntries(params);
      if (res.success) setIssuedEntries(res.data.content || []);
      else showToast(res.message || "Could not load PRs", "error");
    } catch { showToast("Network error", "error"); }
    finally { setIssuedLoading(false); }
  };

  // One row per item line of every issued doc in the project (multi-vendor PRs contribute each approved vendor doc).
  const issuedRows = useMemo(() => {
    const out = [];
    for (const e of issuedEntries) {
      if (!(e.pwjIssued || e.docStatus === "VP_APPROVED")) continue;
      let pd = {}; try { pd = JSON.parse(e.docData || "{}"); } catch {}
      if (pd.clubbedWithId) continue;   // clubbed into another PR's doc — its item lines are listed under that PR
      const docs = pd.multiVendor && Array.isArray(pd.docs) && pd.docs.length
        ? pd.docs.filter(d => d.docStatus === "VP_APPROVED" || e.docStatus === "VP_APPROVED" && !d.docStatus)
        : [{ ...pd, docNumber: e.docNumber || pd.docNumber, vendor: e.vendor }];
      for (const d of docs) {
        const lines = (d.items || []).filter(r => r.item?.trim());
        const base = { entry: e, entryId: e.id, docNumber: d.docNumber || e.docNumber || "", pwjType: e.pwjType, vendor: d.vendor || e.vendor || "", date: d.completionDate || e.deliveredDate || e.dateOfRequirement, status: e.status };
        if (lines.length === 0) out.push({ ...base, item: e.materialRequired, spec: e.specification, unit: e.unit, qty: e.quantity, rate: "" });
        else lines.forEach(r => out.push({ ...base, item: r.item.trim(), spec: r.spec || "", unit: r.unit || "", qty: r.qty, rate: r.rate }));
      }
    }
    return out;
  }, [issuedEntries]);
  const issuedMatches = useMemo(() => {
    const q = issuedQuery.trim().toLowerCase();
    if (!q) return issuedRows;
    return issuedRows.filter(r => [r.item, r.spec, r.vendor, r.docNumber, String(r.entryId)].some(v => String(v || "").toLowerCase().includes(q)));
  }, [issuedRows, issuedQuery]);
  const issuedTotals = useMemo(() => {
    const m = new Map();
    for (const r of issuedMatches) {
      const k = `${r.item.trim().toLowerCase()}|${(r.unit || "").toLowerCase()}`;
      const cur = m.get(k) || { item: r.item.trim(), unit: r.unit || "", qty: 0, prs: new Set() };
      cur.qty += parseFloat(r.qty) || 0; cur.prs.add(r.entryId); m.set(k, cur);
    }
    return [...m.values()].sort((a, b) => b.qty - a.qty);
  }, [issuedMatches]);

  const allocatePr = async (row, username, comment) => {
    const u = procUsers.find(x => x.username === username);
    // Taking a PR away from its current assignee: ask for a comment about them first (goes to their profile).
    if (row.allocatedTo && row.allocatedTo.toLowerCase() !== (username || "").toLowerCase() && !comment) {
      setReassignComment(""); setReassignModal({ row, username: username || "" });
      return;
    }
    setAllocBusy(row.id);
    try {
      const r = await api.allocatePr(row.id, { username: username || "", name: u ? (u.fullName || u.username) : "", allocatedBy: user.fullName || user.username, role: user.role, comment: comment || "" });
      if (r.success) {
        setEntries(es => es.map(x => x.id === row.id ? { ...x, ...r.data } : x));
        showToast(username ? `PR #${row.id} allocated to ${u?.fullName || username} ✅` : `PR #${row.id} allocation cleared`);
        setReassignModal(null); setReassignComment("");
      } else showToast(r.message || "Could not allocate", "error");
    } catch { showToast("Network error", "error"); }
    finally { setAllocBusy(null); }
  };

  const submitClosureRequest = async () => {
    if (!closureReqModal) return;
    if (!closureReason.trim()) { showToast("Enter the reason for closing this PR", "error"); return; }
    setClosureBusy(true);
    try {
      const r = await api.requestManualClosure(closureReqModal.id, { reason: closureReason, requestedBy: user.fullName || user.username, role: user.role });
      if (r.success) {
        setEntries(es => es.map(x => x.id === closureReqModal.id ? r.data : x));
        setClosureReqModal(null); setClosureReason("");
        showToast("Closure request sent to VP ✅");
      } else showToast(r.message || "Could not send the request", "error");
    } catch { showToast("Network error", "error"); }
    finally { setClosureBusy(false); }
  };

  const openPendingClosures = async () => {
    setClosuresModal(true);
    setClosuresLoading(true);
    try { const r = await api.getPendingClosures(); if (r.success) setPendingClosures(r.data); } catch {}
    finally { setClosuresLoading(false); }
  };

  const decideClosure = async (id, approve) => {
    setClosureActing(id + (approve ? "a" : "r"));
    try {
      const r = await api.decideManualClosure(id, { approve, comment: closureComment[id] || "", decidedBy: user.fullName || user.username, role: user.role });
      if (r.success) {
        setPendingClosures(l => l.filter(x => x.id !== id));
        setEntries(es => es.map(x => x.id === id ? r.data : x));
        showToast(approve ? "PR closed ✅" : "Closure request rejected");
        fetchEntries(true);
      } else showToast(r.message || "Failed", "error");
    } catch { showToast("Network error", "error"); }
    finally { setClosureActing(null); }
  };

  const openPendingDocs = async () => {
    setPendingDocsModal(true);
    setPendingDocsLoading(true);
    setDocApprovalSearch("");
    try {
      const r = await api.getPendingDocApprovals();
      if (r.success) setPendingDocs(r.data);
    } catch {}
    finally { setPendingDocsLoading(false); }
  };

  const handleDocApprove = async (id) => {
    const comment = vpCommentMap[id] || "";
    const r = await api.approveDoc(id, comment);
    if (r.success) {
      // Also approve any clubbed secondary entries
      const entry = pendingDocs.find(d => d.id === id) || entries.find(x => x.id === id);
      let clubbedIds = [];
      try { clubbedIds = JSON.parse(entry?.docData || "{}").clubbedEntryIds || []; } catch {}
      for (const linkedId of clubbedIds) await api.approveDoc(linkedId, comment);
      const resolvedIds = new Set([id, ...clubbedIds]);
      const resolved = pendingDocs.filter(x => resolvedIds.has(x.id));
      setPendingDocs(d => d.filter(x => !resolvedIds.has(x.id)));
      setPendingDocCount(c => Math.max(0, c - countPendingDocItems(resolved)));
      setVpCommentMap(m => { const c = { ...m }; delete c[id]; return c; });
      fetchEntries();
      showToast("Document approved ✅");
    } else showToast(r.message || "Failed", "error");
  };

  const handleDocReject = async (id) => {
    const comment = vpCommentMap[id] || "";
    const r = await api.rejectDoc(id, comment);
    if (r.success) {
      // Also reject any clubbed secondary entries
      const entry = pendingDocs.find(d => d.id === id) || entries.find(x => x.id === id);
      let clubbedIds = [];
      try { clubbedIds = JSON.parse(entry?.docData || "{}").clubbedEntryIds || []; } catch {}
      for (const linkedId of clubbedIds) await api.rejectDoc(linkedId, comment);
      const resolvedIds = new Set([id, ...clubbedIds]);
      const resolved = pendingDocs.filter(x => resolvedIds.has(x.id));
      setPendingDocs(d => d.filter(x => !resolvedIds.has(x.id)));
      setPendingDocCount(c => Math.max(0, c - countPendingDocItems(resolved)));
      setVpCommentMap(m => { const c = { ...m }; delete c[id]; return c; });
      fetchEntries();
      showToast(comment ? "Revision requested — Procurement notified" : "Document rejected");
    } else showToast(r.message || "Failed", "error");
  };

  const handleSubDocApprove = async (entryId, subIdx) => {
    const commentKey = `${entryId}_${subIdx}`;
    const comment = vpCommentMap[commentKey] || "";
    const entry = pendingDocs.find(d => d.id === entryId) || entries.find(x => x.id === entryId);
    if (!entry) return;
    let parsed;
    try { parsed = JSON.parse(entry.docData || "{}"); } catch { return; }
    if (!parsed.multiVendor || !Array.isArray(parsed.docs)) return;

    const newDocs = parsed.docs.map((d, i) => i === subIdx ? { ...d, docStatus: "VP_APPROVED", vpApprovedAt: new Date().toISOString() } : d);
    const newDocData = JSON.stringify({ ...parsed, docs: newDocs });

    try {
      const saveR = await api.updateEntry(entryId, {
        raisedBy: entry.raisedBy, projectName: entry.projectName,
        approvalStatus: entry.approvalStatus, status: entry.status,
        boqNo: entry.boqNo, materialRequired: entry.materialRequired,
        vendor: entry.vendor, pwjType: entry.pwjType, pwjIssued: !!entry.pwjIssued,
        docData: newDocData, docNumber: entry.docNumber || null,
      });
      if (!saveR.success) { showToast(saveR.message || "Failed to save", "error"); return; }

      const allApproved = newDocs.every(d => d.docStatus === "VP_APPROVED");
      if (allApproved) {
        const r = await api.approveDoc(entryId, comment);
        if (r.success) {
          // Entry is now fully issued — clubbed secondary PRs move in lockstep with it.
          const clubbedIds = parsed?.clubbedEntryIds || [];
          for (const linkedId of clubbedIds) await api.approveDoc(linkedId, comment);
          setPendingDocs(d => d.filter(x => x.id !== entryId)); setPendingDocCount(c => Math.max(0, c - 1));
          showToast(`All vendor POs approved ✅${clubbedIds.length > 0 ? ` (+ ${clubbedIds.length} clubbed entr${clubbedIds.length > 1 ? "ies" : "y"})` : ""}`);
        }
        else showToast(r.message || "Failed", "error");
      } else {
        setPendingDocs(d => d.map(x => x.id === entryId ? { ...x, docData: newDocData } : x));
        setPendingDocCount(c => Math.max(0, c - 1));
        showToast(`PO for ${parsed.docs[subIdx].vendor} approved ✅`);
      }
      fetchEntries();
    } catch { showToast("Network error", "error"); }
  };

  const handleSubDocReject = async (entryId, subIdx) => {
    const commentKey = `${entryId}_${subIdx}`;
    const comment = vpCommentMap[commentKey] || "";
    const entry = pendingDocs.find(d => d.id === entryId) || entries.find(x => x.id === entryId);
    if (!entry) return;
    let parsed;
    try { parsed = JSON.parse(entry.docData || "{}"); } catch { return; }
    if (!parsed.multiVendor || !Array.isArray(parsed.docs)) return;

    const newDocs = parsed.docs.map((d, i) => i === subIdx ? { ...d, docStatus: "VP_REJECTED" } : d);
    const newDocData = JSON.stringify({ ...parsed, docs: newDocs });

    try {
      await api.updateEntry(entryId, {
        raisedBy: entry.raisedBy, projectName: entry.projectName,
        approvalStatus: entry.approvalStatus, status: entry.status,
        boqNo: entry.boqNo, materialRequired: entry.materialRequired,
        vendor: entry.vendor, pwjType: entry.pwjType, pwjIssued: !!entry.pwjIssued,
        docData: newDocData, docNumber: entry.docNumber || null,
      });
      const r = await api.rejectDoc(entryId, comment);
      if (r.success) {
        // Entry-level docStatus just flipped to VP_REJECTED — clubbed secondary PRs move
        // in lockstep with it, same as the single-doc reject path.
        const clubbedIds = parsed?.clubbedEntryIds || [];
        for (const linkedId of clubbedIds) await api.rejectDoc(linkedId, comment);
        const stillPending = newDocs.some(d => d.docStatus === "PENDING_VP_APPROVAL");
        if (stillPending) { setPendingDocs(d => d.map(x => x.id === entryId ? { ...x, docData: newDocData } : x)); setPendingDocCount(c => Math.max(0, c - 1)); }
        else { setPendingDocs(d => d.filter(x => x.id !== entryId)); setPendingDocCount(c => Math.max(0, c - 1)); }
        showToast(`PO for ${parsed.docs[subIdx].vendor} rejected${clubbedIds.length > 0 ? ` (+ ${clubbedIds.length} clubbed entr${clubbedIds.length > 1 ? "ies" : "y"})` : ""}`);
      } else showToast(r.message || "Failed", "error");
      fetchEntries();
    } catch { showToast("Network error", "error"); }
  };

  // ── Generate Doc from multiple selected entries ───────────────────
  const canSelectEntry = (row) =>
    row.approvalStatus === "PROCEED" &&
    !row.pwjIssued &&
    row.docStatus !== "VP_APPROVED" &&
    row.docStatus !== "PENDING_VP_APPROVAL" &&
    !((() => { try { const p = JSON.parse(row.docData || "{}"); return p.multiVendor && Array.isArray(p.docs) && p.docs.some(d => d.docStatus === "VP_APPROVED" || d.docStatus === "PENDING_VP_APPROVAL"); } catch { return false; } })());

  const toggleSelect = (id) => {
    const row = entries.find(e => e.id === id);
    if (!row) return;
    if (!canSelectEntry(row)) {
      showToast("Only OH-approved entries ready for vendor assignment can be selected", "error"); return;
    }
    setSelectedIds(prev => {
      if (prev.has(id)) {
        const next = new Set(prev); next.delete(id); return next;
      }
      if (prev.size > 0) {
        const firstId = [...prev][0];
        const firstRow = entries.find(e => e.id === firstId);
        if (firstRow && firstRow.projectName !== row.projectName) {
          showToast(`All selected entries must be from the same project (${firstRow.projectName})`, "error");
          return prev;
        }
      }
      const next = new Set(prev); next.add(id); return next;
    });
  };

  // Clubbed PRs (or one PR) with 2+ vendors: ONE entry — the first selected PR — holds a PO per vendor
  // (multiVendor docs), exactly like a single PR given several vendors; the other PRs stay clubbed to it.
  // Every vendor's PO starts with all the clubbed line items, quantities left blank to be split per vendor.
  const submitGenDocMultiVendor = async (selected, vendors) => {
    setGenDocSaving(true);
    try {
      const primary = selected[0];
      const secondaries = selected.slice(1);
      const secondaryIds = secondaries.map(e => e.id);
      const existing = parseDocData(primary);
      const { items: _drop, vendor: _v, docStatus: _ds, docNumber: _dn, multiVendor: _mv, docs: _docs, ...base } = existing;
      const templateItems = selected.flatMap(e => entryItems(e)).map(it => ({ ...it, qty: "", rate: "" }));
      const docs = vendors.map(v => ({ ...base, items: templateItems.map(it => ({ ...it })), vendor: v, docStatus: "DRAFT" }));
      const newDocData = JSON.stringify({ multiVendor: true, ...(secondaryIds.length ? { clubbedEntryIds: secondaryIds } : {}), docs });
      const r = await api.updateEntry(primary.id, {
        raisedBy: primary.raisedBy, projectName: primary.projectName,
        approvalStatus: primary.approvalStatus, status: primary.status,
        boqNo: primary.boqNo || null,
        materialRequired: primary.materialRequired || templateItems.find(i => i.item)?.item || "—",
        vendor: vendors[0], pwjType: genDocPwjType, docData: newDocData,
      });
      if (!r.success) { showToast(r.message || "Could not create the documents", "error"); return; }
      for (const sec of secondaries) {
        const secExisting = parseDocData(sec);
        await api.updateEntry(sec.id, {
          raisedBy: sec.raisedBy, projectName: sec.projectName,
          approvalStatus: sec.approvalStatus, status: sec.status,
          boqNo: sec.boqNo || null, materialRequired: sec.materialRequired,
          vendor: vendors[0], pwjType: genDocPwjType,
          pwjIssued: !!sec.pwjIssued, docNumber: sec.docNumber || null,
          docData: JSON.stringify({ ...secExisting, clubbedWithId: primary.id }),
        });
      }
      setGenDocModal(false);
      setSelectedIds(new Set());
      await fetchEntries();
      showToast(`${vendors.length} vendor ${genDocPwjType}s created in entry #${primary.id} — set each vendor's quantities ✅`);
      setDocViewIndex(0);
      openDocModal({ ...primary, vendor: vendors[0], pwjType: genDocPwjType, docData: newDocData });
    } finally { setGenDocSaving(false); }
  };

  const submitGenDoc = async () => {
    const selected = entries.filter(e => selectedIds.has(e.id));
    // Validate every item has a vendor assigned
    const chosenVendors = [...new Set(genDocVendors.map(v => (v || "").trim()).filter(Boolean))];
    let gdVendors = genDocItemVendors;
    if (chosenVendors.length > 1) { await submitGenDocMultiVendor(selected, chosenVendors); return; }
    if (chosenVendors.length === 1) { const m = {}; selected.forEach(e => { m[e.id] = chosenVendors[0]; }); gdVendors = m; }
    const missing = selected.filter(e => !(gdVendors[e.id] || "").trim());
    if (missing.length) { showToast(`Assign a vendor to all ${missing.length} unassigned item(s)`, "error"); return; }
    setGenDocSaving(true);
    try {
      // Group entries by vendor
      const groups = {};
      for (const e of selected) {
        const v = gdVendors[e.id].trim();
        if (!groups[v]) groups[v] = [];
        groups[v].push(e);
      }
      const vendorList = Object.keys(groups);
      const results = [];
      for (const vendor of vendorList) {
        const groupEntries = groups[vendor];
        const items = groupEntries.flatMap(e => entryItems(e));
        while (items.length < 4) items.push({ item: "", unit: "", qty: "", rate: "", spec: "" });
        const primary = groupEntries[0];
        const secondaryIds = groupEntries.slice(1).map(e => e.id);
        const existing = parseDocData(primary);
        const newDocData = JSON.stringify({ ...existing, items, ...(secondaryIds.length > 0 ? { clubbedEntryIds: secondaryIds } : {}) });
        const r = await api.updateEntry(primary.id, {
          raisedBy: primary.raisedBy,
          projectName: primary.projectName,
          approvalStatus: primary.approvalStatus,
          status: primary.status,
          boqNo: primary.boqNo || null,
          materialRequired: primary.materialRequired || items.find(i => i.item)?.item || "—",
          vendor, pwjType: genDocPwjType, docData: newDocData,
        });
        if (r.success) {
          results.push({ ...primary, vendor, pwjType: genDocPwjType, docData: newDocData });
          // Tag each secondary entry with clubbedWithId so UI can show which entry it belongs
          // to — and give it the SAME vendor/pwjType as the group, not its own (usually blank)
          // fields. Without this, submitDoc()'s "Vendor and PWJ Type must be assigned" guard
          // silently fails every clubbed-secondary submit/approve/reject cascade call later.
          for (const sec of groupEntries.slice(1)) {
            const secExisting = parseDocData(sec);
            await api.updateEntry(sec.id, {
              raisedBy: sec.raisedBy, projectName: sec.projectName,
              approvalStatus: sec.approvalStatus, status: sec.status,
              boqNo: sec.boqNo || null, materialRequired: sec.materialRequired,
              vendor, pwjType: genDocPwjType,
              pwjIssued: !!sec.pwjIssued, docNumber: sec.docNumber || null,
              docData: JSON.stringify({ ...secExisting, clubbedWithId: primary.id }),
            });
          }
        } else showToast(`Failed for vendor ${vendor}: ${r.message}`, "error");
      }
      setGenDocModal(false);
      setSelectedIds(new Set());
      await fetchEntries();
      if (results.length === 1) openDocModal(results[0]);
      else if (results.length > 1) showToast(`${results.length} documents created — open each entry to view`, "success");
    } finally { setGenDocSaving(false); }
  };

  // Pulls a clubbed secondary entry back out of its primary's document, making it an
  // independent, reassignable PR again. Doesn't touch the primary's item rows/PDF — those
  // still need a manual edit if the removed item should also disappear from the document.
  const unclubEntry = async (secondaryId) => {
    const sec = entries.find(e => e.id === secondaryId);
    if (!sec) { showToast(`Entry #${secondaryId} isn't loaded in the current view — clear filters/search and try again`, "error"); return; }
    let secData; try { secData = JSON.parse(sec.docData || "{}"); } catch { secData = {}; }
    const primaryId = secData.clubbedWithId;
    if (!primaryId) { showToast(`Entry #${secondaryId} has no clubbing pointer — it may already be unclubbed`, "error"); return; }
    const primary = entries.find(e => e.id === primaryId);

    if (!window.confirm(
      `Unclub entry #${secondaryId} from PO #${primaryId}?\n\nIt becomes an independent PR again, ready to be assigned to a vendor on its own. ` +
      `This does NOT remove its line item from PO #${primaryId}'s document — edit that document afterward if you also want it off the paperwork.`
    )) return;

    try {
      const { clubbedWithId, ...secRest } = secData;
      const secR = await api.updateEntry(secondaryId, {
        raisedBy: sec.raisedBy, projectName: sec.projectName,
        approvalStatus: sec.approvalStatus, status: sec.status,
        boqNo: sec.boqNo || null, materialRequired: sec.materialRequired,
        pwjIssued: false, docStatus: "DRAFT",
        docData: JSON.stringify(secRest),
      });
      if (!secR.success) { showToast(secR.message || "Unclub failed", "error"); return; }

      if (primary) {
        let primData; try { primData = JSON.parse(primary.docData || "{}"); } catch { primData = {}; }
        const newClubbed = (primData.clubbedEntryIds || []).filter(id => id !== secondaryId);
        await api.updateEntry(primaryId, {
          raisedBy: primary.raisedBy, projectName: primary.projectName,
          approvalStatus: primary.approvalStatus, status: primary.status,
          boqNo: primary.boqNo || null, materialRequired: primary.materialRequired,
          docData: JSON.stringify({ ...primData, clubbedEntryIds: newClubbed }),
        });
      }

      showToast(`Entry #${secondaryId} unclubbed ✅ — edit PO #${primaryId}'s document if you also want its line item removed`, "success");
      fetchEntries();
    } catch { showToast("Network error while unclubbing", "error"); }
  };

  const buildDocHtml = (e, v) => {
    const ru = allUsers.find(u => u.fullName === e.raisedBy || u.username === e.raisedBy) || null;
    const raisedByContact = [ru?.fullName || e.raisedBy, ru?.phone].filter(Boolean).join("\n");
    const proj = managedProjects.find(p => p.name === e.projectName) || null;
    const docData = parseDocData(e);
    if (!docData.deliveryAddress && proj?.clientAddress) docData.deliveryAddress = proj.clientAddress;
    const totals  = calcTotals(docData.items, docData.cgstPct, docData.sgstPct, docData.igstPct);
    const typeColor = e.pwjType === "PO" ? "#1d4ed8" : e.pwjType === "WO" ? "#166534" : "#7c3aed";
    const typeName  = e.pwjType === "PO" ? "PURCHASE ORDER" : e.pwjType === "WO" ? "WORK ORDER" : "JOB ORDER";
    const docNum    = docData.docNumber || e.docNumber || autoDocNumber(e);
    const vendorName = v?.name || e.vendor || "";
    const subDocVpDate = (() => { try { const d = JSON.parse(e.docData || "{}"); return d.vpApprovedAt || null; } catch { return null; } })();
    const docDate   = (() => {
      const raw = subDocVpDate || e.approvedAt || new Date().toISOString();
      const s = String(raw).substring(0, 10);
      const [y, m, d] = s.split("-");
      return (!y || !m || !d) ? s : `${d}-${m}-${y}`;
    })();
    const terms     = e.pwjType === "PO" ? PO_TERMS : e.pwjType === "WO" ? WO_TERMS : JO_TERMS;
    const fmtCcy    = (n) => `&#8377; ${Number(n || 0).toFixed(2)}`;
    const fmtTotal  = (n) => `&#8377; ${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const itemRows = docData.items
      .filter(row => row.item?.trim() || (parseFloat(row.rate) || 0) !== 0)
      .map((row, i) => {
        const amt = (parseFloat(row.qty) || 0) * (parseFloat(row.rate) || 0);
        return `<tr>
          <td style="text-align:center;padding:7px 8px;border-bottom:1px solid #ddd;">${i+1}</td>
          <td style="padding:7px 8px;border-bottom:1px solid #ddd;word-break:break-word;overflow-wrap:anywhere;">${row.item || ""}${row.spec ? `<div style="white-space:pre-wrap;font-size:10px;color:#555;margin-top:3px;line-height:1.4;">${String(row.spec).replace(/&/g,"&amp;").replace(/</g,"&lt;")}</div>` : ""}</td>
          <td style="text-align:center;padding:7px 8px;border-bottom:1px solid #ddd;">${row.unit || ""}</td>
          <td style="text-align:center;padding:7px 8px;border-bottom:1px solid #ddd;">${row.qty || ""}</td>
          <td style="text-align:right;padding:7px 8px;border-bottom:1px solid #ddd;">${fmtCcy(row.rate)}</td>
          <td style="text-align:right;padding:7px 8px;border-bottom:1px solid #ddd;">${fmtCcy(amt)}</td>
        </tr>`;
      }).join("");

    const ANCHOR = 4; // min rows kept with header to avoid orphan
    const termRowsAnchor = terms.slice(0, ANCHOR).map((t, i) => `<tr><td style="padding:4px 8px;width:22px;font-weight:600;vertical-align:top;">${i+1}</td><td style="padding:4px 8px;font-size:11px;color:#333;">${t}</td></tr>`).join("");
    const termRowsRest   = terms.slice(ANCHOR).map((t, i) => `<tr><td style="padding:4px 8px;width:22px;font-weight:600;vertical-align:top;">${i+1+ANCHOR}</td><td style="padding:4px 8px;font-size:11px;color:#333;">${t}</td></tr>`).join("");
    // Print only what has been filled in — an empty field (a blank stage, address, date, GST rate…) never shows.
    const filled = (x) => String(x ?? "").trim() !== "";
    const stageList = [["Stage 1",docData.stage1],["Stage 2",docData.stage2],["Stage 3",docData.stage3],["Final stage",docData.stageF]]
      .filter(([, v2]) => filled(v2));
    const stageRows = stageList
      .map(([l,v2]) => `<div style="font-size:11px;margin-bottom:3px;"><strong>${l} -</strong> ${v2}</div>`).join("");

    const thBase = `background:#ededeb;color:#111;font-weight:700;font-size:11px;padding:7px 10px;`;
    const tdBase = `padding:7px 10px;border-bottom:1px solid #ddd;`;
    // GST rows: a rate left blank is not printed (the Amount-in-words cell spans however many rows remain).
    const taxRows = [["CGST", docData.cgstPct, totals.cgst], ["SGST", docData.sgstPct, totals.sgst], ["IGST", docData.igstPct, totals.igst]]
      .filter(([, pct]) => filled(pct));
    const taxRowsHtml = taxRows.map(([n, pct, amt]) => `<tr>
          <td style="${tdBase}text-align:right;">${n} (${pct}%)</td>
          <td style="${tdBase}text-align:right;">${fmtCcy(amt)}</td>
        </tr>`).join("");
    // Info grid: dates / address / contact — each column only when it has content, the rest share the width.
    const isWO = e.pwjType === "WO", isPO = e.pwjType === "PO";
    const extraDates = isPO ? (Array.isArray(docData.extraSupplyDates) ? docData.extraSupplyDates : []).filter(Boolean) : [];
    const lbl = (t) => `<div style="font-weight:700;margin-bottom:4px;">${t}</div>`;
    let datesHtml = "";
    if (isWO && docData.supplyDate) {
      datesHtml = lbl("Date of Supply") + `<div style="margin-bottom:8px;">${fmtDateDash(docData.supplyDate)}</div>`
        + (filled(docData.completionDate) ? lbl("Date of Completion") + `<div>${fmtDateDash(docData.completionDate)}</div>` : "");
    } else {
      if (filled(docData.completionDate)) datesHtml += lbl(extraDates.length ? "Date of Supply 1" : "Date") + `<div>${fmtDateDash(docData.completionDate)}</div>`;
      const firstExtra = filled(docData.completionDate) ? 2 : 1;
      datesHtml += extraDates.map((d, i) => `<div style="margin-top:${i > 0 || filled(docData.completionDate) ? 6 : 0}px;"><span style="font-weight:700;">Date of Supply ${i + firstExtra}</span><div>${fmtDateDash(d)}</div></div>`).join("");
    }
    const contactText = docData.contactDetails || raisedByContact;
    const infoCells = [
      datesHtml,
      filled(docData.deliveryAddress) ? lbl(isWO || e.pwjType === "JO" ? "Site address" : "Delivery address") + `<div style="white-space:pre-line;">${docData.deliveryAddress}</div>` : "",
      filled(contactText) ? lbl("Contact Details") + `<div style="white-space:pre-line;">${contactText}</div>` : "",
    ].filter(Boolean);
    const infoGridHtml = infoCells.length
      ? `<table class="sec" style="border:1px solid #ddd;"><tr>${infoCells.map((c, i) => `<td style="width:${(100 / infoCells.length).toFixed(2)}%;padding:10px 12px;vertical-align:top;${i ? "border-left:1px solid #ddd;" : ""}">${c}</td>`).join("")}</tr></table>`
      : "";
    const SEC   = `margin-bottom:12px;`;
    const STITLE = `font-weight:700;border-bottom:1px solid #111;padding-bottom:4px;margin:12px 0 6px;`;
    const logoAbsUrl = window.location.origin + HAPPIZO_LOGO_URL;
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${typeName} - ${docNum}${vendorName ? " - " + vendorName : ""}</title>
    <style>
      @page { size: A4; margin: 12mm 14mm 12mm 14mm; }
      * { box-sizing: border-box; }
      body { font-family: Arial, sans-serif; font-size: 11.5px; color: #111; margin: 0; padding: 0; line-height: 1.5; }
      table { width: 100%; border-collapse: collapse; }
      tr { page-break-inside: avoid; }
      .sec { margin-bottom: 12px; }
      .stitle { font-weight:700; border-bottom:1px solid #111; padding-bottom:4px; margin:12px 0 6px; page-break-after: avoid; }
      .sec-block { page-break-inside: avoid; orphans: 3; widows: 3; }
      @media print { button { display: none; } }
    </style></head><body>

    <!-- HEADER -->
    <table class="sec" style="border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:12px;">
      <tr>
        <td style="vertical-align:middle;width:40%;">
          <img src="${logoAbsUrl}" alt="Happizo" style="width:110px;height:auto;display:block;" />
        </td>
        <td style="vertical-align:top;text-align:right;width:60%;">
          <div style="font-size:17px;font-weight:900;color:#111;margin-bottom:6px;">${typeName}</div>
          <table style="font-size:11px;line-height:1.7;border-collapse:collapse;margin-left:auto;">
            <tr><td style="white-space:nowrap;padding-right:6px;color:#555;">${e.pwjType} Number</td><td style="padding:0 6px;">:</td><td style="text-align:left;"><strong>${docNum}</strong></td></tr>
            <tr><td style="white-space:nowrap;padding-right:6px;color:#555;">${e.pwjType} Date</td><td style="padding:0 6px;">:</td><td style="text-align:left;"><strong>${docDate}</strong></td></tr>
            <tr><td style="white-space:nowrap;padding-right:6px;color:#555;">Project Name</td><td style="padding:0 6px;">:</td><td style="text-align:left;"><strong>${e.projectName}</strong></td></tr>
          </table>
        </td>
      </tr>
    </table>

    <!-- VENDOR / BILLING -->
    <table class="sec">
      <tr>
        <td style="vertical-align:top;width:50%;padding-right:16px;">
          <div style="font-weight:700;margin-bottom:4px;">TO:</div>
          ${(v?.name || e.vendor) ? `<div style="font-weight:700;">${v?.name || e.vendor}</div>` : ""}
          ${(docData.vendorAddress1||v?.street) ? `<div>${docData.vendorAddress1||v.street}</div>` : ""}
          ${(docData.vendorAddress2||(v?.city||v?.state)) ? `<div>${docData.vendorAddress2||[v?.city,v?.state,v?.zipCode].filter(Boolean).join(", ")}</div>` : ""}
          ${(()=>{ const g=docData.gstNumber||v?.gstNumber||""; const p=docData.panNumber||v?.panNumber||""; return (g||p)?`<div>${g?"GST: "+g:""}${g&&p?"&nbsp;&nbsp;&nbsp;":""}${p?"PAN: "+p:""}</div>`:""; })()}
          ${(()=>{ const m=docData.msme||(v?.msmeNumber==="MSME-REGISTERED"?"Registered":v?.msmeNumber||""); return m?`<div>MSME: ${m}</div>`:""; })()}
          ${(()=>{ const ka=[docData.kindAttnSalutation, docData.kindAttn||[v?.contactPerson,v?.phoneNumber].filter(Boolean).join(" · ")].filter(Boolean).join(" "); return ka ? `<div>Kind Attn.: ${ka}</div>` : ""; })()}
        </td>
        <td style="vertical-align:top;width:50%;padding-left:16px;border-left:1px solid #ddd;">
          <div style="font-weight:700;margin-bottom:4px;">BILL TO:</div>
          <div style="font-weight:700;">${COMPANY_INFO.name}</div>
          <div>${COMPANY_INFO.addr1}</div>
          <div>${COMPANY_INFO.addr2}</div>
          <div>GST: ${COMPANY_INFO.gst}</div>
        </td>
      </tr>
    </table>

    <div class="sec">
      <div>Dear Team,</div>
      <div>We are pleased to issue the below ${e.pwjType === "PO" ? "purchase order" : e.pwjType === "WO" ? "work order" : "job order"} to you with all details below and annexed.</div>
    </div>

    <!-- ITEMS TABLE -->
    <table class="sec">
      <thead><tr>
        <th style="${thBase}text-align:center;width:36px;">S.No</th>
        <th style="${thBase}text-align:left;width:38%;">Item</th>
        <th style="${thBase}text-align:center;width:52px;">Unit</th>
        <th style="${thBase}text-align:center;width:52px;">Qty</th>
        <th style="${thBase}text-align:right;width:80px;">Rate</th>
        <th style="${thBase}text-align:right;width:88px;">Amount</th>
      </tr></thead>
      <tbody>
        ${itemRows}
        <tr>
          <td colspan="4" rowspan="${2 + taxRows.length}" style="${tdBase}border-right:1px solid #ddd;vertical-align:top;">
            <div style="font-weight:700;font-size:11px;">Amount in words</div>
            <div style="font-size:11px;margin-top:4px;font-style:italic;">${amountToWords(totals.total)}</div>
          </td>
          <td style="${tdBase}text-align:right;font-weight:600;">Sub Total</td>
          <td style="${tdBase}text-align:right;">${fmtCcy(totals.subTotal)}</td>
        </tr>
        ${taxRowsHtml}
        <tr>
          <td style="text-align:right;padding:7px 10px;border-bottom:2px solid #111;font-weight:700;">Total <span style="font-weight:400;font-style:italic;font-size:9px;">(Rounded off)</span></td>
          <td style="text-align:right;padding:7px 10px;border-bottom:2px solid #111;font-weight:700;">${fmtTotal(totals.total)}</td>
        </tr>
      </tbody>
    </table>

    <!-- INFO GRID -->
    ${infoGridHtml}

    <div style="page-break-inside:avoid;">
      <div class="stitle">General Terms</div>
      <table style="width:100%;border-collapse:collapse;"><tbody>${termRowsAnchor}</tbody></table>
    </div>
    ${termRowsRest ? `<table style="width:100%;border-collapse:collapse;margin-bottom:12px;"><tbody>${termRowsRest}</tbody></table>` : ""}

    ${stageList.length ? `<div class="sec-block" style="margin-top:8px;">
      <div class="stitle">Payment Terms</div>
      <div class="sec">${stageRows}</div>
    </div>` : ""}

    <div class="sec-block" style="font-size:11px;padding-left:8px;margin-bottom:12px;">
      <div><u>Note:</u> For smooth payment process, original invoice to be submitted at office along with</div>
      <div style="padding-left:12px;">- Site engineer signed copy along with measurement sheet and DC copy</div>
      <div style="padding-left:12px;">- Test / warranty / guarantee certificate, etc</div>
    </div>

    <!-- SIGNATURE -->
    <div class="sec-block" style="margin-top:16px;">
      <div>For <strong>${COMPANY_INFO.name}</strong></div>
      <table style="margin-top:16px;width:60%;">
        <tr>
          <td style="width:50%;padding:0;vertical-align:top;">
            ${e.docStatus === "VP_APPROVED" ? `<img src="${window.location.origin}${VP_SIGNATURE_URL}" alt="VP Signature" style="height:48px;max-width:160px;object-fit:contain;display:block;margin-bottom:4px;" />` : `<div style="height:48px;"></div>`}
            <div style="border-top:1px solid #888;padding-top:4px;font-size:11px;color:#555;">Authorised Signatory &amp; Date</div>
          </td>
          <td style="width:50%;padding:0 0 0 32px;vertical-align:top;">
            ${e.docStatus === "VP_APPROVED" ? `<img src="${window.location.origin}${procurementSignerOf(e).url}" alt="Procurement Signature" style="height:48px;max-width:160px;object-fit:contain;display:block;margin-bottom:4px;" />` : `<div style="height:48px;"></div>`}
            <div style="border-top:1px solid #888;padding-top:4px;font-size:11px;color:#555;">${procurementSignerOf(e).title} &amp; Date</div>
          </td>
        </tr>
      </table>
    </div>
    </body></html>`;
  };

  const downloadDoc = () => {
    if (!docModal) return;
    const e = docModal.entry;
    let entryToRender = e;
    let vendorToRender = docModal.vendor;
    try {
      const parsed = JSON.parse(e.docData || "{}");
      if (parsed?.multiVendor && Array.isArray(parsed.docs)) {
        const subDoc = parsed.docs[Math.min(docViewIndex, parsed.docs.length - 1)];
        const sub = subDoc.docStatus || "DRAFT";
        const resolvedStatus = sub === "DRAFT" ? "DRAFT" : (sub === "PENDING_VP_APPROVAL" && e.docStatus === "VP_APPROVED") ? "VP_APPROVED" : sub;
        entryToRender = { ...e, vendor: subDoc.vendor, docData: JSON.stringify(subDoc), docStatus: resolvedStatus };
        vendorToRender = approvedVendors.find(av => av.name === subDoc.vendor) || docModal.vendor;
      }
    } catch {}
    const html = buildDocHtml(entryToRender, vendorToRender);
    const win = window.open("about:blank", "_blank", "width=900,height=700");
    if (!win) return;
    win.document.write(html + `<script>window.onload=()=>setTimeout(()=>window.print(),400);<\/script>`);
    win.document.close();
  };

  const sendDocToVendor = async () => {
    if (!docModal) return;
    const e = docModal.entry; const v = docModal.vendor;
    showToast("Sending document to vendor…", "info");
    try {
      const html = buildDocHtml(e, v);
      const r = await api.sendVendorDoc(e.id, html);
      if (r.success) { showToast("Document sent to vendor ✅"); setDocModal(null); }
      else showToast(r.message || "Failed to send", "error");
    } catch (err) {
      showToast("Failed to send document", "error");
    }
  };

  // ── Engineer: upload doc + notify procurement ──
  const uploadAndNotify = async () => {
    if (!engDocFile || !docModal) return;
    setEngDocUploading(true);
    try {
      const uploadRes = await api.uploadDocument(engDocFile);
      if (!uploadRes.success) { showToast(uploadRes.message || "Upload failed", "error"); return; }
      const deliveryRes = await api.deliveryUpdate(docModal.entry.id, {
        deliveryDocUrl: uploadRes.data,
        updatedBy: user.fullName || user.username,
      });
      if (deliveryRes.success) {
        setEntries(es => es.map(e => e.id === docModal.entry.id ? { ...e, deliveryDocUrl: uploadRes.data } : e));
        setDocModal(m => ({ ...m, entry: { ...m.entry, deliveryDocUrl: uploadRes.data } }));
        setEngDocFile(null);
        showToast("Document uploaded & procurement notified via email ✅");
      } else showToast(deliveryRes.message || "Failed to notify", "error");
    } catch { showToast("Network error", "error"); }
    finally { setEngDocUploading(false); }
  };

  // ── Engineer: multi-file upload (vendor invoices / delivery docs) ──
  const uploadEngFiles = async (type, files) => {
    if (!files.length || !docModal) return;
    const setLoading = type === "invoice" ? setEngInvoiceUploading : setEngDeliveryUploading;
    setLoading(true);
    try {
      const uploaded = [];
      for (const file of files) {
        const res = await api.uploadDocument(file);
        if (res.success) uploaded.push({ url: res.data, name: file.name, uploadedAt: new Date().toISOString().substring(0, 10) });
        else showToast(`Failed to upload ${file.name}`, "error");
      }
      if (uploaded.length) {
        const e = docModal.entry;
        const existing = parseDocData(e);
        const key = type === "invoice" ? "vendorInvoices" : "deliveryDocs";
        const newDocData = JSON.stringify({ ...existing, [key]: [...(existing[key] || []), ...uploaded] });
        const r = await api.procurementUpdate(e.id, { docData: newDocData });
        if (r.success) {
          const updated = { ...e, docData: newDocData };
          setDocModal(m => ({ ...m, entry: updated }));
          setEntries(es => es.map(x => x.id === e.id ? updated : x));
          type === "invoice" ? setEngInvoiceFiles([]) : setEngDeliveryFiles([]);
          showToast(`${uploaded.length} file(s) uploaded ✅`);
        } else showToast(r.message || "Save failed", "error");
      }
    } catch { showToast("Network error", "error"); }
    finally { setLoading(false); }
  };

  // ── Engineer: save delivered date ──
  const saveEngDeliveredDate = async () => {
    if (!docModal || !engDeliveredDate) return;
    if ((isEngineer || isProjectManager) && engDeliveredDate > new Date().toISOString().split("T")[0]) {
      showToast("Delivered date cannot be a future date", "error");
      return;
    }
    setEngDateSaving(true);
    try {
      const r = await api.deliveryUpdate(docModal.entry.id, {
        deliveredDate: engDeliveredDate,
        updatedBy: user.fullName || user.username,
      });
      if (r.success) {
        const updated = { ...docModal.entry, deliveredDate: engDeliveredDate };
        setDocModal(m => ({ ...m, entry: updated }));
        setEntries(es => es.map(x => x.id === docModal.entry.id ? { ...x, deliveredDate: engDeliveredDate } : x));
        showToast("Delivered date saved ✅");
      } else showToast(r.message || "Failed to save", "error");
    } catch { showToast("Network error", "error"); }
    finally { setEngDateSaving(false); }
  };

  const saveEngRemarks = async () => {
    if (!docModal) return;
    setEngRemarksSaving(true);
    try {
      const r = await api.procurementUpdate(docModal.entry.id, { remarks: engRemarks.trim() || null });
      if (r.success) {
        setDocModal(m => ({ ...m, entry: { ...m.entry, remarks: engRemarks.trim() } }));
        setEntries(es => es.map(x => x.id === docModal.entry.id ? { ...x, remarks: engRemarks.trim() } : x));
        showToast("Remarks saved ✅");
      } else showToast(r.message || "Failed to save", "error");
    } catch { showToast("Network error", "error"); }
    finally { setEngRemarksSaving(false); }
  };

  const saveSiteRemarks = async () => {
    if (!docModal || !siteRemarks.trim()) return;
    const name = user.fullName || user.username || "Procurement";
    const now = new Date();
    const fmtNow = now.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
    const newEntry = `[${fmtNow} · ${name}] ${siteRemarks.trim()}`;
    const existing = docModal.entry.siteRemarks;
    const combined = existing ? `${existing}\n${newEntry}` : newEntry;
    setSiteRemarksSaving(true);
    try {
      const r = await api.procurementUpdate(docModal.entry.id, { siteRemarks: combined });
      if (r.success) {
        setDocModal(m => ({ ...m, entry: { ...m.entry, siteRemarks: combined } }));
        setEntries(es => es.map(x => x.id === docModal.entry.id ? { ...x, siteRemarks: combined } : x));
        setSiteRemarks("");
        showToast("Remark added ✅");
      } else showToast(r.message || "Failed to save", "error");
    } catch { showToast("Network error", "error"); }
    finally { setSiteRemarksSaving(false); }
  };

  // ── PR Clarity flow ──────────────────────────────────────────────────
  // Procurement sends a PR back to Site Team for clarification. Works at any
  // point after OH approval — only dependency + siteRemarks change, approvalStatus
  // (the OH decision) is left untouched.
  const sendToSiteTeam = async () => {
    if (!detailRow || !prClarifyNote.trim()) return;
    const name = user.fullName || user.username || "Procurement";
    const now = new Date();
    const fmtNow = now.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
    const newEntry = `[${fmtNow} · ${name}] ${prClarifyNote.trim()}`;
    const existing = detailRow.siteRemarks;
    const combined = existing ? `${existing}\n${newEntry}` : newEntry;
    setPrClarifySaving(true);
    try {
      const r = await api.procurementUpdate(detailRow.id, { siteRemarks: combined, dependency: "Site team" });
      if (r.success) {
        setDetailRow(d => ({ ...d, siteRemarks: combined, dependency: "Site team" }));
        setEntries(es => es.map(x => x.id === detailRow.id ? { ...x, siteRemarks: combined, dependency: "Site team" } : x));
        setPrClarifyNote("");
        showToast("Sent to Site Team for clarification ✅");
      } else showToast(r.message || "Failed to save", "error");
    } catch { showToast("Network error", "error"); }
    finally { setPrClarifySaving(false); }
  };

  // Site Team replies and sends the PR back to Procurement.
  const sendBackToProcurement = async () => {
    if (!detailRow || !prReplyNote.trim()) return;
    const name = user.fullName || user.username || "Site Team";
    const now = new Date();
    const fmtNow = now.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
    const newEntry = `[${fmtNow} · ${name}] ${prReplyNote.trim()}`;
    const existing = detailRow.siteRemarks;
    const combined = existing ? `${existing}\n${newEntry}` : newEntry;
    setPrReplySaving(true);
    try {
      const r = await api.procurementUpdate(detailRow.id, { siteRemarks: combined, dependency: "Procurement" });
      if (r.success) {
        setDetailRow(d => ({ ...d, siteRemarks: combined, dependency: "Procurement" }));
        setEntries(es => es.map(x => x.id === detailRow.id ? { ...x, siteRemarks: combined, dependency: "Procurement" } : x));
        setPrReplyNote("");
        showToast("Sent back to Procurement ✅");
      } else showToast(r.message || "Failed to save", "error");
    } catch { showToast("Network error", "error"); }
    finally { setPrReplySaving(false); }
  };

  // ── User Management ──
  const openUserMgmt = async () => {
    setUserMgmtModal(true);
    setUserMgmtLoading(true);
    try {
      const r = await api.getUsers();
      if (r.success) setAllUsers(r.data);
    } catch {}
    finally { setUserMgmtLoading(false); }
  };

  const submitNewUser = async () => {
    if (!newUserForm.username || !newUserForm.password || !newUserForm.fullName) {
      showToast("Username, password and full name are required", "error"); return;
    }
    const r = await api.createUser(newUserForm);
    if (r.success) {
      let created = r.data;
      if (newUserForm.designation) {
        const dr = await api.updateUserDesignation(created.id, newUserForm.designation);
        if (dr.success) created = dr.data;
      }
      setAllUsers(u => [...u, created]);
      setNewUserForm({ username: "", password: "", fullName: "", email: "", phone: "", designation: "", role: "ENGINEER" });
      showToast(`User "${created.username}" created ✅`);
    } else {
      showToast(r.message || "Failed to create user", "error");
    }
  };

  const deactivateUser = async (id, username) => {
    const r = await api.deactivateUser(id);
    if (r.success) {
      setAllUsers(u => u.filter(x => x.id !== id));
      showToast(`${username} deactivated`);
    } else showToast(r.message || "Failed", "error");
  };

  const [pwdModal, setPwdModal]   = useState(null); // { id, username }
  const [newPwd,   setNewPwd]     = useState("");
  const [pwdLoading, setPwdLoading] = useState(false);

  // Esc and Backspace both act as a universal "go back / close" shortcut across
  // the whole app (desktop and mobile with an external/software keyboard) — Esc
  // always, Backspace only when focus isn't in an editable field, so normal text
  // deletion in inputs/textareas is never intercepted. Checked in priority order
  // from the most specific/nested dialog to the least, closing only the first
  // one found open — e.g. inside the doc modal, Esc exits edit mode first and
  // only closes the whole modal on a second press, mirroring a real "back" step.
  useEffect(() => {
    const isEditable = (el) => {
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };
    const onKeyDown = (e) => {
      if (e.key !== "Escape" && e.key !== "Backspace") return;
      if (e.key === "Backspace" && isEditable(document.activeElement)) return;
      if (docModal) {
        e.preventDefault();
        if (docEditMode) setDocEditMode(false);
        else { setDocModal(null); setDocViewIndex(0); }
        return;
      }
      if (assignModal)      { e.preventDefault(); setAssignModal(null); return; }
      if (approvalModal)    { e.preventDefault(); setApprovalModal(null); return; }
      if (sendPaymentModal) { e.preventDefault(); setSendPaymentModal(null); setSendPaymentDocNumber(""); return; }
      if (pwdModal)         { e.preventDefault(); setPwdModal(null); setNewPwd(""); return; }
      if (genDocModal)      { e.preventDefault(); setGenDocModal(false); return; }
      if (issuedModal)      { e.preventDefault(); setIssuedModal(false); return; }
      if (reassignModal)    { e.preventDefault(); setReassignModal(null); return; }
      if (closureReqModal)  { e.preventDefault(); setClosureReqModal(null); return; }
      if (closuresModal)    { e.preventDefault(); setClosuresModal(false); return; }
      if (pendingDocsModal) { e.preventDefault(); setPendingDocsModal(false); return; }
      if (pendingModal)     { e.preventDefault(); setPendingModal(false); return; }
      if (vpPendingModal)   { e.preventDefault(); setVpPendingModal(false); return; }
      if (userMgmtModal)    { e.preventDefault(); setUserMgmtModal(false); return; }
      if (projectMgmtModal) { e.preventDefault(); setProjectMgmtModal(false); return; }
      if (addVendorPage)    { e.preventDefault(); setAddVendorPage(false); setEditVendorId(null); setEditVendorStatus(null); return; }
      if (vendorModal)      { e.preventDefault(); setVendorModal(false); return; }
      if (createModal || editingEntry) return; // New/Edit PR form closes only via its Close/Cancel button
      if (detailRow)        { e.preventDefault(); setDetailRow(null); return; }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [docModal, docEditMode, assignModal, approvalModal, sendPaymentModal, pwdModal, genDocModal,
      pendingDocsModal, closureReqModal, reassignModal, issuedModal, closuresModal, pendingModal, vpPendingModal, userMgmtModal, projectMgmtModal,
      addVendorPage, vendorModal, createModal, editingEntry, detailRow]);

  const submitChangePassword = async () => {
    if (!newPwd.trim()) { showToast("Enter a new password", "error"); return; }
    setPwdLoading(true);
    try {
      const r = await api.changeUserPassword(pwdModal.id, newPwd);
      if (r.success) {
        showToast(`Password updated for ${pwdModal.username} ✅`);
        setPwdModal(null); setNewPwd("");
      } else showToast(r.message || "Failed to update password", "error");
    } catch { showToast("Error updating password", "error"); }
    finally { setPwdLoading(false); }
  };

  // ── Pending approvals ──
  const openPending = async () => {
    setPendingSearch("");
    setPendingOHActionMap({});
    try {
      const r = await api.getPending();
      if (r.success) { setPendingList(r.data); setPendingModal(true); }
    } catch { showToast("Failed to load pending", "error"); }
  };

  const submitInlineOH = async (row, overrideAction) => {
    const action = overrideAction || pendingOHActionMap[row.id] || { status: "PROCEED", comment: "" };
    if (action.status !== "PROCEED" && !(action.comment || "").trim()) {
      showToast("Remarks required when not approving", "error"); return;
    }
    setPendingOHActionMap(m => ({ ...m, [row.id]: { ...action, saving: true } }));
    try {
      const res = await api.updateApproval(row.id, { approvalStatus: action.status, comment: action.comment || "", approvedBy: "OH" });
      if (res.success) {
        setPendingList(d => d.filter(x => x.id !== row.id));
        setPendingOHCount(c => Math.max(0, c - 1));
        showToast(`#${row.id} — ${action.status === "PROCEED" ? "Approved ✅" : action.status === "HOLD" ? "On Hold ⏸" : "Not Approved ❌"}`);
        fetchEntries(true);
      } else showToast(res.message || "Failed", "error");
    } catch { showToast("Network error", "error"); }
    finally { setPendingOHActionMap(m => ({ ...m, [row.id]: { ...m[row.id], saving: false } })); }
  };

  // ── Sort ──
  const handleSort = (field) => {
    if (sortBy === field) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortBy(field); setSortDir("asc"); }
    setPage(0);
  };

  // ── Styles ──
  const s = {
    // ── Layout ──
    root: { fontFamily: "var(--hz-font)", background: "#f1f5f9", minHeight: "100vh" },
    // ── Header — flat white, sticky ──
    header: { background: "#ffffff", padding: "0 32px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "1px solid #e2e8f0", height: 80, position: "sticky", top: 0, zIndex: 100 },
    hLeft: { display: "flex", alignItems: "center", gap: 12 },
    hTitle: { fontFamily: "var(--hz-font-display)", fontSize: 28, fontWeight: 800, color: "var(--hz-ink)", letterSpacing: "-0.3px", lineHeight: 1.15 },
    hSub: { fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", marginTop: 2, letterSpacing: 0.1 },
    hRight: { display: "flex", gap: 8, alignItems: "center" },
    hBtn: (variant) => ({
      background: variant === "primary"
        ? "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)"
        : variant === "danger" ? "#fff" : "#fff",
      border: variant === "primary" ? "1px solid transparent"
        : variant === "danger" ? "1px solid #fecaca" : "1px solid #dbe3ee",
      borderRadius: 10, height: 42, boxSizing: "border-box",
      padding: variant === "primary" ? "0 20px" : "0 15px",
      color: variant === "primary" ? "var(--hz-on-dark)" : variant === "danger" ? "var(--hz-danger)" : "var(--hz-ink-2)",
      fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit",
      display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, whiteSpace: "nowrap",
      boxShadow: variant === "primary" ? "0 4px 12px rgba(37,99,235,.28)" : "0 1px 2px rgba(15,23,42,.05)",
      transition: "all .16s ease", letterSpacing: 0.1,
    }),
    hMenu: { position: "absolute", right: 0, top: "calc(100% + 8px)", zIndex: 50, minWidth: 280, background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 6, boxShadow: "0 18px 40px rgba(15,23,42,.14), 0 2px 6px rgba(15,23,42,.06)" },
    hMenuItem: { display: "flex", alignItems: "flex-start", gap: 10, width: "100%", border: "none", background: "none", borderRadius: 8, padding: "9px 10px", textAlign: "left", cursor: "pointer", fontFamily: "inherit", fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" },
    hMenuSub: { display: "block", fontSize: "var(--hz-text-xs)", fontWeight: 500, color: "var(--hz-muted)", marginTop: 1 },
    hMenuSep: { height: 1, background: "#f1f5f9", margin: "4px 6px" },
    // ── Stats ──
    statsRow: { display: "flex", gap: 12, padding: "20px 32px 0", overflowX: "auto" },
    statCard: (accent) => ({ background: "#ffffff", borderRadius: 12, padding: "18px 22px", minWidth: 136, flex: 1, border: "1px solid #e2e8f0", borderTop: `3px solid ${accent}` }),
    statLbl: { fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.6 },
    statVal: { fontSize: "var(--hz-text-3xl)", fontWeight: 700, color: "var(--hz-ink)", fontFamily: "var(--hz-font-display)", lineHeight: 1.2, marginTop: 6 },
    // ── Filter bar ──
    filterBar: { display: "flex", gap: 12, padding: "18px 32px", alignItems: "center", flexWrap: "wrap" },
    searchWrap: { position: "relative", flex: 1, minWidth: 260, maxWidth: 420 },
    searchIcon: { position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)" },
    searchInput: { width: "100%", background: "#fff", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "12px 14px 12px 40px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", boxSizing: "border-box", color: "var(--hz-ink)" },
    sel: { background: "#fff", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "12px 34px 12px 14px", fontSize: "var(--hz-text-md)", outline: "none", cursor: "pointer", fontFamily: "inherit", color: "var(--hz-ink)", appearance: "none", backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'%3E%3Cpath fill='%23000' d='M5 7L0 2h10z'/%3E%3C/svg%3E\")", backgroundRepeat: "no-repeat", backgroundPosition: "right 12px center" },
    resultCount: { marginLeft: "auto", background: "#f8fafc", color: "var(--hz-ink)", borderRadius: 20, padding: "8px 18px", fontSize: "var(--hz-text-md)", fontWeight: 600, border: "1px solid #e2e8f0" },
    // ── Table ──
    // Table and its frame shrink to the columns' content (no stretched-out empty space), up to the page width.
    tableWrap: { margin: "0 32px 24px", background: "#ffffff", borderRadius: 12, overflow: "hidden", border: "1px solid #e2e8f0", width: "fit-content", maxWidth: "calc(100% - 64px)", boxSizing: "border-box" },
    table: { width: "auto", borderCollapse: "collapse", fontSize: 24 },
    th: { background: "#f8fafc", padding: "12px 14px", textAlign: "left", fontFamily: "var(--hz-font)", fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.5, borderBottom: "1px solid #e2e8f0", whiteSpace: "nowrap", cursor: "pointer", userSelect: "none" },
    td: { padding: "15px 18px", color: "var(--hz-ink)", verticalAlign: "middle", borderBottom: "1px solid #f1f5f9", fontSize: 24, fontWeight: 500 },
    badge: (m) => ({ display: "inline-flex", alignItems: "center", gap: 5, background: m?.bg || "#f1f5f9", color: m?.color || "var(--hz-muted)", borderRadius: 5, padding: "4px 11px", fontSize: "var(--hz-text-md)", fontWeight: 600, whiteSpace: "nowrap" }),
    dot: (c) => ({ width: 6, height: 6, borderRadius: "50%", background: c, flexShrink: 0 }),
    approveBtn: { background: "#1e3a5f", border: "none", borderRadius: 6, padding: "7px 15px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-md)", fontWeight: 600, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" },
    // ── Pagination ──
    paginationRow: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 32px 24px" },
    pageInfo: { fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" },
    pageBtns: { display: "flex", gap: 4 },
    pageBtn: (active) => ({ width: 34, height: 34, borderRadius: 7, border: active ? "1.5px solid #1e3a5f" : "1.5px solid #e2e8f0", background: active ? "#eff6ff" : "#fff", color: "var(--hz-ink)", cursor: "pointer", fontSize: "var(--hz-text-md)", fontWeight: active ? 700 : 400, fontFamily: "inherit" }),
    // ── Modals ──
    overlay: { position: "fixed", inset: 0, background: "rgba(15,23,42,.45)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200 },
    modalBox: (w) => ({ background: "#fff", borderRadius: 14, width: "95%", maxWidth: w || 580, maxHeight: "88vh", overflow: "auto", boxShadow: "0 20px 56px rgba(0,0,0,.16)", animation: "slideUp .22s ease" }),
    mHeader: { background: "#0f172a", padding: "20px 26px", display: "flex", justifyContent: "space-between", alignItems: "flex-start" },
    mTitle: { fontFamily: "var(--hz-font-display)", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-lg)", letterSpacing: "-0.2px" },
    mSub: { color: "rgba(255,255,255,.5)", fontSize: "var(--hz-text-md)", marginTop: 4 },
    closeBtn: { background: "rgba(255,255,255,.1)", border: "1px solid rgba(255,255,255,.15)", color: "var(--hz-on-dark)", width: 30, height: 30, borderRadius: 6, cursor: "pointer", fontSize: "var(--hz-text-lg)" },
    mBody: { padding: "24px 26px" },
    grid2: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px 24px" },
    dLabel: { fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.7, marginBottom: 4 },
    dVal: { fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", fontWeight: 500 },
    divider: { gridColumn: "1/-1", borderTop: "1px solid #f1f5f9", paddingTop: 12, fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8, marginTop: 6 },
    formGroup: { display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 },
    label: { fontSize: "var(--hz-text-md)", fontWeight: 600, color: "var(--hz-ink-2)" },
    input: { border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "10px 13px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", width: "100%", boxSizing: "border-box", color: "var(--hz-ink)" },
    textarea: { border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "10px 13px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", width: "100%", boxSizing: "border-box", minHeight: 78, resize: "vertical", color: "var(--hz-ink)" },
    select2: { border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "10px 13px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", width: "100%", boxSizing: "border-box", background: "#fff", color: "var(--hz-ink)" },
    submitBtn: (col) => ({ background: col || "#1e3a5f", border: "none", borderRadius: 9, padding: "12px 28px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", width: "100%" }),
    toast: (type) => ({ position: "fixed", bottom: 28, right: 28, zIndex: 999, background: type === "error" ? "#dc2626" : "#0f172a", color: "var(--hz-on-dark)", borderRadius: 10, padding: "14px 22px", fontWeight: 600, fontSize: "var(--hz-text-md)", boxShadow: "0 8px 32px rgba(0,0,0,.2)", animation: "slideUp .22s ease" }),
    emptyRow: { textAlign: "center", padding: "52px 20px", color: "var(--hz-ink-2)", fontSize: "var(--hz-text-md)" },
    errorBanner: { margin: "16px 32px", padding: "13px 18px", background: "#fef2f2", borderRadius: 10, border: "1px solid #fecaca", color: "#b91c1c", fontSize: "var(--hz-text-md)" },
    pendingItem: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 0", borderBottom: "1px solid #f1f5f9" },
  };

  const SortArrow = ({ field }) => (
    <span style={{ marginLeft: 3, opacity: sortBy === field ? 1 : 0.3, fontSize: "var(--hz-text-2xs)" }}>
      {sortBy === field ? (sortDir === "asc" ? "▲" : "▼") : "⇅"}
    </span>
  );

  const canApprove = (row) =>
    row.approvalStatus === "HOLD";

  const pageNumbers = useMemo(() => {
    const nums = [];
    for (let i = 0; i < colorTotalPages; i++) nums.push(i);
    return nums.filter(p => p === 0 || p === colorTotalPages - 1 || Math.abs(p - page) <= 1);
  }, [colorTotalPages, page]);

  return (
    <>
      {pendingPrev.length > 0 && (
        <div style={{ position: "fixed", inset: 0, zIndex: 5000, background: "rgba(15,23,42,0.78)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#fff", borderRadius: 16, padding: "28px 32px", maxWidth: 400, width: "100%", textAlign: "center", boxShadow: "0 20px 50px rgba(0,0,0,0.35)" }}>
            <div style={{ fontSize: 40, marginBottom: 8 }}>🏠</div>
            <div style={{ fontSize: "var(--hz-text-xl)", fontWeight: 800, color: "var(--hz-ink)", marginBottom: 6 }}>Check out for the previous day</div>
            <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-muted)", marginBottom: 18 }}>
              You did not check out on {pendingPrev.map(p => p.workDate).join(", ")}. Please check out for {pendingPrev.length > 1 ? "those days" : "that day"} to continue.
            </div>
            <button onClick={checkOutPreviousDay} disabled={prevBusy}
              style={{ border: "none", borderRadius: 10, padding: "11px 22px", background: "#dc2626", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: prevBusy ? "default" : "pointer", fontFamily: "inherit", opacity: prevBusy ? 0.7 : 1 }}>
              {prevBusy ? "Checking out…" : "Check out previous day"}
            </button>
            <div style={{ marginTop: 12 }}>
              <button onClick={() => setGateLeaveOpen(true)}
                style={{ border: "1.5px solid #1e3a5f", borderRadius: 10, padding: "9px 20px", background: "#fff", color: "#1e3a5f", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                Apply for leave
              </button>
            </div>
            <div style={{ marginTop: 14 }}>
              <button onClick={handleLogout} style={{ border: "none", background: "none", color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)", cursor: "pointer", fontFamily: "inherit", textDecoration: "underline" }}>Log out</button>
            </div>
          </div>
        </div>
      )}
      {needsCheckIn && (
        <div style={{ position: "fixed", inset: 0, zIndex: 5000, background: "rgba(15,23,42,0.78)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, overflowY: "auto" }}>
          <div style={{ maxWidth: 440, width: "100%", textAlign: "center" }}>
            <div style={{ color: "var(--hz-on-dark)", fontSize: "var(--hz-text-xl)", fontWeight: 800, marginBottom: 4 }}>Check in to start your day</div>
            <div style={{ color: "#cbd5e1", fontSize: "var(--hz-text-md)", marginBottom: 14 }}>You need to check in for today before you can use the dashboard.</div>
            <TodayAttendanceCard user={user} style={{ margin: "0 auto", textAlign: "left" }} />
            <div style={{ marginTop: 14 }}>
              <button onClick={() => setGateLeaveOpen(true)}
                style={{ border: "1.5px solid #fff", borderRadius: 10, padding: "9px 20px", background: "transparent", color: "#fff", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                Apply for leave instead
              </button>
            </div>
            <div style={{ marginTop: 14 }}>
              <button onClick={handleLogout} style={{ border: "none", background: "none", color: "#cbd5e1", fontSize: "var(--hz-text-sm)", cursor: "pointer", fontFamily: "inherit", textDecoration: "underline" }}>Log out</button>
            </div>
          </div>
        </div>
      )}
      {gateLeaveOpen && (pendingPrev.length > 0 || needsCheckIn) && (
        <div style={{ position: "fixed", inset: 0, zIndex: 5100, background: "rgba(15,23,42,0.6)", display: "flex", justifyContent: "center", padding: 16, overflowY: "auto" }}>
          <div style={{ background: "var(--hz-bg)", borderRadius: 16, width: "100%", maxWidth: 1100, alignSelf: "flex-start", boxShadow: "0 20px 50px rgba(0,0,0,0.35)", overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px", background: "#fff", borderBottom: "1px solid var(--hz-border)" }}>
              <div style={{ fontSize: "var(--hz-text-lg)", fontWeight: 800, color: "var(--hz-ink)" }}>Apply for leave</div>
              <button onClick={() => { setGateLeaveOpen(false); window.dispatchEvent(new Event("attendance-changed")); }}
                style={{ border: "1px solid var(--hz-border-strong)", background: "#fff", borderRadius: 8, padding: "6px 14px", fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>Close</button>
            </div>
            <div style={{ padding: 16 }}><LeavePage user={user} /></div>
          </div>
        </div>
      )}
      <style>{FONT}</style>
      <style>{`
        @keyframes slideUp { from { opacity:0; transform:translateY(18px); } to { opacity:1; transform:translateY(0); } }
        * { box-sizing: border-box; }
        body { margin: 0; font-family: 'Inter', 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif; font-size: 15px; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
        input[type=number]::-webkit-inner-spin-button,
        input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
        input[type=number] { -moz-appearance: textfield; }
        ::-webkit-scrollbar { width:5px; height:5px; }
        ::-webkit-scrollbar-track { background:#f8fafc; }
        ::-webkit-scrollbar-thumb { background:#cbd5e1; border-radius:8px; }
        .doc-content-scroll { scrollbar-width: auto; }
        .doc-content-scroll::-webkit-scrollbar { width:12px; height:12px; }
        .doc-content-scroll::-webkit-scrollbar-track { background:#f1f5f9; }
        .doc-content-scroll::-webkit-scrollbar-thumb { background:#000; border-radius:8px; border:2px solid #f1f5f9; }
        .doc-content-scroll::-webkit-scrollbar-thumb:hover { background:#000; }
        tr:hover td { background:#f8fafc !important; transition: background .1s; }
        input:focus, select:focus, textarea:focus { border-color:#1e3a5f !important; box-shadow: 0 0 0 3px rgba(30,58,95,.08) !important; }
        .app-filterbar input::placeholder { color:#000; opacity:1; }
        .hbtn-hover:hover { background:#f1f5f9 !important; border-color:#b6c4d6 !important; color:#0f172a !important; transform:translateY(-1px); }
        .hmenu-item:hover { background:#f1f5f9 !important; }
        .hmenu-danger:hover { background:#fef2f2 !important; }
        .hmenu-item b { font-weight:600; }
        @media (max-width: 768px) { .app-hlabel { display:none !important; } .app-umenu { padding: 0 6px 0 4px !important; } .app-hright .hmenu-item { font-size: 13.5px !important; padding: 9px 10px !important; min-height: 0 !important; height: auto !important; } }
        .hbtn-danger-hover:hover { background:rgba(239,68,68,0.11) !important; border-color:rgba(239,68,68,0.32) !important; }
        .hbtn-primary-hover:hover { opacity:0.88; box-shadow:0 4px 16px rgba(37,99,235,0.38) !important; }
        @media (max-width: 768px) {
          .app-header { padding: 0 12px !important; height: auto !important; min-height: 56px; flex-wrap: wrap; gap: 8px; padding-top: 8px !important; padding-bottom: 8px !important; }
          .app-hright { flex-wrap: wrap !important; gap: 5px !important; justify-content: flex-start; }
          .app-hright button { padding: 6px 10px !important; font-size: 11px !important; }
          .app-hbadge { display: flex !important; padding: 4px 10px 4px 4px !important; gap: 6px !important; }
          .app-hbadge > div:first-child { width: 22px !important; height: 22px !important; font-size: 10px !important; }
          .app-hbadge > div:last-child > div:first-child { font-size: 11px !important; }
          .app-hbadge > div:last-child > div:last-child { font-size: 9px !important; }
          .app-tabs { padding: 0 8px !important; overflow-x: auto !important; -webkit-overflow-scrolling: touch; }
          .app-tabs button { padding: 10px 12px !important; font-size: 12px !important; white-space: nowrap; }
          .app-statsrow { padding: 10px 10px 0 !important; gap: 10px !important; flex-direction: column !important; }
          .app-statsrow > div { min-width: unset !important; width: 100% !important; }
          .app-statsrow .stat-val { font-size: 22px !important; }
          /* Dependency: 6 tiles overflow a single row and get clipped on mobile — wrap into a 3x2 grid instead */
          .dep-tile-row { flex-wrap: wrap !important; }
          .dep-tile { flex: 1 1 33.333% !important; min-width: 0 !important; box-sizing: border-box; border-bottom: 1px solid #f1f5f9; }
          .dep-tile:nth-child(3n) { border-right: none !important; }
          .dep-tile:nth-last-child(-n+3) { border-bottom: none; }
          .app-filterbar { padding: 10px 12px !important; gap: 8px !important; }
          .app-tablewrap { margin: 0 8px 14px !important; max-width: calc(100% - 16px) !important; }
          .app-pagination { padding: 10px 12px 18px !important; flex-direction: column !important; align-items: flex-start !important; gap: 8px !important; }
          .app-errbanner { margin: 10px 10px !important; }
        }
        @media (max-width: 480px) {
          .app-hright button { padding: 5px 8px !important; font-size: 10px !important; }
          .app-statsrow > div { min-width: 88px !important; }
        }
        /* Mobile/tablet, any orientation: compact the entries table enough that every column
           fits in one view instead of needing the horizontal scroll it falls back to otherwise. */
        @media (max-width: 1024px) {
          .app-tablewrap { margin: 0 8px 14px !important; max-width: calc(100% - 16px) !important; }
          .app-tablewrap table { font-size: 11px !important; }
          .app-tablewrap th { padding: 6px 5px !important; font-size: 10.5px !important; letter-spacing: 0.2px !important; }
          .app-tablewrap td { padding: 6px 5px !important; font-size: 11px !important; }
          .app-tablewrap td button { padding: 3px 6px !important; font-size: 10px !important; }
          .app-tablewrap td .cell-badge { font-size: 10px !important; padding: 2px 6px !important; }
          .app-tablewrap td.cell-trunc-lg { max-width: 90px !important; }
          .app-tablewrap td.cell-trunc-sm { max-width: 60px !important; }
          /* Freeze Select through Item in place while Req Date onward scrolls underneath. */
          .app-tablewrap .freeze-col { position: sticky !important; z-index: 2; box-sizing: border-box; overflow: hidden !important; white-space: nowrap !important; text-overflow: ellipsis !important; }
          .app-tablewrap th.freeze-col { z-index: 3; }
          .app-tablewrap td.freeze-col { background: #fff !important; }
          .app-tablewrap .freeze-1 { left: 0;   width: 32px !important; min-width: 32px !important; max-width: 32px !important; }
          .app-tablewrap .freeze-2 { left: 32px;  width: 34px !important; min-width: 34px !important; max-width: 34px !important; }
          .app-tablewrap .freeze-3 { left: 66px;  width: 64px !important; min-width: 64px !important; max-width: 64px !important; }
          .app-tablewrap .freeze-4 { left: 130px; width: 80px !important; min-width: 80px !important; max-width: 80px !important; }
          .app-tablewrap .freeze-5 { left: 210px; width: 90px !important; }
          .app-tablewrap .freeze-6 { left: 300px; width: 90px !important; box-shadow: 3px 0 6px -3px rgba(15,23,42,.15); }
        }
        /* Narrow portrait phones: squeeze further — there just isn't 1024px-worth of columns'
           room otherwise, so this is as tight as the text can go and stay legible. */
        @media (max-width: 480px) {
          .app-tablewrap table { font-size: 9.5px !important; }
          .app-tablewrap th { padding: 5px 3px !important; font-size: 9px !important; letter-spacing: 0 !important; }
          .app-tablewrap td { padding: 5px 3px !important; font-size: 9.5px !important; }
          .app-tablewrap td button { padding: 2px 4px !important; font-size: 8.5px !important; }
          .app-tablewrap td .cell-badge { font-size: 8.5px !important; padding: 1px 5px !important; gap: 3px !important; }
          .app-tablewrap td.cell-trunc-lg { max-width: 58px !important; }
          .app-tablewrap td.cell-trunc-sm { max-width: 40px !important; }
          .app-tablewrap .freeze-1 { width: 24px !important; min-width: 24px !important; max-width: 24px !important; }
          .app-tablewrap .freeze-2 { left: 24px;  width: 26px !important; min-width: 26px !important; max-width: 26px !important; }
          .app-tablewrap .freeze-3 { left: 50px;  width: 48px !important; min-width: 48px !important; max-width: 48px !important; }
          .app-tablewrap .freeze-4 { left: 98px;  width: 58px !important; min-width: 58px !important; max-width: 58px !important; }
          .app-tablewrap .freeze-5 { left: 156px; width: 58px !important; }
          .app-tablewrap .freeze-6 { left: 214px; width: 58px !important; }
        }
        .doc-modal-footer {
          max-height: 42vh;
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
          overscroll-behavior: contain;
          scrollbar-width: auto;
        }
        .doc-modal-footer::-webkit-scrollbar { width:12px; height:12px; }
        .doc-modal-footer::-webkit-scrollbar-track { background:#f1f5f9; }
        .doc-modal-footer::-webkit-scrollbar-thumb { background:#000; border-radius:8px; border:2px solid #f1f5f9; }
        .doc-modal-footer::-webkit-scrollbar-thumb:hover { background:#000; }
        @media (max-width: 768px) {
          .doc-modal-overlay { align-items: flex-start !important; }
          .doc-modal-box {
            width: 100% !important;
            max-width: 100% !important;
            height: 100vh !important;
            max-height: 100vh !important;
            border-radius: 0 !important;
            margin: 0 !important;
          }
          .doc-modal-footer {
            max-height: 50vh !important;
          }
        }
      `}</style>

      <div style={s.root}>
        {/* ─── HEADER ─── */}
        <div style={s.header} className="app-header">
          <div style={s.hLeft}>
            <img src="https://happizo.com/assets/myimages/logo.png" alt="Happizo" style={{ height: 46, objectFit: "contain" }} />
            <div style={{ borderLeft: "1px solid #e2e8f0", paddingLeft: 12 }}>
              <div style={s.hTitle} className="app-hTitle">{mainTab === "home" ? "Happizo CloudDesk" : mainTab === "vendors" ? "Procurement Tracker — Vendors" : mainTab === "oem" ? "Procurement Tracker — OEM Database" : mainTab === "projects" ? "Happizo Project Management Dashboard" : mainTab === "account" ? "Happizo Account Management Dashboard" : mainTab === "hr" ? "Happizo HR Dashboard" : mainTab === "operations" ? "Happizo Operations Dashboard" : mainTab === "chatbot" ? "Happizo Chat Bot" : mainTab === "bugs" ? "Happizo Bug Tracker" : mainTab === "happizo-info" ? "Happizo Info" : "Procurement Tracker"}</div>
            </div>
          </div>
          <div style={s.hRight} className="app-hright">
            {user?.isTestAccount && (
              <div title="You are logged into a test account. All data you see/create is isolated from production." style={{ display: "flex", alignItems: "center", gap: 6, background: "#fef3c7", color: "#92400e", border: "1px solid #fbbf24", borderRadius: 50, padding: "5px 14px", fontSize: "var(--hz-text-sm)", fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase" }}>
                🧪 Test Mode
              </div>
            )}
{/* Data & backup actions — one tidy menu instead of a row of buttons */}
            {mainTab !== "hr" && (isAdmin || isProcurement || isVP) && (
              <div style={{ position: "relative" }}>
                <button className="hbtn-hover" style={s.hBtn("ghost")} onClick={() => setHeaderMenu(m => m === "data" ? null : "data")}
                  aria-haspopup="menu" aria-expanded={headerMenu === "data"} title="Export & backup">
                  <Database size={16} strokeWidth={2} /> <span className="app-hlabel">Data</span> <ChevronDown size={15} strokeWidth={2.2} style={{ opacity: .6, transform: headerMenu === "data" ? "rotate(180deg)" : "none", transition: "transform .15s" }} />
                </button>
                {headerMenu === "data" && (
                  <div role="menu" style={s.hMenu}>
                    {(isAdmin || isProcurement) && (
                      <button role="menuitem" className="hmenu-item" style={s.hMenuItem} onClick={() => { setHeaderMenu(null); exportCSV(); }}>
                        <FileText size={16} strokeWidth={2} style={{ color: "var(--hz-muted)" }} />
                        <span><b>Export to CSV</b><small style={s.hMenuSub}>Current list, with filters</small></span>
                      </button>
                    )}
                    {(isAdmin || isVP) && (<>
                      {(isAdmin || isProcurement) && <div style={s.hMenuSep} />}
                      <button role="menuitem" className="hmenu-item" style={s.hMenuItem} onClick={() => { setHeaderMenu(null); downloadBackup(); }}>
                        <Download size={16} strokeWidth={2} style={{ color: "var(--hz-muted)" }} />
                        <span><b>Download backup</b><small style={s.hMenuSub}>ZIP of database, uploads & Excel</small></span>
                      </button>
                      <button role="menuitem" className="hmenu-item" style={s.hMenuItem} onClick={() => { setHeaderMenu(null); emailBackup(); }}>
                        <Mail size={16} strokeWidth={2} style={{ color: "var(--hz-muted)" }} />
                        <span><b>Email backup</b><small style={s.hMenuSub}>Send the backup to the admin</small></span>
                      </button>
                      <div style={s.hMenuSep} />
                      <button role="menuitem" className="hmenu-item hmenu-danger" style={{ ...s.hMenuItem, color: "#b91c1c" }} onClick={() => { setHeaderMenu(null); restoreBackup(); }}>
                        <Upload size={16} strokeWidth={2} />
                        <span><b>Restore from backup…</b><small style={{ ...s.hMenuSub, color: "#ef4444" }}>Overwrites current data</small></span>
                      </button>
                    </>)}
                  </div>
                )}
              </div>
            )}
            {mainTab === "entries" && !isCeo && (
              <button className="hbtn-primary-hover" style={s.hBtn("primary")} onClick={() => {
                setEditingEntry(null);
                setCreateForm({ raisedBy: user.fullName || user.username, onBehalf: "", projectName: "", boqNo: "", materialRequired: "", specification: "", brand: "", unit: "", quantity: "", vendor: "", pwjType: "", approvalStatus: "PROCEED", status: "OPEN", visibility: "PRIVATE", sharedWithEngineers: [] });
                setCreateModal(true);
                fetchManagedProjects();
              }}>
                <Plus size={17} strokeWidth={2.2} /> New Entry
              </button>
            )}

            <div style={{ width: 1, height: 28, background: "#e2e8f0", margin: "0 4px" }} />

            {/* Account menu — avatar, name & role; profile and sign-out live inside */}
            <div style={{ position: "relative" }}>
              <button className="hbtn-hover app-umenu" onClick={() => setHeaderMenu(m => m === "user" ? null : "user")} aria-haspopup="menu" aria-expanded={headerMenu === "user"}
                style={{ display: "flex", alignItems: "center", gap: 10, background: "#fff", borderRadius: 10, height: 42, boxSizing: "border-box", padding: "0 10px 0 5px", border: "1px solid #dbe3ee", boxShadow: "0 1px 2px rgba(15,23,42,.05)", cursor: "pointer", fontFamily: "inherit" }}>
                <div style={{ width: 32, height: 32, borderRadius: 8, background: roleMeta.bg, color: roleMeta.color, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: "var(--hz-text-md)", flexShrink: 0 }}>
                  {(user.fullName || user.username || "?").charAt(0).toUpperCase()}
                </div>
                <div className="app-hlabel" style={{ lineHeight: 1.2, textAlign: "left" }}>
                  <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 700, color: "var(--hz-ink)", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{user.fullName || user.username}</div>
                  <div style={{ fontSize: "var(--hz-text-xs)", fontWeight: 600, color: "var(--hz-muted)", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{user.designation || roleMeta.label}</div>
                </div>
                <ChevronDown size={15} strokeWidth={2.2} style={{ color: "var(--hz-faint)", transform: headerMenu === "user" ? "rotate(180deg)" : "none", transition: "transform .15s" }} />
              </button>
              {headerMenu === "user" && (
                <div role="menu" style={{ ...s.hMenu, minWidth: 250 }}>
                  <div style={{ padding: "10px 12px 12px", display: "flex", alignItems: "center", gap: 10, borderBottom: "1px solid #f1f5f9", marginBottom: 4 }}>
                    <div style={{ width: 38, height: 38, borderRadius: 10, background: roleMeta.bg, color: roleMeta.color, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: "var(--hz-text-lg)" }}>
                      {(user.fullName || user.username || "?").charAt(0).toUpperCase()}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 700, color: "var(--hz-ink)" }}>{user.fullName || user.username}</div>
                      <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)" }}>@{user.username}</div>
                      <span style={{ display: "inline-block", marginTop: 4, fontSize: "var(--hz-text-2xs)", fontWeight: 700, color: roleMeta.color, background: roleMeta.bg, borderRadius: 999, padding: "2px 8px", letterSpacing: .3 }}>{roleMeta.label}</span>
                    </div>
                  </div>
                  <button role="menuitem" className="hmenu-item" style={s.hMenuItem} onClick={() => { setHeaderMenu(null); setMainTab("hr"); setHrInitialTab("my-profile"); }}>
                    <UserCog size={16} strokeWidth={2} style={{ color: "var(--hz-muted)" }} /> <span><b>My profile</b></span>
                  </button>
                  <div style={s.hMenuSep} />
                  <button role="menuitem" className="hmenu-item hmenu-danger" style={{ ...s.hMenuItem, color: "#b91c1c" }} onClick={() => { setHeaderMenu(null); handleLogout(); }}>
                    <LogOut size={16} strokeWidth={2} /> <span><b>Sign out</b></span>
                  </button>
                </div>
              )}
            </div>
            {headerMenu && headerMenu !== "modules" && <div onClick={() => setHeaderMenu(null)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />}
          </div>
        </div>

        {/* ─── MAIN TABS ─── */}
        <div className="app-tabs" style={{ display: "flex", alignItems: "stretch", gap: 4, padding: "0 24px", background: "#fff", borderBottom: "1px solid #e2e8f0", boxShadow: "0 1px 3px rgba(15,23,42,.06)" }}>
          {(() => {
            // One shared look for every tab: muted when idle, navy with an underline when active,
            // soft hover, and a refined count pill.
            const tab = (active, tone) => ({
              border: "none", cursor: "pointer", fontFamily: "inherit", position: "relative", textDecoration: "none", boxSizing: "border-box",
              display: "flex", alignItems: "center", gap: 8, whiteSpace: "nowrap",
              padding: "0 22px", height: 64, fontSize: "var(--hz-text-xl)", fontWeight: active ? 800 : 600, letterSpacing: 0.1,
              color: active ? "var(--hz-primary)" : (tone || "var(--hz-ink-2)"), background: active ? "#eef3fa" : "transparent",
              borderBottom: active ? "3px solid #1e3a5f" : "3px solid transparent", marginBottom: -1,
              transition: "color .15s, background .15s",
            });
            const hover = (e, on) => { if (!e.currentTarget.dataset.active) e.currentTarget.style.background = on ? "#f1f5f9" : "transparent"; };
            const pill = (n) => n ? (
              <span style={{ minWidth: 22, height: 22, padding: "0 7px", borderRadius: 999, background: "#dc2626", color: "var(--hz-on-dark)", boxShadow: "0 2px 6px rgba(220,38,38,.45)", fontSize: "var(--hz-text-xs)", fontWeight: 800,
                display: "inline-flex", alignItems: "center", justifyContent: "center", lineHeight: 1 }}>{n > 99 ? "99+" : n}</span>
            ) : null;
            const labels = { entries: "Procurement", hr: "HR", operations: "Operations", chatbot: "Chat Bot", vendors: "Vendors", projects: "Projects", account: "Account", sales: "Sales", bugs: "Bug Tracker" };
            const homeActive = mainTab === "home";
            const procTabs = mainTab === "entries" || mainTab === "vendors" || mainTab === "oem";
            const showApprovals = mainTab === "entries" && (isAdmin || isOH || isVP || isCeo);
            const showDocs = mainTab === "entries" && isVP;
            return (
              <>
                <a href={moduleHref("home")} onClick={inPlace(() => setMainTab("home"))} title="Home" aria-label="Home" data-active={homeActive ? "1" : undefined}
                  onMouseEnter={e => hover(e, true)} onMouseLeave={e => hover(e, false)}
                  style={{ ...tab(homeActive), padding: "0 16px" }}>
                  <Home size={26} strokeWidth={homeActive ? 2.3 : 1.9} />
                </a>

                {mainTab !== "home" && (() => {
                  // Module switcher: the current module's name opens a menu of every module this role can open,
                  // with what's waiting in each — no trip back to Home to change module.
                  const cur = NAV_BY_KEY[navKeyOf(mainTab)];
                  const CurIcon = cur?.icon || LayoutGrid;
                  const counts = notifs.reduce((m, n) => { const k = navKeyOf(n.module); m[k] = (m[k] || 0) + Number(n.count || 0); return m; }, { entries: procurementPending });
                  const items = MODULE_NAV.filter(m => canOpenModule(m.key, user?.role));
                  const others = items.filter(m => m.key !== cur?.key).reduce((t, m) => t + (counts[m.key] || 0), 0);
                  const open = headerMenu === "modules";
                  return (
                    <>
                      <span aria-hidden style={{ width: 1, alignSelf: "center", height: 22, background: "#e2e8f0", margin: "0 6px" }} />
                      <div style={{ position: "relative", display: "flex" }}>
                        <button onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setModAnchor({ left: Math.max(8, Math.min(r.left, window.innerWidth - 328)), top: r.bottom + 6 }); setHeaderMenu(m => m === "modules" ? null : "modules"); }} aria-haspopup="menu" aria-expanded={open}
                          title="Switch module" data-active={procTabs ? undefined : "1"}
                          onMouseEnter={e => hover(e, true)} onMouseLeave={e => hover(e, false)} style={{ ...tab(!procTabs), gap: 8 }}>
                          <span style={{ width: 36, height: 36, borderRadius: 10, background: cur?.color || "#64748b", display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
                            <CurIcon size={22} color="#fff" strokeWidth={2.1} />
                          </span>
                          {cur?.label || labels[mainTab] || mainTab}
                          {others > 0 && <span title={`${others} waiting in other modules`} style={{ width: 8, height: 8, borderRadius: 99, background: "#dc2626" }} />}
                          <ChevronDown size={15} strokeWidth={2.2} style={{ opacity: .6, transform: open ? "rotate(180deg)" : "none", transition: "transform .15s" }} />
                        </button>
                        {open && (<>
                          <div onClick={() => setHeaderMenu(null)} style={{ position: "fixed", inset: 0, zIndex: 1000 }} />
                          <div role="menu" aria-label="Modules" style={{ position: "fixed", top: modAnchor?.top ?? 120, left: modAnchor?.left ?? 8, zIndex: 1001, width: 320, maxHeight: `calc(100vh - ${(modAnchor?.top ?? 120) + 12}px)`, overflowY: "auto", maxWidth: "calc(100vw - 24px)", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, boxShadow: "0 16px 40px rgba(15,23,42,.16)", padding: 6 }}>
                            <div style={{ padding: "6px 10px 8px", fontSize: "var(--hz-text-2xs)", fontWeight: 700, color: "var(--hz-muted)", textTransform: "uppercase", letterSpacing: .4 }}>Go to module</div>
                            {items.map(m => {
                              const Icon = m.icon; const active = m.key === cur?.key;
                              return (
                                <a key={m.key} role="menuitem" className="hmenu-item" href={moduleHref(m.key)} onClick={inPlace(() => { setHeaderMenu(null); setMainTab(m.key); })}
                                  style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", boxSizing: "border-box", textDecoration: "none", border: "none", borderRadius: 10, padding: "8px 10px", cursor: "pointer", fontFamily: "inherit", textAlign: "left",
                                    background: active ? "#f1f5f9" : "transparent", fontSize: "var(--hz-text-lg)", fontWeight: active ? 800 : 600, color: "var(--hz-ink)" }}>
                                  <span style={{ width: 44, height: 44, borderRadius: 12, background: `linear-gradient(135deg, ${m.grad[0]}, ${m.grad[1]})`, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
                                    <Icon size={26} color="#fff" strokeWidth={1.9} />
                                  </span>
                                  <span style={{ flex: 1 }}>{m.label}</span>
                                  {counts[m.key] > 0 && pill(counts[m.key])}
                                  {active && <Check size={16} color="#0d9488" strokeWidth={2.6} />}
                                </a>
                              );
                            })}
                            <div style={{ height: 1, background: "#f1f5f9", margin: "6px 4px" }} />
                            <a role="menuitem" className="hmenu-item" href={moduleHref("home")} onClick={inPlace(() => { setHeaderMenu(null); setMainTab("home"); })}
                              style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", boxSizing: "border-box", textDecoration: "none", border: "none", borderRadius: 10, padding: "8px 10px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", background: "transparent", fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)" }}>
                              <Home size={22} strokeWidth={2} style={{ margin: "0 11px" }} /> All modules (Home)
                            </a>
                          </div>
                        </>)}
                      </div>
                    </>
                  );
                })()}
                {procTabs && (
                  <>
                    <a href={moduleHref("entries")} onClick={inPlace(() => setMainTab("entries"))} data-active={mainTab === "entries" ? "1" : undefined}
                      onMouseEnter={e => hover(e, true)} onMouseLeave={e => hover(e, false)} style={tab(mainTab === "entries")}>
                      <FileText size={18} strokeWidth={2} /> Entries
                    </a>
                    {canOpenModule("vendors", user?.role) && (
                      <a href={moduleHref("vendors")} onClick={inPlace(() => setMainTab("vendors"))} data-active={mainTab === "vendors" || mainTab === "oem" ? "1" : undefined}
                        onMouseEnter={e => hover(e, true)} onMouseLeave={e => hover(e, false)} style={tab(mainTab === "vendors" || mainTab === "oem")}>
                        <Building2 size={18} strokeWidth={2} /> Vendors {pill(pendingVendorCount)}
                      </a>
                    )}
                  </>
                )}

                {(showApprovals || showDocs) && <span aria-hidden style={{ width: 1, alignSelf: "center", height: 22, background: "#e2e8f0", margin: "0 6px" }} />}

                {showApprovals && (
                  <button onClick={openPending} onMouseEnter={e => hover(e, true)} onMouseLeave={e => hover(e, false)} style={tab(false)}>
                    <Clock size={18} strokeWidth={2} /> Pending OH {pill(pendingOHCount)}
                  </button>
                )}
                {showDocs && (
                  <button onClick={openPendingClosures} onMouseEnter={e => hover(e, true)} onMouseLeave={e => hover(e, false)} style={tab(false)}>
                    <Lock size={18} strokeWidth={2} /> Closure Approvals {pill(pendingClosures.length)}
                  </button>
                )}
                {showDocs && (
                  <button onClick={openPendingDocs} onMouseEnter={e => hover(e, true)} onMouseLeave={e => hover(e, false)} style={tab(false)}>
                    <FileCheck size={18} strokeWidth={2} /> Doc Approvals {pill(pendingDocCount)}
                  </button>
                )}
              </>
            );
          })()}

          {/* Attendance check-in/out — right side of this same row, Home tab only */}
          {mainTab === "home" && (
            <div style={{ marginLeft: "auto" }}>
              <AttendanceIconButton user={user} compact />
            </div>
          )}
        </div>

        {mainTab === "home" && (
          <HomeDashboard
            user={user}
            isAdmin={isAdmin} isProcurement={isProcurement}
            isEngineer={isEngineer} isVP={isVP} isOH={isOH} isCeo={isCeo} isProjectManager={isProjectManager}
            isProcurementEngineer={isProcurementEngineer} isCostingPlanningEngineer={isCostingPlanningEngineer}
            isBillingEngineer={isBillingEngineer}
            onNavigate={key => setMainTab(key)}
            onOpenHr={tab => { setMainTab("hr"); setHrInitialTab(tab); }}
            onManageUsers={openUserMgmt}
            notifs={notifs}
            procurementPending={procurementPending}
          />
        )}

        {mainTab === "chatbot" && <AiAssistant user={user} />}

        {mainTab === "operations" && (
          <OperationsSection user={user} onCreateFromBOQ={handleCreateFromBOQ} />
        )}

        {mainTab === "hr" && (
          <HRSection user={user} notifs={notifs} initialTab={hrInitialTab} onConsumeInitialTab={() => setHrInitialTab(null)} />
        )}

        {mainTab === "bugs" && <BugTrackerPage user={user} />}

        {(mainTab === "vendors" || mainTab === "oem") && (
          <div style={{ background: "#f8fafc", borderBottom: "1px solid #e2e8f0", padding: "10px 32px", display: "flex", gap: 8 }}>
            {[["vendors", "Vendor Management"], ["oem", "OEM Database"]].map(([key, label]) => {
              const active = mainTab === key;
              return (
                <a key={key} href={moduleHref(key)} onClick={inPlace(() => setMainTab(key))}
                  style={{
                    border: active ? "none" : "1.5px solid #e2e8f0", borderRadius: 20, padding: "6px 15px", textDecoration: "none",
                    background: active ? "#1e3a5f" : "#fff", color: active ? "var(--hz-on-dark)" : "var(--hz-ink-2)",
                    fontWeight: active ? 700 : 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
                  }}>
                  {label}
                </a>
              );
            })}
          </div>
        )}

        {mainTab === "oem" && <OemDatabasePage user={user} />}

        {mainTab === "happizo-info" && (
          <div style={{ background: "#f1f5f9", minHeight: "calc(100vh - 108px)" }}>
            <div style={{ background: "#f8fafc", borderBottom: "1px solid #e2e8f0", padding: "10px 32px", display: "flex", gap: 8 }}>
              {[["general", "General"], ["policies", "Policies"], ["sop", "SOP"]].map(([key, label]) => {
                const active = happizoInfoTab === key;
                return (
                  <button key={key} onClick={() => setHappizoInfoTab(key)}
                    style={{
                      border: active ? "none" : "1.5px solid #e2e8f0", borderRadius: 20, padding: "6px 15px",
                      background: active ? "#1e3a5f" : "#fff", color: active ? "var(--hz-on-dark)" : "var(--hz-ink-2)",
                      fontWeight: active ? 700 : 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
                    }}>
                    {label}
                  </button>
                );
              })}
            </div>
            {happizoInfoTab === "general" && (
              <>
                <HolidaysPage user={user} />
                <CompanyDocumentsPage user={user} category="General" title="General" icon="📄" description="General company documents and reference material." />
              </>
            )}
            {happizoInfoTab === "policies" && (
              <CompanyDocumentsPage user={user} category="Policy" title="Policies" icon="📋" description="Company policies — HSE, HR, and other governing documents." />
            )}
            {happizoInfoTab === "sop" && (
              <CompanyDocumentsPage user={user} category="SOP" title="SOP" icon="📘" description="Standard Operating Procedures for site and office processes." />
            )}
          </div>
        )}

        {mainTab === "entries" && <>
        {/* ─── PAYMENT REQUESTS waiting for this procurement person ─── */}
        {payReqsToDecide.length > 0 && (
          <div className="payreq-banner" style={{ margin: "20px 32px 0", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 14, padding: "12px 16px" }}>
            <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 800, color: "#92400e", marginBottom: 8 }}>
              {payReqsToDecide.length} payment request{payReqsToDecide.length === 1 ? "" : "s"} waiting for your approval
            </div>
            {payReqsToDecide.map(p => (
              <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "6px 0", borderTop: "1px solid #fef3c7" }}>
                <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", flex: "1 1 320px" }}>
                  <b>{fmtRupee(p.amount)}</b> · PR #{p.pwjEntryId}{p.material ? ` · ${p.material}` : ""} · {p.projectName} · {p.docNumber || p.entryDocNumber || p.pwjType}
                  <span style={{ color: "#78350f" }}> — requested by {p.requestedByName}{p.paymentStage ? `, ${p.paymentStage.replace("_", " ").toLowerCase()}` : ""}{p.remarks ? ` (${p.remarks})` : ""}</span>
                </span>
                <span style={{ display: "inline-flex", gap: 8 }}>
                  <ApproveBtn title="Approve — send to Accounts" onClick={() => decidePayReq(p, "approve")} />
                  <RejectBtn title="Reject" onClick={() => decidePayReq(p, "reject")} />
                </span>
              </div>
            ))}
          </div>
        )}
        {/* ─── STATS ─── */}
        <div className="app-statsrow" style={{ display: "flex", gap: 14, padding: "20px 32px 0", flexWrap: "wrap" }}>
          {/* ── Group 1: PR Status ── */}
          {[
            [
              { label: "Total PRs", value: stats.total,  accent: "#3b82f6", dot: "#3b82f6", statusV: null,     approvalV: null },
              { label: "Closed",    value: stats.closed, accent: "#22c55e", dot: "#22c55e", statusV: "CLOSED", approvalV: null },
              { label: "Open",      value: stats.open,   accent: "#f59e0b", dot: "#f59e0b", statusV: "OPEN",   approvalV: null },
            ],
          ].map((group, gi) => (
            <div key={gi} style={{ flex: 1, minWidth: 280, background: "#fff", borderRadius: 16, border: "1px solid #e2e8f0", boxShadow: "0 2px 12px rgba(15,23,42,.06)", overflow: "hidden" }}>
              <div style={{ padding: "8px 16px 6px", background: gi === 0 ? "linear-gradient(90deg,#eff6ff,#f8fafc)" : "linear-gradient(90deg,#fff7ed,#f8fafc)", borderBottom: "1px solid #f1f5f9", display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: gi === 0 ? "#3b82f6" : "#f97316", display: "inline-block" }} />
                <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink)", textTransform: "uppercase", letterSpacing: 1 }}>
                  {gi === 0 ? "PR Status" : "Approval Status"}
                </span>
              </div>
              <div style={{ display: "flex" }}>
                {group.map((c, ci) => {
                  const isActive = c.statusV ? statusF === c.statusV : c.approvalV ? approvalF === c.approvalV : statusF === "ALL" && approvalF === "ALL";
                  return (
                    <div key={c.label}
                      onClick={() => { setStatusF(c.statusV || "ALL"); setApprovalF(c.approvalV || "ALL"); setPage(0); }}
                      style={{
                        flex: 1, padding: "14px 16px", cursor: "pointer", textAlign: "center",
                        borderRight: ci < group.length - 1 ? "1px solid #f1f5f9" : "none",
                        background: isActive ? `${c.accent}0e` : "transparent",
                        transition: "background .15s, transform .1s",
                        position: "relative",
                      }}>
                      {isActive && <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 3, background: c.accent, borderRadius: "0 0 3px 3px" }} />}
                      <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 700, color: isActive ? c.accent : "var(--hz-ink)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6, whiteSpace: "nowrap" }}>{c.label}</div>
                      <div className="stat-val" style={{ fontSize: "var(--hz-text-3xl)", fontWeight: 800, color: isActive ? c.accent : "var(--hz-ink)", fontFamily: "var(--hz-font-display)", lineHeight: 1 }}>
                        {loading ? "—" : (c.value ?? "—")}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {/* ── Group 2: Dependency ── */}
          <div style={{ flex: 1, minWidth: 480, background: "#fff", borderRadius: 16, border: "1px solid #e2e8f0", boxShadow: "0 2px 12px rgba(15,23,42,.06)", overflow: "hidden" }}>
            <div style={{ padding: "8px 16px 6px", background: "linear-gradient(90deg,#eff6ff,#f8fafc)", borderBottom: "1px solid #f1f5f9", display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3b82f6", display: "inline-block" }} />
              <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink)", textTransform: "uppercase", letterSpacing: 1 }}>
                Dependency
              </span>
            </div>
            <div className="dep-tile-row" style={{ display: "flex" }}>
              {DEPENDENCY_NAMES.map((name, ci) => {
                const isActive = dependencyF === name;
                const accent = DEPENDENCY_COLOR.color;
                return (
                  <div key={name} className="dep-tile"
                    onClick={() => { setDependencyF(isActive ? "" : name); setStatusF(isActive ? "ALL" : "OPEN"); setPage(0); }}
                    style={{
                      flex: 1, padding: "14px 10px", cursor: "pointer", textAlign: "center",
                      borderRight: ci < DEPENDENCY_NAMES.length - 1 ? "1px solid #f1f5f9" : "none",
                      background: isActive ? `${accent}0e` : "transparent",
                      transition: "background .15s, transform .1s",
                      position: "relative",
                    }}>
                    {isActive && <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 3, background: accent, borderRadius: "0 0 3px 3px" }} />}
                    <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 700, color: isActive ? accent : "var(--hz-ink)", textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 6, whiteSpace: "nowrap" }}>{name}</div>
                    <div className="stat-val" style={{ fontSize: "var(--hz-text-3xl)", fontWeight: 800, color: isActive ? accent : "var(--hz-ink)", fontFamily: "var(--hz-font-display)", lineHeight: 1 }}>
                      {loading ? "—" : (stats.dependencyCounts?.[name] ?? 0)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* ─── DATE FILTER ─── */}
        {(() => {
          const today = new Date();
          const fmt = d => d.toISOString().split("T")[0];
          const presets = [
            { key: "today", label: "Today" },
            { key: "week",  label: "This Week" },
            { key: "month", label: "This Month" },
            { key: "custom",label: "Custom" },
          ];
          const applyPreset = key => {
            setDatePreset(key);
            setPage(0);
            if (key === "today") {
              setDateFrom(fmt(today)); setDateTo(fmt(today));
            } else if (key === "week") {
              const mon = new Date(today); mon.setDate(today.getDate() - today.getDay() + 1);
              setDateFrom(fmt(mon)); setDateTo(fmt(today));
            } else if (key === "month") {
              setDateFrom(fmt(new Date(today.getFullYear(), today.getMonth(), 1)));
              setDateTo(fmt(today));
            } else if (key === "custom") {
              setDateFrom(""); setDateTo("");
            } else {
              setDateFrom(""); setDateTo("");
            }
          };
          return (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 32px 0", flexWrap: "wrap" }}>
              {presets.map(p => (
                <button key={p.key} onClick={() => applyPreset(datePreset === p.key ? "" : p.key)}
                  style={{ border: `1.5px solid ${datePreset === p.key ? "#1e3a5f" : "#e2e8f0"}`,
                    background: datePreset === p.key ? "#1e3a5f" : "#fff",
                    color: datePreset === p.key ? "var(--hz-on-dark)" : "var(--hz-ink)",
                    borderRadius: 22, padding: "8px 18px", fontSize: "var(--hz-text-md)", fontWeight: 600,
                    cursor: "pointer", fontFamily: "inherit", transition: "all .15s" }}>
                  {p.label}
                </button>
              ))}
              {datePreset === "custom" && (
                <>
                  <input type="date" value={dateFrom} max={dateTo || fmt(today)}
                    onChange={e => { setDateFrom(e.target.value); setPage(0); }}
                    style={{ border: "1.5px solid #e2e8f0", borderRadius: 9, padding: "8px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", color: "var(--hz-ink)" }} />
                  <span style={{ color: "var(--hz-ink)", fontSize: "var(--hz-text-md)" }}>to</span>
                  <input type="date" value={dateTo} min={dateFrom} max={fmt(today)}
                    onChange={e => { setDateTo(e.target.value); setPage(0); }}
                    style={{ border: "1.5px solid #e2e8f0", borderRadius: 9, padding: "8px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", color: "var(--hz-ink)" }} />
                </>
              )}
              {datePreset && (
                <button onClick={() => { setDatePreset(""); setDateFrom(""); setDateTo(""); setPage(0); }}
                  style={{ border: "none", background: "none", color: "var(--hz-ink)", fontSize: "var(--hz-text-md)", cursor: "pointer", padding: "6px 8px" }}>
                  ✕ Clear
                </button>
              )}
            </div>
          );
        })()}

        {/* ─── ERROR ─── */}
        {error && <div style={s.errorBanner} className="app-errbanner">⚠️ {error}</div>}

        {/* ─── FILTER BAR ─── */}
        <div style={s.filterBar} className="app-filterbar">
          <div style={s.searchWrap}>
            <span style={s.searchIcon}>🔍</span>
            <input style={s.searchInput} placeholder="Search ID, doc number, material, project, vendor…"
              value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />
          </div>
          <select style={s.sel} value={projectF} onFocus={fetchProjects} onChange={e => { setProjectF(e.target.value); setPage(0); }}>
            <option value="">All Projects</option>
            {projects.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <select style={s.sel} value={approvalF} onChange={e => { setApprovalF(e.target.value); setPage(0); }}>
            <option value="ALL">All Approval</option>
            <option value="PROCEED">Proceed</option>
            <option value="HOLD">Hold</option>
            <option value="NOT_APPROVED">Not Approved</option>
          </select>
          {(isAdmin || isVP || isOH || isCeo || isProcurement || isProcurementEngineer) && (
            <select style={s.sel} value={allocF} onChange={e => setAllocF(e.target.value)} title="Filter by the procurement user a PR is allocated to">
              <option value="">All Allocations</option>
              <option value="__none__">Unallocated</option>
              {(isProcurement || isProcurementEngineer) && <option value={user.username}>Allocated to me</option>}
              {procUsers.filter(u => u.username !== user.username).map(u => <option key={u.id} value={u.username}>{u.fullName || u.username}</option>)}
            </select>
          )}
          {(isAdmin || isVP || isOH || isProjectManager || isCeo) && (
            <select style={s.sel} value={raisedByF} onChange={e => { setRaisedByF(e.target.value); setPage(0); }}>
              <option value="">All Users</option>
              {[...new Map(allUsers.filter(u => u.active !== false).map(u => [u.fullName || u.username, u])).values()]
                .sort((a, b) => (a.fullName || a.username).localeCompare(b.fullName || b.username))
                .map(u => (
                  <option key={u.id} value={u.fullName || u.username}>{u.fullName || u.username}</option>
                ))}
            </select>
          )}
          <button onClick={() => { setIssuedModal(true); fetchProjects(); if (projectF && projectF !== issuedProject) loadIssuedFor(projectF); }} title="Search the items of issued PRs, project-wise"
            style={{ background: "#fff", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "10px 16px", fontSize: "var(--hz-text-md)", fontWeight: 600, cursor: "pointer", color: "var(--hz-ink)", fontFamily: "inherit", whiteSpace: "nowrap" }}>
            📦 Issued Items
          </button>
          <button onClick={fetchEntries} title="Refresh entries"
            style={{ background: "#fff", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "0px 8px", fontSize: 36, cursor: "pointer", color: "var(--hz-ink)", lineHeight: 1 }}>
            ↺
          </button>
          <button
            onClick={() => { setSearch(""); setProjectF(""); setStatusF("ALL"); setApprovalF("ALL"); setOpenKindF("ALL"); setRaisedByF(""); setDependencyF(""); setDateFrom(""); setDateTo(""); setDatePreset(""); setPage(0); }}
            style={{ background: "#fff", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "10px 18px", fontSize: "var(--hz-text-md)", fontWeight: 600, cursor: "pointer", color: "var(--hz-ink)", fontFamily: "inherit", whiteSpace: "nowrap" }}>
            ✕ Clear Filters
          </button>
          <div style={s.resultCount}>{colorTotalElements} results</div>
        </div>

        {/* ─── TABLE ─── */}
        <div style={s.tableWrap} className="app-tablewrap">
          <div style={{ overflowX: "auto" }}>
            <table style={s.table}>
              <thead>
                <tr>
                  <th className="freeze-col freeze-1" style={{ ...s.th, width: 36, textAlign: "center" }}>
                    {(() => {
                      const firstSel = selectedIds.size > 0 ? entries.find(e => selectedIds.has(e.id)) : null;
                      const eligible = entries.filter(e => canSelectEntry(e) && (!firstSel || e.projectName === firstSel.projectName));
                      return (
                        <input type="checkbox"
                          checked={eligible.length > 0 && eligible.every(e => selectedIds.has(e.id))}
                          onChange={ev => setSelectedIds(ev.target.checked ? new Set(eligible.map(e => e.id)) : new Set())}
                          style={{ cursor: "pointer" }} />
                      );
                    })()}
                  </th>
                  {[
                    ["#","id"],["Created","createdAt"],["Raised By","raisedBy"],
                    ["Project","projectName"],["Item","materialRequired"],
                    ["Req Date","dateOfRequirement"],
                    ...(!isEngineer ? [["Vendor","vendor"]] : []),
                    ["OH Approval","approvalStatus"],
                    ...((isAdmin || isProcurement || isVP || isOH || isCeo || isProjectManager) ? [["PWJ","pwjIssued"]] : []),
                    ["Delivered","deliveredDate"],["Status","status"],["Dependency","dependency"],
                    ["Action","—"],
                  ].map(([lbl, field]) => (
                    <th key={lbl} style={{ ...s.th, ...(lbl === "Status" ? { display: "flex", alignItems: "center", gap: 4 } : {}) }} className={FREEZE_COL_CLASS[lbl] || undefined}
                      onClick={field !== "—" ? () => handleSort(field) : undefined}>
                      {lbl}{field !== "—" && <SortArrow field={field} />}
                      {lbl === "Status" && (
                        <select
                          value={openKindF}
                          onClick={e => e.stopPropagation()}
                          onChange={e => { setOpenKindF(e.target.value); setPage(0); }}
                          title="Filter Open rows by color, across every matching result"
                          style={{ marginLeft: 4, width: 46, border: "1px solid #e2e8f0", borderRadius: 6, padding: "2px 2px 2px 5px", fontSize: "var(--hz-text-md)", lineHeight: 1, fontFamily: "inherit", background: "#fff", color: "var(--hz-ink)", fontWeight: 500, cursor: "pointer" }}>
                          <option value="ALL">⚪</option>
                          <option value="NORMAL">🟡</option>
                          <option value="STALE">🔴</option>
                        </select>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={20} style={s.emptyRow}>Loading entries…</td></tr>
                ) : visibleEntries.length === 0 ? (
                  <tr><td colSpan={20} style={s.emptyRow}>No entries match your filters.</td></tr>
                ) : visibleEntries.map((row, idx) => {
                    const firstSel = selectedIds.size > 0 ? entries.find(e => selectedIds.has(e.id)) : null;
                    const isEligible = canSelectEntry(row) && (!firstSel || row.projectName === firstSel.projectName || selectedIds.has(row.id));
                    return (
                  <tr key={row.id} style={{ background: selectedIds.has(row.id) ? "#f0f4ff" : idx % 2 === 0 ? "#fff" : "#fafafa", cursor: "pointer", opacity: (!isEligible && selectedIds.size > 0) ? 0.45 : 1 }}>
                    <td className="freeze-col freeze-1" style={{ ...s.td, textAlign: "center" }} onClick={e => e.stopPropagation()}>
                      <input type="checkbox" checked={selectedIds.has(row.id)}
                        disabled={!isEligible}
                        onChange={() => toggleSelect(row.id)} style={{ cursor: isEligible ? "pointer" : "not-allowed" }} />
                    </td>
                    <td className="freeze-col freeze-2" style={{ ...s.td, color: "var(--hz-ink-2)", fontSize: "var(--hz-text-lg)" }} onClick={() => setDetailRow(row)}>{row.id}</td>
                    <td className="freeze-col freeze-3" style={{ ...s.td, whiteSpace: "nowrap" }} onClick={() => setDetailRow(row)}>
                      {fmtDate(row.createdAt || row.timestamp)}
                    </td>
                    <td className="freeze-col freeze-4" style={{ ...s.td, fontWeight: 500 }} onClick={() => setDetailRow(row)}>
                      {row.raisedBy}
                      {isEngineer && row.raisedBy !== (user?.fullName || user?.username) && (
                        <span className="cell-badge" title="Shared by another engineer" style={{ marginLeft: 6, fontSize: "var(--hz-text-2xs)", color: "#0f766e", background: "#ccfbf1", borderRadius: 20, padding: "1px 7px", fontWeight: 600 }}>Shared</span>
                      )}
                    </td>
                    <td className="cell-trunc-lg freeze-col freeze-5" style={{ ...s.td, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.projectName} onClick={() => setDetailRow(row)}>{row.projectName}</td>
                    <td className="cell-trunc-lg freeze-col freeze-6" style={{ ...s.td, fontWeight: 500, maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.materialRequired} onClick={() => setDetailRow(row)}>
                      {row.materialRequired}
                      {parseImageRefs(row.imageReference).length > 0 && (
                        <span title={`${parseImageRefs(row.imageReference).length} reference image(s) — click row to view`} style={{ marginLeft: 5, fontSize: "var(--hz-text-md)", cursor: "pointer" }}>🖼️</span>
                      )}
                    </td>
                    <td style={{ ...s.td, whiteSpace: "nowrap" }} onClick={() => setDetailRow(row)}>{fmtDate(row.dateOfRequirement)}</td>
                    {/* Vendor — hidden for Engineer */}
                    {!isEngineer && (
                      <td className="cell-trunc-sm" style={{ ...s.td, maxWidth: 130, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.vendor} onClick={() => setDetailRow(row)}>{row.vendor || "—"}</td>
                    )}
                    {/* OH Approval */}
                    <td style={s.td} onClick={() => setDetailRow(row)}>
                      <ApprovalIcon status={row.approvalStatus} />
                    </td>
                    {/* PWJ — visible to Admin, Procurement, VP, OH, CEO, Project Manager; editable only by Admin/Procurement */}
                    {(isAdmin || isProcurement || isVP || isOH || isCeo || isProjectManager) && (
                      <td style={s.td} onClick={e => e.stopPropagation()}>
                        {canProc(row) ? (
                          <button
                            title={row.pwjIssued ? "PWJ Issued — click to unset" : "Not issued — click to mark issued"}
                            onClick={async () => {
                              const r = await api.procurementUpdate(row.id, { pwjIssued: !row.pwjIssued });
                              if (r.success) fetchEntries();
                              else showToast(r.message || "Update failed", "error");
                            }}
                            style={{ background: "none", border: "none", cursor: "pointer", fontSize: "var(--hz-text-xl)", lineHeight: 1, padding: "2px 4px" }}>
                            {row.pwjIssued ? <span style={{ color: "#16a34a" }}>✓</span> : <span style={{ color: "#ef4444" }}>✗</span>}
                          </button>
                        ) : (
                          <span style={{ fontSize: "var(--hz-text-lg)", color: row.pwjIssued ? "#16a34a" : "#ef4444" }}>{row.pwjIssued ? "✓" : "✗"}</span>
                        )}
                      </td>
                    )}
                    {/* Delivered Date */}
                    <td style={{ ...s.td, whiteSpace: "nowrap", color: "var(--hz-ink-2)" }} onClick={() => setDetailRow(row)}>
                      {fmtDate(row.deliveredDate)}
                    </td>
                    {/* Status */}
                    <td style={s.td} onClick={() => setDetailRow(row)}>
                      {(() => {
                        const meta = isIssuedStale(row) ? { bg: "#dc2626", color: "var(--hz-on-dark)", dot: "#fff" } : STATUS_META[row.status];
                        return (
                          <span className="cell-badge" style={s.badge(meta)}>
                            <span style={s.dot(meta?.dot || "#94a3b8")} />
                            {row.status}
                          </span>
                        );
                      })()}
                    </td>
                    {/* Dependency */}
                    <td style={{ ...s.td }} onClick={e => e.stopPropagation()}>
                      {row.status === "CLOSED" ? (
                        <span style={{ color: "var(--hz-ink-2)" }}>—</span>
                      ) : canProc(row) ? (
                        <select value={row.dependency || ""}
                          onChange={async e => {
                            const val = e.target.value;
                            try {
                              const r = await api.procurementUpdate(row.id, { dependency: val || null });
                              if (r.success) fetchEntries();
                              else showToast(r.message || "Update failed", "error");
                            } catch {
                              showToast("Network error — could not update dependency", "error");
                            }
                          }}
                          style={{ border: "1px solid #e2e8f0", borderRadius: 6, padding: "4px 6px", fontSize: "var(--hz-text-lg)", background: "#fff", cursor: "pointer", fontFamily: "inherit", maxWidth: 140 }}>
                          <option value="">— None —</option>
                          <option value="OH Approval">OH Approval</option>
                          <option value="Procurement">Procurement</option>
                          <option value="Site team">Site team</option>
                          <option value="Vendor">Vendor</option>
                          <option value="DIP">DIP</option>
                          {row.dependency === "VP Approval" && <option value="VP Approval">VP Approval</option>}
                        </select>
                      ) : row.dependency ? (
                        <span className="cell-badge" style={{ display: "inline-flex", alignItems: "center", gap: 6, background: DEPENDENCY_META[row.dependency]?.bg || "#f1f5f9", color: DEPENDENCY_META[row.dependency]?.color || "var(--hz-ink-2)", borderRadius: 20, padding: "5px 13px", fontWeight: 600, fontSize: "var(--hz-text-md)", whiteSpace: "nowrap" }}>
                          <span style={{ width: 7, height: 7, borderRadius: "50%", background: DEPENDENCY_META[row.dependency]?.dot || "#94a3b8", display: "inline-block", flexShrink: 0 }} />
                          {row.dependency}
                        </span>
                      ) : (
                        <span style={{ color: "var(--hz-ink-2)" }}>—</span>
                      )}
                      {row.siteRemarks && (
                        <span title="Remarks available — click to view" onClick={() => setDetailRow(row)}
                          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", marginLeft: 6, width: 22, height: 22, borderRadius: "50%", background: "#f5f3ff", border: "1px solid #ddd6fe", color: "#7c3aed", fontSize: "var(--hz-text-xs)", cursor: "pointer", verticalAlign: "middle" }}>
                          💬
                        </span>
                      )}
                    </td>
                    {/* ★ ACTION COLUMN */}
                    <td style={s.td} onClick={e => e.stopPropagation()}>
                      <div className="pwj-actions">
                        {/* Engineer / PM edit button — own entries only, locked once OH approves (PROCEED) */}
                        {(isEngineer || isProjectManager) && row.raisedBy === (user?.fullName || user?.username) && (
                          row.approvalStatus === "PROCEED" ? (
                            <button
                              disabled
                              title="Editing locked — entry has been OH approved"
                              style={{ background: "#e2e8f0", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-ink-2)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "not-allowed", fontFamily: "inherit", whiteSpace: "nowrap" }}>
                              Locked
                            </button>
                          ) : (
                            <button
                              style={{ background: "linear-gradient(135deg,#0369a1,#0ea5e9)", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                              onClick={() => openEditEntry(row)}>
                              Edit
                            </button>
                          )
                        )}
                        {isOH && (
                          row.approvalStatus === "PROCEED"
                            ? <span className="cell-badge" style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "#166534", background: "#dcfce7", borderRadius: 7, padding: "5px 10px", whiteSpace: "nowrap" }}>✓ Approved</span>
                            : canApprove(row) && (
                              <ApproveBtn onClick={() => {
                                  setApprovalForm({ approvalStatus: "PROCEED", comment: "", approvedBy: "OH" });
                                  setApprovalModal({ entry: row });
                                }} title="Approve" />
                            )
                        )}
                        {/* Once issued, "Add an Additional PO" lives inside the Doc Issued
                            modal itself (next to Edit/Send for VP Approval) instead of here. */}
                        {canProc(row) && !(row.pwjIssued || row.docStatus === "VP_APPROVED") && (
                          row.approvalStatus !== "PROCEED" ? (
                            <button
                              disabled
                              title="OH approval pending — vendor can be assigned only after OH approves"
                              style={{ background: "#e2e8f0", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-ink-2)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "not-allowed", fontFamily: "inherit", whiteSpace: "nowrap" }}>
                              Pending OH
                            </button>
                          ) : (
                            <button
                              style={{ background: "linear-gradient(135deg,#0369a1,#0ea5e9)", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                              onClick={() => openAssign(row)}>
                              Assign
                            </button>
                          )
                        )}
                        {(isAdmin || isProcurement || canProc(row)) && row.vendor && row.pwjType && (() => {
                          const clubbedWithId = (() => { try { return JSON.parse(row.docData||"{}").clubbedWithId || null; } catch { return null; } })();
                          if (clubbedWithId) {
                            const primary = entries.find(e => e.id === clubbedWithId);
                            return <>
                              <button style={{ background: "linear-gradient(135deg,#7c3aed,#a855f7)", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                                onClick={() => primary ? openDocModal(primary) : showToast(`Open entry #${clubbedWithId} to view the doc`, "info")}>
                                Clubs #{clubbedWithId}
                              </button>
                              <button title="Unclub — pull this PR back out as an independent entry"
                                style={{ background: "#fff", border: "1.5px solid #c4b5fd", borderRadius: 7, padding: "5px 8px", color: "#7c3aed", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                                onClick={() => unclubEntry(row.id)}>
                                Unclub
                              </button>
                            </>;
                          }
                          const rowDocs = (() => { try { const p = JSON.parse(row.docData||"{}"); return p.multiVendor && Array.isArray(p.docs) ? p.docs : null; } catch { return null; } })();
                          const rowIssuedCount = rowDocs ? rowDocs.filter(d => d.docStatus === "VP_APPROVED").length : 0;
                          const rowPartial = rowDocs && row.docStatus === "VP_APPROVED" && rowDocs.some(d => !d.docStatus || d.docStatus === "DRAFT");
                          const lbl = rowPartial ? `Partially Issued ${rowIssuedCount}/${rowDocs.length} ⚠` : row.docStatus === "VP_APPROVED" ? (row.pwjType ? `${row.pwjType} Issued` : "Doc Issued") : row.docStatus === "PENDING_VP_APPROVAL" ? "Pending VP" : row.docStatus === "VP_REJECTED" ? "Not Approved" : row.docStatus === "REVISION_REQUESTED" ? "Revision ⚠" : row.docStatus === "REVOKED" ? "↩ Revoked" : "View Doc";
                          const bg  = rowPartial ? "linear-gradient(135deg,#92400e,#f59e0b)" : row.docStatus === "VP_APPROVED" ? "linear-gradient(135deg,#166534,#16a34a)" : row.docStatus === "PENDING_VP_APPROVAL" ? "linear-gradient(135deg,#92400e,#d97706)" : row.docStatus === "VP_REJECTED" ? "linear-gradient(135deg,#991b1b,#ef4444)" : row.docStatus === "REVISION_REQUESTED" ? "linear-gradient(135deg,#c2410c,#f97316)" : row.docStatus === "REVOKED" ? "linear-gradient(135deg,#6b21a8,#9333ea)" : "linear-gradient(135deg,#5b21b6,#7c3aed)";
                          return (
                            <button style={{ background: bg, border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                              onClick={() => openDocModal(row)}>
                              {lbl}
                            </button>
                          );
                        })()}
                        {(isRaiserOf(row) || isProcurementEngineer || isProcurement || isAdmin)
                          && ((isProcurementEngineer || isProcurement || isAdmin) ? ["PO","WO","JO"] : ["WO","JO"]).includes(row.pwjType) && (row.pwjIssued || row.docStatus === "VP_APPROVED" || (() => { try { const p = JSON.parse(row.docData || "{}"); return !!(p.multiVendor && Array.isArray(p.docs) && p.docs.some(d => d.docStatus === "VP_APPROVED")); } catch { return false; } })())
                          && !payReqsFor(row.id).some(p => p.status === "PENDING") && (() => {
                          // Request Payment: raised by the engineer who raised the PR, procurement engineers on PO/WO/JO, site engineers on WO/JO only.
                          // Multi-vendor/multi-PO entries (incl. Additional POs) have a per-doc
                          // value in docData.docs[] — only a VP-approved sub-doc can be sent for
                          // payment, and the modal lets Procurement pick which one.
                          let docOptions = null; // null = single-doc entry, unchanged behavior
                          try {
                            const parsed = JSON.parse(row.docData || "{}");
                            if (parsed.multiVendor && Array.isArray(parsed.docs)) {
                              docOptions = parsed.docs
                                .filter(d => d.docStatus === "VP_APPROVED")
                                .map(d => ({ docNumber: d.docNumber, vendor: d.vendor }));
                            }
                          } catch {}
                          if (docOptions && docOptions.length === 0) return null; // nothing issued yet to pay against
                          return (
                            <button style={{ background: "linear-gradient(135deg,#0f766e,#14b8a6)", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                              onClick={() => {
                                setPaymentAmount(""); setPaymentRemarks(""); setPaymentRequiredBy(""); setPaymentItemDesc(payItemDescFor(row, docOptions ? docOptions[0].docNumber : "")); setPaymentStage(""); setPaymentAgainstSel(row.pwjType || "");
                                setSendPaymentDocNumber(docOptions ? docOptions[0].docNumber : "");
                                setSendPaymentModal({ entry: row, docOptions });
                              }}>
                              Request Payment
                            </button>
                          );
                        })()}
                        {(() => {
                          const reqs = payReqsFor(row.id);
                          const pending = reqs.filter(p => p.status === "PENDING");
                          const lastRejected = !pending.length && reqs[0]?.status === "REJECTED" && reqs[0].requestedBy?.toLowerCase() === (user?.username || "").toLowerCase() ? reqs[0] : null;
                          if (!pending.length && !lastRejected) return null;
                          return (
                            <>
                              {pending.map(p => (
                                <div key={p.id} className="payreq-badge" style={{ display: "inline-flex", alignItems: "center", gap: 8, background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 8, padding: "4px 10px" }}>
                                  <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "#92400e", whiteSpace: "nowrap" }}>
                                    Payment request {fmtRupee(p.amount)} · {p.canDecide ? `from ${p.requestedByName}` : `awaiting ${p.approverName || "procurement"}`}
                                  </span>
                                  {p.canDecide && <>
                                    <ApproveBtn size="sm" title="Approve — send to Accounts" onClick={() => decidePayReq(p, "approve")} />
                                    <RejectBtn size="sm" title="Reject" onClick={() => decidePayReq(p, "reject")} />
                                  </>}
                                  {p.canCancel && <button type="button" onClick={() => decidePayReq(p, "cancel")} style={{ border: "none", background: "none", color: "#92400e", fontSize: "var(--hz-text-xs)", fontWeight: 700, cursor: "pointer", textDecoration: "underline", fontFamily: "inherit" }}>Withdraw</button>}
                                </div>
                              ))}
                              {lastRejected && (
                                <span title={lastRejected.decisionRemark || ""} style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "#b91c1c", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8, padding: "4px 10px", whiteSpace: "nowrap" }}>
                                  Payment request {fmtRupee(lastRejected.amount)} rejected{lastRejected.decisionRemark ? ` — ${lastRejected.decisionRemark}` : ""}
                                </span>
                              )}
                            </>
                          );
                        })()}
                        {(isEngineer || isVP || isOH || isCeo || isProjectManager) && row.docStatus && (() => {
                          const clubbedWithId = (() => { try { return JSON.parse(row.docData||"{}").clubbedWithId || null; } catch { return null; } })();
                          if (clubbedWithId) {
                            const primary = entries.find(e => e.id === clubbedWithId);
                            return <button style={{ background: "linear-gradient(135deg,#7c3aed,#a855f7)", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                              onClick={() => { setEngDocFile(null); primary ? openDocModal(primary) : showToast(`Open entry #${clubbedWithId} to view the doc`, "info"); }}>
                              Clubs #{clubbedWithId}
                            </button>;
                          }
                          const rowDocs = (() => { try { const p = JSON.parse(row.docData||"{}"); return p.multiVendor && Array.isArray(p.docs) ? p.docs : null; } catch { return null; } })();
                          const rowIssuedCount = rowDocs ? rowDocs.filter(d => d.docStatus === "VP_APPROVED").length : 0;
                          const rowPartial = rowDocs && row.docStatus === "VP_APPROVED" && rowDocs.some(d => !d.docStatus || d.docStatus === "DRAFT");
                          const lbl = rowPartial ? `Partially Issued ${rowIssuedCount}/${rowDocs.length}` : row.docStatus === "VP_APPROVED" ? (row.pwjType ? `${row.pwjType} Issued` : "Doc Issued") : row.docStatus === "PENDING_VP_APPROVAL" ? "Doc Pending" : "View Doc";
                          const bg  = rowPartial ? "linear-gradient(135deg,#92400e,#f59e0b)" : row.docStatus === "VP_APPROVED" ? "linear-gradient(135deg,#166534,#16a34a)" : row.docStatus === "PENDING_VP_APPROVAL" ? "linear-gradient(135deg,#92400e,#d97706)" : "linear-gradient(135deg,#0369a1,#0ea5e9)";
                          return (
                            <button style={{ background: bg, border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                              onClick={() => { setEngDocFile(null); openDocModal(row); }}>
                              {lbl}
                            </button>
                          );
                        })()}
                        {(isAdmin || isVP || isOH) && row.status === "OPEN" ? (
                          <select value={row.allocatedTo || ""} disabled={allocBusy === row.id}
                            onChange={e => allocatePr(row, e.target.value)} title="Allocate this PR to a procurement user"
                            style={{ border: `1.5px solid ${row.allocatedTo ? "#a5b4fc" : "#e2e8f0"}`, background: row.allocatedTo ? "#eef2ff" : "#fff", color: row.allocatedTo ? "#3730a3" : "var(--hz-muted)", borderRadius: 7, padding: "4px 6px", fontSize: "var(--hz-text-sm)", fontWeight: 600, fontFamily: "inherit", maxWidth: 150, cursor: "pointer" }}>
                            <option value="">Allocate to…</option>
                            {procUsers.map(u => <option key={u.id} value={u.username}>{u.fullName || u.username}</option>)}
                            {row.allocatedTo && !procUsers.some(u => u.username === row.allocatedTo) && <option value={row.allocatedTo}>{row.allocatedToName || row.allocatedTo}</option>}
                          </select>
                        ) : row.allocatedToName ? (
                          <span title={`Allocated by ${row.allocatedBy || "—"}`} style={{ fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "#3730a3", background: "#eef2ff", border: "1px solid #c7d2fe", borderRadius: 6, padding: "4px 8px", whiteSpace: "nowrap" }}>{row.allocatedToName}</span>
                        ) : null}
                        {isAdmin && row.status === "OPEN" && (
                          row.closureRequestStatus === "PENDING" ? (
                            <span title={row.closureReason} style={{ fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "#b45309", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 6, padding: "4px 8px", whiteSpace: "nowrap" }}>Closure pending VP</span>
                          ) : (
                            <button
                              style={{ background: "linear-gradient(135deg,#0f766e,#14b8a6)", border: "none", borderRadius: 7, padding: "5px 10px", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
                              title={row.closureRequestStatus === "REJECTED" ? `VP rejected the last request${row.closureDecisionComment ? `: ${row.closureDecisionComment}` : ""}` : "Close this PR manually (needs VP approval)"}
                              onClick={() => { setClosureReason(""); setClosureReqModal(row); }}>
                              Close PR
                            </button>
                          )
                        )}
                        {isAdmin && (
                          <DeleteBtn onClick={async () => {
                              if (!window.confirm(`Delete entry #${row.id} (${row.materialRequired || "this entry"})? This cannot be undone.`)) return;
                              const r = await api.deleteEntry(row.id);
                              if (r.success) {
                                setEntries(es => es.filter(x => x.id !== row.id));
                                showToast("Entry deleted ✅");
                              } else {
                                showToast(r.message || "Delete failed", "error");
                              }
                            }} title="Delete" />
                        )}
                        {(() => {
                          try {
                            const dd = JSON.parse(row.docData || "{}");
                            if (Array.isArray(dd.clubbedEntryIds) && dd.clubbedEntryIds.length > 0) return (
                              <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: "var(--hz-text-xs)", color: "#7c3aed", fontWeight: 700, background: "#f5f3ff", borderRadius: 5, padding: "3px 7px", border: "1px solid #ddd6fe", whiteSpace: "nowrap" }}>
                                📎 Clubs
                                {dd.clubbedEntryIds.map((cid, ci) => (
                                  <span key={cid} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                                    {ci > 0 && ","}
                                    #{cid}
                                    {canProc(row) && (
                                      <button title={`Unclub entry #${cid}`}
                                        style={{ border: "none", background: "none", color: "#7c3aed", cursor: "pointer", padding: "0 1px", fontSize: "var(--hz-text-2xs)", lineHeight: 1 }}
                                        onClick={() => unclubEntry(cid)}>
                                        ✂️
                                      </button>
                                    )}
                                  </span>
                                ))}
                              </div>
                            );
                          } catch {}
                          return null;
                        })()}
                      </div>
                    </td>
                  </tr>
                    );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* ─── PAGINATION ─── (hidden while a sort/filter is applied: all matching rows are shown on one page) */}
        {showAll ? (
          <div style={s.paginationRow} className="app-pagination">
            <div style={s.pageInfo}>{colorTotalElements > 0 ? `Showing all ${colorTotalElements} result${colorTotalElements === 1 ? "" : "s"}` : "No results"}</div>
          </div>
        ) : (
        <div style={s.paginationRow} className="app-pagination">
          <div style={s.pageInfo}>
            {colorTotalElements > 0
              ? `Showing ${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, colorTotalElements)} of ${colorTotalElements}`
              : "No results"}
          </div>
          <div style={s.pageBtns}>
            <button style={s.pageBtn(false)} onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}>‹</button>
            {pageNumbers.map((p, i, arr) => (
              <>
                {i > 0 && arr[i] - arr[i-1] > 1 && <span key={`e${i}`} style={{ padding: "0 4px", color: "var(--hz-ink)", lineHeight: "32px" }}>…</span>}
                <button key={p} style={s.pageBtn(p === page)} onClick={() => setPage(p)}>{p + 1}</button>
              </>
            ))}
            <button style={s.pageBtn(false)} onClick={() => setPage(p => Math.min(colorTotalPages - 1, p + 1))} disabled={page >= colorTotalPages - 1}>›</button>
          </div>
        </div>
        )}
        </>}

        {/* ─── VENDORS TAB ─── */}
        {mainTab === "vendors" && (() => {
          const STATUS_CFG = {
            PENDING_APPROVAL: { label: "Pending",  bg: "#fef3c7", color: "#b45309", dot: "#f59e0b" },
            APPROVED:         { label: "Approved", bg: "#dcfce7", color: "#15803d", dot: "#22c55e" },
            REJECTED:         { label: "Rejected", bg: "#fee2e2", color: "var(--hz-danger)", dot: "#ef4444" },
          };
          const vtabs = [
            { key: "ALL",              label: "All" },
            { key: "PENDING_APPROVAL", label: "Pending" },
            { key: "APPROVED",         label: "Approved" },
            { key: "REJECTED",         label: "Rejected" },
          ];
          // Derive unique categories for filter dropdown
          const categories = [...new Set(allVendorsStatus.map(v => v.category).filter(Boolean))].sort();
          // Apply status tab + search + category filter, sorted latest updated first
          const q = vendorSearch.toLowerCase().trim();
          const displayed = [...allVendorsStatus]
            .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0))
            .filter(v => vendorStatusTab === "ALL" || v.status === vendorStatusTab)
            .filter(v => !vendorCategoryFilter || v.category === vendorCategoryFilter)
            .filter(v => !q || [v.name, v.category, v.contactPerson, v.phoneNumber, v.email, v.gstNumber, v.vendorCode]
              .some(f => f && f.toLowerCase().includes(q)));
          return (
            <div style={{ padding: "24px 36px" }}>
              {/* Top bar */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                <div style={{ fontFamily: "var(--hz-font-display)", fontSize: "var(--hz-text-xl)", fontWeight: 700, color: "var(--hz-ink)", letterSpacing: "-0.2px" }}>
                  Vendor Management
                  <span style={{ marginLeft: 10, fontSize: "var(--hz-text-md)", fontWeight: 500, color: "var(--hz-ink-2)" }}>{displayed.length} of {allVendorsStatus.length}</span>
                </div>
                {(isAdmin || isProcurement || isProcurementEngineer) && (
                  <button style={{ background: "linear-gradient(135deg,#7c3aed,#8b5cf6)", border: "none", borderRadius: 10, padding: "10px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}
                    onClick={() => { setAddVendorForm(BLANK_VENDOR_FORM); setAddVendorPage(true); }}>
                    ➕ Add Vendor
                  </button>
                )}
              </div>

              {/* Status tabs */}
              <div style={{ display: "flex", gap: 0, borderBottom: "2px solid #e2eaf5", marginBottom: 16 }}>
                {vtabs.map(t => {
                  const count = t.key === "ALL" ? allVendorsStatus.length : allVendorsStatus.filter(v => v.status === t.key).length;
                  const active = vendorStatusTab === t.key;
                  return (
                    <button key={t.key} onClick={() => setVendorStatusTab(t.key)}
                      style={{ border: "none", background: "none", cursor: "pointer", fontFamily: "inherit",
                        padding: "10px 18px", fontSize: "var(--hz-text-md)", fontWeight: active ? 700 : 500,
                        color: active ? "#1a6ab1" : "var(--hz-ink)",
                        borderBottom: active ? "2px solid #1a6ab1" : "2px solid transparent", marginBottom: -2 }}>
                      {t.label}
                      <span style={{ marginLeft: 6, fontSize: "var(--hz-text-sm)", background: active ? "#dbeafe" : "#f1f5f9",
                        color: active ? "#1d4ed8" : "var(--hz-muted)", borderRadius: 10, padding: "1px 7px", fontWeight: 700 }}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Search + filter bar */}
              <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 220, position: "relative" }}>
                  <span style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: "var(--hz-ink-2)", fontSize: "var(--hz-text-md)", pointerEvents: "none" }}>🔍</span>
                  <input
                    type="text" placeholder="Search name, category, contact, GST, email…"
                    value={vendorSearch} onChange={e => setVendorSearch(e.target.value)}
                    style={{ width: "100%", border: "1.5px solid #e2eaf5", borderRadius: 10, padding: "9px 12px 9px 36px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", background: "#fff", color: "var(--hz-ink)", boxSizing: "border-box" }} />
                </div>
                <select value={vendorCategoryFilter} onChange={e => setVendorCategoryFilter(e.target.value)}
                  style={{ border: "1.5px solid #e2eaf5", borderRadius: 10, padding: "9px 14px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", background: "#fff", color: vendorCategoryFilter ? "var(--hz-ink)" : "var(--hz-faint)", outline: "none", cursor: "pointer", minWidth: 160 }}>
                  <option value="">All Categories</option>
                  {categories.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                {(vendorSearch || vendorCategoryFilter) && (
                  <button onClick={() => { setVendorSearch(""); setVendorCategoryFilter(""); }}
                    style={{ border: "1.5px solid #e2eaf5", borderRadius: 10, padding: "9px 14px", fontSize: "var(--hz-text-sm)", fontFamily: "inherit", background: "#fff", color: "var(--hz-ink-2)", cursor: "pointer", fontWeight: 600 }}>
                    ✕ Clear
                  </button>
                )}
              </div>

              {/* Vendor list table */}
              {vpLoading ? (
                <div style={{ textAlign: "center", padding: 60, color: "var(--hz-ink-2)" }}>Loading vendors…</div>
              ) : displayed.length === 0 ? (
                <div style={{ textAlign: "center", padding: 60, color: "var(--hz-ink-2)", fontSize: "var(--hz-text-md)" }}>No vendors found</div>
              ) : (
                <div style={{ background: "#fff", borderRadius: 14, border: "1.5px solid #e2eaf5", overflow: "hidden" }}>
                  {/* Table header */}
                  <div style={{ display: "grid", gridTemplateColumns: "2fr 1.2fr 1.4fr 1.2fr 1fr 120px", gap: 0, background: "#f8fafc", borderBottom: "1.5px solid #e2eaf5", padding: "10px 20px" }}>
                    {["Vendor", "Category", "Contact", "GST / Code", "Status", "Actions"].map(h => (
                      <div key={h} style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink)", textTransform: "uppercase", letterSpacing: ".05em" }}>{h}</div>
                    ))}
                  </div>
                  {/* Rows */}
                  {displayed.map((v, idx) => {
                    const cfg = STATUS_CFG[v.status] || STATUS_CFG.PENDING_APPROVAL;
                    const isPending = v.status === "PENDING_APPROVAL";
                    return (
                      <div key={v.id}
                        style={{ display: "grid", gridTemplateColumns: "2fr 1.2fr 1.4fr 1.2fr 1fr 120px", gap: 0, padding: "13px 20px", borderBottom: "1px solid #f1f5f9", background: idx % 2 === 0 ? "#fff" : "#fafbfe", alignItems: "center", transition: "background .1s" }}
                        onMouseEnter={e => e.currentTarget.style.background = "#f0f7ff"}
                        onMouseLeave={e => e.currentTarget.style.background = idx % 2 === 0 ? "#fff" : "#fafbfe"}>
                        {/* Name */}
                        <div>
                          <div style={{ fontWeight: 700, fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>{v.name}</div>
                          <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", marginTop: 2 }}>
                            Added {fmtDate(v.createdAt)}
                          </div>
                        </div>
                        {/* Category */}
                        <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>{v.category || "—"}</div>
                        {/* Contact */}
                        <div>
                          {v.contactPerson && <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", fontWeight: 500 }}>{v.contactPerson}</div>}
                          {v.phoneNumber && <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>📞 {v.phoneNumber}</div>}
                          {v.email && <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>✉️ {v.email}</div>}
                        </div>
                        {/* GST / Code */}
                        <div>
                          {v.gstNumber && <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>{v.gstNumber}</div>}
                          {v.vendorCode && <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>#{v.vendorCode}</div>}
                          {!v.gstNumber && !v.vendorCode && <span style={{ color: "var(--hz-ink-2)" }}>—</span>}
                        </div>
                        {/* Status badge */}
                        <div>
                          <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, borderRadius: 20, padding: "3px 10px",
                            background: cfg.bg, color: cfg.color, display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <span style={{ width: 6, height: 6, borderRadius: "50%", background: cfg.dot }} />
                            {cfg.label}
                          </span>
                        </div>
                        {/* Actions */}
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button onClick={() => setViewVendor(v)}
                            style={{ background: "#f1f5f9", border: "1px solid #e2eaf5", borderRadius: 7, padding: "5px 10px", color: "#1a6ab1", fontWeight: 700, fontSize: "var(--hz-text-sm)", cursor: "pointer", fontFamily: "inherit" }}>
                            👁 View
                          </button>
                          {(isVP || isAdmin) && isPending && (<>
                            <ApproveBtn onClick={async () => { const r = await api.approveVendor(v.id); if (r.success) { setAllVendorsStatus(a => a.map(x => x.id === v.id ? { ...x, status: "APPROVED" } : x)); setApprovedVendors(a => a.some(x => x.id === v.id) ? a.map(x => x.id === v.id ? { ...x, status: "APPROVED" } : x) : [...a, { ...v, status: "APPROVED" }]); setPendingVendorCount(c => Math.max(0, c - 1)); showToast(`${v.name} approved ✅`); } else showToast(r.message || "Failed", "error"); }} title="Approve" />
                            <RejectBtn onClick={async () => { const r = await api.rejectVendor(v.id); if (r.success) { setAllVendorsStatus(a => a.map(x => x.id === v.id ? { ...x, status: "REJECTED", active: false } : x)); setApprovedVendors(a => a.filter(x => x.id !== v.id)); setPendingVendorCount(c => Math.max(0, c - 1)); showToast(`${v.name} rejected`, "error"); } else showToast(r.message || "Failed", "error"); }} title="Reject" />
                          </>)}
                          {/* Admin / VP edit any vendor. Procurement can fix and resubmit a vendor that isn't approved yet —
                              in particular one the approver rejected. */}
                          {((isAdmin || isVP) || ((isProcurement || isProcurementEngineer) && v.status !== "APPROVED")) && (
                            <button onClick={() => openEditVendor(v)}
                              style={{ background: v.status === "REJECTED" ? "#fff7ed" : "#eff6ff", border: `1px solid ${v.status === "REJECTED" ? "#fed7aa" : "#bfdbfe"}`, borderRadius: 7, padding: "5px 10px", color: v.status === "REJECTED" ? "#c2410c" : "#1d4ed8", fontWeight: 700, fontSize: "var(--hz-text-sm)", cursor: "pointer", fontFamily: "inherit" }}>
                              {v.status === "REJECTED" ? "✏️ Edit & Resubmit" : "✏️ Edit"}
                            </button>
                          )}
                          {(isAdmin || isVP) && (
                            <DeleteBtn onClick={async () => {
                                if (!window.confirm(`Permanently delete vendor "${v.name}"? This cannot be undone.`)) return;
                                const r = await api.deleteVendor(v.id);
                                if (r.success) { setAllVendorsStatus(a => a.filter(x => x.id !== v.id)); showToast("Vendor deleted ✅"); }
                                else showToast(r.message || "Delete failed", "error");
                              }} title="Delete" />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        {/* ─── PROJECTS TAB ─── */}
        {mainTab === "projects" && (() => {
          const activeProjects   = managedProjects.filter(p => p.active);
          const inactiveProjects = managedProjects.filter(p => !p.active);
          const fmtINR = v => v != null ? `₹ ${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : "—";
          const statusBadge = (status, type) => {
            const col = status === "Received" ? "#166534" : status === "Pending" ? "#92400e" : "#475569";
            const bg  = status === "Received" ? "#dcfce7"  : status === "Pending" ? "#fef3c7"  : "#f1f5f9";
            return <span style={{ background: bg, color: col, borderRadius: 20, padding: "2px 10px", fontSize: "var(--hz-text-sm)", fontWeight: 700 }}>{status || "—"}</span>;
          };

          const openCreateProject = async () => {
            setEditingProject(null);
            setProjectMgmtForm(BLANK_PROJECT_FORM);
            const r = await api.getProjectClients();
            if (r.success) setProjectClients(r.data);
            setProjectMgmtModal(true);
          };
          const openEditProject = async (p) => {
            setEditingProject(p);
            const CLIENT_SALUTATIONS = ["Mr.", "Mrs.", "Ms.", "Dr.", "Prof."];
            const rawClient = (p.clientName || "").trim();
            const matchedSal = CLIENT_SALUTATIONS.find(s => rawClient.startsWith(s + " "));
            const clientSalutation = matchedSal || "";
            const clientNameOnly   = matchedSal ? rawClient.slice(matchedSal.length + 1) : rawClient;
            setProjectMgmtForm({
              name: p.name, location: p.location || "", description: p.description || "", projectType: p.projectType || "",
              clientSalutation, clientName: clientNameOnly, clientGstNo: p.clientGstNo || "",
              clientAddress: p.clientAddress || "", billingAddress: p.billingAddress || "",
              billingSameAsClient: (p.billingAddress || "") === (p.clientAddress || ""),
              projectValue: p.projectValue != null ? String(p.projectValue) : "",
              quoteValue: p.quoteValue != null ? String(p.quoteValue) : "",
              quoteGstPct: p.quoteGstPct != null ? String(p.quoteGstPct) : "18",
              quoteDocUrl: p.quoteDocUrl || "",
              additionalWoValue: p.additionalWoValue != null ? String(p.additionalWoValue) : "",
              additionalWoGstPct: p.additionalWoGstPct != null ? String(p.additionalWoGstPct) : "18",
              additionalWoDocUrl: p.additionalWoDocUrl || "",
              additionalQuoteValue: p.additionalQuoteValue != null ? String(p.additionalQuoteValue) : "",
              additionalQuoteGstPct: p.additionalQuoteGstPct != null ? String(p.additionalQuoteGstPct) : "18",
              additionalQuoteDocUrl: p.additionalQuoteDocUrl || "",
              gstPct: p.gstPct != null ? String(p.gstPct) : "18",
              poWoStatus: p.poWoStatus || "Pending", poWoDocUrl: p.poWoDocUrl || "",
              amendedPoWoStatus: p.amendedPoWoStatus || "N/A", amendedPoWoDocUrl: p.amendedPoWoDocUrl || "",
            });
            const r = await api.getProjectClients();
            if (r.success) setProjectClients(r.data);
            setProjectMgmtModal(true);
          };

          const setF = (k, v) => setProjectMgmtForm(f => ({ ...f, [k]: v }));

          const saveProject = async () => {
            if (!projectMgmtForm.name.trim()) { showToast("Project name is required", "error"); return; }
            setProjectMgmtLoading(true);
            try {
              const body = {
                ...projectMgmtForm,
                clientName: [projectMgmtForm.clientSalutation, projectMgmtForm.clientName].filter(Boolean).join(" ") || null,
                projectValue: projectMgmtForm.projectValue ? parseFloat(projectMgmtForm.projectValue) : null,
                quoteValue: projectMgmtForm.quoteValue ? parseFloat(projectMgmtForm.quoteValue) : null,
                quoteGstPct: projectMgmtForm.quoteGstPct ? parseInt(projectMgmtForm.quoteGstPct) : null,
                additionalWoValue: projectMgmtForm.additionalWoValue ? parseFloat(projectMgmtForm.additionalWoValue) : null,
                additionalWoGstPct: projectMgmtForm.additionalWoGstPct ? parseInt(projectMgmtForm.additionalWoGstPct) : null,
                additionalWoDocUrl: projectMgmtForm.additionalWoDocUrl || null,
                additionalQuoteValue: projectMgmtForm.additionalQuoteValue ? parseFloat(projectMgmtForm.additionalQuoteValue) : null,
                additionalQuoteGstPct: projectMgmtForm.additionalQuoteGstPct ? parseInt(projectMgmtForm.additionalQuoteGstPct) : null,
                additionalQuoteDocUrl: projectMgmtForm.additionalQuoteDocUrl || null,
                gstPct: projectMgmtForm.gstPct ? parseInt(projectMgmtForm.gstPct) : null,
                billingAddress: projectMgmtForm.billingSameAsClient ? projectMgmtForm.clientAddress : projectMgmtForm.billingAddress,
              };
              delete body.billingSameAsClient;
              delete body.clientSalutation;
              const r = editingProject
                ? await api.updateProject(editingProject.id, body)
                : await api.createProject(body);
              if (r.success) {
                await fetchManagedProjects();
                showToast(editingProject ? "Project updated ✅" : "Project created ✅");
                setProjectMgmtModal(false);
              } else showToast(r.message || "Failed", "error");
            } catch { showToast("Error saving project", "error"); }
            finally { setProjectMgmtLoading(false); }
          };

          const deactivateProject = async (p) => {
            if (!window.confirm(`Deactivate "${p.name}"?`)) return;
            const r = await api.deleteProject(p.id);
            if (r.success) { await fetchManagedProjects(); showToast("Project deactivated"); }
          };
          const reactivateProject = async (p) => {
            const r = await api.updateProject(p.id, { active: true });
            if (r.success) { await fetchManagedProjects(); showToast("Project reactivated ✅"); }
          };

          const uploadProjectDoc = async (field, file, setUploading) => {
            setUploading(true);
            try {
              const fd = new FormData(); fd.append("file", file);
              const r = await fetch(`${BACKEND_BASE}/api/v1/upload/document`, { method: "POST", body: fd }).then(x => x.json());
              if (r.success) setF(field, r.data);
              else showToast("Upload failed", "error");
            } catch { showToast("Upload error", "error"); }
            finally { setUploading(false); }
          };

          const inpSt = { width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "9px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", boxSizing: "border-box", background: "#fff" };
          const selSt = { ...inpSt, cursor: "pointer" };
          const lbl   = (txt) => <label style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.5, display: "block", marginBottom: 4 }}>{txt}</label>;
          const sec   = (txt) => <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 800, color: "var(--hz-ink)", textTransform: "uppercase", letterSpacing: 1, borderBottom: "2px solid #e2e8f0", paddingBottom: 6, marginBottom: 14, marginTop: 6 }}>{txt}</div>;

          // auto-fill client fields when client is selected from datalist
          const onClientSelect = (name) => {
            setF("clientName", name);
            const found = projectClients.find(c => c.clientName === name);
            if (found) {
              setF("clientGstNo",   found.clientGstNo);
              setF("clientAddress", found.clientAddress);
              if (projectMgmtForm.billingSameAsClient) setF("billingAddress", found.clientAddress);
            }
          };

          const grossVal     = parseFloat(projectMgmtForm.projectValue) || 0;
          const gstAmt       = grossVal * (parseInt(projectMgmtForm.gstPct) || 0) / 100;
          const totalVal     = grossVal + gstAmt;
          const quoteVal      = parseFloat(projectMgmtForm.quoteValue) || 0;
          const quoteGstAmt   = quoteVal * (parseInt(projectMgmtForm.quoteGstPct) || 0) / 100;
          const quoteTotalVal  = quoteVal + quoteGstAmt;
          const addWoVal       = parseFloat(projectMgmtForm.additionalWoValue) || 0;
          const addWoGstAmt    = addWoVal * (parseInt(projectMgmtForm.additionalWoGstPct) || 0) / 100;
          const addWoTotal     = addWoVal + addWoGstAmt;
          const addQuoteVal    = parseFloat(projectMgmtForm.additionalQuoteValue) || 0;
          const addQuoteGstAmt = addQuoteVal * (parseInt(projectMgmtForm.additionalQuoteGstPct) || 0) / 100;
          const addQuoteTotal  = addQuoteVal + addQuoteGstAmt;

          return (
            <div style={{ padding: "20px 32px" }}>
              {/* Header */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
                <div>
                  <div style={{ fontFamily: "var(--hz-font-display)", fontSize: "var(--hz-text-2xl)", fontWeight: 800, color: "var(--hz-ink)", letterSpacing: "-0.2px" }}>Project Management</div>
                  <div style={{ fontSize: "var(--hz-text-lg)", color: "var(--hz-ink-2)", marginTop: 2 }}>
                    {activeProjects.length} active project{activeProjects.length !== 1 ? "s" : ""} · Engineers select from this list when creating entries
                  </div>
                </div>
                {!isCeo && (
                  <button onClick={openCreateProject}
                    style={{ background: "linear-gradient(135deg,#1d4ed8,#3b82f6)", border: "none", borderRadius: 10, padding: "12px 24px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-lg)", cursor: "pointer", fontFamily: "inherit" }}>
                    + Add Project
                  </button>
                )}
              </div>

              {/* Projects table */}
              {(() => {
                const q = projSearch.trim().toLowerCase();
                const match = p => !q || [p.name, p.location, p.clientName, p.clientGstNo].some(v => (v || "").toLowerCase().includes(q));
                const rows = (projShowInactive ? inactiveProjects : activeProjects).filter(match);
                // Same header / cell look as the Procurement entries table (s.th / s.td), plus sticky header and column lines.
                const th = { ...s.th, cursor: "default", position: "sticky", top: 0, zIndex: 1, borderRight: "1px solid #e2e8f0" };
                const td = { ...s.td, verticalAlign: "top", borderRight: "1px solid #f1f5f9" };
                const num = { ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };
                const act = { borderRadius: 7, padding: "5px 12px", fontSize: "var(--hz-text-md)", fontWeight: 600, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" };
                const rupee = v => `₹${Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
                const docLink = url => url ? <a href={`${BACKEND_BASE}${url}`} target="_blank" rel="noreferrer" style={{ fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap" }}>📎 View</a> : null;
                const budgetOf = p => {
                  const budget = p.quoteValue != null ? p.quoteValue * 0.80 : null;
                  const summary = budgetSummary[p.name] || {};
                  const totalExp = ["material", "subcontract", "labour", "consultants", "miscellaneous"].reduce((a, k) => a + (summary[k] || 0), 0);
                  const pct = budget > 0 ? Math.min((totalExp / budget) * 100, 100) : 0;
                  return { budget, summary, totalExp, pct, barColor: pct >= 90 ? "#ef4444" : pct >= 75 ? "#f59e0b" : "#10b981" };
                };
                const CATS = [["material", "Material"], ["subcontract", "Sub-Contract"], ["labour", "Labour"], ["consultants", "Consultants"], ["miscellaneous", "Miscellaneous"]];
                const del = p => (
                  <DeleteBtn onClick={async () => {
                    if (!window.confirm(`Permanently delete "${p.name}"? This cannot be undone.`)) return;
                    const r = await api.permanentDeleteProject(p.id);
                    if (r.success) { await fetchManagedProjects(); showToast("Project deleted ✅"); }
                    else showToast(r.message || "Delete failed", "error");
                  }} title="Delete" />
                );
                const toggleAccounts = async (p, on) => {
                  if (!on && !window.confirm(`Remove "${p.name}" from the Accounts module?`)) return;
                  const r = await api.toggleProjectEligible(p.id, on);
                  if (r.success) {
                    setManagedProjects(prev => prev.map(proj => proj.id === p.id ? { ...proj, eligibleForAccounts: on } : proj));
                    showToast(on ? "Marked eligible for Accounts ✅" : "Removed from Accounts module");
                  } else showToast(r.message || "Failed", "error");
                };
                const sumA = f => activeProjects.reduce((a, p) => a + (Number(f(p)) || 0), 0);
                const STATS = [
                  ["Active Projects", activeProjects.length, "#2563eb"],
                  ["In Accounts", activeProjects.filter(p => p.eligibleForAccounts).length, "#7c3aed"],
                  ["Total Value", rupee(sumA(p => p.totalValue)), "#16a34a"],
                  ["Expenses", rupee(sumA(p => budgetOf(p).totalExp)), "#ef4444"],
                  ["Est. Profit", rupee(sumA(p => p.quoteValue != null ? p.quoteValue - budgetOf(p).totalExp : 0)), "#f59e0b"],
                  ["PO / WO Pending", activeProjects.filter(p => (p.poWoStatus || "Pending") === "Pending").length, "#92400e"],
                ];
                return (
                  <>
                    {/* Stat cards — same as the Procurement dashboard */}
                    <div style={{ display: "flex", gap: 12, overflowX: "auto", marginBottom: 4 }}>
                      {STATS.map(([l, v, c]) => (
                        <div key={l} style={s.statCard(c)}>
                          <div style={s.statLbl}>{l}</div>
                          <div style={s.statVal}>{v}</div>
                        </div>
                      ))}
                    </div>
                    <div style={{ ...s.filterBar, padding: "18px 0" }}>
                      <div style={s.searchWrap}>
                        <Search size={18} style={{ ...s.searchIcon, color: "var(--hz-muted)" }} />
                        <input value={projSearch} onChange={e => setProjSearch(e.target.value)} placeholder="Search project, location, client or GST" style={s.searchInput} />
                      </div>
                      <div style={{ display: "flex", background: "#f1f5f9", borderRadius: 10, padding: 3, gap: 2 }}>
                        {[[false, `Active (${activeProjects.length})`], [true, `Inactive (${inactiveProjects.length})`]].map(([v, l]) => (
                          <button key={l} onClick={() => setProjShowInactive(v)}
                            style={{ border: "none", borderRadius: 8, padding: "9px 16px", fontSize: "var(--hz-text-md)", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", background: projShowInactive === v ? "#fff" : "transparent", color: projShowInactive === v ? "var(--hz-ink)" : "var(--hz-muted)", boxShadow: projShowInactive === v ? "0 1px 2px rgba(0,0,0,.1)" : "none" }}>{l}</button>
                        ))}
                      </div>
                      <div style={s.resultCount}>{rows.length} project{rows.length !== 1 ? "s" : ""}{q ? " found" : ""}</div>
                    </div>

                    <div style={{ ...s.tableWrap, margin: "0 0 28px", maxWidth: "100%", overflow: "auto", maxHeight: "calc(100vh - 400px)" }}>
                      <table style={{ ...s.table, borderCollapse: "separate", borderSpacing: 0 }}>
                        <thead>
                          <tr>
                            <th style={{ ...th, width: 40 }}>#</th>
                            <th style={th}>Project</th>
                            <th style={th}>Client</th>
                            <th style={{ ...th, textAlign: "right" }}>Gross Value</th>
                            <th style={{ ...th, textAlign: "right" }}>GST</th>
                            <th style={{ ...th, textAlign: "right" }}>Total Value</th>
                            <th style={th}>PO / WO</th>
                            <th style={th}>Amended PO / WO</th>
                            <th style={{ ...th, minWidth: 280 }}>Budget Utilisation</th>
                            <th style={{ ...th, textAlign: "right" }}>Expenses</th>
                            <th style={{ ...th, textAlign: "right" }}>Budget (80%)</th>
                            <th style={{ ...th, textAlign: "right" }}>Est. Profit</th>
                            <th style={th}>Added</th>
                            <th style={{ ...th, borderRight: "none" }}>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.length === 0 && (
                            <tr><td colSpan={14} style={{ ...td, textAlign: "center", color: "var(--hz-ink-2)", padding: "40px 12px", borderRight: "none" }}>
                              {q ? "No projects match your search." : projShowInactive ? "No inactive projects." : <>No active projects yet. Click <strong>+ Add Project</strong> to get started.</>}
                            </td></tr>
                          )}
                          {rows.map((p, i) => {
                            const b = budgetOf(p);
                            const profit = p.quoteValue != null ? p.quoteValue - b.totalExp : null;
                            const inactive = !p.active;
                            return (
                              <tr key={p.id} className="pm-row" style={{ opacity: inactive ? 0.65 : 1 }}>
                                <td style={{ ...td, color: "var(--hz-muted)" }}>{i + 1}</td>
                                <td style={{ ...td, minWidth: 220 }}>
                                  <div style={{ fontWeight: 800, textDecoration: inactive ? "line-through" : "none" }}>{p.name}</div>
                                  {p.location && <div style={{ fontSize: "var(--hz-text-md)", color: "#3b82f6", marginTop: 2 }}>📍 {p.location}</div>}
                                  {p.eligibleForAccounts && <span style={{ display: "inline-block", marginTop: 4, background: "#ede9fe", color: "#7c3aed", borderRadius: 20, padding: "1px 8px", fontSize: "var(--hz-text-sm)", fontWeight: 700 }}>Accounts ✓</span>}
                                </td>
                                <td style={{ ...td, minWidth: 180 }}>
                                  <div style={{ fontWeight: 600 }}>{p.clientName || "—"}</div>
                                  {p.clientGstNo && <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginTop: 2 }}>GST {p.clientGstNo}</div>}
                                </td>
                                <td style={num}>{fmtINR(p.projectValue)}</td>
                                <td style={num}>{p.gstPct != null ? `${p.gstPct}%` : "—"}</td>
                                <td style={{ ...num, fontWeight: 700, color: "#166534" }}>{fmtINR(p.totalValue)}</td>
                                <td style={td}><div style={{ display: "flex", alignItems: "center", gap: 6 }}>{statusBadge(p.poWoStatus)}{docLink(p.poWoDocUrl)}</div></td>
                                <td style={td}><div style={{ display: "flex", alignItems: "center", gap: 6 }}>{statusBadge(p.amendedPoWoStatus)}{docLink(p.amendedPoWoDocUrl)}</div></td>
                                <td style={td}>
                                  {b.budget == null && b.totalExp === 0 ? <span style={{ color: "var(--hz-faint)" }}>—</span> : (
                                    <div title={CATS.filter(([k]) => b.summary[k]).map(([k, l]) => `${l}: ${rupee(b.summary[k])}`).join("\n") || "No PWJ documents raised yet"}>
                                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                        <div style={{ flex: 1, background: "#f1f5f9", borderRadius: 100, height: 7 }}>
                                          <div style={{ width: `${b.pct}%`, background: b.barColor, borderRadius: 100, height: "100%" }} />
                                        </div>
                                        <span style={{ fontWeight: 800, color: b.barColor, width: 60, textAlign: "right" }}>{b.budget != null ? `${b.pct.toFixed(1)}%` : "—"}</span>
                                      </div>
                                      <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-muted)", marginTop: 4 }}>
                                        {CATS.filter(([k]) => b.summary[k]).map(([k, l]) => `${l} ${rupee(b.summary[k])}`).join(" · ") || "No PWJ documents raised yet"}
                                      </div>
                                    </div>
                                  )}
                                </td>
                                <td style={{ ...num, fontWeight: 700, color: b.totalExp ? "#ef4444" : "var(--hz-faint)" }}>{b.totalExp ? rupee(b.totalExp) : "—"}</td>
                                <td style={{ ...num, fontWeight: 700, color: "#6366f1" }}>{b.budget != null ? rupee(b.budget) : "—"}</td>
                                <td style={{ ...num, fontWeight: 700, color: profit == null ? "var(--hz-faint)" : profit >= p.quoteValue * 0.2 ? "#10b981" : "#f59e0b" }}>{profit != null ? rupee(profit) : "—"}</td>
                                <td style={{ ...td, whiteSpace: "nowrap", color: "var(--hz-ink-2)" }}>{fmtDate(p.createdAt)}</td>
                                <td style={{ ...td, borderRight: "none" }}>
                                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                                    {inactive ? (
                                      !isCeo && <button onClick={() => reactivateProject(p)} style={{ ...act, background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#16a34a" }}>Reactivate</button>
                                    ) : (
                                      <>
                                        {!isCeo && <button onClick={() => openEditProject(p)} style={{ ...act, background: "#f1f5f9", border: "1px solid #e2e8f0", color: "var(--hz-ink-2)" }}>✏️ Edit</button>}
                                        {!isCeo && <button onClick={() => deactivateProject(p)} style={{ ...act, background: "#fef2f2", border: "1px solid #fecaca", color: "var(--hz-danger)" }}>Deactivate</button>}
                                        {(isAdmin || isVP) && (p.eligibleForAccounts
                                          ? <button onClick={() => toggleAccounts(p, false)} style={{ ...act, background: "#ede9fe", border: "1px solid #c4b5fd", color: "#7c3aed" }}>✓ Added to Accounts</button>
                                          : <button onClick={() => toggleAccounts(p, true)} style={{ ...act, background: "#f8fafc", border: "1px solid #e2e8f0", color: "var(--hz-ink-2)" }}>＋ Add to Accounts</button>)}
                                      </>
                                    )}
                                    {(isAdmin || isVP) && del(p)}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        {!projShowInactive && rows.length > 1 && (() => {
                          const sum = f => rows.reduce((a, p) => a + (Number(f(p)) || 0), 0);
                          const ft = { ...num, position: "sticky", bottom: 0, background: "#f8fafc", fontWeight: 800, borderTop: "2px solid #e2e8f0", borderBottom: "none" };
                          return (
                            <tfoot>
                              <tr>
                                <td style={{ ...ft, textAlign: "left" }} colSpan={3}>Total · {rows.length} projects</td>
                                <td style={ft}>{rupee(sum(p => p.projectValue))}</td>
                                <td style={ft}></td>
                                <td style={{ ...ft, color: "#166534" }}>{rupee(sum(p => p.totalValue))}</td>
                                <td style={ft} colSpan={3}></td>
                                <td style={{ ...ft, color: "#ef4444" }}>{rupee(sum(p => budgetOf(p).totalExp))}</td>
                                <td style={{ ...ft, color: "#6366f1" }}>{rupee(sum(p => budgetOf(p).budget))}</td>
                                <td style={ft}>{rupee(sum(p => p.quoteValue != null ? p.quoteValue - budgetOf(p).totalExp : 0))}</td>
                                <td style={{ ...ft, borderRight: "none" }} colSpan={2}></td>
                              </tr>
                            </tfoot>
                          );
                        })()}
                      </table>
                    </div>
                    <style>{`.pm-row:hover td { background: #f8fafc; }`}</style>
                  </>
                );
              })()}

              {/* ── Create / Edit Modal ── */}
              {projectMgmtModal && (
                <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.6)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center" }}
                  onClick={() => setProjectMgmtModal(false)}>
                  <div style={{ background: "#fff", borderRadius: 18, width: "96%", maxWidth: 1000, maxHeight: "92vh", overflowY: "auto", padding: "28px 32px", boxShadow: "0 24px 80px rgba(0,0,0,.22)" }}
                    onClick={e => e.stopPropagation()}>

                    <div style={{ fontWeight: 800, fontSize: "var(--hz-text-xl)", color: "var(--hz-ink)", marginBottom: 22 }}>
                      {editingProject ? "✏️ Edit Project" : "🏗️ New Project"}
                    </div>

                    {/* ── Basic Info ── */}
                    {sec("Project Info")}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "14px 20px", marginBottom: 20 }}>
                      <div>
                        {lbl("Project Name *")}
                        <input style={inpSt} placeholder="e.g. Adyar Residential Block A"
                          value={projectMgmtForm.name} onChange={e => setF("name", e.target.value)} />
                      </div>
                      <div>
                        {lbl("Location")}
                        <input style={inpSt} placeholder="e.g. Chennai, Tamil Nadu"
                          value={projectMgmtForm.location} onChange={e => setF("location", e.target.value)} />
                      </div>
                      <div>
                        {lbl("Description")}
                        <input style={inpSt} placeholder="Optional"
                          value={projectMgmtForm.description} onChange={e => setF("description", e.target.value)} />
                      </div>
                      <div>
                        {lbl("Project Type")}
                        <select style={inpSt} value={projectMgmtForm.projectType || ""} onChange={e => setF("projectType", e.target.value)}>
                          <option value="">— Not set —</option>
                          {PROJECT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </div>
                    </div>

                    {/* ── Client Info ── */}
                    {sec("Client Details")}
                    <datalist id="client-names-list">
                      {projectClients.map(c => <option key={c.clientName} value={c.clientName} />)}
                    </datalist>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px 20px", marginBottom: 20 }}>
                      <div>
                        {lbl("Client Name")}
                        <div style={{ display: "flex", gap: 8 }}>
                          <select value={projectMgmtForm.clientSalutation}
                            onChange={e => setF("clientSalutation", e.target.value)}
                            style={{ ...selSt, width: 80, flexShrink: 0 }}>
                            <option value="">—</option>
                            <option value="Mr.">Mr.</option>
                            <option value="Mrs.">Mrs.</option>
                            <option value="Ms.">Ms.</option>
                            <option value="Dr.">Dr.</option>
                          </select>
                          <input style={inpSt} placeholder="Type or select existing client" list="client-names-list"
                            value={projectMgmtForm.clientName}
                            onChange={e => onClientSelect(e.target.value)} />
                        </div>
                      </div>
                      <div>
                        {lbl("Client GST No.")}
                        <input style={inpSt} placeholder="e.g. 33AAAAA0000A1Z5"
                          value={projectMgmtForm.clientGstNo} onChange={e => setF("clientGstNo", e.target.value)} />
                      </div>
                      <div>
                        {lbl("Site Address")}
                        <textarea rows={3} style={{ ...inpSt, resize: "none" }} placeholder="Full address…"
                          value={projectMgmtForm.clientAddress}
                          onChange={e => {
                            setF("clientAddress", e.target.value);
                            if (projectMgmtForm.billingSameAsClient) setF("billingAddress", e.target.value);
                          }} />
                      </div>
                      <div>
                        {lbl("Billing Address")}
                        <textarea rows={3} style={{ ...inpSt, resize: "none", opacity: projectMgmtForm.billingSameAsClient ? 0.5 : 1 }}
                          placeholder="Billing address…" disabled={projectMgmtForm.billingSameAsClient}
                          value={projectMgmtForm.billingSameAsClient ? projectMgmtForm.clientAddress : projectMgmtForm.billingAddress}
                          onChange={e => setF("billingAddress", e.target.value)} />
                        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", marginTop: 5, cursor: "pointer" }}>
                          <input type="checkbox" checked={projectMgmtForm.billingSameAsClient}
                            onChange={e => {
                              setF("billingSameAsClient", e.target.checked);
                              if (e.target.checked) setF("billingAddress", projectMgmtForm.clientAddress);
                            }} />
                          Same as Site Address
                        </label>
                      </div>
                    </div>

                    {/* ── Financial ── */}
                    {sec("Financial")}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: "12px 16px", marginBottom: 10 }}>
                      <div>
                        {lbl("Quote Value (₹)")}
                        <input style={inpSt} type="number" placeholder="0.00"
                          value={projectMgmtForm.quoteValue} onChange={e => setF("quoteValue", e.target.value)} />
                      </div>
                      <div>
                        {lbl("Quote GST %")}
                        <select style={selSt} value={projectMgmtForm.quoteGstPct} onChange={e => setF("quoteGstPct", e.target.value)}>
                          <option value="">— %</option>
                          <option value="9">9%</option>
                          <option value="18">18%</option>
                        </select>
                      </div>
                      <div>
                        {lbl("Quote Total (₹)")}
                        <input style={{ ...inpSt, background: "#f8fafc", color: "#166534", fontWeight: 700 }} readOnly
                          value={quoteVal > 0 ? `₹ ${quoteTotalVal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : ""} />
                      </div>
                      <div>
                        {lbl("Quote Document")}
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <label style={{ flex: 1, border: "1.5px dashed #94a3b8", borderRadius: 8, padding: "7px 12px", cursor: "pointer", background: "#fafafa", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                            <input type="file" accept=".pdf,.doc,.docx,image/*" style={{ display: "none" }}
                              onChange={e => e.target.files[0] && uploadProjectDoc("quoteDocUrl", e.target.files[0], setQuoteDocUploading)} />
                            {quoteDocUploading ? "Uploading…" : projectMgmtForm.quoteDocUrl ? "📎 Replace" : "📎 Attach"}
                          </label>
                          {projectMgmtForm.quoteDocUrl && (
                            <a href={`${BACKEND_BASE}${projectMgmtForm.quoteDocUrl}`} target="_blank" rel="noreferrer"
                              style={{ fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap" }}>👁 View</a>
                          )}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: "12px 16px", marginBottom: 20 }}>
                      <div>
                        {lbl("Work Order Value (₹)")}
                        <input style={inpSt} type="number" placeholder="0.00"
                          value={projectMgmtForm.projectValue} onChange={e => setF("projectValue", e.target.value)} />
                      </div>
                      <div>
                        {lbl("GST %")}
                        <select style={selSt} value={projectMgmtForm.gstPct} onChange={e => setF("gstPct", e.target.value)}>
                          <option value="">— %</option>
                          <option value="9">9%</option>
                          <option value="18">18%</option>
                          <option value="28">28%</option>
                        </select>
                      </div>
                      <div>
                        {lbl("Total Value (₹)")}
                        <input style={{ ...inpSt, background: "#f8fafc", color: "#166534", fontWeight: 700 }} readOnly
                          value={grossVal > 0 ? `₹ ${totalVal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : ""} />
                      </div>
                      <div>
                        {lbl("Work Order Document")}
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <label style={{ flex: 1, border: "1.5px dashed #94a3b8", borderRadius: 8, padding: "7px 12px", cursor: "pointer", background: "#fafafa", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                            <input type="file" accept=".pdf,.doc,.docx,image/*" style={{ display: "none" }}
                              onChange={e => e.target.files[0] && uploadProjectDoc("poWoDocUrl", e.target.files[0], setPoWoUploading)} />
                            {poWoUploading ? "Uploading…" : projectMgmtForm.poWoDocUrl ? "📎 Replace" : "📎 Attach"}
                          </label>
                          {projectMgmtForm.poWoDocUrl && (
                            <a href={`${BACKEND_BASE}${projectMgmtForm.poWoDocUrl}`} target="_blank" rel="noreferrer"
                              style={{ fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap" }}>👁 View</a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Additional Quote row (row 3) */}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: "12px 16px", marginBottom: 10 }}>
                      <div>
                        {lbl("Additional Quote Value (₹)")}
                        <input style={inpSt} type="number" placeholder="0.00"
                          value={projectMgmtForm.additionalQuoteValue} onChange={e => setF("additionalQuoteValue", e.target.value)} />
                      </div>
                      <div>
                        {lbl("GST %")}
                        <select style={selSt} value={projectMgmtForm.additionalQuoteGstPct} onChange={e => setF("additionalQuoteGstPct", e.target.value)}>
                          <option value="">— %</option>
                          <option value="9">9%</option>
                          <option value="18">18%</option>
                        </select>
                      </div>
                      <div>
                        {lbl("Total (₹)")}
                        <input style={{ ...inpSt, background: "#f8fafc", color: "#166534", fontWeight: 700 }} readOnly
                          value={addQuoteVal > 0 ? `₹ ${addQuoteTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : ""} />
                      </div>
                      <div>
                        {lbl("Document")}
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <label style={{ flex: 1, border: "1.5px dashed #94a3b8", borderRadius: 8, padding: "7px 12px", cursor: "pointer", background: "#fafafa", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                            <input type="file" accept=".pdf,.doc,.docx,image/*" style={{ display: "none" }}
                              onChange={e => e.target.files[0] && uploadProjectDoc("additionalQuoteDocUrl", e.target.files[0], setAddQuoteDocUploading)} />
                            {addQuoteDocUploading ? "Uploading…" : projectMgmtForm.additionalQuoteDocUrl ? "📎 Replace" : "📎 Attach"}
                          </label>
                          {projectMgmtForm.additionalQuoteDocUrl && (
                            <a href={`${BACKEND_BASE}${projectMgmtForm.additionalQuoteDocUrl}`} target="_blank" rel="noreferrer"
                              style={{ fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none" }}>👁 View</a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Additional Work Order row (row 4) */}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: "12px 16px", marginBottom: 20 }}>
                      <div>
                        {lbl("Additional Work Order Value (₹)")}
                        <input style={inpSt} type="number" placeholder="0.00"
                          value={projectMgmtForm.additionalWoValue} onChange={e => setF("additionalWoValue", e.target.value)} />
                      </div>
                      <div>
                        {lbl("GST %")}
                        <select style={selSt} value={projectMgmtForm.additionalWoGstPct} onChange={e => setF("additionalWoGstPct", e.target.value)}>
                          <option value="">— %</option>
                          <option value="9">9%</option>
                          <option value="18">18%</option>
                          <option value="28">28%</option>
                        </select>
                      </div>
                      <div>
                        {lbl("Total (₹)")}
                        <input style={{ ...inpSt, background: "#f8fafc", color: "#166534", fontWeight: 700 }} readOnly
                          value={addWoVal > 0 ? `₹ ${addWoTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : ""} />
                      </div>
                      <div>
                        {lbl("Document")}
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <label style={{ flex: 1, border: "1.5px dashed #94a3b8", borderRadius: 8, padding: "7px 12px", cursor: "pointer", background: "#fafafa", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                            <input type="file" accept=".pdf,.doc,.docx,image/*" style={{ display: "none" }}
                              onChange={e => e.target.files[0] && uploadProjectDoc("additionalWoDocUrl", e.target.files[0], setAddWoDocUploading)} />
                            {addWoDocUploading ? "Uploading…" : projectMgmtForm.additionalWoDocUrl ? "📎 Replace" : "📎 Attach"}
                          </label>
                          {projectMgmtForm.additionalWoDocUrl && (
                            <a href={`${BACKEND_BASE}${projectMgmtForm.additionalWoDocUrl}`} target="_blank" rel="noreferrer"
                              style={{ fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none" }}>👁 View</a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* ── PO / WO ── */}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px 20px", marginBottom: 20 }}>
                      <div>
                        {lbl("Status")}
                        <select style={selSt} value={projectMgmtForm.poWoStatus} onChange={e => setF("poWoStatus", e.target.value)}>
                          <option value="Received">Received</option>
                          <option value="Pending">Pending</option>
                        </select>
                      </div>
                      <div>
                        {lbl("Document")}
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <label style={{ flex: 1, border: "1.5px dashed #94a3b8", borderRadius: 8, padding: "7px 12px", cursor: "pointer", background: "#fafafa", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                            <input type="file" accept=".pdf,.doc,.docx,image/*" style={{ display: "none" }}
                              onChange={e => e.target.files[0] && uploadProjectDoc("poWoDocUrl", e.target.files[0], setPoWoUploading)} />
                            {poWoUploading ? "Uploading…" : projectMgmtForm.poWoDocUrl ? "📎 Replace doc" : "📎 Attach doc"}
                          </label>
                          {projectMgmtForm.poWoDocUrl && (
                            <a href={`${BACKEND_BASE}${projectMgmtForm.poWoDocUrl}`} target="_blank" rel="noreferrer"
                              style={{ fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap" }}>👁 View</a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* ── Amended PO / WO ── */}
                    {sec("Amended PO / WO")}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px 20px", marginBottom: 24 }}>
                      <div>
                        {lbl("Status")}
                        <select style={selSt} value={projectMgmtForm.amendedPoWoStatus} onChange={e => setF("amendedPoWoStatus", e.target.value)}>
                          <option value="N/A">N/A</option>
                          <option value="Received">Received</option>
                          <option value="Pending">Pending</option>
                        </select>
                      </div>
                      <div>
                        {lbl("Document")}
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <label style={{ flex: 1, border: "1.5px dashed #94a3b8", borderRadius: 8, padding: "7px 12px", cursor: "pointer", background: "#fafafa", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                            <input type="file" accept=".pdf,.doc,.docx,image/*" style={{ display: "none" }}
                              onChange={e => e.target.files[0] && uploadProjectDoc("amendedPoWoDocUrl", e.target.files[0], setAmendedPoWoUploading)} />
                            {amendedPoWoUploading ? "Uploading…" : projectMgmtForm.amendedPoWoDocUrl ? "📎 Replace doc" : "📎 Attach doc"}
                          </label>
                          {projectMgmtForm.amendedPoWoDocUrl && (
                            <a href={`${BACKEND_BASE}${projectMgmtForm.amendedPoWoDocUrl}`} target="_blank" rel="noreferrer"
                              style={{ fontSize: "var(--hz-text-sm)", color: "#0369a1", fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap" }}>👁 View</a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Buttons */}
                    <div style={{ display: "flex", gap: 10 }}>
                      <button onClick={saveProject} disabled={projectMgmtLoading}
                        style={{ flex: 1, background: "linear-gradient(135deg,#1d4ed8,#3b82f6)", border: "none", borderRadius: 10, padding: "12px 0", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                        {projectMgmtLoading ? "Saving…" : editingProject ? "💾 Save Changes" : "✅ Create Project"}
                      </button>
                      <button onClick={() => setProjectMgmtModal(false)}
                        style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 10, padding: "12px 20px", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", color: "var(--hz-ink-2)", fontFamily: "inherit" }}>
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* ─── ACCOUNT MODULE ─── */}
        {mainTab === "account" && <AccountSection notifs={notifs} isCeo={isCeo} isOH={isOH} isVP={isVP} isAdmin={isAdmin} procurementOnly={isProcurement || isProcurementEngineer} userName={user.fullName || user.username} username={user.username} />}
        {mainTab === "sales"   && <SalesPage userName={user.fullName || user.username} username={user.username} role={user.role} />}

      </div>

      {/* ─── DETAIL MODAL ─── */}
      {detailRow && (
        <div style={s.overlay} onClick={() => setDetailRow(null)}>
          <div style={s.modalBox(620)} onClick={e => e.stopPropagation()}>
            <div style={s.mHeader}>
              <div>
                <div style={s.mTitle}>{detailRow.materialRequired}</div>
                <div style={s.mSub}>{detailRow.projectName} · BOQ: {detailRow.boqNo || "—"} · Entry #{detailRow.id}</div>
              </div>
              <button style={s.closeBtn} onClick={() => setDetailRow(null)}>✕</button>
            </div>
            <div style={s.mBody}>
              <div style={s.grid2}>
                <div style={s.divider}>📋 Request Details</div>
                {[
                  ["Created At", fmtDateTime(detailRow.createdAt || detailRow.timestamp)],
                  ["Last Updated", detailRow.updatedAt && detailRow.updatedAt !== (detailRow.createdAt || detailRow.timestamp) ? fmtDateTime(detailRow.updatedAt) : null],
                  ["Raised By", detailRow.raisedBy],
                  ["Project", detailRow.projectName],
                  ["BOQ No.", detailRow.boqNo],
                  ["Item", detailRow.materialRequired],
                  ["Specification", detailRow.specification],
                  ["Brand", detailRow.brand],
                  ["Unit", detailRow.unit],
                  ["Quantity", detailRow.quantity],
                  ["Date of Requirement", fmtDate(detailRow.dateOfRequirement)],
                  ["Dependency", detailRow.dependency],
                  detailRow.allocatedToName ? ["Allocated to", `${detailRow.allocatedToName}${detailRow.allocatedBy ? ` · by ${detailRow.allocatedBy}` : ""}${detailRow.allocatedAt ? ` · ${fmtDateTime(detailRow.allocatedAt)}` : ""}`] : null,
                  detailRow.closureRequestStatus ? ["Manual closure", `${{ PENDING: "Pending VP approval", APPROVED: "Approved — PR closed", REJECTED: "Rejected by VP" }[detailRow.closureRequestStatus] || detailRow.closureRequestStatus} · requested by ${detailRow.closureRequestedBy || "—"} — ${detailRow.closureReason || ""}${detailRow.closureDecidedBy ? ` · decided by ${detailRow.closureDecidedBy}${detailRow.closureDecisionComment ? ` (${detailRow.closureDecisionComment})` : ""}` : ""}`] : null,
                ].filter(Boolean).filter(([, v]) => v !== null).map(([l, v]) => (
                  <div key={l}>
                    <div style={s.dLabel}>{l}</div>
                    <div style={{ ...s.dVal, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{v || "—"}</div>
                  </div>
                ))}
                {parseImageRefs(detailRow.imageReference).length > 0 && (
                  <div style={{ gridColumn: "1/-1" }}>
                    <div style={s.dLabel}>Image Reference ({parseImageRefs(detailRow.imageReference).length})</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                      {parseImageRefs(detailRow.imageReference).map((url, i) => (
                        <ImageOrLink key={i} src={BACKEND_BASE + url} label={`Image ${i + 1}`} />
                      ))}
                    </div>
                  </div>
                )}
                <div style={s.divider}>🏭 Procurement & Status</div>
                {detailRow.raisedByProxy && (
                  <div style={{ gridColumn: "1/-1" }}>
                    <div style={s.dLabel}>Raised On Behalf</div>
                    <div style={s.dVal}>{detailRow.raisedByProxy} raised this on behalf of {detailRow.raisedBy}</div>
                  </div>
                )}
                {[
                  ["Vendor", detailRow.vendor],
                  ["PWJ Issued", detailRow.pwjIssued ? "Yes" : "No"],
                  ["Delivered Date", fmtDate(detailRow.deliveredDate)],
                ].map(([l, v]) => (
                  <div key={l}>
                    <div style={s.dLabel}>{l}</div>
                    <div style={s.dVal}>{v || "—"}</div>
                  </div>
                ))}
                <div>
                  <div style={s.dLabel}>Approval Status</div>
                  <span style={s.badge(APPROVAL_META[detailRow.approvalStatus])}>
                    <span style={s.dot(APPROVAL_META[detailRow.approvalStatus]?.dot)} />
                    {APPROVAL_META[detailRow.approvalStatus]?.label}
                  </span>
                </div>
                <div>
                  <div style={s.dLabel}>Status</div>
                  <span style={s.badge(STATUS_META[detailRow.status])}>
                    <span style={s.dot(STATUS_META[detailRow.status]?.dot)} />
                    {detailRow.status}
                  </span>
                </div>
                {detailRow.approvedBy && <>
                  <div style={s.divider}>✅ Approval History</div>
                  <div><div style={s.dLabel}>Approved By</div><div style={s.dVal}>{detailRow.approvedBy}</div></div>
                  <div><div style={s.dLabel}>Approved At</div><div style={s.dVal}>{fmtDate(detailRow.approvedAt)}</div></div>
                  <div style={{ gridColumn: "1/-1" }}><div style={s.dLabel}>Approval Comment</div><div style={s.dVal}>{detailRow.approvalComment || "—"}</div></div>
                </>}
                {detailRow.remarks && <>
                  <div style={s.divider}>💬 Remarks</div>
                  <div style={{ gridColumn: "1/-1" }}><div style={s.dVal}>{detailRow.remarks}</div></div>
                </>}
                {detailRow.siteRemarks && (() => {
                  const logEntries = detailRow.siteRemarks.split("\n").filter(Boolean);
                  return (
                    <>
                      <div style={s.divider}>🏗️ Remarks for Site Team</div>
                      <div style={{ gridColumn: "1/-1", display: "flex", flexDirection: "column", gap: 8 }}>
                        {logEntries.map((line, i) => {
                          const m = line.match(/^\[(.+?)\]\s*(.*)/);
                          return m ? (
                            <div key={i} style={{ borderLeft: "3px solid #d8b4fe", paddingLeft: 10 }}>
                              <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "#7c3aed", marginBottom: 2 }}>{m[1]}</div>
                              <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", lineHeight: 1.5 }}>{m[2]}</div>
                            </div>
                          ) : (
                            <div key={i} style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>{line}</div>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
              </div>

              {/* PR Clarity flow — Procurement asks Site Team for clarification.
                  Available on any PR at any stage, including newly created ones and
                  ones already OH-approved; never changes approvalStatus. */}
              {canProc(detailRow) && (
                detailRow.dependency === "Site team" ? (
                  <div style={{ marginTop: 16, padding: "10px 14px", background: "#f5f3ff", borderRadius: 8, border: "1px solid #ddd6fe", fontSize: "var(--hz-text-sm)", color: "#5b21b6" }}>
                    🏗️ Awaiting clarification from Site Team.
                  </div>
                ) : (
                  <div style={{ marginTop: 16 }}>
                    <div style={s.divider}>🏗️ Ask Site Team for Clarification</div>
                    <textarea
                      rows={2}
                      placeholder="What do you need clarified? This sends the PR back to Site Team…"
                      value={prClarifyNote}
                      onChange={e => setPrClarifyNote(e.target.value)}
                      style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "8px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "vertical", outline: "none", color: "var(--hz-ink)", boxSizing: "border-box", marginBottom: 8 }}
                    />
                    <button onClick={sendToSiteTeam} disabled={prClarifySaving || !prClarifyNote.trim()}
                      style={{ ...s.submitBtn("linear-gradient(135deg,#6d28d9,#8b5cf6)"), opacity: (prClarifySaving || !prClarifyNote.trim()) ? 0.6 : 1 }}>
                      {prClarifySaving ? "Sending…" : "🔁 Send to Site Team"}
                    </button>
                  </div>
                )
              )}

              {/* PR Clarity flow — Site Team replies and sends the PR back to Procurement */}
              {(isEngineer || isProjectManager) && detailRow.raisedBy === (user?.fullName || user?.username) && detailRow.dependency === "Site team" && (
                <div style={{ marginTop: 16 }}>
                  <div style={s.divider}>💬 Reply to Procurement</div>
                  <textarea
                    rows={2}
                    placeholder="Answer Procurement's question — this sends the PR back to them…"
                    value={prReplyNote}
                    onChange={e => setPrReplyNote(e.target.value)}
                    style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "8px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "vertical", outline: "none", color: "var(--hz-ink)", boxSizing: "border-box", marginBottom: 8 }}
                  />
                  <button onClick={sendBackToProcurement} disabled={prReplySaving || !prReplyNote.trim()}
                    style={{ ...s.submitBtn("linear-gradient(135deg,#0369a1,#0ea5e9)"), opacity: (prReplySaving || !prReplyNote.trim()) ? 0.6 : 1 }}>
                    {prReplySaving ? "Sending…" : "↩ Send back to Procurement"}
                  </button>
                </div>
              )}

              {/* Edit button inside detail modal for engineer/PM (locked when PROCEED) */}
              {(isEngineer || isProjectManager) && detailRow.raisedBy === (user?.fullName || user?.username) && (
                detailRow.approvalStatus === "PROCEED" ? (
                  <div style={{ marginTop: 16, padding: "10px 14px", background: "#fef9c3", borderRadius: 8, border: "1px solid #fde68a", fontSize: "var(--hz-text-sm)", color: "#92400e" }}>
                    🔒 This entry has been OH approved and can no longer be edited.
                  </div>
                ) : (
                  <button style={{ ...s.submitBtn("linear-gradient(135deg,#0369a1,#0ea5e9)"), marginTop: 16 }}
                    onClick={() => { setDetailRow(null); openEditEntry(detailRow); }}>
                    ✏️ Edit Entry
                  </button>
                )
              )}

              {/* Visibility controls — only Admin or Procurement can share a PR with other engineers */}
              {canProc(detailRow) && (
                <div style={{ marginTop: 16, padding: "10px 14px", background: "#f8fafc", borderRadius: 8, border: "1px solid #e2e8f0" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                      {detailRow.visibility === "ENGINEERS"
                        ? "👁️ Shared — visible to ALL engineers"
                        : (detailRow.sharedWithEngineers || []).length > 0
                          ? "👁️ Shared with " + detailRow.sharedWithEngineers.length + " specific engineer" + (detailRow.sharedWithEngineers.length > 1 ? "s" : "")
                          : "🔒 Private — visible only to " + detailRow.raisedBy}
                    </div>
                    <button
                      onClick={async () => {
                        const next = detailRow.visibility === "ENGINEERS" ? "PRIVATE" : "ENGINEERS";
                        const r = await api.updateVisibility(detailRow.id, next);
                        if (r.success) {
                          setDetailRow(r.data);
                          setEntries(prev => prev.map(e => e.id === r.data.id ? r.data : e));
                          showToast(next === "ENGINEERS" ? "Shared with all engineers" : "Made private again");
                        } else showToast(r.message || "Update failed", "error");
                      }}
                      style={{ border: "1.5px solid #cbd5e1", background: "#fff", borderRadius: 8, padding: "7px 14px", fontSize: "var(--hz-text-sm)", fontWeight: 600, cursor: "pointer", color: "var(--hz-ink)", whiteSpace: "nowrap" }}>
                      {detailRow.visibility === "ENGINEERS" ? "Unshare from All" : "Share with All Engineers"}
                    </button>
                  </div>
                  {detailRow.visibility !== "ENGINEERS" && (
                    <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px dashed #e2e8f0" }}>
                      <div style={{ fontSize: "var(--hz-text-xs)", fontWeight: 600, color: "var(--hz-ink-2)", marginBottom: 6 }}>…or share with specific engineers</div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, maxHeight: 100, overflowY: "auto" }}>
                        {allUsers
                          .filter(u => ["ENGINEER", "COSTING_PLANNING_ENGINEER", "BILLING_ENGINEER"].includes(u.role) && u.active !== false && u.fullName !== detailRow.raisedBy)
                          .map(u => {
                            const name = u.fullName || u.username;
                            const checked = (detailRow.sharedWithEngineers || []).includes(name);
                            return (
                              <label key={u.id} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: "var(--hz-text-xs)", color: "var(--hz-ink-2)", cursor: "pointer", background: checked ? "#eef5fb" : "#fff", border: "1px solid #e2e8f0", padding: "3px 9px", borderRadius: 20 }}>
                                <input type="checkbox" checked={checked}
                                  onChange={async e => {
                                    const cur = new Set(detailRow.sharedWithEngineers || []);
                                    if (e.target.checked) cur.add(name); else cur.delete(name);
                                    const engineers = Array.from(cur);
                                    const r = await api.updateSharedEngineers(detailRow.id, engineers);
                                    if (r.success) {
                                      setDetailRow(r.data);
                                      setEntries(prev => prev.map(en => en.id === r.data.id ? r.data : en));
                                    } else showToast(r.message || "Update failed", "error");
                                  }} />
                                {name}
                              </label>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Approve button inside detail modal */}
              {isOH && (
                detailRow.approvalStatus === "PROCEED"
                  ? <div style={{ marginTop: 16, padding: "10px 14px", background: "#dcfce7", borderRadius: 8, border: "1px solid #bbf7d0", fontSize: "var(--hz-text-md)", color: "#166534", fontWeight: 600 }}>✅ This entry has been approved. No further action required.</div>
                  : canApprove(detailRow) && (
                    <button style={{ ...s.submitBtn(), marginTop: 20 }}
                      onClick={() => {
                        setDetailRow(null);
                        setApprovalForm({ approvalStatus: "PROCEED", comment: "", approvedBy: "OH" });
                        setApprovalModal({ entry: detailRow });
                      }}>
                      ✅ Take Approval Action
                    </button>
                  )
              )}
            </div>
          </div>
        </div>
      )}

      {/* ─── APPROVAL MODAL ─── */}
      {approvalModal && (
        <div style={s.overlay} onClick={() => setApprovalModal(null)}>
          <div style={s.modalBox(480)} onClick={e => e.stopPropagation()}>
            <div style={s.mHeader}>
              <div>
                <div style={s.mTitle}>Approval Action</div>
                <div style={s.mSub}>Entry #{approvalModal.entry.id} · {approvalModal.entry.materialRequired}</div>
              </div>
              <button style={s.closeBtn} onClick={() => setApprovalModal(null)}>✕</button>
            </div>
            <div style={s.mBody}>
              {approvalModal.entry.approvalStatus === "PROCEED" ? (
                <div style={{ textAlign: "center", padding: "32px 0" }}>
                  <div style={{ fontSize: 40, marginBottom: 12 }}>✅</div>
                  <div style={{ fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "#166534" }}>Already Approved</div>
                  <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginTop: 6 }}>This entry has been approved and cannot be changed.</div>
                  <button style={{ marginTop: 20, background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 10, padding: "10px 24px", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", color: "var(--hz-ink-2)" }} onClick={() => setApprovalModal(null)}>Close</button>
                </div>
              ) : (<>
              {/* Current status */}
              <div style={{ background: "#f8fbff", borderRadius: 10, padding: "12px 16px", marginBottom: 18, display: "flex", gap: 12, alignItems: "center" }}>
                <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>Current:</span>
                <span style={s.badge(APPROVAL_META[approvalModal.entry.approvalStatus])}>
                  <span style={s.dot(APPROVAL_META[approvalModal.entry.approvalStatus]?.dot)} />
                  {APPROVAL_META[approvalModal.entry.approvalStatus]?.label}
                </span>
                <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>→ Change to:</span>
              </div>

              <div style={s.formGroup}>
                <label style={s.label}>New Approval Status *</label>
                <select style={s.select2} value={approvalForm.approvalStatus}
                  onChange={e => setApprovalForm(f => ({ ...f, approvalStatus: e.target.value }))}>
                  <option value="PROCEED">✅ Proceed (Approve)</option>
                  <option value="HOLD">⏳ Hold</option>
                  {(!isOH || approvalModal?.entry?.approvalStatus === "HOLD") && (
                    <option value="NOT_APPROVED">❌ Not Approved</option>
                  )}
                </select>
              </div>
              <div style={s.formGroup}>
                <label style={s.label}>Approved By</label>
                <div style={{ ...s.input, background: "#f8fafc", color: "var(--hz-ink-2)", cursor: "default", display: "flex", alignItems: "center" }}>OH</div>
              </div>
              <div style={s.formGroup}>
                <label style={s.label}>
                  Remarks / Reason
                  {isOH && approvalForm.approvalStatus !== "PROCEED" && <span style={{ color: "#ef4444" }}> *</span>}
                </label>
                <textarea style={{ ...s.textarea, borderColor: isOH && approvalForm.approvalStatus !== "PROCEED" && !approvalForm.comment.trim() ? "#fca5a5" : undefined }}
                  placeholder={isOH && approvalForm.approvalStatus !== "PROCEED" ? "Remarks required when not approving…" : "Add a comment or reason…"}
                  value={approvalForm.comment}
                  onChange={e => setApprovalForm(f => ({ ...f, comment: e.target.value }))} />
              </div>
              <button style={s.submitBtn(
                approvalForm.approvalStatus === "PROCEED"
                  ? "linear-gradient(135deg,#16a34a,#22c55e)"
                  : approvalForm.approvalStatus === "HOLD"
                  ? "linear-gradient(135deg,#d97706,#f59e0b)"
                  : "linear-gradient(135deg,#dc2626,#ef4444)"
              )}
                onClick={submitApproval} disabled={approvalLoading}>
                {approvalLoading ? "Saving…" : `Confirm ${APPROVAL_META[approvalForm.approvalStatus]?.label}`}
              </button>
              </>)}
            </div>
          </div>
        </div>
      )}

      {/* ─── SEND FOR PAYMENT MODAL (Procurement) ─── */}
      {sendPaymentModal && (
        <div style={s.overlay} onClick={() => !paymentLoading && (setSendPaymentModal(null), setSendPaymentDocNumber(""))}>
          <div style={s.modalBox(980)} onClick={e => e.stopPropagation()}>
            <div style={s.mHeader}>
              <div>
                <div style={s.mTitle}>Request Payment</div>
                <div style={s.mSub}>Entry #{sendPaymentModal.entry.id} · {sendPaymentModal.entry.materialRequired}</div>
              </div>
              <button style={s.closeBtn} onClick={() => { setSendPaymentModal(null); setSendPaymentDocNumber(""); }}>✕</button>
            </div>
            <div style={{ ...s.mBody, padding: "18px 26px 6px" }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(360px,1fr))", gap: "0 30px", alignItems: "start" }}>
                <div>
                <div style={{ fontSize: "var(--hz-text-2xs)", fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase", color: "#0f766e", margin: "0 0 10px" }}>Document</div>
              {sendPaymentModal.docOptions ? (
                <div style={s.formGroup}>
                  <label style={s.label}>PO / Vendor *</label>
                  <select style={s.input} value={sendPaymentDocNumber} onChange={e => { setSendPaymentDocNumber(e.target.value); setPaymentItemDesc(payItemDescFor(sendPaymentModal.entry, e.target.value)); }}>
                    {sendPaymentModal.docOptions.map(d => (
                      <option key={d.docNumber} value={d.docNumber}>{d.docNumber} — {d.vendor || "—"}</option>
                    ))}
                  </select>
                  <div style={{ fontSize: "var(--hz-text-2xs)", color: "var(--hz-muted)", marginTop: 4 }}>
                    This PR has multiple POs — only VP-approved ones are listed here.
                  </div>
                </div>
              ) : (
                <>
                  <div style={s.formGroup}>
                    <label style={s.label}>Vendor</label>
                    <div style={{ ...s.input, background: "#f8fafc", color: "var(--hz-ink-2)", cursor: "default", display: "flex", alignItems: "center" }}>
                      {sendPaymentModal.entry.vendor || "—"}
                    </div>
                  </div>
                  <div style={s.formGroup}>
                    <label style={s.label}>PWJ Doc Number</label>
                    <div style={{ ...s.input, background: "#f8fafc", color: "var(--hz-ink-2)", cursor: "default", display: "flex", alignItems: "center" }}>
                      {sendPaymentModal.entry.docNumber || "—"}
                    </div>
                  </div>
                </>
              )}
              <div style={s.formGroup}>
                <label style={s.label}>Project</label>
                <div style={{ ...s.input, background: "#f8fafc", color: "var(--hz-ink-2)", cursor: "default", display: "flex", alignItems: "center" }}>
                  {sendPaymentModal.entry.projectName || "—"}
                </div>
              </div>
              <div style={s.formGroup}>
                <label style={s.label}>Item description</label>
                <textarea style={s.textarea} rows={3} placeholder="What this payment is for…"
                  value={paymentItemDesc} onChange={e => setPaymentItemDesc(e.target.value)} />
                <div style={{ fontSize: "var(--hz-text-2xs)", color: "var(--hz-muted)", marginTop: 4 }}>Fetched from the document — edit it if this payment covers something different.</div>
              </div>
              {(() => {
                const reqs = payReqsFor(sendPaymentModal.entry.id);
                if (!reqs.length) return null;
                const fdt = (d) => d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
                const stCol = { PENDING: "#b45309", APPROVED: "#166534", REJECTED: "#991b1b" };
                return (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "var(--hz-ink-2)", marginBottom: 4 }}>Payment request cycle ({reqs.length})</div>
                    <div style={{ maxHeight: 170, overflowY: "auto", border: "1px solid #e2e8f0", borderRadius: 8 }}>
                      {reqs.map(r => (
                        <div key={r.id} style={{ padding: "7px 10px", fontSize: "var(--hz-text-xs)", borderBottom: "1px solid #f1f5f9", lineHeight: 1.45 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                            <b>₹{Number(r.amount).toLocaleString("en-IN")}{r.paymentStage ? ` · ${r.paymentStage}` : ""}{r.docNumber ? ` · ${r.docNumber}` : ""}</b>
                            <span style={{ color: stCol[r.status] || "var(--hz-muted)", fontWeight: 700, whiteSpace: "nowrap" }}>{r.status === "PENDING" ? "Awaiting procurement" : r.status === "APPROVED" ? "Sent to Accounts" : r.status === "REJECTED" ? "Rejected" : r.status}</span>
                          </div>
                          {r.requiredByDate && <div style={{ color: "#0f766e", fontWeight: 600 }}>Required by: {new Date(r.requiredByDate + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</div>}
                          <div style={{ color: "var(--hz-ink-2)" }}>Requested: {fdt(r.requestedAt)}{r.requestedByName || r.requestedBy ? ` · ${r.requestedByName || r.requestedBy}` : ""}</div>
                          {r.decidedAt && <div style={{ color: "var(--hz-ink-2)" }}>{r.status === "REJECTED" ? "Rejected" : "Approved"}: {fdt(r.decidedAt)}{r.decidedBy ? ` · ${r.decidedBy}` : ""}{r.status === "REJECTED" && r.decisionRemark ? ` — ${r.decisionRemark}` : ""}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
                </div>
                <div>
                <div style={{ fontSize: "var(--hz-text-2xs)", fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase", color: "#0f766e", margin: "0 0 10px" }}>Payment</div>
              <div style={s.formGroup}>
                <label style={s.label}>Amount Available to Send</label>
                <div style={{ ...s.input, background: "#f0fdfa", color: "#0f766e", fontWeight: 700, cursor: "default", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span>
                    {paymentAvail === "loading" ? "Checking…"
                      : !paymentAvail || paymentAvail === "error" ? "—"
                      : `₹ ${Number(paymentAvail.available || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                  </span>
                  {paymentAvail && paymentAvail !== "loading" && paymentAvail !== "error" && (
                    <span style={{ fontSize: "var(--hz-text-2xs)", fontWeight: 500, color: "var(--hz-muted)", whiteSpace: "nowrap" }}>
                      PO ₹{Number(paymentAvail.poValue || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })} · already sent ₹{Number(paymentAvail.alreadySent || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                    </span>
                  )}
                </div>
                {paymentAvail && typeof paymentAvail === "object" && paymentAvail.pendingRequestId && (
                  <div style={{ fontSize: "var(--hz-text-2xs)", color: "var(--hz-danger)", fontWeight: 600, marginTop: 4 }}>
                    A request of ₹{Number(paymentAvail.pendingAmount || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })} for this PR is still pending approval — a new request can be raised once it is approved or rejected.
                  </div>
                )}
                {paymentAvail && typeof paymentAvail === "object" && paymentAvail.resolved === false && (
                  <div style={{ fontSize: "var(--hz-text-2xs)", color: "#b45309", marginTop: 4 }}>
                    Couldn’t resolve the PO total here — the amount cap is still enforced on submit.
                  </div>
                )}
              </div>
              <div style={s.formGroup}>
                <label style={s.label}>Amount to Send *</label>
                <input type="number" min="0" step="0.01" style={s.input} placeholder="Enter amount"
                  value={paymentAmount} onChange={e => setPaymentAmount(e.target.value)} autoFocus />
                {paymentAvail && typeof paymentAvail === "object" && paymentAvail.resolved !== false
                  && paymentAmount && Number(paymentAmount) > Number(paymentAvail.available || 0) && (
                  <div style={{ fontSize: "var(--hz-text-2xs)", color: "var(--hz-danger)", marginTop: 4 }}>
                    Exceeds amount available (₹{Number(paymentAvail.available || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                  </div>
                )}
              </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: "0 14px" }}>
              <div style={s.formGroup}>
                <label style={s.label}>Stage payment</label>
                <select style={s.select2 || s.input} value={paymentStage} onChange={e => {
                  setPaymentStage(e.target.value);
                  // Final payment is always made against the Vendor Invoice
                  if (e.target.value === "FINAL") setPaymentAgainstSel("VENDOR_INVOICE");
                }}>
                  <option value="">— Select stage —</option>
                  {[["ADVANCE", "Advance"], ["STAGE_1", "Stage 1"], ["STAGE_2", "Stage 2"], ["STAGE_3", "Stage 3"], ["FINAL", "Final"]].map(([v, l]) => (
                    <option key={v} value={v}>{l}</option>
                  ))}
                </select>
              </div>
              <div style={s.formGroup}>
                <label style={s.label}>Payment required by (date)</label>
                <input type="date" style={s.input} value={paymentRequiredBy} min={new Date().toISOString().slice(0, 10)} onChange={e => setPaymentRequiredBy(e.target.value)} />
              </div>
                </div>
              <div style={s.formGroup}>
                <label style={s.label}>Payment made against</label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {(() => {
                    const docType = sendPaymentModal.entry?.pwjType;
                    const options = ["PO", "WO", "JO"].includes(docType)
                      ? [[docType, docType], ["VENDOR_INVOICE", "Vendor Invoice"]]
                      : [["VENDOR_INVOICE", "Vendor Invoice"]];
                    return options.map(([val, lbl]) => {
                      const on = paymentAgainstSel === val;
                      const locked = paymentStage === "FINAL" && val !== "VENDOR_INVOICE";
                      return (
                        <label key={val} title={locked ? "Final payment is made against the Vendor Invoice" : undefined}
                          style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 12px", borderRadius: 8, cursor: locked ? "not-allowed" : "pointer", opacity: locked ? 0.5 : 1,
                            border: `1.5px solid ${on ? "#0f766e" : "#e2e8f0"}`, background: on ? "#f0fdfa" : "#fff",
                            color: on ? "#0f766e" : "var(--hz-ink-2)", fontSize: "var(--hz-text-sm)", fontWeight: 600 }}>
                          <input type="radio" name="paymentMadeAgainst" checked={on} disabled={locked}
                            onChange={() => setPaymentAgainstSel(val)} />
                          {lbl}
                        </label>
                      );
                    });
                  })()}
                </div>
              </div>
              <div style={s.formGroup}>
                <label style={s.label}>Remarks</label>
                <textarea style={s.textarea} placeholder="Add a note for the Accounts team (optional)…"
                  value={paymentRemarks} onChange={e => setPaymentRemarks(e.target.value)} />
              </div>
                </div>
              </div>
            </div>
            <div style={{ position: "sticky", bottom: 0, background: "#fff", borderTop: "1px solid #e2e8f0", padding: "12px 26px", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
              <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink)", background: "#f1f5f9", borderRadius: 8, padding: "8px 12px", margin: 0, lineHeight: 1.45, flex: 1 }}>
                This request goes to <b>{sendPaymentModal.entry.allocatedToName || sendPaymentModal.entry.allocatedTo || "the allocated procurement person"}</b> for approval. Once approved it reaches Accounts → Weekly Payments.
              </div>
              <button style={{ ...s.submitBtn("linear-gradient(135deg,#0f766e,#14b8a6)"), width: "auto", minWidth: 190, flexShrink: 0 }}
                disabled={paymentLoading || !paymentAmount || Number(paymentAmount) <= 0
                  || (paymentAvail && typeof paymentAvail === "object" && !!paymentAvail.pendingRequestId)
                  || (paymentAvail && typeof paymentAvail === "object" && paymentAvail.resolved !== false
                      && Number(paymentAmount) > Number(paymentAvail.available || 0))}
                onClick={async () => {
                  setPaymentLoading(true);
                  try {
                    const r = await api.requestPwjPayment(user.username, sendPaymentModal.entry.id, Number(paymentAmount), paymentRemarks, paymentAgainstSel, paymentStage, sendPaymentDocNumber || undefined, paymentRequiredBy || undefined, paymentItemDesc);
                    if (r.success) {
                      showToast((isProcurementEngineer || isProcurement || isAdmin) ? "Payment sent to Accounts ✅" : `Payment request sent to ${sendPaymentModal.entry.allocatedToName || sendPaymentModal.entry.allocatedTo || "procurement"} for approval ✅`);
                      loadPaymentRequests();
                      setSendPaymentModal(null);
                      setSendPaymentDocNumber("");
                    } else {
                      showToast(r.message || "Failed to request payment", "error");
                    }
                  } catch {
                    showToast("Network error", "error");
                  } finally {
                    setPaymentLoading(false);
                  }
                }}>
                {paymentLoading ? "Requesting…" : "Request Payment"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── PENDING OH APPROVAL MODAL ─── */}
      {pendingModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.55)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300 }} className="modal-overlay" onClick={() => setPendingModal(false)}>
          <div style={{ background: "#fff", borderRadius: 24, width: "96%", maxWidth: 1040, maxHeight: "92vh", display: "flex", flexDirection: "column", boxShadow: "0 40px 100px rgba(0,0,0,.28)", overflow: "hidden", animation: "slideUp .2s ease" }} className="modal-box" onClick={e => e.stopPropagation()}>
            {/* Header */}
            <div style={{ padding: "22px 28px 16px", borderBottom: "1px solid #f1f5f9" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                <div>
                  <div style={{ fontFamily: "var(--hz-font-display)", fontWeight: 700, fontSize: "var(--hz-text-xl)", color: "var(--hz-ink)", letterSpacing: "-0.2px" }}>Pending OH Approval</div>
                  <div style={{ fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)", marginTop: 2 }}>{pendingList.length} entr{pendingList.length !== 1 ? "ies" : "y"} awaiting action · sorted by latest</div>
                </div>
                <button onClick={() => setPendingModal(false)} style={{ background: "#f1f5f9", border: "none", color: "var(--hz-ink)", width: 34, height: 34, borderRadius: 10, cursor: "pointer", fontSize: "var(--hz-text-xl)", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
              </div>
              {/* Search */}
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)", pointerEvents: "none" }}>🔍</span>
                <input
                  autoFocus
                  placeholder="Search by material, project, raised by…"
                  value={pendingSearch}
                  onChange={e => setPendingSearch(e.target.value)}
                  style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "10px 12px 10px 34px", fontSize: "var(--hz-text-lg)", fontFamily: "inherit", outline: "none", color: "var(--hz-ink)", boxSizing: "border-box" }}
                />
                {pendingSearch && (
                  <button onClick={() => setPendingSearch("")} style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "var(--hz-ink)", cursor: "pointer", fontSize: "var(--hz-text-lg)", padding: 0 }}>✕</button>
                )}
              </div>
            </div>

            {/* List */}
            <div style={{ overflowY: "auto", flex: 1, padding: "16px 28px" }}>
              {(() => {
                const q = pendingSearch.trim().toLowerCase();
                const sorted = [...pendingList].sort((a, b) => new Date(b.updatedAt || b.timestamp || 0) - new Date(a.updatedAt || a.timestamp || 0));
                const filtered = q ? sorted.filter(r =>
                  (r.materialRequired || "").toLowerCase().includes(q) ||
                  (r.projectName || "").toLowerCase().includes(q) ||
                  (r.raisedBy || "").toLowerCase().includes(q) ||
                  (r.boqNo || "").toLowerCase().includes(q)
                ) : sorted;

                if (filtered.length === 0) return (
                  <div style={{ textAlign: "center", padding: "48px 0", color: "var(--hz-ink)", fontSize: "var(--hz-text-lg)" }}>
                    {q ? `No results for "${pendingSearch}"` : "🎉 No pending approvals!"}
                  </div>
                );

                return filtered.map((row, idx) => {
                  const action = pendingOHActionMap[row.id] || { status: "PROCEED", comment: "" };
                  const setAction = (patch) => setPendingOHActionMap(m => ({ ...m, [row.id]: { ...action, ...patch } }));
                  const reqDate = row.updatedAt || row.timestamp;
                  const relTime = reqDate ? (() => {
                    const diff = Date.now() - new Date(reqDate).getTime();
                    const m = Math.floor(diff / 60000);
                    if (m < 1) return "just now";
                    if (m < 60) return `${m}m ago`;
                    const h = Math.floor(m / 60);
                    if (h < 24) return `${h}h ago`;
                    return `${Math.floor(h / 24)}d ago`;
                  })() : "";

                  return (
                    <div key={row.id} style={{ background: "#fafbfe", border: "1px solid #e2e8f0", borderRadius: 14, padding: "20px 22px", marginBottom: 14 }}>
                      {/* Top row */}
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: 14 }}>
                        <span style={{ width: 26, height: 26, borderRadius: "50%", background: "#1e3a5f", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0, marginTop: 2 }}>#{idx + 1}</span>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)", marginBottom: 4 }}>{row.materialRequired}</div>
                          <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>
                            {row.projectName}
                            {row.boqNo && <span> · BOQ: {row.boqNo}</span>}
                            {row.vendor && <span> · {row.vendor}</span>}
                          </div>
                          <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", marginTop: 4 }}>
                            Raised by <strong style={{ color: "var(--hz-ink)" }}>{row.raisedBy}</strong> · #{row.id}
                            {relTime && <span> · {relTime}</span>}
                          </div>
                        </div>
                      </div>

                      {/* Action selector — Proceed submits immediately on click; Hold / Not
                          Approved reveal a required remarks box before they can be submitted.
                          Neutral outline style: white background always, colored border +
                          text only when that option is the active choice. */}
                      <div style={{ display: "flex", gap: 8, marginBottom: action.status !== "PROCEED" ? 12 : 0 }}>
                        {[
                          { val: "PROCEED",      label: "✅ Proceed",      accent: "#166534", border: action.status === "PROCEED"      ? "2px solid #166534" : "1.5px solid #e2e8f0" },
                          { val: "HOLD",         label: "⏸ Hold",          accent: "#92400e", border: action.status === "HOLD"         ? "2px solid #92400e" : "1.5px solid #e2e8f0" },
                          { val: "NOT_APPROVED", label: "❌ Not Approved",  accent: "#991b1b", border: action.status === "NOT_APPROVED" ? "2px solid #991b1b" : "1.5px solid #e2e8f0" },
                        ].map(opt => (
                          <button key={opt.val} disabled={action.saving}
                            onClick={() => opt.val === "PROCEED" ? submitInlineOH(row, { status: "PROCEED", comment: "" }) : setAction({ status: opt.val })}
                            style={{ flex: 1, padding: "10px 8px", border: opt.border, borderRadius: 9, background: "#fff", color: action.status === opt.val ? opt.accent : "var(--hz-ink)", fontSize: "var(--hz-text-md)", fontWeight: 700, cursor: action.saving ? "default" : "pointer", fontFamily: "inherit", transition: "all .15s", opacity: action.saving ? 0.7 : 1 }}>
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {/* Remarks + submit — required for non-Proceed only */}
                      {action.status !== "PROCEED" && (
                        <>
                          <textarea
                            rows={2}
                            placeholder="Remarks required — state reason for Hold / Not Approved…"
                            value={action.comment || ""}
                            onChange={e => setAction({ comment: e.target.value })}
                            style={{ width: "100%", border: `1.5px solid ${!action.comment?.trim() ? "#fca5a5" : "#e2e8f0"}`, borderRadius: 9, padding: "10px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "vertical", outline: "none", background: "#fff", color: "var(--hz-ink)", boxSizing: "border-box", marginBottom: 10 }}
                          />
                          <button
                            onClick={() => submitInlineOH(row)}
                            disabled={action.saving || !action.comment?.trim()}
                            style={{ display: "inline-block", width: "auto", padding: "10px 22px", border: "none", borderRadius: 9, cursor: (action.saving || !action.comment?.trim()) ? "default" : "pointer", fontFamily: "inherit", fontWeight: 700, fontSize: "var(--hz-text-lg)",
                              background: action.status === "HOLD" ? "#f59e0b" : "#ef4444",
                              color: "var(--hz-ink)", opacity: (action.saving || !action.comment?.trim()) ? 0.6 : 1 }}>
                            {action.saving ? "Saving…" : `Submit — ${action.status === "HOLD" ? "Hold" : "Not Approved"}`}
                          </button>
                        </>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ─── CREATE ENTRY MODAL ─── */}
      {createModal && (
        <div style={s.overlay}>{/* no backdrop-click close: this form only closes via its ✕ / Cancel button, so typed data isn't lost by a stray click */}
          <div style={s.modalBox(620)} onClick={e => e.stopPropagation()}>
            <div style={s.mHeader}>
              <div>
                <div style={s.mTitle}>{editingEntry ? "Edit PWJ Entry" : "New PWJ Entry"}</div>
                <div style={s.mSub}>{editingEntry ? `Editing entry #${editingEntry.id} · ${editingEntry.materialRequired}` : "Add a new purchase / work journal request"}</div>
              </div>
              <button style={s.closeBtn} onClick={() => { setCreateModal(false); setEditingEntry(null); }}>✕</button>
            </div>
            <div style={s.mBody}>
              <div style={s.grid2}>
                {/* 0. On-Behalf — visible only to VP, OH, Admin, Procurement when creating new entries */}
                {!editingEntry && (isVP || isOH || isAdmin || isProcurement) && (
                  <div style={{ gridColumn: "1/-1", ...s.formGroup }}>
                    <label style={s.label}>On-Behalf Of</label>
                    <select style={s.select2} value={createForm.onBehalf}
                      onChange={e => setCreateForm(f => ({ ...f, onBehalf: e.target.value }))}>
                      <option value="">— Raising for yourself —</option>
                      {allUsers
                        .filter(u => u.active !== false && (u.role === "ENGINEER" || u.role === "PROJECT_MANAGER") && !u.isTestAccount && !["techtiny","test_engineer","test_pm","happizo"].includes(u.username))
                        .sort((a, b) => (a.fullName || a.username).localeCompare(b.fullName || b.username))
                        .map(u => (
                          <option key={u.id} value={u.fullName || u.username}>
                            {u.fullName || u.username} ({u.role === "ENGINEER" ? "Site Engineer" : "Project Manager"})
                          </option>
                        ))}
                    </select>
                    {createForm.onBehalf && (
                      <div style={{ fontSize: "var(--hz-text-xs)", color: "#059669", marginTop: 4, fontWeight: 500 }}>
                        ✅ This PR will be raised on behalf of {createForm.onBehalf}
                      </div>
                    )}
                  </div>
                )}
                {/* 1. Project Name */}
                <div style={{ gridColumn: "1/-1", ...s.formGroup }}>
                  <label style={s.label}>Project Name <span style={{color:"#ef4444"}}>*</span></label>
                  {managedProjects.filter(p => p.active).length > 0 ? (
                    <select style={s.select2} value={createForm.projectName}
                      onChange={e => setCreateForm(f => ({ ...f, projectName: e.target.value }))}>
                      <option value="">-- Select Project --</option>
                      {managedProjects.filter(p => p.active).map(p => (
                        <option key={p.id} value={p.name}>{p.name}{p.location ? ` · ${p.location}` : ""}</option>
                      ))}
                    </select>
                  ) : (
                    <input style={s.input} placeholder="Project Name"
                      value={createForm.projectName || ""}
                      onChange={e => setCreateForm(f => ({ ...f, projectName: e.target.value }))} />
                  )}
                  {managedProjects.filter(p => p.active).length === 0 && (
                    <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", marginTop: 3 }}>No projects configured — contact Administrator to add projects.</div>
                  )}
                </div>
                {/* 2. BOQ No. */}
                <div style={{ gridColumn: "1/-1", ...s.formGroup }}>
                  <label style={s.label}>BOQ No.</label>
                  <input style={s.input} type="text" placeholder="BOQ No. (e.g. 4A, or 4A, 4B) — description fills in from the BOQ"
                    value={createForm.boqNo || ""}
                    onChange={e => {
                      const v = e.target.value;
                      setCreateForm(f => ({ ...f, boqNo: v }));
                      clearTimeout(boqTimerRef.current);
                      boqTimerRef.current = setTimeout(() => autofillFromBoq(v, createForm.projectName), 500);
                    }}
                    onBlur={e => { clearTimeout(boqTimerRef.current); autofillFromBoq(e.target.value, createForm.projectName); }} />
                  {boqLookup && <div style={{ fontSize: "var(--hz-text-xs)", marginTop: 4, color: boqLookup.startsWith("✓") ? "#166534" : "#b45309" }}>{boqLookup}</div>}
                </div>
                {/* 3. Material Required */}
                <div style={{ gridColumn: "1/-1", ...s.formGroup }}>
                  <label style={s.label}>Material Required <span style={{color:"#ef4444"}}>*</span></label>
                  <input style={s.input} placeholder="Material Required"
                    value={createForm.materialRequired}
                    onChange={e => setCreateForm(f => ({ ...f, materialRequired: e.target.value }))} />
                </div>
                {/* 4. Image Reference */}
                <div style={{ gridColumn: "1/-1", ...s.formGroup }}>
                  <label style={s.label}>Image Reference</label>
                  <input style={s.input} type="file" accept="image/*,application/pdf,.pdf" multiple
                    onChange={async e => {
                      const files = Array.from(e.target.files);
                      if (!files.length) return;
                      showToast(`Uploading ${files.length} file${files.length > 1 ? "s" : ""}…`);
                      const existing = parseImageRefs(createForm.imageReference);
                      const urls = [...existing];
                      for (const file of files) {
                        const res = await api.uploadImage(file);
                        if (res.success) urls.push(res.data);
                        else showToast(`Failed: ${file.name}`, "error");
                      }
                      setCreateForm(f => ({ ...f, imageReference: JSON.stringify(urls) }));
                      showToast(`${urls.length} file${urls.length > 1 ? "s" : ""} uploaded ✅`);
                      e.target.value = "";
                    }} />
                  {parseImageRefs(createForm.imageReference).length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                      {parseImageRefs(createForm.imageReference).map((url, i) => {
                        const isPdf = url.toLowerCase().endsWith(".pdf");
                        return (
                          <div key={i} style={{ position: "relative" }}>
                            {isPdf ? (
                              <a href={BACKEND_BASE + url} target="_blank" rel="noreferrer"
                                style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: 90, width: 90, borderRadius: 8, border: "1.5px solid #e2eaf5", background: "#fef2f2", gap: 4, textDecoration: "none" }}>
                                <span style={{ fontSize: "var(--hz-text-3xl)" }}>📄</span>
                                <span style={{ fontSize: "var(--hz-text-2xs)", color: "#ef4444", fontWeight: 700 }}>PDF</span>
                              </a>
                            ) : (
                              <img src={BACKEND_BASE + url} alt={`preview-${i + 1}`}
                                style={{ height: 90, width: 90, objectFit: "cover", borderRadius: 8, border: "1px solid #e2eaf5" }} />
                            )}
                            <button type="button"
                              onClick={() => {
                                const updated = parseImageRefs(createForm.imageReference).filter((_, idx) => idx !== i);
                                setCreateForm(f => ({ ...f, imageReference: updated.length ? JSON.stringify(updated) : "" }));
                              }}
                              style={{ position: "absolute", top: -6, right: -6, background: "#ef4444", color: "var(--hz-on-dark)", border: "none", borderRadius: "50%", width: 18, height: 18, fontSize: "var(--hz-text-xs)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>
                              ✕
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                {/* 5. Specification */}
                <div style={{ gridColumn: "1/-1", ...s.formGroup }}>
                  <label style={s.label}>Specification <span style={{color:"#ef4444"}}>*</span></label>
                  <textarea style={s.textarea} placeholder="Specification details…"
                    value={createForm.specification || ""}
                    onChange={e => setCreateForm(f => ({ ...f, specification: e.target.value }))} />
                </div>
                {/* 6. Brand */}
                <div style={s.formGroup}>
                  <label style={s.label}>Brand</label>
                  <input style={s.input} type="text" placeholder="Brand"
                    value={createForm.brand || ""}
                    onChange={e => setCreateForm(f => ({ ...f, brand: e.target.value }))} />
                </div>
                {/* 7. Unit */}
                <div style={s.formGroup}>
                  <label style={s.label}>Unit <span style={{color:"#ef4444"}}>*</span></label>
                  <input style={s.select2} list="unit-list" value={createForm.unit || ""}
                    onChange={e => setCreateForm(f => ({ ...f, unit: e.target.value }))}
                    placeholder="Type or select unit…" autoComplete="off" />
                </div>
                {/* 7. Quantity */}
                <div style={s.formGroup}>
                  <label style={s.label}>Quantity <span style={{color:"#ef4444"}}>*</span></label>
                  <input style={{ ...s.input, MozAppearance: "textfield" }} type="number" placeholder="Quantity"
                    value={createForm.quantity || ""}
                    onChange={e => setCreateForm(f => ({ ...f, quantity: e.target.value }))}
                    onWheel={e => e.target.blur()} />
                </div>
                {/* 8. Date of Requirement */}
                <div style={s.formGroup}>
                  <label style={s.label}>Date of Requirement <span style={{color:"#ef4444"}}>*</span></label>
                  <input style={s.input} type="date" placeholder="Date of Requirement"
                    min={new Date().toLocaleDateString("en-CA")}
                    value={createForm.dateOfRequirement || ""}
                    onChange={e => setCreateForm(f => ({ ...f, dateOfRequirement: e.target.value }))} />
                </div>
              </div>
              {/* Visibility controls — only Admin or Procurement can share a PR with other engineers */}
              {(isAdmin || isProcurement) && (<>
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14, fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", cursor: "pointer" }}>
                <input type="checkbox"
                  checked={createForm.visibility === "ENGINEERS"}
                  onChange={e => setCreateForm(f => ({ ...f, visibility: e.target.checked ? "ENGINEERS" : "PRIVATE" }))} />
                Share this PR with ALL engineers (visible beyond just the raiser)
              </label>
              {createForm.visibility !== "ENGINEERS" && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", marginBottom: 6 }}>
                    …or share with specific engineers only
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, maxHeight: 110, overflowY: "auto", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: 10 }}>
                    {allUsers
                      .filter(u => ["ENGINEER", "COSTING_PLANNING_ENGINEER", "BILLING_ENGINEER"].includes(u.role) && u.active !== false && u.fullName !== (user.fullName || user.username))
                      .map(u => {
                        const name = u.fullName || u.username;
                        const checked = (createForm.sharedWithEngineers || []).includes(name);
                        return (
                          <label key={u.id} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", cursor: "pointer", background: checked ? "#eef5fb" : "transparent", padding: "3px 8px", borderRadius: 20 }}>
                            <input type="checkbox" checked={checked}
                              onChange={e => setCreateForm(f => {
                                const cur = f.sharedWithEngineers || [];
                                return { ...f, sharedWithEngineers: e.target.checked ? [...cur, name] : cur.filter(n => n !== name) };
                              })} />
                            {name}
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}
              </>)}
              <button style={{ ...s.submitBtn(), marginTop: 8, opacity: createLoading ? 0.7 : 1, cursor: createLoading ? "not-allowed" : "pointer" }} onClick={submitCreate} disabled={createLoading}>
                {createLoading ? "⏳ Saving…" : editingEntry ? "💾 Save Changes" : "✅ Create Entry"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── ADD VENDOR MODAL ─── */}
      {vendorModal && (() => {
        const vf = vendorForm;
        const setF = (key, val) => setVendorForm(f => ({ ...f, [key]: val }));
        const sec = (key) => ({
          wrap: { border: "1px solid #dbe6f3", borderRadius: 12, marginBottom: 14, overflow: "hidden" },
          head: { background: "#eef5fb", padding: "11px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer", userSelect: "none" },
          headL: { display: "flex", alignItems: "center", gap: 7, fontSize: "var(--hz-text-md)", fontWeight: 700, color: "#1a6ab1" },
          body: vendorSec[key] ? { padding: "16px 18px" } : { display: "none" },
        });
        const grid = (cols) => ({ display: "grid", gridTemplateColumns: cols, gap: 10, marginBottom: 10 });
        const fld = { display: "flex", flexDirection: "column", gap: 4 };
        const lbl = { fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)" };
        const inp = { border: "1.5px solid #dbe6f3", borderRadius: 8, padding: "9px 12px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", background: "#fff", width: "100%", boxSizing: "border-box" };
        const toggle = (key) => setVendorSec(s => ({ ...s, [key]: !s[key] }));
        const minusBtn = (key) => (
          <button type="button" onClick={() => toggle(key)} style={{ background: "#1a6ab1", border: "none", color: "var(--hz-on-dark)", width: 22, height: 22, borderRadius: "50%", cursor: "pointer", fontSize: "var(--hz-text-md)", lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            {vendorSec[key] ? "−" : "+"}
          </button>
        );
        return (
          <div style={s.overlay} onClick={() => setVendorModal(false)}>
            <div style={{ ...s.modalBox(880), maxHeight: "92vh", display: "flex", flexDirection: "column" }} onClick={e => e.stopPropagation()}>
              <div style={s.mHeader}>
                <div>
                  <div style={s.mTitle}>Add Vendor</div>
                  <div style={s.mSub}>Add a new vendor — only Company name is required</div>
                </div>
                <button style={s.closeBtn} onClick={() => setVendorModal(false)}>✕</button>
              </div>
              <div style={{ overflowY: "auto", flex: 1, padding: "18px 22px" }}>

                {/* ── Vendor Details ── */}
                {(() => { const st = sec("details"); return (
                  <div style={st.wrap}>
                    <div style={st.head} onClick={() => toggle("details")}>
                      <span style={st.headL}>🏢 Vendor Details</span>{minusBtn("details")}
                    </div>
                    <div style={st.body}>
                      <div style={grid("2fr 1fr 1fr 1fr")}>
                        <div style={fld}>
                          <label style={lbl}>Company *</label>
                          <input style={inp} placeholder="Enter Company" value={vf.name} onChange={e => setF("name", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>GST Number</label>
                          <input style={inp} placeholder="Enter GST Number" value={vf.gstNumber} onChange={e => setF("gstNumber", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Ratings</label>
                          <div style={{ display: "flex", gap: 3, paddingTop: 8 }}>
                            {[1,2,3,4,5].map(n => (
                              <span key={n} onClick={() => setF("ratings", vf.ratings === n ? 0 : n)}
                                style={{ fontSize: "var(--hz-text-2xl)", cursor: "pointer", color: n <= vf.ratings ? "#f59e0b" : "#d1d5db" }}>★</span>
                            ))}
                          </div>
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Contact Person</label>
                          <input style={inp} placeholder="Enter name" value={vf.contactPerson} onChange={e => setF("contactPerson", e.target.value)} />
                        </div>
                      </div>
                      <div style={grid("1fr 1fr 1fr 1fr")}>
                        <div style={fld}>
                          <label style={lbl}>Phone Number</label>
                          <input style={inp} placeholder="Enter Phone Number" value={vf.phoneNumber} onChange={e => setF("phoneNumber", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Email Address</label>
                          <input style={inp} type="email" placeholder="Enter Email Address" value={vf.email} onChange={e => setF("email", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Vendor Category</label>
                          <input style={inp} placeholder="e.g. Steel, Electrical…" value={vf.category} onChange={e => setF("category", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Tags</label>
                          <input style={inp} placeholder="e.g. preferred, local" value={vf.tags} onChange={e => setF("tags", e.target.value)} />
                        </div>
                      </div>
                    </div>
                  </div>
                ); })()}

                {/* ── Vendor Profile ── */}
                {(() => { const st = sec("profile"); return (
                  <div style={st.wrap}>
                    <div style={st.head} onClick={() => toggle("profile")}>
                      <span style={st.headL}>👤 Vendor Profile</span>{minusBtn("profile")}
                    </div>
                    <div style={st.body}>
                      <div style={grid("1fr 1fr 1fr 1fr")}>
                        <div style={fld}>
                          <label style={lbl}>Vendor Code</label>
                          <input style={inp} placeholder="VC-0001" value={vf.vendorCode} onChange={e => setF("vendorCode", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Website</label>
                          <input style={inp} placeholder="Enter Website" value={vf.website} onChange={e => setF("website", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Currency</label>
                          <select style={inp} value={vf.currency} onChange={e => setF("currency", e.target.value)}>
                            {["INR","USD","EUR","GBP","AED","SGD"].map(c => <option key={c} value={c}>{c}</option>)}
                          </select>
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Language</label>
                          <input style={inp} placeholder="Select language" value={vf.language} onChange={e => setF("language", e.target.value)} />
                        </div>
                      </div>
                      <div style={grid("1fr 1fr 1fr 1fr")}>
                        <div style={fld}>
                          <label style={lbl}>Country</label>
                          <input style={inp} placeholder="Country" value={vf.country} onChange={e => setF("country", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>State</label>
                          <input style={inp} placeholder="Choose State" value={vf.state} onChange={e => setF("state", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>City</label>
                          <input style={inp} placeholder="Enter city" value={vf.city} onChange={e => setF("city", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Zip Code</label>
                          <input style={inp} placeholder="Enter ZIP Code" value={vf.zipCode} onChange={e => setF("zipCode", e.target.value)} />
                        </div>
                      </div>
                      <div style={grid("1fr 1fr 1fr")}>
                        <div style={fld}>
                          <label style={lbl}>Street</label>
                          <input style={inp} placeholder="Enter Street" value={vf.street} onChange={e => setF("street", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Payment Details</label>
                          <input style={inp} placeholder="Enter Details" value={vf.paymentDetails} onChange={e => setF("paymentDetails", e.target.value)} />
                        </div>
                        <div style={fld}>
                          <label style={lbl}>Delivery Terms</label>
                          <input style={inp} placeholder="Enter Delivery Terms" value={vf.deliveryTerms} onChange={e => setF("deliveryTerms", e.target.value)} />
                        </div>
                      </div>
                      <div style={grid("1fr 1fr")}>
                        <div style={fld}>
                          <label style={lbl}>Joining Date</label>
                          <input style={inp} type="date" value={vf.joiningDate} onChange={e => setF("joiningDate", e.target.value)} />
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, paddingTop: 20 }}>
                          <label style={{ position: "relative", display: "inline-block", width: 42, height: 24, flexShrink: 0 }}>
                            <input type="checkbox" checked={vf.sameAddressForBillingShipping} onChange={e => setF("sameAddressForBillingShipping", e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                            <span style={{ position: "absolute", inset: 0, borderRadius: 24, background: vf.sameAddressForBillingShipping ? "#1a6ab1" : "#cbd5e1", transition: ".2s", cursor: "pointer" }}>
                              <span style={{ position: "absolute", left: vf.sameAddressForBillingShipping ? 20 : 3, top: 3, width: 18, height: 18, borderRadius: "50%", background: "#fff", transition: ".2s" }} />
                            </span>
                          </label>
                          <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)" }}>Same Address For Billing &amp; Shipping</span>
                        </div>
                      </div>
                    </div>
                  </div>
                ); })()}

                {/* ── Vendor Contacts ── */}
                {(() => { const st = sec("contacts"); return (
                  <div style={st.wrap}>
                    <div style={st.head} onClick={() => toggle("contacts")}>
                      <span style={st.headL}>📇 Vendor Contacts</span>{minusBtn("contacts")}
                    </div>
                    <div style={st.body}>
                      {vf.contacts.map((c, i) => (
                        <div key={i} style={{ ...grid("1fr 1fr 1fr 1fr auto"), alignItems: "flex-end", marginBottom: 8 }}>
                          <div style={fld}><label style={lbl}>Person Name</label><input style={inp} placeholder="Enter Person Name" value={c.personName || ""} onChange={e => setVendorForm(f => ({ ...f, contacts: f.contacts.map((x,j) => j===i ? {...x, personName: e.target.value} : x) }))} /></div>
                          <div style={fld}><label style={lbl}>Role</label><input style={inp} placeholder="Enter Role" value={c.role || ""} onChange={e => setVendorForm(f => ({ ...f, contacts: f.contacts.map((x,j) => j===i ? {...x, role: e.target.value} : x) }))} /></div>
                          <div style={fld}><label style={lbl}>Contact Number</label><input style={inp} placeholder="Enter Contact Number" value={c.contactNumber || ""} onChange={e => setVendorForm(f => ({ ...f, contacts: f.contacts.map((x,j) => j===i ? {...x, contactNumber: e.target.value} : x) }))} /></div>
                          <div style={fld}><label style={lbl}>Email Address</label><input style={inp} placeholder="Enter Email Address" value={c.email || ""} onChange={e => setVendorForm(f => ({ ...f, contacts: f.contacts.map((x,j) => j===i ? {...x, email: e.target.value} : x) }))} /></div>
                          <button type="button" onClick={() => setVendorForm(f => ({ ...f, contacts: f.contacts.filter((_,j) => j!==i) }))}
                            style={{ background: "#fee2e2", border: "none", borderRadius: 8, width: 34, height: 36, cursor: "pointer", color: "#ef4444", fontSize: "var(--hz-text-lg)", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
                        </div>
                      ))}
                      <button type="button" onClick={() => setVendorForm(f => ({ ...f, contacts: [...f.contacts, { personName: "", role: "", contactNumber: "", email: "" }] }))}
                        style={{ background: "#1a6ab1", border: "none", borderRadius: 8, padding: "7px 18px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                        + Add Contact
                      </button>
                    </div>
                  </div>
                ); })()}

                {/* ── Bank Details (untouched) ── */}
                {(() => { const st = sec("bank"); return (
                  <div style={st.wrap}>
                    <div style={st.head} onClick={() => toggle("bank")}>
                      <span style={st.headL}>🏦 Bank Details</span>{minusBtn("bank")}
                    </div>
                    <div style={st.body}>
                      <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                        <div style={{ flexShrink: 0, width: 120 }}>
                          <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "#1a6ab1", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>📄 Document Reference</div>
                          <label style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 120, height: 120, borderRadius: 10, cursor: "pointer", border: vendorDocPreview ? "2px solid #93c5fd" : "2px dashed #93c5fd", background: vendorDocPreview ? "#f0f7ff" : "#f8fbff", overflow: "hidden", position: "relative" }}>
                            <input type="file" accept="image/*" style={{ display: "none" }} onChange={handleVendorDoc} />
                            {vendorDocPreview ? <img src={vendorDocPreview} alt="doc" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span style={{ fontSize: "var(--hz-text-3xl)", opacity: 0.35 }}>📎</span>}
                            {vendorOcrLoading && (
                              <div style={{ position: "absolute", inset: 0, background: "rgba(15,76,129,.85)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6 }}>
                                <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-on-dark)", fontWeight: 700 }}>Reading…</div>
                                <div style={{ width: 72, height: 5, background: "rgba(255,255,255,.3)", borderRadius: 4, overflow: "hidden" }}>
                                  <div style={{ height: "100%", width: `${vendorOcrProgress}%`, background: "#7dd3fc", borderRadius: 4, transition: "width .3s" }} />
                                </div>
                                <div style={{ fontSize: "var(--hz-text-xs)", color: "#bae6fd" }}>{vendorOcrProgress}%</div>
                              </div>
                            )}
                          </label>
                          <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-ink-2)", marginTop: 4, textAlign: "center", lineHeight: 1.4 }}>Click to upload<br/>passbook / doc</div>
                          {vendorDocFile && !vendorOcrLoading && (
                            <button style={{ marginTop: 6, width: "100%", background: "#e0f2fe", border: "1px solid #93c5fd", borderRadius: 6, padding: "4px 0", fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "#0369a1", cursor: "pointer", fontFamily: "inherit" }} onClick={() => runVendorOcr(vendorDocFile)}>🔄 Re-process</button>
                          )}
                        </div>
                        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
                          <div style={grid("1fr 1fr 1fr")}>
                            <div style={fld}><label style={lbl}>Bank Name</label><input style={inp} placeholder="Bank Name & Branch" value={vf.bankName} onChange={e => setF("bankName", e.target.value)} /></div>
                            <div style={fld}><label style={lbl}>Account Number</label><input style={inp} placeholder="Account Number" value={vf.accountNumber} onChange={e => setF("accountNumber", e.target.value)} /></div>
                            <div style={fld}><label style={lbl}>IFSC Code</label><input style={inp} placeholder="IFSC Code" value={vf.ifscCode} onChange={e => setF("ifscCode", e.target.value)} /></div>
                          </div>
                          <div style={fld}>
                            <label style={lbl}>Combined Bank Details <span style={{ color: "var(--hz-ink-2)", fontWeight: 400 }}>(auto-filled)</span></label>
                            <textarea style={{ ...inp, minHeight: 56, resize: "vertical" }} placeholder="Bank Name | A/C No: … | IFSC: …" value={vf.bankDetails} onChange={e => setF("bankDetails", e.target.value)} />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                ); })()}

                {/* ── Vendor Policies ── */}
                {(() => { const st = sec("policies"); return (
                  <div style={st.wrap}>
                    <div style={st.head} onClick={() => toggle("policies")}>
                      <span style={st.headL}>📋 Vendor Policies</span>{minusBtn("policies")}
                    </div>
                    <div style={st.body}>
                      <div style={grid("1fr 1fr")}>
                        <div style={fld}><label style={lbl}>Maximum Return Days</label><input style={inp} type="number" placeholder="Enter in Days" value={vf.maximumReturnDays} onChange={e => setF("maximumReturnDays", e.target.value)} /></div>
                        <div style={fld}><label style={lbl}>Return Fees</label><input style={inp} placeholder="Enter in Rupees" value={vf.returnFees} onChange={e => setF("returnFees", e.target.value)} /></div>
                      </div>
                      <div style={fld}>
                        <label style={lbl}>Vendor Policies</label>
                        <textarea
                          rows={5}
                          placeholder="Enter vendor policies, terms, conditions, notes…"
                          value={vf.listVendorPolicies}
                          onChange={e => setF("listVendorPolicies", e.target.value)}
                          style={{ ...inp, resize: "vertical", lineHeight: 1.6, fontFamily: "inherit" }}
                        />
                      </div>
                      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", cursor: "pointer", marginTop: 4 }}>
                        <input type="checkbox" checked={vf.vendorPaysReturnShipping} onChange={e => setF("vendorPaysReturnShipping", e.target.checked)} />
                        Yes, Vendor Pays For Return Shipping Charges
                      </label>
                    </div>
                  </div>
                ); })()}

                <button style={{ ...s.submitBtn("linear-gradient(135deg,#7c3aed,#8b5cf6)"), marginTop: 4 }}
                  onClick={submitVendor} disabled={vendorLoading}>
                  {vendorLoading ? "Saving…" : "➕ Add Vendor"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ─── VP VENDOR APPROVALS MODAL ─── */}
      {vpPendingModal && (() => {
        const STATUS_CFG = {
          PENDING_APPROVAL: { label: "Pending",  bg: "#fef3c7", color: "#b45309", dot: "#f59e0b" },
          APPROVED:         { label: "Approved", bg: "#dcfce7", color: "#15803d", dot: "#22c55e" },
          REJECTED:         { label: "Rejected", bg: "#fee2e2", color: "var(--hz-danger)", dot: "#ef4444" },
        };
        const tabs = [
          { key: "ALL",              label: "All" },
          { key: "PENDING_APPROVAL", label: "Pending" },
          { key: "APPROVED",         label: "Approved" },
          { key: "REJECTED",         label: "Rejected" },
        ];
        const displayed = vendorStatusTab === "ALL"
          ? allVendorsStatus
          : allVendorsStatus.filter(v => v.status === vendorStatusTab);
        return (
          <div style={s.overlay} onClick={() => setVpPendingModal(false)}>
            <div style={{ ...s.modalBox(720), maxHeight: "88vh", display: "flex", flexDirection: "column" }} onClick={e => e.stopPropagation()}>
              <div style={s.mHeader}>
                <div>
                  <div style={s.mTitle}>Vendor Approvals</div>
                  <div style={s.mSub}>View and manage vendor approval status</div>
                </div>
                <button style={s.closeBtn} onClick={() => setVpPendingModal(false)}>✕</button>
              </div>

              {/* Tabs */}
              <div style={{ display: "flex", gap: 6, padding: "12px 24px 0", borderBottom: "2px solid #e2eaf5", background: "#f8fbff" }}>
                {tabs.map(t => {
                  const count = t.key === "ALL" ? allVendorsStatus.length : allVendorsStatus.filter(v => v.status === t.key).length;
                  const active = vendorStatusTab === t.key;
                  return (
                    <button key={t.key} onClick={() => setVendorStatusTab(t.key)}
                      style={{ border: "none", background: "none", cursor: "pointer", fontFamily: "inherit",
                        padding: "8px 16px", fontSize: "var(--hz-text-md)", fontWeight: active ? 700 : 500,
                        color: active ? "#1a6ab1" : "var(--hz-muted)",
                        borderBottom: active ? "2px solid #1a6ab1" : "2px solid transparent",
                        marginBottom: -2 }}>
                      {t.label}
                      <span style={{ marginLeft: 6, fontSize: "var(--hz-text-sm)", background: active ? "#dbeafe" : "#f1f5f9",
                        color: active ? "#1d4ed8" : "var(--hz-muted)", borderRadius: 10, padding: "1px 7px", fontWeight: 700 }}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div style={{ ...s.mBody, overflowY: "auto", flex: 1 }}>
                {vpLoading ? (
                  <div style={{ textAlign: "center", padding: 40, color: "var(--hz-ink-2)" }}>Loading…</div>
                ) : displayed.length === 0 ? (
                  <div style={{ textAlign: "center", padding: 40, color: "var(--hz-ink-2)" }}>No vendors in this category</div>
                ) : displayed.map(v => {
                  const cfg = STATUS_CFG[v.status] || STATUS_CFG.PENDING_APPROVAL;
                  const isPending = v.status === "PENDING_APPROVAL";
                  return (
                    <div key={v.id} style={{ border: `1px solid ${isPending ? "#fde68a" : "#e2eaf5"}`, borderRadius: 12, padding: "14px 18px", marginBottom: 10, background: isPending ? "#fffbeb" : "#f8fbff" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
                            <span style={{ fontWeight: 700, fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>{v.name}</span>
                            <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, borderRadius: 20, padding: "2px 10px",
                              background: cfg.bg, color: cfg.color, display: "flex", alignItems: "center", gap: 4 }}>
                              <span style={{ width: 6, height: 6, borderRadius: "50%", background: cfg.dot, display: "inline-block" }} />
                              {cfg.label}
                            </span>
                          </div>
                          <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>
                            {v.category && <span style={{ marginRight: 12 }}>📦 {v.category}</span>}
                            {v.email && <span style={{ marginRight: 12 }}>✉️ {v.email}</span>}
                            {v.phoneNumber && <span>📞 {v.phoneNumber}</span>}
                          </div>
                          {v.bankDetails && <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", marginTop: 4 }}>🏦 {v.bankDetails}</div>}
                          <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", marginTop: 4 }}>Submitted: {v.createdAt ? v.createdAt.substring(0, 10) : "—"}</div>
                        </div>
                        {(isVP || isAdmin) && isPending && (
                          <div style={{ display: "flex", gap: 8, flexShrink: 0, marginLeft: 16 }}>
                            <ApproveBtn onClick={async () => {
                                const r = await api.approveVendor(v.id);
                                if (r.success) {
                                  setAllVendorsStatus(a => a.map(x => x.id === v.id ? { ...x, status: "APPROVED", active: true } : x));
                                  setApprovedVendors(a => a.some(x => x.id === v.id) ? a.map(x => x.id === v.id ? { ...x, status: "APPROVED", active: true } : x) : [...a, { ...v, status: "APPROVED", active: true }]);
                                  setPendingVendorCount(c => Math.max(0, c - 1));
                                  showToast(`${v.name} approved ✅`);
                                } else showToast(r.message || "Failed", "error");
                              }} title="Approve" />
                            <RejectBtn onClick={async () => {
                                const r = await api.rejectVendor(v.id);
                                if (r.success) {
                                  setAllVendorsStatus(a => a.map(x => x.id === v.id ? { ...x, status: "REJECTED", active: false } : x));
                                  setApprovedVendors(a => a.filter(x => x.id !== v.id));
                                  setPendingVendorCount(c => Math.max(0, c - 1));
                                  showToast(`${v.name} rejected`, "error");
                                } else showToast(r.message || "Failed", "error");
                              }} title="Not approved" />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ─── ASSIGN VENDOR / PWJ TYPE MODAL ─── */}
      {assignModal && (
        <div style={s.overlay} className="modal-overlay" onClick={() => setAssignModal(null)}>
          <div style={{ ...s.modalBox(460) }} className="modal-box" onClick={e => e.stopPropagation()}>
            <div style={s.mHeader}>
              <div>
                <div style={s.mTitle}>Assign Vendor & PWJ Type</div>
                <div style={s.mSub}>PWJ #{assignModal.id} · {assignModal.projectName}</div>
              </div>
              <button style={s.closeBtn} onClick={() => setAssignModal(null)}>✕</button>
            </div>
            <div style={s.mBody}>
              {/* Engineer's reference info for procurement */}
              {assignModal.materialRequired && (
                <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 10, padding: "12px 14px", marginBottom: 14 }}>
                  <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-ink-2)", fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.5 }}>Material</div>
                  <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", fontWeight: 700 }}>{assignModal.materialRequired}</div>
                </div>
              )}
              <div style={s.formGroup}>
                <label style={s.label}>PWJ Type</label>
                <div style={{ display: "flex", gap: 8 }}>
                  {[["PO","Purchase Order","#1d4ed8"],["WO","Work Order","#92400e"],["JO","Job Order","#166534"]].map(([val, desc, col]) => (
                    <button key={val} type="button"
                      onClick={() => setAssignForm(f => ({ ...f, pwjType: f.pwjType === val ? "" : val }))}
                      style={{ flex: 1, border: `2px solid ${assignForm.pwjType === val ? col : "#e2e8f0"}`, borderRadius: 10, padding: "10px 6px", cursor: "pointer", background: assignForm.pwjType === val ? col : "#fff", transition: "all .15s", textAlign: "center" }}>
                      <div style={{ fontWeight: 800, fontSize: "var(--hz-text-md)", color: assignForm.pwjType === val ? "var(--hz-on-dark)" : "var(--hz-ink-2)" }}>{val}</div>
                      <div style={{ fontSize: "var(--hz-text-xs)", color: assignForm.pwjType === val ? "rgba(255,255,255,0.85)" : "#475569", marginTop: 2 }}>{desc}</div>
                    </button>
                  ))}
                </div>
              </div>
              <div style={s.formGroup}>
                <label style={s.label}>Vendor</label>
                {assignForm.vendors.map((vendor, vi) => (
                  <div key={vi} style={{ position: "relative", marginBottom: 8 }}>
                    {assignVendorLocked[vi] ? (
                      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 12px", background: "#f1f5f9", border: "1.5px solid #e2e8f0", borderRadius: 10, color: "var(--hz-ink-2)", fontSize: "var(--hz-text-md)" }}>
                        🔒 <span style={{ fontWeight: 600 }}>{vendor || `Vendor ${vi + 1}`}</span>
                        <span style={{ marginLeft: "auto", fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)" }}>Already issued — PO locked</span>
                      </div>
                    ) : (
                    <>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        type="text"
                        style={{ ...s.select2, cursor: "text", flex: 1 }}
                        placeholder={assignForm.vendors.length > 1 ? `Vendor ${vi + 1} — search…` : "Search vendor…"}
                        value={assignVendorSearches[vi] || ""}
                        autoComplete="off"
                        onChange={e => {
                          const ns = [...assignVendorSearches]; ns[vi] = e.target.value; setAssignVendorSearches(ns);
                          setAssignForm(f => { const v = [...f.vendors]; v[vi] = ""; return { ...f, vendors: v }; });
                          const nd = [...showAssignVendorDrops]; nd[vi] = true; setShowAssignVendorDrops(nd);
                        }}
                        onFocus={() => { const nd = [...showAssignVendorDrops]; nd[vi] = true; setShowAssignVendorDrops(nd); }}
                        onBlur={() => setTimeout(() => { const nd = [...showAssignVendorDrops]; nd[vi] = false; setShowAssignVendorDrops(nd); }, 150)}
                      />
                      {assignForm.vendors.length > 1 && (
                        <button type="button" onClick={() => {
                          setAssignForm(f => ({ ...f, vendors: f.vendors.filter((_, i) => i !== vi) }));
                          setAssignVendorSearches(s => s.filter((_, i) => i !== vi));
                          setShowAssignVendorDrops(d => d.filter((_, i) => i !== vi));
                          setAssignVendorLocked(l => l.filter((_, i) => i !== vi));
                        }} style={{ background: "#fee2e2", border: "none", borderRadius: 8, padding: "6px 10px", cursor: "pointer", color: "#ef4444", fontWeight: 700, fontSize: "var(--hz-text-lg)", lineHeight: 1 }}>×</button>
                      )}
                    </div>
                    {showAssignVendorDrops[vi] && (() => {
                      const q = (assignVendorSearches[vi] || "").trim().toLowerCase();
                      const filtered = approvedVendors.filter(v => !q || v.name.toLowerCase().includes(q) || (v.category || "").toLowerCase().includes(q));
                      return (
                        <div style={{ position: "absolute", top: "100%", left: 0, right: assignForm.vendors.length > 1 ? 46 : 0, background: "#fff", border: "1.5px solid #bae6fd", borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,.12)", zIndex: 999, maxHeight: 200, overflowY: "auto", marginTop: 2 }}>
                          {filtered.length === 0 ? (
                            <div style={{ padding: "12px 14px", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", textAlign: "center" }}>
                              {approvedVendors.length === 0 ? "No approved vendors. Approve vendors from the Vendors tab first." : "No vendors match your search."}
                            </div>
                          ) : filtered.map(v => (
                            <div key={v.id}
                              onMouseDown={() => {
                                const nv = [...assignForm.vendors]; nv[vi] = v.name; setAssignForm(f => ({ ...f, vendors: nv }));
                                const ns = [...assignVendorSearches]; ns[vi] = v.name; setAssignVendorSearches(ns);
                                const nd = [...showAssignVendorDrops]; nd[vi] = false; setShowAssignVendorDrops(nd);
                              }}
                              style={{ padding: "10px 14px", cursor: "pointer", borderBottom: "1px solid #f1f5f9", fontSize: "var(--hz-text-md)" }}
                              onMouseEnter={e => e.currentTarget.style.background = "#f0f9ff"}
                              onMouseLeave={e => e.currentTarget.style.background = "#fff"}
                            >
                              <span style={{ fontWeight: 600, color: "var(--hz-ink)" }}>{v.name}</span>
                              {v.category && <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", marginLeft: 8 }}>{v.category}</span>}
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                    {vendor && <div style={{ marginTop: 4, fontSize: "var(--hz-text-sm)", color: "#166534", fontWeight: 600 }}>✓ {vendor}</div>}
                    </>
                    )}
                  </div>
                ))}
                <button type="button" onClick={() => {
                  setAssignForm(f => ({ ...f, vendors: [...f.vendors, ""] }));
                  setAssignVendorSearches(s => [...s, ""]);
                  setShowAssignVendorDrops(d => [...d, false]);
                  setAssignVendorLocked(l => [...l, false]);
                }} style={{ marginTop: 2, background: "#eff6ff", border: "1.5px solid #bfdbfe", borderRadius: 8, padding: "6px 16px", cursor: "pointer", color: "#1d4ed8", fontWeight: 700, fontSize: "var(--hz-text-md)", fontFamily: "inherit" }}>
                  + Add Vendor
                </button>
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
                <button style={{ ...s.submitBtn(), flex: 1 }} onClick={submitAssign} disabled={assignLoading}>
                  {assignLoading ? "Saving…" : "💾 Save"}
                </button>
                <button style={{ flex: 1, background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 10, padding: "12px", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", color: "var(--hz-ink-2)" }}
                  onClick={() => setAssignModal(null)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── DOCUMENT PREVIEW MODAL ─── */}
      {docModal && (
        <div className="doc-modal-overlay" style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.6)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 500 }} onClick={() => setDocModal(null)}>
          <div className="doc-modal-box" style={{ background: "#fff", borderRadius: 20, width: "96%", maxWidth: 760, maxHeight: "92vh", display: "flex", flexDirection: "column", boxShadow: "0 40px 100px rgba(0,0,0,.32)", overflow: "hidden", animation: "slideUp .2s ease" }} onClick={e => e.stopPropagation()}>

            {/* Header */}
            {(() => {
              const e = docModal.entry;
              // For multi-vendor: resolve vendor object for the currently viewed sub-doc
              let multiDocs = null;
              try { const pd = JSON.parse(e.docData || "{}"); if (pd.multiVendor && Array.isArray(pd.docs)) multiDocs = pd.docs; } catch {}
              const isMulti    = !!multiDocs;
              const multiCount = multiDocs ? multiDocs.length : 1;
              const safeIdx    = isMulti ? Math.min(docViewIndex, multiCount - 1) : 0;
              const currentVendorName = isMulti ? multiDocs[safeIdx]?.vendor : e.vendor;
              const v = isMulti
                ? (approvedVendors.find(av => av.name === currentVendorName) || docModal.vendor)
                : docModal.vendor;

              const ru = allUsers.find(u => u.fullName === e.raisedBy || u.username === e.raisedBy) || null;
              const raisedByContact = [ru?.fullName || e.raisedBy, ru?.phone].filter(Boolean).join("\n");
              const typeColor = "#fff";
              const typeBg    = e.pwjType === "PO" ? "#1d4ed8" : e.pwjType === "WO" ? "#92400e" : "#166534";
              const typeName  = e.pwjType === "PO" ? "PURCHASE ORDER" : e.pwjType === "WO" ? "WORK ORDER" : "JOB ORDER";
              // docNum is resolved inside the inner IIFE (after docData) so it can use docData.docNumber
              // For multi-vendor: derive per-sub-doc status and overall partial status
              const activeDocStatus = isMulti ? (() => {
                // Revoke is entry-wide (the backend has no per-vendor revoke) — a stale
                // sub-doc status must never keep this locked as "VP_APPROVED" once revoked.
                if (e.docStatus === "REVOKED") return "REVOKED";
                const sub = multiDocs[safeIdx]?.docStatus || "DRAFT";
                if (sub === "DRAFT") return "DRAFT";
                if (sub === "PENDING_VP_APPROVAL" && e.docStatus === "VP_APPROVED") return "VP_APPROVED";
                return sub;
              })() : e.docStatus;
              // "Partially Issued" — some sub-docs approved, some still draft/pending
              const multiIssuedCount = isMulti ? multiDocs.filter(d => d.docStatus === "VP_APPROVED").length : 0;
              const isPartiallyIssued = isMulti && e.docStatus === "VP_APPROVED" &&
                multiDocs.some(d => (d.docStatus || "DRAFT") === "DRAFT");
              const statusColor = activeDocStatus === "VP_APPROVED" ? "#166534" : activeDocStatus === "PENDING_VP_APPROVAL" ? "#92400e" : activeDocStatus === "VP_REJECTED" ? "#991b1b" : activeDocStatus === "REVOKED" ? "#6b21a8" : "#475569";
              const statusBg    = activeDocStatus === "VP_APPROVED" ? "#dcfce7" : activeDocStatus === "PENDING_VP_APPROVAL" ? "#fef3c7" : activeDocStatus === "VP_REJECTED" ? "#fee2e2" : activeDocStatus === "REVOKED" ? "#f3e8ff" : "#f1f5f9";
              const statusLabel = activeDocStatus === "VP_APPROVED" ? (e.pwjType ? `✅ ${e.pwjType} Issued` : "✅ Doc Issued") : activeDocStatus === "PENDING_VP_APPROVAL" ? "⏳ Pending VP Approval" : activeDocStatus === "VP_REJECTED" ? "❌ Not Approved" : activeDocStatus === "REVOKED" ? "↩ Revoked" : "Draft";
              return (
                <>
                  {/* Top bar */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 24px", background: "#f8fafc", borderBottom: "1px solid #e2e8f0", flexWrap: "wrap", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                      <span style={{ background: typeBg, color: typeColor, borderRadius: 8, padding: "4px 14px", fontWeight: 800, fontSize: "var(--hz-text-md)" }}>{e.pwjType}</span>
                      <span style={{ fontFamily: "var(--hz-font-display)", fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)" }}>{typeName}</span>
                      <span style={{ background: statusBg, color: statusColor, borderRadius: 20, padding: "3px 12px", fontSize: "var(--hz-text-sm)", fontWeight: 700 }}>{statusLabel}</span>
                      {isPartiallyIssued && (
                        <span style={{ background: "#fef3c7", color: "#92400e", borderRadius: 20, padding: "3px 12px", fontSize: "var(--hz-text-sm)", fontWeight: 700, border: "1px solid #fde68a" }}>
                          ⚠️ Partially Issued — {multiIssuedCount}/{multiDocs.length} issued · {multiDocs.length - multiIssuedCount}/{multiDocs.length} pending
                        </span>
                      )}
                      {isMulti && (
                        <span style={{ background: "#eff6ff", color: "#1d4ed8", borderRadius: 8, padding: "3px 10px", fontSize: "var(--hz-text-sm)", fontWeight: 700, border: "1px solid #bfdbfe" }}>
                          📄 {multiCount} Vendors
                        </span>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      {/* Multi-vendor navigation */}
                      {isMulti && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, background: "#f1f5f9", borderRadius: 10, padding: "4px 10px", border: "1px solid #e2e8f0" }}>
                          <button onClick={() => setDocViewIndex(i => Math.max(0, i - 1))} disabled={safeIdx === 0}
                            style={{ background: "none", border: "none", cursor: safeIdx === 0 ? "default" : "pointer", color: safeIdx === 0 ? "#cbd5e1" : "#1d4ed8", fontSize: "var(--hz-text-lg)", fontWeight: 700, padding: "0 4px", lineHeight: 1 }}>‹</button>
                          <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", minWidth: 70, textAlign: "center" }}>
                            {multiDocs[safeIdx].vendor || `PO ${safeIdx + 1}`}<br/>
                            <span style={{ fontWeight: 500, color: "var(--hz-ink-2)" }}>{safeIdx + 1} / {multiCount}</span><br/>
                            {multiDocs.map((doc, di) => {
                              const sub = doc.docStatus || "DRAFT";
                              const st = e.docStatus === "REVOKED" ? "REVOKED"
                                : sub === "DRAFT" ? "DRAFT"
                                : sub === "PENDING_VP_APPROVAL" && e.docStatus === "VP_APPROVED" ? "VP_APPROVED"
                                : sub;
                              const c = st === "VP_APPROVED" ? "#16a34a" : st === "PENDING_VP_APPROVAL" ? "#d97706" : st === "REVOKED" ? "#7c3aed" : "#94a3b8";
                              const lbl = st === "VP_APPROVED" ? "✅" : st === "PENDING_VP_APPROVAL" ? "⏳" : st === "REVOKED" ? "↩" : "—";
                              return di === safeIdx
                                ? <span key={di} style={{ fontSize: "var(--hz-text-sm)", color: c, fontWeight: 700 }}>{lbl} {st === "VP_APPROVED" ? "Issued" : st === "PENDING_VP_APPROVAL" ? "Pending" : st === "REVOKED" ? "Revoked" : "Draft"}</span>
                                : null;
                            })}
                          </span>
                          <button onClick={() => setDocViewIndex(i => Math.min(multiCount - 1, i + 1))} disabled={safeIdx === multiCount - 1}
                            style={{ background: "none", border: "none", cursor: safeIdx === multiCount - 1 ? "default" : "pointer", color: safeIdx === multiCount - 1 ? "#cbd5e1" : "#1d4ed8", fontSize: "var(--hz-text-lg)", fontWeight: 700, padding: "0 4px", lineHeight: 1 }}>›</button>
                        </div>
                      )}
                      <button onClick={() => { setDocModal(null); setDocEditMode(false); setDocViewIndex(0); }} style={{ background: "#e2e8f0", border: "none", borderRadius: 8, width: 32, height: 32, cursor: "pointer", fontSize: "var(--hz-text-lg)", color: "var(--hz-ink-2)" }}>✕</button>
                    </div>
                  </div>

                  {/* Document body — Happizo format */}
                  {(() => {
                    const proj_   = managedProjects.find(p => p.name === e.projectName) || null;
                    // For multi-vendor, use the active sub-doc's data
                    const activeSubDoc = isMulti && multiDocs ? multiDocs[safeIdx] : null;
                    const effectiveEntry = activeSubDoc
                      ? { ...e, vendor: activeSubDoc.vendor, docData: JSON.stringify(activeSubDoc) }
                      : e;
                    const subDocVpDate = (() => { try { const d = JSON.parse(effectiveEntry.docData || "{}"); return d.vpApprovedAt || null; } catch { return null; } })();
                    const docDate = (() => {
                      const raw = subDocVpDate || e.approvedAt || new Date().toISOString();
                      const s = String(raw).substring(0, 10);
                      const [y, m, d] = s.split("-");
                      return (!y || !m || !d) ? s : `${d}-${m}-${y}`;
                    })();
                    const docData = docEditMode ? docEditForm : (() => { const d = parseDocData(effectiveEntry); if (!d.deliveryAddress && proj_?.clientAddress) d.deliveryAddress = proj_.clientAddress; return d; })();
                    const docNum  = docData.docNumber || (isMulti ? multiDocs[safeIdx]?.docNumber : null) || e.docNumber || autoDocNumber(e);
                    const totals  = calcTotals(docData.items, docData.cgstPct, docData.sgstPct, docData.igstPct);
                    const terms   = e.pwjType === "PO" ? PO_TERMS : e.pwjType === "WO" ? WO_TERMS : JO_TERMS;
                    const inpSt   = { border: "1.5px solid #bae6fd", borderRadius: 4, padding: "3px 6px", fontSize: "var(--hz-text-sm)", fontFamily: "inherit", outline: "none", background: "#f0f9ff", width: "100%", boxSizing: "border-box" };
                    const tdSt    = { padding: "7px 10px", borderBottom: "1px solid #ddd", fontSize: "var(--hz-text-sm)" };
                    const thSt    = { padding: "8px 10px", color: "#111", fontWeight: 700, fontSize: "var(--hz-text-sm)", textAlign: "left" };
                    const fmtCcy  = (n) => `₹ ${Number(n || 0).toFixed(2)}`;
                    const fmtTotal = (n) => `₹ ${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                    const setItem = (i, field, val) => {
                      const items = docData.items.map((r, idx) => idx === i ? { ...r, [field]: val } : r);
                      setDocEditForm(f => ({ ...f, items }));
                    };
                    const setField = (field, val) => setDocEditForm(f => ({ ...f, [field]: val }));
                    const saveCompletionDateInline = (newDate) => saveDocDateInline("completionDate", newDate);
                    const saveDocDateInline = async (field, newDate) => {
                      let topData = {};
                      try { topData = JSON.parse(e.docData || "{}"); } catch {}
                      const newDocDataStr = isMulti
                        ? JSON.stringify({ ...topData, docs: multiDocs.map((d, i) => i === safeIdx ? { ...d, [field]: newDate } : d) })
                        : JSON.stringify({ ...topData, [field]: newDate });
                      try {
                        const r = await api.procurementUpdate(e.id, { docData: newDocDataStr });
                        if (r.success) {
                          const updated = { ...e, docData: newDocDataStr };
                          setDocModal(m => ({ ...m, entry: updated }));
                          setEntries(es => es.map(x => x.id === e.id ? updated : x));
                          if (docEditMode) setField(field, newDate);
                        } else showToast(r.message || "Failed to save date", "error");
                      } catch { showToast("Network error — could not save date", "error"); }
                    };
                    return (
                      <div className="doc-content-scroll" style={{ overflowY: "auto", flex: 1 }}>
                        <div style={{ padding: "24px 28px", fontFamily: "Arial, sans-serif", fontSize: "var(--hz-text-md)", color: "#111" }}>

                          {/* --- HEADER --- */}
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", borderBottom: "2px solid #111", paddingBottom: 14, marginBottom: 16 }}>
                            <div style={{ display: "flex", alignItems: "center" }}>
                              <img src={HAPPIZO_LOGO_URL} alt="Happizo" style={{ width: 120, height: "auto", display: "block" }} />
                            </div>
                            <div style={{ textAlign: "right" }}>
                              <div style={{ fontWeight: 900, fontSize: "var(--hz-text-xl)", color: "#111", marginBottom: 6 }}>{typeName}</div>
                              <div style={{ display: "grid", gridTemplateColumns: "auto 8px 1fr", gap: "3px 0", fontSize: "var(--hz-text-md)", alignItems: "center" }}>
                                <span style={{ color: "#111" }}>{e.pwjType} Number</span><span style={{ textAlign: "center" }}>:</span><span style={{ textAlign: "left" }}><strong>{docEditMode ? <input type="text" value={docEditForm.docNumber || ""} onChange={ev => setDocEditForm(f => ({ ...f, docNumber: ev.target.value }))} style={{ border: "1.5px solid #bae6fd", borderRadius: 4, padding: "3px 6px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", background: "#f0f9ff", display: "inline", width: 140 }} placeholder={docNum} /> : docNum}</strong></span>
                                <span style={{ color: "#111" }}>{e.pwjType} Date</span><span style={{ textAlign: "center" }}>:</span><span style={{ textAlign: "left" }}><strong>{docDate}</strong></span>
                                <span style={{ color: "#111" }}>Project Name</span><span style={{ textAlign: "center" }}>:</span><span style={{ textAlign: "left" }}><strong>{e.projectName}</strong></span>
                              </div>
                            </div>
                          </div>

                          {/* --- TO + BILLING DETAILS --- */}
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24, marginBottom: 16 }}>
                            <div>
                              <div style={{ fontWeight: 700, marginBottom: 5 }}>TO:</div>
                              <div style={{ fontWeight: 700 }}>{isMulti ? (currentVendorName || v?.name) : (v?.name || e.vendor)}</div>
                              {docEditMode
                                ? <input value={docData.vendorAddress1 || ""} onChange={ev => setField("vendorAddress1", ev.target.value)} style={{ ...inpSt, width: "100%", marginBottom: 3 }} placeholder="Address line 1 (street)" />
                                : (docData.vendorAddress1 || v?.street) ? <div>{docData.vendorAddress1 || v.street}</div> : null}
                              {docEditMode
                                ? <input value={docData.vendorAddress2 || ""} onChange={ev => setField("vendorAddress2", ev.target.value)} style={{ ...inpSt, width: "100%", marginBottom: 3 }} placeholder="Address line 2 (city, state, zip)" />
                                : (docData.vendorAddress2 || (v?.city || v?.state)) ? <div>{docData.vendorAddress2 || [v?.city, v?.state, v?.zipCode].filter(Boolean).join(", ")}</div> : null}
                              <div style={{ marginTop: 4 }}>
                                {(() => {
                                  const gst = docData.gstNumber || v?.gstNumber || "";
                                  const pan = docData.panNumber || v?.panNumber || "";
                                  return docEditMode ? (
                                    <>
                                      GST: <input value={gst} onChange={ev => setField("gstNumber", ev.target.value)} style={{ ...inpSt, width: 140, display: "inline" }} placeholder="GST Number" />
                                      <span style={{ marginLeft: 12 }}>PAN: <input value={pan} onChange={ev => setField("panNumber", ev.target.value)} style={{ ...inpSt, width: 100, display: "inline" }} placeholder="PAN" /></span>
                                    </>
                                  ) : (
                                    <>
                                      {gst && <span>GST: {gst}</span>}
                                      {gst && pan && <span style={{ marginLeft: 12 }} />}
                                      {pan && <span>PAN: {pan}</span>}
                                    </>
                                  );
                                })()}
                              </div>
                              <div>{(() => {
                                const msme = docData.msme || (v?.msmeNumber === "MSME-REGISTERED" ? "Registered" : v?.msmeNumber || "");
                                return docEditMode
                                  ? <>MSME: <input value={msme} onChange={ev => setField("msme", ev.target.value)} style={{ ...inpSt, width: 120, display: "inline" }} placeholder="MSME" /></>
                                  : (msme ? `MSME: ${msme}` : "");
                              })()}</div>
                              {(() => {
                                const ka = [docData.kindAttnSalutation, docData.kindAttn || [v?.contactPerson, v?.phoneNumber].filter(Boolean).join(" · ")].filter(Boolean).join(" ");
                                return docEditMode ? (
                                  <div>Kind Attn.: <span style={{ display: "inline-flex", gap: 4, alignItems: "center", verticalAlign: "middle" }}>
                                    <select value={docData.kindAttnSalutation || ""} onChange={ev => setField("kindAttnSalutation", ev.target.value)}
                                      style={{ ...inpSt, width: 70, display: "inline", padding: "4px 6px" }}>
                                      <option value="">—</option>
                                      <option value="Mr.">Mr.</option>
                                      <option value="Mrs.">Mrs.</option>
                                      <option value="Ms.">Ms.</option>
                                      <option value="Dr.">Dr.</option>
                                    </select>
                                    <input value={docData.kindAttn || ""} onChange={ev => setField("kindAttn", ev.target.value)} style={{ ...inpSt, width: 180, display: "inline" }} placeholder="Contact person · number" />
                                  </span></div>
                                ) : (ka ? <div>Kind Attn.: {ka}</div> : null);
                              })()}
                            </div>
                            <div style={{ borderLeft: "1px solid #ddd", paddingLeft: 20 }}>
                              <div style={{ fontWeight: 700, marginBottom: 5 }}>BILL TO:</div>
                              <div style={{ fontWeight: 700 }}>{COMPANY_INFO.name}</div>
                              <div>{COMPANY_INFO.addr1}</div>
                              <div>{COMPANY_INFO.addr2}</div>
                              <div style={{ marginTop: 4 }}>GST: {COMPANY_INFO.gst}</div>
                            </div>
                          </div>

                          <div style={{ marginBottom: 12 }}>
                            <div>Dear Team,</div>
                            <div>We are pleased to issue the below {e.pwjType === "PO" ? "purchase order" : e.pwjType === "WO" ? "work order" : "job order"} to you with all details below and annexed.</div>
                          </div>

                          {/* --- ITEM TABLE --- */}
                          <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 0, fontSize: "var(--hz-text-md)" }}>
                            <thead>
                              <tr style={{ background: "#ededeb" }}>
                                <th style={{ ...thSt, width: 36, textAlign: "center" }}>S.No</th>
                                <th style={{ ...thSt, width: "30%" }}>Item</th>
                                <th style={{ ...thSt, textAlign: "center", width: 50 }}>Unit</th>
                                <th style={{ ...thSt, textAlign: "center", width: 65 }}>Qty</th>
                                <th style={{ ...thSt, textAlign: "right", width: 80 }}>Rate</th>
                                <th style={{ ...thSt, textAlign: "right", width: 90 }}>Amount</th>
                                {docEditMode && <th style={{ ...thSt, width: 28 }}></th>}
                              </tr>
                            </thead>
                            <tbody>
                              {(docEditMode ? docData.items : docData.items.filter(row => row.item?.trim() || (parseFloat(row.rate) || 0) !== 0)).map((row, i) => {
                                const amt = (parseFloat(row.qty) || 0) * (parseFloat(row.rate) || 0);
                                return (
                                  <tr key={i} style={{ borderBottom: "1px solid #ddd" }}>
                                    <td style={{ ...tdSt, textAlign: "center", fontWeight: 600 }}>{i + 1}</td>
                                    <td style={{ ...tdSt, minWidth: 180 }}>
                                      {docEditMode
                                        ? <textarea
                                            value={row.item}
                                            onChange={ev => { setItem(i, "item", ev.target.value); ev.target.style.height = "auto"; ev.target.style.height = ev.target.scrollHeight + "px"; }}
                                            onFocus={ev => { ev.target.style.height = "auto"; ev.target.style.height = ev.target.scrollHeight + "px"; }}
                                            style={{ ...inpSt, resize: "none", overflow: "hidden", minHeight: 32, lineHeight: 1.45 }}
                                            placeholder="Item description"
                                            rows={1}
                                          />
                                        : <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.item || ""}</span>}
                                      {docEditMode
                                        ? <textarea
                                            value={row.spec || ""}
                                            onChange={ev => { setItem(i, "spec", ev.target.value); ev.target.style.height = "auto"; ev.target.style.height = ev.target.scrollHeight + "px"; }}
                                            style={{ ...inpSt, resize: "none", overflow: "hidden", minHeight: 28, lineHeight: 1.4, fontSize: "var(--hz-text-xs)", marginTop: 4 }}
                                            placeholder="Specification"
                                            rows={1}
                                          />
                                        : row.spec ? <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word", fontSize: "var(--hz-text-xs)", color: "#555", marginTop: 3, lineHeight: 1.4 }}>{row.spec}</div> : null}
                                    </td>
                                    <td style={{ ...tdSt, textAlign: "center" }}>
                                      {docEditMode ? <input list="unit-list" value={row.unit || ""} onChange={ev => setItem(i, "unit", ev.target.value)} style={{ ...inpSt, textAlign: "center", width: 70 }} placeholder="—" autoComplete="off" /> : row.unit || ""}
                                    </td>
                                    <td style={{ ...tdSt, textAlign: "center" }}>
                                      {docEditMode ? <input type="number" value={row.qty} onChange={ev => setItem(i, "qty", ev.target.value)} style={{ ...inpSt, textAlign: "right", width: 60 }} placeholder="0" /> : (row.qty || "")}
                                    </td>
                                    <td style={{ ...tdSt, textAlign: "right" }}>
                                      {docEditMode ? <input type="number" value={row.rate} onChange={ev => setItem(i, "rate", ev.target.value)} style={{ ...inpSt, textAlign: "right" }} placeholder="0.00" /> : fmtCcy(row.rate)}
                                    </td>
                                    <td style={{ ...tdSt, textAlign: "right" }}>{fmtCcy(amt)}</td>
                                    {docEditMode && (
                                      <td style={{ ...tdSt, textAlign: "center", padding: "4px 2px" }}>
                                        <button
                                          onClick={() => setDocEditForm(f => ({ ...f, items: f.items.filter((_, idx) => idx !== i) }))}
                                          title="Remove row"
                                          style={{ background: "none", border: "none", cursor: "pointer", color: "#ef4444", fontSize: "var(--hz-text-lg)", fontWeight: 700, lineHeight: 1, padding: "2px 4px", borderRadius: 4 }}>
                                          ×
                                        </button>
                                      </td>
                                    )}
                                  </tr>
                                );
                              })}
                              {/* Add Row button in edit mode */}
                              {docEditMode && (
                                <tr>
                                  <td colSpan={7} style={{ padding: "4px 10px" }}>
                                    <button onClick={() => setDocEditForm(f => ({ ...f, items: [...f.items, { item: "", unit: "", qty: "", rate: "", spec: "", vendor: "" }] }))}
                                      style={{ fontSize: "var(--hz-text-md)", color: "#0369a1", background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", fontWeight: 600 }}>+ Add Row</button>
                                  </td>
                                </tr>
                              )}
                              {/* Totals */}
                              <tr>
                                <td colSpan={4} rowSpan={6} style={{ borderBottom: "1px solid #ddd", borderRight: "1px solid #ddd", padding: "8px 10px", verticalAlign: "top" }}>
                                  <div style={{ fontWeight: 700, fontSize: "var(--hz-text-md)", marginBottom: 4 }}>Amount in words</div>
                                  <div style={{ fontSize: "var(--hz-text-md)", color: "#444", fontStyle: "italic" }}>{amountToWords(totals.total)}</div>
                                </td>
                                <td style={{ ...tdSt, textAlign: "right", fontWeight: 600 }}>Sub Total</td>
                                <td style={{ ...tdSt, textAlign: "right" }}>{fmtCcy(totals.subTotal)}</td>
                              </tr>
                              {[["CGST","cgstPct",totals.cgst,["0","0.25","6","9","14"]],["SGST","sgstPct",totals.sgst,["0","0.25","6","9","14"]],["IGST","igstPct",totals.igst,["0","5","12","18","28"]]].map(([label, field, val, options]) => (
                                <tr key={label}>
                                  <td style={{ ...tdSt }}>
                                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                      <span>{label}</span>
                                      {docEditMode
                                        ? <select value={docData[field] || "0"} onChange={ev => {
                                            setField(field, ev.target.value);
                                            if (field === "cgstPct") setField("sgstPct", ev.target.value);
                                          }} style={{ border: "1px solid #bae6fd", borderRadius: 3, fontSize: "var(--hz-text-md)", padding: "1px 4px" }}>
                                            {options.map(v => <option key={v} value={v}>{v}%</option>)}
                                          </select>
                                        : <span style={{ color: "#111" }}>({docData[field] || 0}%)</span>}
                                    </div>
                                  </td>
                                  <td style={{ ...tdSt, textAlign: "right" }}>{fmtCcy(val)}</td>
                                </tr>
                              ))}
                              <tr>
                                <td style={{ ...tdSt, textAlign: "right", fontWeight: 700, borderBottom: "2px solid #111" }}>Total <span style={{ fontWeight: 400, fontStyle: "italic", fontSize: "var(--hz-text-sm)" }}>(Rounded off)</span></td>
                                <td style={{ ...tdSt, textAlign: "right", fontWeight: 700, borderBottom: "2px solid #111" }}>{fmtTotal(totals.total)}</td>
                              </tr>
                            </tbody>
                          </table>

                          {/* --- COMPLETION / DELIVERY / CONTACT --- */}
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 0, border: "1px solid #ddd", marginBottom: 16, marginTop: 0 }}>
                            <div style={{ padding: "10px 12px" }}>
                              {/* Work Orders: a Date of Supply field is always shown above the Date of Completion */}
                              {e.pwjType === "WO" && (() => {
                                const canEditDate = (canProc(e) || isVP) && activeDocStatus !== "VP_APPROVED";
                                return (
                                  <div style={{ marginBottom: 10 }}>
                                    <div style={{ fontWeight: 700, textDecoration: "underline", marginBottom: 4 }}>Date of Supply</div>
                                    {canEditDate
                                      ? <input type="date" value={docData.supplyDate || ""} onChange={ev => saveDocDateInline("supplyDate", ev.target.value)}
                                          style={{ ...inpSt, ...(docEditMode ? {} : { background: "#fff", border: "1.5px solid #e2e8f0" }) }} />
                                      : <div>{docData.supplyDate ? fmtDateDash(docData.supplyDate) : "—"}</div>}
                                  </div>
                                );
                              })()}
                              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                                <span style={{ fontWeight: 700, textDecoration: "underline" }}>
                                  {e.pwjType === "PO" ? "Date of Supply" : "Date of Completion"} <span style={{ color: "#ef4444", textDecoration: "none" }}>*</span>
                                </span>
                                {e.pwjType === "PO" && (canProc(e) || isVP) && activeDocStatus !== "VP_APPROVED" && (docData.extraSupplyDates || []).length < 6 && (
                                  <button type="button" title="Add another Date of Supply"
                                    onClick={() => saveDocDateInline("extraSupplyDates", [...(Array.isArray(docData.extraSupplyDates) ? docData.extraSupplyDates : []), ""])}
                                    style={{ width: 24, height: 24, borderRadius: "50%", border: "1.5px solid #94a3b8", background: "#fff", color: "var(--hz-ink-2)", fontSize: "var(--hz-text-lg)", fontWeight: 700, lineHeight: 1, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0, fontFamily: "inherit" }}>+</button>
                                )}
                              </div>
                              {(canProc(e) || isVP) && activeDocStatus !== "VP_APPROVED"
                                ? <input type="date" value={docData.completionDate || ""}
                                    onChange={ev => saveCompletionDateInline(ev.target.value)}
                                    style={{ ...inpSt, marginBottom: 6, ...(docEditMode ? {} : { background: "#fff", border: "1.5px solid #e2e8f0" }), ...(!docData.completionDate ? { border: "1.5px solid #ef4444", background: "#fef2f2" } : {}) }} />
                                : <div style={{ marginBottom: 6 }}>{docData.completionDate ? fmtDateDash(docData.completionDate) : <span style={{ color: "#ef4444" }}>Not entered</span>}</div>}
                              {(canProc(e) || isVP) && activeDocStatus !== "VP_APPROVED" && !docData.completionDate && (
                                <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-danger)", marginBottom: 4 }}>Required — enter the date to continue</div>
                              )}
                              {/* Purchase Orders: further supply dates (e.g. staggered deliveries) via "+ Date of Supply" */}
                              {e.pwjType === "PO" && (() => {
                                const canEditDate = (canProc(e) || isVP) && activeDocStatus !== "VP_APPROVED";
                                const extras = Array.isArray(docData.extraSupplyDates) ? docData.extraSupplyDates : [];
                                const save = (arr) => saveDocDateInline("extraSupplyDates", arr);
                                return (
                                  <div>
                                    {extras.map((d, i) => (
                                      <div key={i} style={{ marginBottom: 6 }}>
                                        <div style={{ fontWeight: 700, textDecoration: "underline", marginBottom: 4 }}>Date of Supply {i + 2}</div>
                                        {canEditDate ? (
                                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                                            <input type="date" value={d || ""} onChange={ev => save(extras.map((x, k) => k === i ? ev.target.value : x))}
                                              style={{ ...inpSt, ...(docEditMode ? {} : { background: "#fff", border: "1.5px solid #e2e8f0" }) }} />
                                            <button type="button" title="Remove this date" onClick={() => save(extras.filter((_, k) => k !== i))}
                                              style={{ border: "none", background: "#f1f5f9", color: "var(--hz-muted)", borderRadius: 6, width: 26, height: 26, cursor: "pointer", fontSize: "var(--hz-text-sm)", flexShrink: 0 }}>✕</button>
                                          </div>
                                        ) : <div>{fmtDateDash(d)}</div>}
                                      </div>
                                    ))}
                                  </div>
                                );
                              })()}
                            </div>
                            <div style={{ padding: "10px 12px", borderLeft: "1px solid #ddd", borderRight: "1px solid #ddd" }}>
                              <div style={{ fontWeight: 700, marginBottom: 4 }}>{e.pwjType === "WO" || e.pwjType === "JO" ? "Site address" : "Delivery address"}</div>
                              {docEditMode
                                ? <textarea rows={4} value={docData.deliveryAddress || ""} onChange={ev => setField("deliveryAddress", ev.target.value)} style={{ ...inpSt, resize: "none" }} placeholder="Delivery / site address…" />
                                : <div style={{ whiteSpace: "pre-line" }}>{docData.deliveryAddress || ""}</div>}
                            </div>
                            <div style={{ padding: "10px 12px" }}>
                              <div style={{ fontWeight: 700, marginBottom: 4 }}>Contact Details</div>
                              {docEditMode
                                ? <textarea rows={4} value={docData.contactDetails || ""} onChange={ev => setField("contactDetails", ev.target.value)} style={{ ...inpSt, resize: "none" }} placeholder="Contact name, phone, email…" />
                                : <div style={{ whiteSpace: "pre-line" }}>{docData.contactDetails || raisedByContact}</div>}
                            </div>
                          </div>

                          {/* --- GENERAL TERMS --- */}
                          <div style={{ marginBottom: 16 }}>
                            <div style={{ fontWeight: 700, borderBottom: "1px solid #111", paddingBottom: 4, marginBottom: 8 }}>General Terms</div>
                            {terms.map((t, i) => (
                              <div key={i} style={{ display: "flex", gap: 10, marginBottom: 5, fontSize: "var(--hz-text-md)" }}>
                                <span style={{ minWidth: 16, fontWeight: 600 }}>{i + 1}</span>
                                <span style={{ color: "#333" }}>{t}</span>
                              </div>
                            ))}
                          </div>

                          {/* --- PAYMENT TERMS --- */}
                          <div style={{ marginBottom: 16 }}>
                            <div style={{ fontWeight: 700, borderBottom: "1px solid #111", paddingBottom: 4, marginBottom: 8 }}>Payment Terms <span style={{ color: "#ef4444" }}>*</span>
                              {!hasPaymentStage(docData) && (canProc(e) || isVP) && activeDocStatus !== "VP_APPROVED" && (
                                <span style={{ marginLeft: 10, fontSize: "var(--hz-text-xs)", fontWeight: 600, color: "var(--hz-danger)" }}>Required — fill in at least one stage</span>
                              )}
                            </div>
                            {[["stage1","Stage 1"],["stage2","Stage 2"],["stage3","Stage 3"],["stageF","Final stage"]].map(([key, lbl]) => (
                              <div key={key} style={{ display: "flex", gap: 6, marginBottom: 4, fontSize: "var(--hz-text-md)" }}>
                                <span style={{ fontWeight: 600, minWidth: 70 }}>{lbl} -</span>
                                {docEditMode
                                  ? <input value={docData[key] || ""} onChange={ev => setField(key, ev.target.value)} style={{ ...inpSt, flex: 1, ...(!hasPaymentStage(docData) ? { border: "1.5px solid #fca5a5" } : {}) }} placeholder={lbl} />
                                  : <span>{docData[key] || ""}</span>}
                              </div>
                            ))}
                            <div style={{ marginTop: 10, fontSize: "var(--hz-text-md)", paddingLeft: 4 }}>
                              <div><u>Note:</u> For smooth payment process, original invoice to be submitted at office along with</div>
                              <div style={{ paddingLeft: 12 }}>- site engineer signed copy along with measurement sheet and DC copy</div>
                              <div style={{ paddingLeft: 12 }}>- test / warranty / guarantee certificate, etc</div>
                            </div>
                          </div>

                          {/* VP Comments banner */}
                          {e.docComments && (isEngineer || e.docStatus === "VP_APPROVED" || (!isEngineer && e.docStatus === "REVISION_REQUESTED")) && (
                            <div style={{ background: e.docStatus === "REVISION_REQUESTED" ? "#fff7ed" : e.docStatus === "VP_REJECTED" ? "#fff1f2" : "#f0fdf4", borderRadius: 8, padding: "12px 14px", border: `1.5px solid ${e.docStatus === "REVISION_REQUESTED" ? "#fed7aa" : e.docStatus === "VP_REJECTED" ? "#fecdd3" : "#bbf7d0"}`, marginBottom: 16, fontSize: "var(--hz-text-md)" }}>
                              <div style={{ fontWeight: 700, color: e.docStatus === "REVISION_REQUESTED" ? "#c2410c" : e.docStatus === "VP_REJECTED" ? "#be123c" : "#166534", marginBottom: 4 }}>
                                {e.docStatus === "REVISION_REQUESTED" ? "⚠️ VP Revision Request" : e.docStatus === "VP_REJECTED" ? "❌ VP Comments" : "✅ VP Comments"}
                              </div>
                              <div>{e.docComments}</div>
                            </div>
                          )}

                          {/* --- FOOTER / SIGNATURE --- */}
                          <div style={{ marginTop: 8, display: "inline-block" }}>
                            <div style={{ fontWeight: 600, marginBottom: 24, whiteSpace: "nowrap" }}>For <strong>{COMPANY_INFO.name}</strong></div>
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, width: "100%", paddingTop: 8, borderTop: "1px solid #ddd" }}>
                              <div>
                                <div style={{ color: "#111", fontSize: "var(--hz-text-md)", marginBottom: 4 }}>Approved By</div>
                                {activeDocStatus === "VP_APPROVED"
                                  ? <img src={VP_SIGNATURE_URL} alt="VP Signature" style={{ height: 48, maxWidth: "100%", objectFit: "contain", objectPosition: "left", display: "block", marginBottom: 4 }} onError={ev => ev.target.style.display = "none"} />
                                  : <div style={{ height: 48 }} />}
                                <div style={{ borderTop: "1px solid #888", paddingTop: 4, fontSize: "var(--hz-text-md)" }}>Signature & Date</div>
                              </div>
                              <div>
                                <div style={{ color: "#111", fontSize: "var(--hz-text-md)", marginBottom: 4 }}>{procurementSignerOf(e).title}</div>
                                {activeDocStatus === "VP_APPROVED"
                                  ? <img src={procurementSignerOf(e).url} alt="Procurement Signature" style={{ height: 48, maxWidth: "100%", objectFit: "contain", objectPosition: "left", display: "block", marginBottom: 4 }} onError={ev => ev.target.style.display = "none"} />
                                  : <div style={{ height: 48 }} />}
                                <div style={{ borderTop: "1px solid #888", paddingTop: 4, fontSize: "var(--hz-text-md)" }}>Signature & Date</div>
                              </div>
                            </div>
                          </div>

                        </div>
                      </div>
                    );
                  })()}

                  {/* Footer actions */}
                  <div className="doc-modal-footer" style={{ background: "#f8fafc", borderTop: "1px solid #e2e8f0" }}>

                    {/* Upload section — shown when VP_APPROVED; engineers upload, others view only */}
                    {e.docStatus === "VP_APPROVED" && (() => {
                      const dd = parseDocData(e);
                      return (
                        <>
                          {/* Delivered Date + Remarks — editable for Engineer/PM/Admin, read-only for all others */}
                          {(() => {
                            const canEdit = isEngineer || isAdmin || (isProjectManager && e.raisedBy === (user?.fullName || user?.username));
                            return (
                              <div style={{ padding: "16px 24px", borderBottom: "1px solid #e2e8f0", display: "flex", gap: 24, flexWrap: "wrap" }}>
                                {/* Delivered Date */}
                                <div style={{ flex: "0 0 auto" }}>
                                  <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 10 }}>
                                    📅 Delivered Date
                                  </div>
                                  {canEdit ? (
                                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                                      <input type="date" value={engDeliveredDate}
                                        max={new Date().toISOString().split("T")[0]}
                                        onChange={ev => {
                                          const today = new Date().toISOString().split("T")[0];
                                          setEngDeliveredDate(ev.target.value > today ? today : ev.target.value);
                                        }}
                                        style={{ border: "1.5px solid #86efac", borderRadius: 8, padding: "8px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", background: "#f0fdf4" }} />
                                      <button onClick={saveEngDeliveredDate} disabled={!engDeliveredDate || engDateSaving}
                                        style={{ background: engDeliveredDate ? "linear-gradient(135deg,#166534,#16a34a)" : "#e2e8f0", border: "none", borderRadius: 8, padding: "9px 18px", color: engDeliveredDate ? "var(--hz-on-dark)" : "var(--hz-faint)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: engDeliveredDate ? "pointer" : "default", fontFamily: "inherit", whiteSpace: "nowrap" }}>
                                        {engDateSaving ? "Saving…" : "💾 Save"}
                                      </button>
                                    </div>
                                  ) : (
                                    <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 600, color: e.deliveredDate ? "#166534" : "var(--hz-faint)" }}>
                                      {e.deliveredDate ? fmtDate(e.deliveredDate) : "Not yet delivered"}
                                    </div>
                                  )}
                                </div>
                                {/* Remarks */}
                                <div style={{ flex: 1, minWidth: 220 }}>
                                  <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 10 }}>
                                    📝 Remarks
                                  </div>
                                  {canEdit ? (
                                    <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                                      <textarea value={engRemarks} onChange={ev => setEngRemarks(ev.target.value)}
                                        placeholder="Add remarks…" rows={2}
                                        style={{ flex: 1, border: "1.5px solid #bfdbfe", borderRadius: 8, padding: "8px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", background: "#eff6ff", resize: "vertical" }} />
                                      <button onClick={saveEngRemarks} disabled={engRemarksSaving}
                                        style={{ background: "linear-gradient(135deg,#1e3a5f,#2563eb)", border: "none", borderRadius: 8, padding: "9px 18px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}>
                                        {engRemarksSaving ? "Saving…" : "💾 Save"}
                                      </button>
                                    </div>
                                  ) : (
                                    <div style={{ fontSize: "var(--hz-text-md)", color: e.remarks ? "var(--hz-ink)" : "var(--hz-faint)", lineHeight: 1.6 }}>
                                      {e.remarks || "No remarks"}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                          {/* Uploaded docs — always visible to all; only engineers/PM(own)/admin can upload */}
                          <div style={{ display: "flex", flexDirection: "column" }}>
                            <EngUploadSection title="Vendor Invoices" icon="🧾" type="invoice"
                              files={engInvoiceFiles} setFiles={setEngInvoiceFiles}
                              uploading={engInvoiceUploading} stored={dd.vendorInvoices || []}
                              canUpload={isEngineer || isAdmin || (isProjectManager && e.raisedBy === (user?.fullName || user?.username))} onUpload={uploadEngFiles} />
                            <EngUploadSection title="Delivery Documents" icon="🚚" type="delivery"
                              files={engDeliveryFiles} setFiles={setEngDeliveryFiles}
                              uploading={engDeliveryUploading} stored={dd.deliveryDocs || []}
                              canUpload={isEngineer || isAdmin || (isProjectManager && e.raisedBy === (user?.fullName || user?.username))} onUpload={uploadEngFiles} />
                          </div>
                        </>
                      );
                    })()}

                    {/* Remarks for site team — rolling log, procurement adds, all can view */}
                    {(() => {
                      const logEntries = (e.siteRemarks || "").split("\n").filter(Boolean);
                      return (
                        <div style={{ padding: "16px 24px", borderBottom: "1px solid #e2e8f0" }}>
                          <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 10 }}>
                            🏗️ Remarks for Site Team
                          </div>
                          {logEntries.length > 0 && (
                            <div style={{ marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                              {logEntries.map((line, i) => {
                                const m = line.match(/^\[(.+?)\]\s*(.*)/);
                                return m ? (
                                  <div key={i} style={{ borderLeft: "3px solid #d8b4fe", paddingLeft: 10 }}>
                                    <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "#7c3aed", marginBottom: 2 }}>{m[1]}</div>
                                    <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", lineHeight: 1.5 }}>{m[2]}</div>
                                  </div>
                                ) : (
                                  <div key={i} style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", lineHeight: 1.5 }}>{line}</div>
                                );
                              })}
                            </div>
                          )}
                          {canProc(e) ? (
                            <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                              <textarea value={siteRemarks} onChange={ev => setSiteRemarks(ev.target.value)}
                                placeholder="Add a new remark for the site team…" rows={2}
                                style={{ flex: 1, border: "1.5px solid #d8b4fe", borderRadius: 8, padding: "8px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", background: "#faf5ff", resize: "vertical" }} />
                              <button onClick={saveSiteRemarks} disabled={siteRemarksSaving || !siteRemarks.trim()}
                                style={{ background: siteRemarks.trim() ? "linear-gradient(135deg,#7e22ce,#a855f7)" : "#e2e8f0", border: "none", borderRadius: 8, padding: "9px 18px", color: siteRemarks.trim() ? "var(--hz-on-dark)" : "var(--hz-faint)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: siteRemarks.trim() ? "pointer" : "default", fontFamily: "inherit", whiteSpace: "nowrap" }}>
                                {siteRemarksSaving ? "Saving…" : "💾 Add"}
                              </button>
                            </div>
                          ) : (
                            !logEntries.length && (
                              <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)" }}>No remarks for site team yet.</div>
                            )
                          )}
                        </div>
                      );
                    })()}

                    {/* Revision notice + actions for Procurement */}
                    {canProc(e) && e.docStatus === "REVISION_REQUESTED" && e.docComments && (
                      <div style={{ margin: "0 24px 0", padding: "14px 18px", background: "#fff7ed", border: "1.5px solid #fed7aa", borderRadius: 12 }}>
                        <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "#c2410c", textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>
                          ⚠️ VP Revision Request
                        </div>
                        <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", lineHeight: 1.6, marginBottom: 12 }}>{e.docComments}</div>
                        <div style={{ fontSize: "var(--hz-text-sm)", color: "#78350f" }}>
                          Edit the entry as needed, then resubmit for VP approval.
                        </div>
                        <button
                          onClick={() => { setDocModal(null); openAssign(e); }}
                          style={{ marginTop: 10, background: "linear-gradient(135deg,#c2410c,#f97316)", border: "none", borderRadius: 8, padding: "9px 18px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-sm)", cursor: "pointer", fontFamily: "inherit" }}>
                          ✏️ Edit Vendor / PWJ Type
                        </button>
                      </div>
                    )}

                    {/* VP approve / not-approved — directly from the preview */}
                    {isVP && activeDocStatus === "PENDING_VP_APPROVAL" && (() => {
                      const commentKey = isMulti ? `${e.id}_${safeIdx}` : e.id;
                      return (
                        <div style={{ padding: "0 24px 14px" }}>
                          <textarea
                            rows={2}
                            placeholder="Comments (optional) — pricing concerns, revision needed…"
                            value={vpCommentMap[commentKey] || ""}
                            onChange={ev => setVpCommentMap(m => ({ ...m, [commentKey]: ev.target.value }))}
                            style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "8px 12px", fontSize: "var(--hz-text-sm)", fontFamily: "inherit", resize: "vertical", outline: "none", background: "#fff", color: "var(--hz-ink)", boxSizing: "border-box", marginBottom: 10 }}
                          />
                          <div style={{ display: "flex", gap: 10 }}>
                            <ApproveBtn onClick={() => { (isMulti ? handleSubDocApprove(e.id, safeIdx) : handleDocApprove(e.id)); setDocModal(null); }} title="Approve" size="lg" />
                            <RejectBtn onClick={() => { (isMulti ? handleSubDocReject(e.id, safeIdx) : handleDocReject(e.id)); setDocModal(null); }} title="Not approved" size="lg" />
                          </div>
                        </div>
                      );
                    })()}

                    <div style={{ padding: "14px 24px", display: "flex", gap: 10, flexWrap: "wrap" }}>
                      {/* Raise another PO under this same PR — no vendor picker; copies the
                          original PO's vendor/terms/items (qty reset to 0) under a new
                          doc number (original + next letter), ready to fill in and save.
                          Only the base PO (doc index 0) can spawn an additional PO — an
                          additional PO itself is not eligible to spawn another one. */}
                      {canProc(e) && (e.pwjIssued || e.docStatus === "VP_APPROVED") && (!isMulti || safeIdx === 0) && (
                        <button onClick={() => addAdditionalPO(e)}
                          style={{ background: "linear-gradient(135deg,#0369a1,#0ea5e9)", border: "none", borderRadius: 10, padding: "11px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                          ➕ Additional PO
                        </button>
                      )}
                      {/* Edit → Save → Send for VP Approval in order */}
                      {canProc(e) && activeDocStatus !== "VP_APPROVED" && !docEditMode && (
                        // e.pwjIssued is entry-level (set once the base PO is issued), not
                        // per-sub-doc — only apply it as a lock for single-doc entries, so an
                        // Additional PO's own still-Draft sub-doc isn't wrongly locked just
                        // because the base PO it was raised under is already issued.
                        canProc(e) && !isMulti && e.pwjIssued ? (
                          <button disabled title="PWJ issued — editing locked"
                            style={{ background: "#e2e8f0", border: "none", borderRadius: 10, padding: "11px 20px", color: "var(--hz-ink-2)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "not-allowed", fontFamily: "inherit" }}>
                            🔒 Locked
                          </button>
                        ) : (
                          <button onClick={startDocEdit}
                            style={{ background: "linear-gradient(135deg,#0369a1,#0ea5e9)", border: "none", borderRadius: 10, padding: "11px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                            ✏️ Edit
                          </button>
                        )
                      )}
                      {docEditMode && (<>
                        {(() => {
                          const liveTotal = calcTotals(docEditForm.items, docEditForm.cgstPct, docEditForm.sgstPct, docEditForm.igstPct).total;
                          const jobOrderOverLimit = e.pwjType === "JO" && liveTotal > 30000;
                          return (
                            <>
                              {jobOrderOverLimit && (
                                <div style={{ width: "100%", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 8, padding: "8px 14px", color: "#991b1b", fontSize: "var(--hz-text-sm)", fontWeight: 600 }}>
                                  ⚠ Job Order total (₹{Number(liveTotal).toLocaleString("en-IN")}) exceeds the ₹30,000 limit — reduce the amount or switch to a PO/WO before saving.
                                </div>
                              )}
                              <button onClick={() => saveDocEdits()} disabled={docSaving || jobOrderOverLimit}
                                title={jobOrderOverLimit ? "Job Order amount cannot exceed ₹30,000" : undefined}
                                style={{ background: jobOrderOverLimit ? "#cbd5e1" : "linear-gradient(135deg,#166534,#16a34a)", border: "none", borderRadius: 10, padding: "11px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: jobOrderOverLimit ? "not-allowed" : "pointer", fontFamily: "inherit" }}>
                                {docSaving ? "Saving…" : "💾 Save"}
                              </button>
                            </>
                          );
                        })()}
                        <button onClick={() => setDocEditMode(false)}
                          style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 10, padding: "11px 20px", color: "var(--hz-ink-2)", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                          Cancel
                        </button>
                      </>)}
                      {canProc(e) && !docEditMode &&
                        activeDocStatus !== "PENDING_VP_APPROVAL" &&
                        activeDocStatus !== "VP_APPROVED" && (
                          <button onClick={sendDocForApproval} disabled={docLoading}
                            style={{ background: (activeDocStatus === "REVISION_REQUESTED" || activeDocStatus === "REVOKED") ? "linear-gradient(135deg,#c2410c,#f97316)" : "linear-gradient(135deg,#5b21b6,#7c3aed)", border: "none", borderRadius: 10, padding: "11px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                            {docLoading ? "Sending…" : isMulti ? `🚀 Send PO ${safeIdx + 1} for VP Approval` : (activeDocStatus === "REVISION_REQUESTED" || activeDocStatus === "REVOKED") ? "🚀 Resubmit for VP Approval" : "🚀 Send for VP Approval"}
                          </button>
                        )}
                      {activeDocStatus === "VP_APPROVED" && !isEngineer && (
                        <button onClick={downloadDoc}
                          style={{ flex: 1, background: "linear-gradient(135deg,#166534,#16a34a)", border: "none", borderRadius: 10, padding: "11px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                          ⬇ {isMulti ? `Download PO ${safeIdx + 1} PDF` : "Download PDF"}
                        </button>
                      )}
                      {activeDocStatus === "VP_APPROVED" && (isVP || isAdmin) && (
                        <button onClick={async () => {
                          try {
                            const r = await api.toggleVendorEmail(e.id);
                            if (r.success) {
                              setEntries(es => es.map(x => x.id === e.id ? { ...x, vendorEmailEnabled: r.data.vendorEmailEnabled } : x));
                              setDocModal(m => ({ ...m, entry: { ...m.entry, vendorEmailEnabled: r.data.vendorEmailEnabled } }));
                              showToast(r.data.vendorEmailEnabled ? "Vendor email enabled ✅" : "Vendor email disabled");
                            } else {
                              showToast(r.message || "Failed to toggle email", "error");
                            }
                          } catch { showToast("Network error", "error"); }
                        }}
                          style={{ flex: 1, background: e.vendorEmailEnabled ? "linear-gradient(135deg,#166534,#16a34a)" : "linear-gradient(135deg,#64748b,#94a3b8)", border: "none", borderRadius: 10, padding: "11px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                          {e.vendorEmailEnabled ? "📧 Email ON" : "📧 Email OFF"}
                        </button>
                      )}
                      {(activeDocStatus === "VP_APPROVED" || (!isMulti && e.pwjIssued)) && isVP && (
                        <button
                          title="Revoke VP approval — document returns to Draft for procurement to re-edit and resubmit"
                          onClick={async () => {
                            const reason = window.prompt("Reason for revoking approval (optional):");
                            if (reason === null) return; // cancelled
                            if (isMulti) {
                              // Per-vendor PO — backend has no per-vendor revoke, so patch just this
                              // sub-doc's status back to Draft instead of the entry-wide revoke endpoint.
                              const parsed = JSON.parse(e.docData || "{}");
                              const newDocs = multiDocs.map((d, i) => i === safeIdx
                                ? { ...d, docStatus: "DRAFT", vpApprovedAt: null, revokeReason: reason || null }
                                : d);
                              const newDocData = JSON.stringify({ ...parsed, docs: newDocs });
                              const saveR = await api.updateEntry(e.id, {
                                raisedBy: e.raisedBy, projectName: e.projectName,
                                approvalStatus: e.approvalStatus, status: e.status,
                                boqNo: e.boqNo, materialRequired: e.materialRequired,
                                vendor: e.vendor, pwjType: e.pwjType, pwjIssued: !!e.pwjIssued,
                                docData: newDocData, docNumber: e.docNumber || null,
                              });
                              if (saveR.success) {
                                setEntries(es => es.map(x => x.id === e.id ? { ...x, docData: newDocData } : x));
                                setDocModal(m => ({ ...m, entry: { ...m.entry, docData: newDocData } }));
                                showToast(`PO for ${multiDocs[safeIdx].vendor || "vendor"} revoked — reset to Draft`);
                              } else {
                                showToast(saveR.message || "Revoke failed", "error");
                              }
                              return;
                            }
                            const r = await api.revokeDoc(e.id, reason);
                            if (r.success) {
                              setEntries(es => es.map(x => x.id === e.id ? { ...x, docStatus: "REVOKED", approvedAt: null, pwjIssued: false } : x));
                              setDocModal(null);
                              showToast("Approval revoked — document reset to Draft");
                            } else {
                              showToast(r.message || "Revoke failed", "error");
                            }
                          }}
                          style={{ background: "linear-gradient(135deg,#92400e,#d97706)", border: "none", borderRadius: 10, padding: "11px 18px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", gap: 7 }}>
                          ↩ Revoke Approval
                        </button>
                      )}
                      {activeDocStatus === "VP_APPROVED" && canProc(e) && (
                        <button onClick={sendDocToVendor} disabled={!e.vendorEmailEnabled}
                          title={!e.vendorEmailEnabled ? "Email not enabled by VP/Admin" : "Send document to vendor"}
                          style={{ flex: 1, background: e.vendorEmailEnabled ? "linear-gradient(135deg,#0369a1,#0ea5e9)" : "linear-gradient(135deg,#cbd5e1,#e2e8f0)", border: "none", borderRadius: 10, padding: "11px 20px", color: e.vendorEmailEnabled ? "var(--hz-on-dark)" : "var(--hz-faint)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: e.vendorEmailEnabled ? "pointer" : "not-allowed", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                          📧 Send to Vendor
                        </button>
                      )}
                      <button onClick={() => { setDocModal(null); setEngDocFile(null); }}
                        style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 10, padding: "11px 20px", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", color: "var(--hz-ink-2)" }}>
                        Close
                      </button>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* ─── VP PENDING DOC APPROVALS MODAL ─── */}
      {issuedModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.55)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 16 }} onClick={() => setIssuedModal(false)}>
          <div onClick={e => e.stopPropagation()} role="dialog" aria-label="Issued items"
            style={{ background: "#fff", borderRadius: 20, width: 1100, maxWidth: "100%", maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "0 40px 100px rgba(0,0,0,.28)", overflow: "hidden" }}>
            <div style={{ padding: "18px 24px", borderBottom: "1px solid #f1f5f9", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: "var(--hz-text-xl)", color: "var(--hz-ink)" }}>📦 Issued Items</div>
                <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-muted)", marginTop: 2 }}>Item lines of PRs already issued (PO / WO / JO) — pick a project, then search an item.</div>
              </div>
              <button onClick={() => setIssuedModal(false)} style={{ border: "none", background: "#f1f5f9", borderRadius: 10, width: 38, height: 38, fontSize: "var(--hz-text-xl)", cursor: "pointer", color: "var(--hz-ink-2)" }}>✕</button>
            </div>
            <div style={{ padding: "14px 24px", display: "flex", gap: 10, flexWrap: "wrap", borderBottom: "1px solid #f1f5f9", background: "#f8fafc" }}>
              <select value={issuedProject} onChange={e => loadIssuedFor(e.target.value)}
                style={{ border: "1.5px solid #cbd5e1", borderRadius: 10, padding: "10px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", minWidth: 240, background: "#fff" }}>
                <option value="">Select project…</option>
                {projects.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <input autoFocus value={issuedQuery} onChange={e => setIssuedQuery(e.target.value)} disabled={!issuedProject}
                placeholder={issuedProject ? "Search item, specification, vendor, doc number or PR #…" : "Select a project first"}
                style={{ flex: 1, minWidth: 240, border: "1.5px solid #cbd5e1", borderRadius: 10, padding: "10px 14px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", background: "#fff" }} />
            </div>
            <div style={{ overflow: "auto", padding: "16px 24px 22px" }}>
              {!issuedProject ? (
                <div style={{ textAlign: "center", color: "var(--hz-faint)", padding: "40px 0", fontSize: "var(--hz-text-md)" }}>Select a project to see its issued items.</div>
              ) : issuedLoading ? (
                <div style={{ textAlign: "center", color: "var(--hz-muted)", padding: "40px 0", fontSize: "var(--hz-text-md)" }}>Loading…</div>
              ) : issuedRows.length === 0 ? (
                <div style={{ textAlign: "center", color: "var(--hz-faint)", padding: "40px 0", fontSize: "var(--hz-text-md)" }}>No issued PRs in this project yet.</div>
              ) : (<>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                  <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)" }}><b>{issuedMatches.length}</b> item line{issuedMatches.length === 1 ? "" : "s"} · <b>{new Set(issuedMatches.map(r => r.entryId)).size}</b> PR{new Set(issuedMatches.map(r => r.entryId)).size === 1 ? "" : "s"}</span>
                  {issuedQuery.trim() && issuedTotals.slice(0, 6).map(t => (
                    <span key={t.item + t.unit} title={`${t.item}: ${Math.round(t.qty * 100) / 100} ${t.unit}`} style={{ background: "#eff6ff", color: "#1d4ed8", border: "1px solid #bfdbfe", borderRadius: 999, padding: "3px 11px", fontSize: "var(--hz-text-sm)", fontWeight: 700, maxWidth: 380, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "inline-block" }}>
                      {highlightText(t.item, issuedQuery)}: {Math.round(t.qty * 100) / 100} {t.unit}
                    </span>
                  ))}
                </div>
                {issuedMatches.length === 0 ? (
                  <div style={{ textAlign: "center", color: "var(--hz-faint)", padding: "30px 0", fontSize: "var(--hz-text-md)" }}>No issued item matches “{issuedQuery}”.</div>
                ) : (
                  <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 800 }}>
                    <thead>
                      <tr>{["PR #", "Item", "Qty", "Vendor", "Doc No.", "Date", "Status"].map(h => (
                        <th key={h} style={{ textAlign: "left", padding: "9px 10px", fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: .4, background: "#f8fafc", borderBottom: "1px solid #e2e8f0", position: "sticky", top: 0 }}>{h}</th>
                      ))}</tr>
                    </thead>
                    <tbody>
                      {issuedMatches.map((r, i) => (
                        <tr key={i} style={{ background: i % 2 ? "#fcfdff" : "#fff" }}>
                          <td style={{ padding: "10px", borderBottom: "1px solid #f1f5f9", whiteSpace: "nowrap" }}>
                            <button title={`Open PR #${r.entryId}`} onClick={() => { setIssuedModal(false); setDetailRow(r.entry); }}
                              style={{ border: "none", background: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", fontSize: "var(--hz-text-md)", fontWeight: 700, color: "#1d4ed8", textDecoration: "underline", textUnderlineOffset: 3 }}>#{highlightText(r.entryId, issuedQuery)}</button>
                          </td>
                          <td style={{ padding: "10px", fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", borderBottom: "1px solid #f1f5f9" }}>
                            <div style={{ fontWeight: 600 }}>{highlightText(r.item, issuedQuery)}</div>
                            {r.spec && <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)", marginTop: 2, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{highlightText(r.spec, issuedQuery)}</div>}
                          </td>
                          <td style={{ padding: "10px", fontSize: "var(--hz-text-md)", fontWeight: 700, borderBottom: "1px solid #f1f5f9", whiteSpace: "nowrap" }}>{r.qty} {r.unit}</td>
                          <td style={{ padding: "10px", fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", borderBottom: "1px solid #f1f5f9" }}>{r.vendor ? highlightText(r.vendor, issuedQuery) : "—"}</td>
                          <td style={{ padding: "10px", fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", borderBottom: "1px solid #f1f5f9", whiteSpace: "nowrap" }}>
                            {r.docNumber ? (
                              <button title="Open the document" onClick={() => { setIssuedModal(false); setEngDocFile(null); openDocModal(r.entry); }}
                                style={{ border: "none", background: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", fontSize: "var(--hz-text-md)", fontWeight: 600, color: "#7c3aed", textDecoration: "underline", textUnderlineOffset: 3 }}>{highlightText(r.docNumber, issuedQuery)}</button>
                            ) : "—"}
                            {r.pwjType ? <span style={{ marginLeft: 6, fontSize: "var(--hz-text-2xs)", fontWeight: 700, color: "#7c3aed", background: "#f5f3ff", borderRadius: 6, padding: "1px 6px" }}>{r.pwjType}</span> : null}
                          </td>
                          <td style={{ padding: "10px", fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", borderBottom: "1px solid #f1f5f9", whiteSpace: "nowrap" }}>{fmtDate(r.date)}</td>
                          <td style={{ padding: "10px", borderBottom: "1px solid #f1f5f9" }}><span style={{ fontSize: "var(--hz-text-xs)", fontWeight: 700, color: r.status === "CLOSED" ? "var(--hz-ink-2)" : "#047857", background: r.status === "CLOSED" ? "#f1f5f9" : "#ecfdf5", borderRadius: 999, padding: "3px 10px" }}>{r.status === "CLOSED" ? "Closed" : "Open"}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>)}
            </div>
          </div>
        </div>
      )}

      {reassignModal && (() => {
        const old = reassignModal.row;
        const target = procUsers.find(x => x.username === reassignModal.username);
        return (
        <div style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.55)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 310, padding: 16 }}>
          <div style={{ background: "#fff", borderRadius: 18, width: 520, maxWidth: "100%", padding: 24, boxShadow: "0 30px 80px rgba(0,0,0,.3)" }} role="dialog" aria-label="Reassign PR">
            <div style={{ fontWeight: 800, fontSize: "var(--hz-text-xl)", color: "var(--hz-ink)" }}>
              {reassignModal.username ? `Reassign PR #${old.id}` : `Remove assignee from PR #${old.id}`}
            </div>
            <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginTop: 4, marginBottom: 14 }}>
              {old.allocatedToName || old.allocatedTo} → {reassignModal.username ? (target?.fullName || reassignModal.username) : "unassigned"}.
              Leave a comment about <b>{old.allocatedToName || old.allocatedTo}</b> — it is added to their profile as a performance comment, which they can accept or appeal within 48 hours.
            </div>
            <label style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)" }}>Comment for {old.allocatedToName || old.allocatedTo} <span style={{ color: "#ef4444" }}>*</span></label>
            <textarea autoFocus value={reassignComment} onChange={e => setReassignComment(e.target.value)} rows={4} maxLength={900}
              onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && reassignComment.trim() && allocBusy !== old.id) { e.preventDefault(); allocatePr(old, reassignModal.username, reassignComment.trim()); } }}
              placeholder="Why is this PR being taken from them? (e.g. no progress on vendor finalisation)"
              style={{ width: "100%", boxSizing: "border-box", marginTop: 6, border: "1.5px solid #cbd5e1", borderRadius: 10, padding: "10px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "vertical" }} />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 16 }}>
              <button onClick={() => { setReassignModal(null); setReassignComment(""); }} style={{ border: "none", borderRadius: 9, padding: "10px 18px", fontSize: "var(--hz-text-md)", fontWeight: 700, background: "#f1f5f9", color: "var(--hz-ink-2)", cursor: "pointer", fontFamily: "inherit" }}>Cancel</button>
              <button onClick={() => allocatePr(old, reassignModal.username, reassignComment.trim())} disabled={allocBusy === old.id || !reassignComment.trim()}
                style={{ border: "none", borderRadius: 9, padding: "10px 18px", fontSize: "var(--hz-text-md)", fontWeight: 700, color: "var(--hz-on-dark)", fontFamily: "inherit",
                  background: reassignComment.trim() ? "#4338ca" : "#cbd5e1", cursor: reassignComment.trim() && allocBusy !== old.id ? "pointer" : "not-allowed" }}>
                {allocBusy === old.id ? "Saving…" : reassignModal.username ? "Reassign & add comment" : "Remove & add comment"}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {closureReqModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.55)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 310, padding: 16 }}>
          <div style={{ background: "#fff", borderRadius: 18, width: 520, maxWidth: "100%", padding: 24, boxShadow: "0 30px 80px rgba(0,0,0,.3)" }} role="dialog" aria-label="Request manual closure">
            <div style={{ fontWeight: 800, fontSize: "var(--hz-text-xl)", color: "var(--hz-ink)" }}>Close PR #{closureReqModal.id} manually</div>
            <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginTop: 4, marginBottom: 14 }}>
              {closureReqModal.materialRequired} · {closureReqModal.projectName}. The VP must approve before the PR is closed.
            </div>
            <label style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)" }}>Reason for closing <span style={{ color: "#ef4444" }}>*</span></label>
            <textarea autoFocus value={closureReason} onChange={e => setClosureReason(e.target.value)} rows={4} maxLength={1000}
              placeholder="Why is this PR being closed without the normal delivery flow? This is saved in the PR's remarks."
              style={{ width: "100%", boxSizing: "border-box", marginTop: 6, border: "1.5px solid #cbd5e1", borderRadius: 10, padding: "10px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "vertical" }} />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 16 }}>
              <button onClick={() => { setClosureReqModal(null); setClosureReason(""); }} style={{ border: "none", borderRadius: 9, padding: "10px 18px", fontSize: "var(--hz-text-md)", fontWeight: 700, background: "#f1f5f9", color: "var(--hz-ink-2)", cursor: "pointer", fontFamily: "inherit" }}>Cancel</button>
              <button onClick={submitClosureRequest} disabled={closureBusy || !closureReason.trim()}
                style={{ border: "none", borderRadius: 9, padding: "10px 18px", fontSize: "var(--hz-text-md)", fontWeight: 700, color: "var(--hz-on-dark)", fontFamily: "inherit",
                  background: closureReason.trim() ? "#0f766e" : "#cbd5e1", cursor: closureReason.trim() && !closureBusy ? "pointer" : "not-allowed" }}>
                {closureBusy ? "Sending…" : "Send for VP approval"}
              </button>
            </div>
          </div>
        </div>
      )}

      {closuresModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.55)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 16 }} onClick={() => setClosuresModal(false)}>
          <div onClick={e => e.stopPropagation()} role="dialog" aria-label="Closure approvals"
            style={{ background: "#fff", borderRadius: 20, width: 880, maxWidth: "100%", maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "0 40px 100px rgba(0,0,0,.28)", overflow: "hidden" }}>
            <div style={{ padding: "20px 24px", borderBottom: "1px solid #f1f5f9", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: "var(--hz-text-xl)", color: "var(--hz-ink)" }}>Closure Approvals</div>
                <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-muted)", marginTop: 2 }}>{pendingClosures.length} manual closure request{pendingClosures.length === 1 ? "" : "s"} waiting</div>
              </div>
              <button onClick={() => setClosuresModal(false)} aria-label="Close" style={{ background: "#f1f5f9", border: "none", width: 34, height: 34, borderRadius: 10, cursor: "pointer", fontSize: "var(--hz-text-xl)" }}>✕</button>
            </div>
            <div style={{ overflowY: "auto", padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
              {closuresLoading ? <div style={{ color: "var(--hz-muted)" }}>Loading…</div>
                : pendingClosures.length === 0 ? <div style={{ textAlign: "center", color: "var(--hz-muted)", padding: 36 }}>No closure requests pending.</div>
                : pendingClosures.map(c => (
                  <div key={c.id} style={{ border: "1px solid #e2e8f0", borderRadius: 14, padding: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)" }}>#{c.id} · {c.materialRequired}</div>
                        <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginTop: 2 }}>{c.projectName} · raised by {c.raisedBy}{c.boqNo ? ` · BOQ ${c.boqNo}` : ""}</div>
                      </div>
                      <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-muted)", textAlign: "right" }}>Requested by <b>{c.closureRequestedBy || "Admin"}</b><br />{c.closureRequestedAt ? fmtDateTime(c.closureRequestedAt) : ""}</div>
                    </div>
                    <div style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 10, padding: "10px 12px", marginTop: 12, fontSize: "var(--hz-text-md)", color: "#78350f", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                      <b>Reason: </b>{c.closureReason}
                    </div>
                    <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
                      <textarea value={closureComment[c.id] || ""} onChange={e => setClosureComment(m => ({ ...m, [c.id]: e.target.value }))} rows={2} placeholder="Comment (optional)…"
                        style={{ flex: 1, minWidth: 220, border: "1.5px solid #e2e8f0", borderRadius: 9, padding: "8px 10px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "none" }} />
                      <ApproveBtn onClick={() => decideClosure(c.id, true)} disabled={!!closureActing} title="Approve & close" />
                      <RejectBtn onClick={() => decideClosure(c.id, false)} disabled={!!closureActing} title="Reject" />
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {pendingDocsModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.55)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300 }} className="modal-overlay" onClick={() => setPendingDocsModal(false)}>
          <div style={{ background: "#fff", borderRadius: 24, width: "96%", maxWidth: 1040, maxHeight: "92vh", display: "flex", flexDirection: "column", boxShadow: "0 40px 100px rgba(0,0,0,.28)", overflow: "hidden", animation: "slideUp .2s ease" }} className="modal-box" onClick={e => e.stopPropagation()}>
            {/* Header */}
            <div style={{ padding: "22px 28px 16px", borderBottom: "1px solid #f1f5f9" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                <div>
                  <div style={{ fontFamily: "var(--hz-font-display)", fontWeight: 700, fontSize: "var(--hz-text-xl)", color: "var(--hz-ink)", letterSpacing: "-0.2px" }}>Document Approvals</div>
                  <div style={{ fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)", marginTop: 2 }}>{countPendingDocItems(pendingDocs)} document{countPendingDocItems(pendingDocs) !== 1 ? "s" : ""} pending · sorted by latest request</div>
                </div>
                <button onClick={() => setPendingDocsModal(false)} style={{ background: "#f1f5f9", border: "none", color: "var(--hz-ink)", width: 34, height: 34, borderRadius: 10, cursor: "pointer", fontSize: "var(--hz-text-xl)", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
              </div>
              {/* Search */}
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)", pointerEvents: "none" }}>🔍</span>
                <input
                  autoFocus
                  placeholder="Search by project, doc number, vendor, material…"
                  value={docApprovalSearch}
                  onChange={e => setDocApprovalSearch(e.target.value)}
                  style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "10px 12px 10px 34px", fontSize: "var(--hz-text-lg)", fontFamily: "inherit", outline: "none", color: "var(--hz-ink)", boxSizing: "border-box" }}
                />
                {docApprovalSearch && (
                  <button onClick={() => setDocApprovalSearch("")} style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "var(--hz-ink)", cursor: "pointer", fontSize: "var(--hz-text-lg)", padding: 0 }}>✕</button>
                )}
              </div>
            </div>
            <div style={{ overflowY: "auto", flex: 1, padding: "16px 28px" }}>
              {pendingDocsLoading ? (
                <div style={{ textAlign: "center", padding: 60, color: "var(--hz-ink)" }}>Loading…</div>
              ) : (() => {
                const q = docApprovalSearch.trim().toLowerCase();
                const sorted = [...pendingDocs].sort((a, b) => new Date(b.updatedAt || b.timestamp || 0) - new Date(a.updatedAt || a.timestamp || 0));
                const filtered = q ? sorted.filter(d =>
                  (d.docNumber || "").toLowerCase().includes(q) ||
                  (d.projectName || "").toLowerCase().includes(q) ||
                  (d.vendor || "").toLowerCase().includes(q) ||
                  (d.materialRequired || "").toLowerCase().includes(q) ||
                  (d.raisedBy || "").toLowerCase().includes(q)
                ) : sorted;
                if (filtered.length === 0) return (
                  <div style={{ textAlign: "center", padding: 60, color: "var(--hz-ink)", fontSize: "var(--hz-text-lg)" }}>
                    {q ? `No results for "${docApprovalSearch}"` : "No documents pending approval"}
                  </div>
                );
                return filtered.map((doc, docIdx) => {
                const typeBg   = doc.pwjType === "PO" ? "#1d4ed8" : doc.pwjType === "WO" ? "#92400e" : "#166534";
                const typeName = doc.pwjType === "PO" ? "Purchase Order" : doc.pwjType === "WO" ? "Work Order" : "Job Order";
                const reqDate  = doc.updatedAt || doc.timestamp;
                const relTime  = reqDate ? (() => {
                  const diff = Date.now() - new Date(reqDate).getTime();
                  const m = Math.floor(diff / 60000);
                  if (m < 1)  return "just now";
                  if (m < 60) return `${m}m ago`;
                  const h = Math.floor(m / 60);
                  if (h < 24) return `${h}h ago`;
                  return `${Math.floor(h / 24)}d ago`;
                })() : "";

                // Detect multi-vendor entry
                let multiDocs = null;
                try { const pd = JSON.parse(doc.docData || "{}"); if (pd.multiVendor && Array.isArray(pd.docs)) multiDocs = pd.docs; } catch {}

                if (multiDocs) {
                  const pendingSubDocs = multiDocs.map((sd, i) => ({ ...sd, idx: i })).filter(sd => sd.docStatus === "PENDING_VP_APPROVAL");
                  return (
                    <div key={doc.id} style={{ background: "#fafbfe", border: "1px solid #e2e8f0", borderRadius: 14, marginBottom: 14, overflow: "hidden" }}>
                      <div style={{ background: "#f8fafc", padding: "14px 22px", borderBottom: "1px solid #e2e8f0", display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ width: 24, height: 24, borderRadius: "50%", background: "#1e3a5f", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>#{docIdx + 1}</span>
                        <span style={{ background: typeBg, color: "var(--hz-on-dark)", borderRadius: 6, padding: "3px 10px", fontWeight: 800, fontSize: "var(--hz-text-md)" }}>{doc.pwjType}</span>
                        <span style={{ fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)" }}>{doc.docNumber}</span>
                        <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>· {doc.projectName}</span>
                        {relTime && <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", marginLeft: 2 }}>· {relTime}</span>}
                        <span style={{ marginLeft: "auto", background: "#eff6ff", color: "#1d4ed8", borderRadius: 6, padding: "3px 10px", fontSize: "var(--hz-text-md)", fontWeight: 700 }}>
                          {pendingSubDocs.length}/{multiDocs.length} vendor POs pending
                        </span>
                      </div>
                      <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", padding: "8px 22px", borderBottom: "1px solid #f1f5f9" }}>{doc.materialRequired}</div>
                      {pendingSubDocs.map(subDoc => {
                        const commentKey = `${doc.id}_${subDoc.idx}`;
                        return (
                          <div key={subDoc.idx} style={{ padding: "14px 22px", borderBottom: "1px solid #f8fafc" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                              <div>
                                <span style={{ fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)" }}>Vendor {subDoc.idx + 1}: {subDoc.vendor}</span>
                                <span style={{ fontSize: "var(--hz-text-md)", color: "#92400e", marginLeft: 8, fontWeight: 600 }}>⏳ Awaiting Approval</span>
                              </div>
                              <button onClick={() => { openDocModal(doc); setDocViewIndex(subDoc.idx); }}
                                style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 8, padding: "7px 14px", fontSize: "var(--hz-text-md)", fontWeight: 600, cursor: "pointer", color: "var(--hz-ink)", fontFamily: "inherit" }}>
                                👁 Preview
                              </button>
                            </div>
                            <textarea
                              rows={2}
                              placeholder="Comments (optional) — pricing concerns, revision needed…"
                              value={vpCommentMap[commentKey] || ""}
                              onChange={ev => setVpCommentMap(m => ({ ...m, [commentKey]: ev.target.value }))}
                              style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "9px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "vertical", outline: "none", background: "#fff", color: "var(--hz-ink)", boxSizing: "border-box", marginBottom: 8 }}
                            />
                            <div style={{ display: "flex", gap: 8 }}>
                              <ApproveBtn onClick={() => handleSubDocApprove(doc.id, subDoc.idx)} title="Approve" size="lg" />
                              <RejectBtn onClick={() => handleSubDocReject(doc.id, subDoc.idx)} title="Not approved" size="lg" />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                }

                return (
                  <div key={doc.id} style={{ background: "#fafbfe", border: "1px solid #e2e8f0", borderRadius: 14, padding: "18px 22px", marginBottom: 14 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                          <span style={{ width: 24, height: 24, borderRadius: "50%", background: "#1e3a5f", color: "var(--hz-on-dark)", fontSize: "var(--hz-text-sm)", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>#{docIdx + 1}</span>
                          <span style={{ background: typeBg, color: "var(--hz-on-dark)", borderRadius: 6, padding: "3px 10px", fontWeight: 800, fontSize: "var(--hz-text-md)" }}>{doc.pwjType}</span>
                          <span style={{ fontWeight: 700, fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)" }}>{doc.docNumber}</span>
                          <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>· {typeName}</span>
                          {relTime && <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>· {relTime}</span>}
                        </div>
                        <div style={{ fontSize: "var(--hz-text-lg)", color: "var(--hz-ink)", fontWeight: 600, marginBottom: 3 }}>{doc.materialRequired}</div>
                        <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>{doc.projectName} · Vendor: <strong>{doc.vendor}</strong></div>
                        {doc.quantity && <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", marginTop: 3 }}>Qty: {doc.quantity} {doc.unit} · Raised by: {doc.raisedBy}</div>}
                      </div>
                      <button onClick={() => openDocModal(doc)} style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 8, padding: "8px 16px", fontSize: "var(--hz-text-md)", fontWeight: 600, cursor: "pointer", color: "var(--hz-ink)", fontFamily: "inherit", marginLeft: 16, flexShrink: 0 }}>
                        👁 Preview
                      </button>
                    </div>
                    <div style={{ marginBottom: 10 }}>
                      <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 600, color: "var(--hz-ink)", marginBottom: 5, textTransform: "uppercase", letterSpacing: ".04em" }}>Comments / Notes (optional)</div>
                      <textarea
                        rows={2}
                        placeholder="Add comments for Procurement — e.g. pricing concerns, revision needed, approved as-is…"
                        value={vpCommentMap[doc.id] || ""}
                        onChange={ev => setVpCommentMap(m => ({ ...m, [doc.id]: ev.target.value }))}
                        style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "9px 12px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", resize: "vertical", outline: "none", background: "#fff", color: "var(--hz-ink)", boxSizing: "border-box" }}
                      />
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <ApproveBtn onClick={() => handleDocApprove(doc.id)} title="Approve" size="lg" />
                      <RejectBtn onClick={() => handleDocReject(doc.id)} title="Not approved" size="lg" />
                    </div>
                  </div>
                );
              });
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ─── MANAGE USERS MODAL ─── */}
      {userMgmtModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(2,8,23,.6)", backdropFilter: "blur(10px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200 }} className="modal-overlay" onClick={() => setUserMgmtModal(false)}>
          <div style={{ background: "#fff", borderRadius: 20, width: "96%", maxWidth: 900, maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "0 32px 80px rgba(0,0,0,.25)", overflow: "hidden", animation: "slideUp .2s ease" }} className="modal-box" onClick={e => e.stopPropagation()}>

            {/* ── Header ── */}
            <div style={{ background: "linear-gradient(135deg,#0f172a 0%,#1e3a5f 100%)", padding: "24px 32px", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <div style={{ fontSize: "var(--hz-text-xl)", fontWeight: 800, color: "var(--hz-on-dark)", letterSpacing: "-0.3px" }}>Manage Users</div>
                <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginTop: 3 }}>{visibleUsers.length} team member{visibleUsers.length !== 1 ? "s" : ""} · Happizo CloudDesk</div>
              </div>
              <button onClick={() => setUserMgmtModal(false)}
                style={{ background: "rgba(255,255,255,.1)", border: "1px solid rgba(255,255,255,.15)", color: "var(--hz-on-dark)", width: 36, height: 36, borderRadius: 10, cursor: "pointer", fontSize: "var(--hz-text-xl)", display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 1 }}>×</button>
            </div>

            {/* ── Add user form ── */}
            <div style={{ padding: "20px 32px", borderBottom: "1px solid #f1f5f9", background: "#f8fafc", flexShrink: 0 }}>
              <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 1, marginBottom: 12 }}>Add New Member</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr 1fr 1fr 1fr auto", gap: 10, alignItems: "flex-end" }}>
                {[["Full Name","fullName","text"],["Username","username","text"],["Password","password","password"],["Email","email","email"],["Phone","phone","tel"],["Designation","designation","text"]].map(([label, key, type]) => (
                  <div key={key}>
                    <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", marginBottom: 5 }}>{label}</div>
                    <input type={type} placeholder={label} value={newUserForm[key]}
                      onChange={e => setNewUserForm(f => ({ ...f, [key]: e.target.value }))}
                      style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "8px 10px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", boxSizing: "border-box", background: "#fff", color: "var(--hz-ink)" }} />
                  </div>
                ))}
                <div>
                  <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", marginBottom: 5 }}>Role</div>
                  <select value={newUserForm.role} onChange={e => setNewUserForm(f => ({ ...f, role: e.target.value }))}
                    style={{ width: "100%", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "8px 10px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", background: "#fff", color: "var(--hz-ink)", cursor: "pointer" }}>
                    <option value="ENGINEER">Engineer</option>
                    <option value="PROCUREMENT">Procurement</option>
                    <option value="ADMIN">Admin</option>
                    <option value="VP">VP</option>
                    <option value="OH">OH</option>
                    <option value="CEO">CEO</option>
                    <option value="PROJECT_MANAGER">Project Manager</option>
                    <option value="PROCUREMENT_ENGINEER">Procurement Engineer</option>
                    <option value="COSTING_PLANNING_ENGINEER">Costing & Planning Engineer</option>
                    <option value="BILLING_ENGINEER">Billing Engineer</option>
                    <option value="OFFICE_STAFF">Office Staff</option>
                  </select>
                </div>
                <div style={{ paddingTop: 16 }}>
                  <button onClick={submitNewUser}
                    style={{ background: "linear-gradient(135deg,#1e3a5f,#2563eb)", border: "none", borderRadius: 8, padding: "8px 20px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap", height: 36 }}>
                    + Add
                  </button>
                </div>
              </div>
            </div>

            {/* ── Table header ── */}
            <div style={{ display: "grid", gridTemplateColumns: "48px 2fr 1fr 1.2fr 100px 120px", gap: 0, padding: "10px 32px", background: "#f8fafc", borderBottom: "1.5px solid #e2e8f0", flexShrink: 0 }}>
              {["", "Member", "Role", "Contact", "Joined", "Actions"].map((h, i) => (
                <div key={i} style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8 }}>{h}</div>
              ))}
            </div>

            {/* ── Users list ── */}
            <div style={{ overflowY: "auto", flex: 1 }}>
              {userMgmtLoading ? (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: 60, color: "var(--hz-ink-2)", gap: 10 }}>
                  <div style={{ width: 20, height: 20, borderRadius: "50%", border: "2px solid #e2e8f0", borderTopColor: "#6366f1", animation: "acct-spin 0.7s linear infinite" }} />
                  Loading members…
                </div>
              ) : visibleUsers.map((u) => {
                const AVATAR_GRAD = {
                  VP:          "linear-gradient(135deg,#f59e0b,#d97706)",
                  ADMIN:       "linear-gradient(135deg,#8b5cf6,#7c3aed)",
                  PROCUREMENT: "linear-gradient(135deg,#10b981,#059669)",
                  ENGINEER:    "linear-gradient(135deg,#3b82f6,#2563eb)",
                  CEO:         "linear-gradient(135deg,#ef4444,#dc2626)",
                  OH:          "linear-gradient(135deg,#ec4899,#be185d)",
                };
                const rm = ROLE_META[u.role] || { label: u.role, color: "var(--hz-ink-2)", bg: "#f1f5f9" };
                const isSelf = u.id === user.id;
                const canRemove = !isSelf && (isVP || u.role !== "VP");
                const initials = (u.fullName || u.username).split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase();
                const inp = { border: "1px solid transparent", borderRadius: 6, padding: "3px 7px", background: "transparent", outline: "none", fontFamily: "inherit", cursor: "text" };
                return (
                  <div key={u.id}
                    style={{ display: "grid", gridTemplateColumns: "48px 2fr 1fr 1.2fr 100px 120px", gap: 0, alignItems: "center", padding: "14px 32px", borderBottom: "1px solid #f1f5f9", transition: "background .12s" }}
                    onMouseEnter={e => e.currentTarget.style.background = "#f8faff"}
                    onMouseLeave={e => e.currentTarget.style.background = ""}>

                    {/* Avatar */}
                    <div style={{ width: 38, height: 38, borderRadius: "50%", background: AVATAR_GRAD[u.role] || "#94a3b8", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--hz-on-dark)", fontWeight: 800, fontSize: "var(--hz-text-md)", flexShrink: 0, boxShadow: "0 2px 8px rgba(0,0,0,.15)" }}>
                      {initials}
                    </div>

                    {/* Name + username */}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <input type="text" defaultValue={u.fullName || ""} placeholder="Full name"
                          onBlur={async e => {
                            const val = e.target.value.trim();
                            if (!val || val === (u.fullName || "")) return;
                            const r = await api.updateUserName(u.id, val);
                            if (r.success) { setAllUsers(prev => prev.map(x => x.id === u.id ? { ...x, fullName: val } : x)); showToast("Name updated ✅"); }
                            else showToast(r.message || "Failed", "error");
                          }}
                          style={{ ...inp, fontWeight: 600, fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", width: "auto", maxWidth: 180 }}
                          onFocus={e => { e.currentTarget.style.border = "1px solid #bfdbfe"; e.currentTarget.style.background = "#eff6ff"; }}
                          onBlurCapture={e => { e.currentTarget.style.border = "1px solid transparent"; e.currentTarget.style.background = "transparent"; }} />
                        {isSelf && <span style={{ fontSize: "var(--hz-text-xs)", fontWeight: 700, background: "#dbeafe", color: "#1d4ed8", borderRadius: 20, padding: "2px 8px", whiteSpace: "nowrap" }}>You</span>}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 2, marginTop: 2 }}>
                        <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>@</span>
                        <input type="text" defaultValue={u.username || ""} placeholder="username"
                          onBlur={async e => {
                            const val = e.target.value.trim();
                            if (!val || val === (u.username || "")) return;
                            const r = await api.updateUsername(u.id, val);
                            if (r.success) { setAllUsers(prev => prev.map(x => x.id === u.id ? { ...x, username: val } : x)); showToast("Username updated ✅"); }
                            else { showToast(r.message || "Failed", "error"); e.target.value = u.username || ""; }
                          }}
                          style={{ ...inp, fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", width: 120 }}
                          onFocus={e => { e.currentTarget.style.border = "1px solid #bfdbfe"; e.currentTarget.style.background = "#eff6ff"; e.currentTarget.style.color = "#0f172a"; }}
                          onBlurCapture={e => { e.currentTarget.style.border = "1px solid transparent"; e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "#64748b"; }} />
                      </div>
                    </div>

                    {/* Designation / Role */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      {u.designation ? (
                        <input type="text" defaultValue={u.designation}
                          onBlur={async e => {
                            const val = e.target.value.trim();
                            if (val === (u.designation || "")) return;
                            const r = await api.updateUserDesignation(u.id, val || null);
                            if (r.success) { setAllUsers(prev => prev.map(x => x.id === u.id ? { ...x, designation: val || null } : x)); showToast("Designation updated ✅"); }
                            else showToast(r.message || "Failed", "error");
                          }}
                          style={{ border: "1px solid transparent", borderRadius: 6, padding: "3px 7px", background: "transparent", outline: "none", fontFamily: "inherit", cursor: "text", fontSize: "var(--hz-text-md)", fontWeight: 600, color: "var(--hz-ink)", width: "100%", maxWidth: 200 }}
                          onFocus={e => { e.currentTarget.style.border = "1px solid #bfdbfe"; e.currentTarget.style.background = "#eff6ff"; }}
                          onBlurCapture={e => { e.currentTarget.style.border = "1px solid transparent"; e.currentTarget.style.background = "transparent"; }} />
                      ) : (
                        <>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "var(--hz-text-sm)", fontWeight: 600, borderRadius: 20, padding: "4px 12px", background: rm.bg, color: rm.color, whiteSpace: "nowrap" }}>
                            <span style={{ width: 6, height: 6, borderRadius: "50%", background: rm.color }} />
                            {rm.label}
                          </span>
                          {isAdmin && (
                            <input type="text" placeholder="Add designation…"
                              onBlur={async e => {
                                const val = e.target.value.trim();
                                if (!val) return;
                                const r = await api.updateUserDesignation(u.id, val);
                                if (r.success) { setAllUsers(prev => prev.map(x => x.id === u.id ? { ...x, designation: val } : x)); showToast("Designation set ✅"); e.target.value = ""; }
                                else showToast(r.message || "Failed", "error");
                              }}
                              style={{ border: "1px solid transparent", borderRadius: 6, padding: "2px 7px", background: "transparent", outline: "none", fontFamily: "inherit", cursor: "text", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", width: "100%", maxWidth: 200 }}
                              onFocus={e => { e.currentTarget.style.border = "1px solid #bfdbfe"; e.currentTarget.style.background = "#eff6ff"; e.currentTarget.style.color = "#0f172a"; }}
                              onBlurCapture={e => { e.currentTarget.style.border = "1px solid transparent"; e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "#64748b"; }} />
                          )}
                        </>
                      )}
                    </div>

                    {/* Contact */}
                    <div style={{ minWidth: 0 }}>
                      {u.email && <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.email}</div>}
                      <input type="tel" defaultValue={u.phone || ""} placeholder="Add phone"
                        onBlur={async e => {
                          const val = e.target.value.trim();
                          if (val === (u.phone || "")) return;
                          const r = await api.updateUserPhone(u.id, val || null);
                          if (r.success) { setAllUsers(prev => prev.map(x => x.id === u.id ? { ...x, phone: val || null } : x)); showToast("Phone updated ✅"); }
                          else showToast(r.message || "Failed", "error");
                        }}
                        style={{ ...inp, fontSize: "var(--hz-text-sm)", color: u.phone ? "var(--hz-ink-2)" : "#cbd5e1", marginTop: 2, width: "100%", maxWidth: 140 }}
                        onFocus={e => { e.currentTarget.style.border = "1px solid #bfdbfe"; e.currentTarget.style.background = "#eff6ff"; e.currentTarget.style.color = "#0f172a"; }}
                        onBlurCapture={e => { e.currentTarget.style.border = "1px solid transparent"; e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = u.phone ? "#475569" : "#cbd5e1"; }} />
                    </div>

                    {/* Joined */}
                    <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>{fmtDate(u.createdAt)}</div>

                    {/* Actions */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                      {isAdmin && (
                        <button onClick={() => { setPwdModal({ id: u.id, username: u.username }); setNewPwd(""); }}
                          style={{ background: "#f5f3ff", border: "none", color: "#7c3aed", cursor: "pointer", fontSize: "var(--hz-text-sm)", fontWeight: 700, padding: "5px 10px", borderRadius: 7, fontFamily: "inherit", whiteSpace: "nowrap", transition: "background .12s" }}
                          onMouseEnter={e => e.currentTarget.style.background = "#ede9fe"}
                          onMouseLeave={e => e.currentTarget.style.background = "#f5f3ff"}>
                          🔑 Pwd
                        </button>
                      )}
                      {canRemove && (
                        <DeleteBtn onClick={() => deactivateUser(u.id, u.username)} title={`Remove ${u.fullName}`} />
                      )}
                    </div>

                  </div>
                );
              })}
            </div>

          </div>
        </div>
      )}

      {/* ─── CHANGE PASSWORD MODAL (Admin only) ─── */}
      {pwdModal && (
        <div style={s.overlay} onClick={() => { setPwdModal(null); setNewPwd(""); }}>
          <div style={s.modalBox(400)} onClick={e => e.stopPropagation()}>
            <div style={s.mHeader}>
              <div>
                <div style={s.mTitle}>Change Password</div>
                <div style={s.mSub}>User: <strong>{pwdModal.username}</strong></div>
              </div>
              <button style={s.closeBtn} onClick={() => { setPwdModal(null); setNewPwd(""); }}>✕</button>
            </div>
            <div style={s.mBody}>
              <div style={s.formGroup}>
                <label style={s.label}>New Password</label>
                <input
                  type="password"
                  value={newPwd}
                  onChange={e => setNewPwd(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && submitChangePassword()}
                  placeholder="Enter new password"
                  style={s.input}
                  autoFocus
                />
              </div>
            </div>
            <div style={{ padding: "14px 24px", borderTop: "1px solid #e2e8f0", display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button onClick={() => { setPwdModal(null); setNewPwd(""); }}
                style={{ background: "none", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "9px 22px", color: "var(--hz-ink-2)", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer" }}>
                Cancel
              </button>
              <button onClick={submitChangePassword} disabled={pwdLoading}
                style={{ background: "linear-gradient(135deg,#7c3aed,#8b5cf6)", border: "none", borderRadius: 10, padding: "9px 24px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", opacity: pwdLoading ? .7 : 1 }}>
                {pwdLoading ? "Saving…" : "🔑 Update Password"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── VIEW VENDOR MODAL ─── */}
      {/* ─── MULTI-ENTRY FLOATING BAR ─── */}
      {selectedIds.size > 0 && (
        <div style={{ position: "fixed", bottom: 28, left: "50%", transform: "translateX(-50%)", zIndex: 500, background: "linear-gradient(135deg,#0f172a,#1e3a5f)", borderRadius: 14, padding: "12px 20px", display: "flex", alignItems: "center", gap: 14, boxShadow: "0 8px 32px rgba(0,0,0,.35)" }}>
          <span style={{ color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)" }}>{selectedIds.size} {selectedIds.size === 1 ? "entry" : "entries"} selected</span>
          {(isAdmin || isProcurement) && entries.filter(x => selectedIds.has(x.id)).every(canProc) && (
            <button onClick={async () => {
                setGenDocItemVendors({}); setGenDocApplyAll(""); setGenDocVendors([""]); setGenDocPwjType("PO");
                try { const r = await api.getApprovedVendors(); if (r.success) setApprovedVendors(r.data); } catch {}
                setGenDocModal(true);
              }}
              style={{ background: "linear-gradient(135deg,#2563eb,#0ea5e9)", border: "none", borderRadius: 9, padding: "8px 18px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-sm)", cursor: "pointer", fontFamily: "inherit" }}>
              📄 Generate PO / WO / JO
            </button>
          )}
          <button onClick={() => setSelectedIds(new Set())}
            style={{ background: "rgba(255,255,255,.12)", border: "none", borderRadius: 8, padding: "7px 12px", color: "var(--hz-ink-2)", fontWeight: 600, fontSize: "var(--hz-text-sm)", cursor: "pointer", fontFamily: "inherit" }}>
            Clear
          </button>
        </div>
      )}

      {/* ─── GEN DOC MODAL (per-item vendor assignment) ─── */}
      {genDocModal && (() => {
        const selected = entries.filter(e => selectedIds.has(e.id));
        // Count unique vendor groups for the summary
        const vendorGroups = {};
        for (const e of selected) {
          const v = (genDocItemVendors[e.id] || "").trim();
          if (v) { if (!vendorGroups[v]) vendorGroups[v] = 0; vendorGroups[v]++; }
        }
        const docCount = Object.keys(vendorGroups).length;
        const chosen = genDocVendors.map(v => (v || "").trim());
        const isMultiGen = genDocVendors.length > 1;
        const allAssigned = isMultiGen
          ? chosen.every(Boolean) && new Set(chosen).size === chosen.length
          : !!chosen[0];
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", zIndex: 600, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
            className="modal-overlay" onClick={() => setGenDocModal(false)}>
            <div style={{ background: "#fff", borderRadius: 18, width: "100%", maxWidth: 620, maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "0 24px 64px rgba(0,0,0,.22)", overflow: "hidden" }}
              className="modal-box" onClick={e => e.stopPropagation()}>

              {/* Header */}
              <div style={{ background: "linear-gradient(135deg,#1a6ab1,#2563eb)", padding: "18px 24px", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
                <div>
                  <div style={{ fontSize: "var(--hz-text-lg)", fontWeight: 800, color: "var(--hz-on-dark)" }}>📄 Generate Document(s)</div>
                  <div style={{ fontSize: "var(--hz-text-sm)", color: "rgba(255,255,255,.7)", marginTop: 2 }}>{selected.length} {selected.length === 1 ? "item" : "items"} selected</div>
                </div>
                <button onClick={() => setGenDocModal(false)} style={{ background: "rgba(255,255,255,.15)", border: "none", borderRadius: 8, width: 32, height: 32, color: "var(--hz-on-dark)", fontSize: "var(--hz-text-xl)", cursor: "pointer" }}>✕</button>
              </div>

              <div style={{ overflowY: "auto", flex: 1, padding: "20px 24px" }}>
                {/* Doc Type */}
                <div style={{ marginBottom: 18 }}>
                  <label style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8, display: "block", marginBottom: 8 }}>Doc Type</label>
                  <div style={{ display: "flex", gap: 10 }}>
                    {["PO","WO","JO"].map(t => (
                      <button key={t} onClick={() => setGenDocPwjType(t)}
                        style={{ flex: 1, padding: "10px 0", border: `2px solid ${genDocPwjType === t ? "#2563eb" : "#e2e8f0"}`, borderRadius: 10, background: genDocPwjType === t ? "#eff6ff" : "#f8fafc", color: genDocPwjType === t ? "#1d4ed8" : "var(--hz-muted)", fontWeight: 800, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>
                        {t}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Vendor selection — one vendor applies to every item; add more for a multi-vendor entry */}
                <div style={{ marginBottom: 18, background: "#f8fafc", borderRadius: 10, padding: "12px 14px", border: "1px solid #e2e8f0" }}>
                  <label style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.8, display: "block", marginBottom: 8 }}>
                    {isMultiGen ? "Vendors" : "Vendor"} <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0, color: "var(--hz-ink-2)" }}>— {isMultiGen ? `one ${genDocPwjType} per vendor, each with all ${selected.length} item(s)` : `applies to all ${selected.length} item(s)`}</span>
                  </label>
                  {genDocVendors.map((gv, vi) => (
                    <div key={vi} style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                      <select value={gv}
                        onChange={ev => {
                          const val = ev.target.value;
                          setGenDocVendors(list => list.map((x, i) => i === vi ? val : x));
                          if (vi === 0) setGenDocApplyAll(val);
                          if (genDocVendors.length === 1) { const map = {}; selected.forEach(e => { map[e.id] = val; }); setGenDocItemVendors(map); }
                        }}
                        style={{ flex: 1, border: `1.5px solid ${gv ? "#86efac" : "#e2e8f0"}`, borderRadius: 8, padding: "9px 10px", fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", background: gv ? "#f0fdf4" : "#fff" }}>
                        <option value="">— Select vendor {genDocVendors.length > 1 ? vi + 1 : ""}—</option>
                        {approvedVendors.filter(v => v.name === gv || !chosen.includes(v.name)).map(v => <option key={v.id} value={v.name}>{v.name}</option>)}
                      </select>
                      {genDocVendors.length > 1 && (
                        <button type="button" onClick={() => setGenDocVendors(list => list.filter((_, i) => i !== vi))} aria-label="Remove vendor"
                          style={{ background: "#fee2e2", border: "none", borderRadius: 8, padding: "6px 12px", cursor: "pointer", color: "#ef4444", fontWeight: 700, fontSize: "var(--hz-text-lg)", lineHeight: 1 }}>×</button>
                      )}
                    </div>
                  ))}
                  <button type="button" onClick={() => setGenDocVendors(list => [...list, ""])}
                    style={{ background: "#eff6ff", border: "1.5px solid #bfdbfe", borderRadius: 8, padding: "6px 16px", cursor: "pointer", color: "#1d4ed8", fontWeight: 700, fontSize: "var(--hz-text-md)", fontFamily: "inherit" }}>
                    + Add Vendor
                  </button>
                  {isMultiGen && <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)", marginTop: 8 }}>Quantities start blank in each vendor's document — split the items between vendors there.</div>}
                </div>

                {/* Summary */}
                {allAssigned && (isMultiGen || docCount > 0) && (
                  <div style={{ background: "#f0fdf4", border: "1.5px solid #86efac", borderRadius: 10, padding: "10px 14px", fontSize: "var(--hz-text-md)", color: "#166534", fontWeight: 600 }}>
                    ✅ {isMultiGen ? `${chosen.length} ${genDocPwjType}s will be created in one entry — ` : `1 ${genDocPwjType} will be created for `}<strong>{isMultiGen ? chosen.join(", ") : chosen[0]}</strong>{isMultiGen ? ` — ${selected.length} line item(s) each` : ` with ${selected.length} line item(s)`}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div style={{ padding: "14px 24px", borderTop: "1px solid #e2e8f0", display: "flex", gap: 10, justifyContent: "flex-end", flexShrink: 0 }}>
                <button onClick={() => setGenDocModal(false)} style={{ background: "#f1f5f9", border: "1px solid #e2e8f0", borderRadius: 8, padding: "9px 18px", color: "var(--hz-ink-2)", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit" }}>Cancel</button>
                <button onClick={submitGenDoc} disabled={genDocSaving || !allAssigned}
                  style={{ background: allAssigned ? "linear-gradient(135deg,#1a6ab1,#2563eb)" : "#e2e8f0", border: "none", borderRadius: 8, padding: "9px 20px", color: allAssigned ? "var(--hz-on-dark)" : "var(--hz-faint)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: allAssigned ? "pointer" : "default", fontFamily: "inherit" }}>
                  {genDocSaving ? "Creating…" : "Create & Open Doc"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {viewVendor && (() => {
        const vv = viewVendor;
        const statusColor = vv.status === "APPROVED" ? "#16a34a" : vv.status === "REJECTED" ? "#dc2626" : "#d97706";
        const statusBg    = vv.status === "APPROVED" ? "#dcfce7"  : vv.status === "REJECTED" ? "#fee2e2"  : "#fef9c3";
        const Row = ({ label, value }) => value ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: ".04em" }}>{label}</div>
            <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", fontWeight: 500, wordBreak: "break-word" }}>{value}</div>
          </div>
        ) : null;
        const DocLink = ({ label, url }) => (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: ".04em" }}>{label}</div>
            {url
              ? <a href={`${BACKEND_BASE}${url}`} target="_blank" rel="noreferrer"
                  style={{ display: "inline-flex", alignItems: "center", gap: 5, background: "#f0f7ff", border: "1px solid #bfdbfe", borderRadius: 7, padding: "5px 12px", color: "#1a6ab1", fontSize: "var(--hz-text-sm)", fontWeight: 600, textDecoration: "none", width: "fit-content" }}>
                  📎 View Document
                </a>
              : <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)" }}>Not uploaded</span>
            }
          </div>
        );
        const SectionHead = ({ icon, title }) => (
          <div style={{ gridColumn: "1/-1", display: "flex", alignItems: "center", gap: 8, padding: "10px 0 6px", borderBottom: "1.5px solid #e2eaf5", marginTop: 8 }}>
            <span style={{ fontSize: "var(--hz-text-md)" }}>{icon}</span>
            <span style={{ fontWeight: 700, fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)" }}>{title}</span>
          </div>
        );
        let contacts = [];
        try { contacts = vv.contacts ? JSON.parse(vv.contacts) : []; } catch(_) {}
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.55)", zIndex: 600, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
            onClick={() => setViewVendor(null)}>
            <div style={{ background: "#fff", borderRadius: 18, width: "100%", maxWidth: 720, maxHeight: "90vh", overflow: "hidden", display: "flex", flexDirection: "column", boxShadow: "0 24px 64px rgba(0,0,0,.22)" }}
              onClick={e => e.stopPropagation()}>
              {/* Header */}
              <div style={{ background: "linear-gradient(135deg,#1a6ab1,#2563eb)", padding: "20px 28px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div>
                  <div style={{ fontSize: "var(--hz-text-xl)", fontWeight: 800, color: "var(--hz-on-dark)" }}>{vv.name}</div>
                  <div style={{ fontSize: "var(--hz-text-sm)", color: "rgba(255,255,255,.75)", marginTop: 3 }}>
                    {vv.category || "—"} {vv.vendorCode ? `· Code: ${vv.vendorCode}` : ""}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <span style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, background: statusBg, color: statusColor, borderRadius: 20, padding: "4px 14px" }}>{vv.status || "PENDING"}</span>
                  <button onClick={() => setViewVendor(null)}
                    style={{ background: "rgba(255,255,255,.15)", border: "none", borderRadius: 8, width: 32, height: 32, color: "var(--hz-on-dark)", fontSize: "var(--hz-text-xl)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>✕</button>
                </div>
              </div>
              {/* Body */}
              <div style={{ overflowY: "auto", padding: "20px 28px 28px", display: "flex", flexDirection: "column", gap: 4 }}>
                {/* Vendor Details */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 24px" }}>
                  <SectionHead icon="🏢" title="Vendor Details" />
                  <Row label="Vendor Name"    value={vv.name} />
                  <Row label="Company Type"   value={vv.companyType} />
                  <Row label="Vendor Type"    value={vv.vendorType} />
                  <Row label="Category"       value={vv.category} />
                  <Row label="Tags"           value={vv.tags} />
                  <Row label="Ratings"        value={vv.ratings ? `${"★".repeat(Math.round(vv.ratings))} (${vv.ratings})` : null} />
                  <Row label="Empanel Date"   value={vv.empanelDate} />
                  <Row label="Joining Date"   value={vv.joiningDate} />
                  <DocLink label="Vendor Portfolio Doc" url={vv.vendorDocUrl} />
                </div>
                {/* Vendor Profile */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 24px", marginTop: 8 }}>
                  <SectionHead icon="👤" title="Vendor Profile" />
                  <Row label="Contact Person" value={vv.contactPerson} />
                  <Row label="Phone"          value={vv.phoneNumber} />
                  <Row label="Email"          value={vv.email} />
                  <Row label="Website"        value={vv.website} />
                  <Row label="Vendor Code"    value={vv.vendorCode} />
                  <Row label="Currency"       value={vv.currency} />
                  <Row label="Language"       value={vv.language} />
                  <SectionHead icon="📍" title="Address" />
                  <Row label="Country"   value={vv.country} />
                  <Row label="State"     value={vv.state} />
                  <Row label="City"      value={vv.city} />
                  <Row label="Zip Code"  value={vv.zipCode} />
                  {vv.street && <div style={{ gridColumn: "1/-1" }}><Row label="Street" value={vv.street} /></div>}
                </div>
                {/* Contacts */}
                {contacts.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <SectionHead icon="📇" title="Additional Contacts" />
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                      {contacts.map((c, i) => (
                        <div key={i} style={{ background: "#f8fafc", borderRadius: 8, padding: "10px 14px", display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "6px 16px" }}>
                          <Row label="Name"  value={c.name} />
                          <Row label="Phone" value={c.phone} />
                          <Row label="Email" value={c.email} />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {/* Statutory Details — always shown */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 24px", marginTop: 8 }}>
                  <SectionHead icon="📄" title="Statutory Details" />
                  <Row label="GST Number"  value={vv.gstNumber} />
                  <DocLink label="GST Certificate" url={vv.gstDocUrl} />
                  <Row label="TAN Number"  value={vv.tanNumber} />
                  <DocLink label="TAN Document" url={vv.tanDocUrl} />
                  <Row label="PAN Number"  value={vv.panNumber} />
                  <DocLink label="PAN Document" url={vv.panDocUrl} />
                  <Row label="MSME Registered" value={vv.msmeNumber === "MSME-REGISTERED" ? "Yes" : vv.msmeNumber ? "Yes" : "No"} />
                  <DocLink label="MSME Certificate" url={vv.msmeDocUrl} />
                </div>
                {/* Bank Details — always shown */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 24px", marginTop: 8 }}>
                  <SectionHead icon="🏦" title="Bank Details" />
                  <Row label="Bank Name"       value={vv.bankName} />
                  <Row label="Account Number"  value={vv.accountNumber} />
                  <Row label="IFSC Code"       value={vv.ifscCode} />
                  {vv.bankDetails && <div style={{ gridColumn: "1/-1" }}><Row label="Bank Details" value={vv.bankDetails} /></div>}
                  <Row label="Payment Terms"   value={vv.paymentDetails} />
                  <Row label="Delivery Terms"  value={vv.deliveryTerms} />
                  <DocLink label="Bank Passbook" url={vv.bankDocUrl} />
                </div>
                {/* Policies */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 24px", marginTop: 8 }}>
                  <SectionHead icon="📋" title="Vendor Policies" />
                  <Row label="Max Return Days"            value={vv.maximumReturnDays != null ? String(vv.maximumReturnDays) : null} />
                  <Row label="Return Fees"                value={vv.returnFees} />
                  <Row label="Vendor Pays Return Shipping" value={vv.vendorPaysReturnShipping ? "Yes" : null} />
                  <div style={{ gridColumn: "1/-1" }}>
                    <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: ".04em", marginBottom: 4 }}>Vendor Policies</div>
                    {vv.listVendorPolicies
                      ? <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8, padding: "10px 14px", fontFamily: "inherit", lineHeight: 1.7 }}>{vv.listVendorPolicies}</pre>
                      : <span style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)" }}>Not specified</span>}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}


      {/* ─── ADD VENDOR FULL PAGE ─── */}
      {addVendorPage && (isAdmin || isVP || isProcurement || isProcurementEngineer) && (() => {
        const avf = addVendorForm;
        const setF = (key, val) => setAddVendorForm(f => ({ ...f, [key]: val }));
        const inp = { border: "1.5px solid #dbe6f3", borderRadius: 8, padding: "9px 12px", fontSize: "var(--hz-text-md)", outline: "none", fontFamily: "inherit", background: "#fff", width: "100%", boxSizing: "border-box" };
        const sel = { ...inp };
        const lbl = { fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", marginBottom: 4, display: "block" };
        const fld = { display: "flex", flexDirection: "column" };
        const grid2 = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 };
        const grid3 = { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 14 };
        const sectionHead = (letter, title, color = "#1a6ab1") => (
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18, marginTop: 6 }}>
            <div style={{ width: 4, height: 22, borderRadius: 2, background: color, flexShrink: 0 }} />
            <div style={{ fontSize: "var(--hz-text-md)", fontWeight: 700, color: "var(--hz-ink)" }}>{title}</div>
          </div>
        );
        const subHead = (title) => <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 1, marginBottom: 10, marginTop: 18, paddingBottom: 6, borderBottom: "1px solid #e2eaf5" }}>{title}</div>;

        const autoVendorCode = () => "VND-" + Date.now().toString(36).toUpperCase();

        const submitDraft = async (resubmit = false) => {
          if (!avf.name.trim()) { showToast("Company name is required", "error"); return; }
          setAddVendorLoading(true);
          try {
            const body = {
              name: avf.name, companyType: avf.companyType, ratings: avf.ratings || 0,
              contactPerson: avf.contactPerson ? `${avf.salutation || ""} ${avf.contactPerson}`.trim() : "",
              email: avf.email, phoneNumber: avf.phoneNumber,
              spocName: avf.spocSameAsCustomer ? (avf.contactPerson ? `${avf.salutation || ""} ${avf.contactPerson}`.trim() : "") : avf.spocName,
              spocEmail: avf.spocSameAsCustomer ? avf.email : avf.spocEmail,
              spocPhone: avf.spocSameAsCustomer ? avf.phoneNumber : avf.spocPhone,
              contacts: avf.contacts,
              street: avf.street, city: avf.city, state: avf.state, zipCode: avf.zipCode, country: avf.country, branch: avf.branch,
              vendorCode: avf.vendorCode || autoVendorCode(), empanelDate: avf.empanelDate, vendorType: (avf.vendorType || []).join(","),
              vendorDocUrl: avf.portfolioDocUrl || null,
              website: avf.website,
              socialMedia: JSON.stringify(avf.socialMedia.filter(u => u.trim())),
              productServices: JSON.stringify(avf.productServices),
              paymentDetails: avf.paymentDetails, deliveryTerms: avf.deliveryTerms,
              gstNumber: avf.gstNumber, tanNumber: avf.tanNumber, panNumber: avf.panNumber,
              msmeNumber: avf.msmeRegistered === "Yes" ? "MSME-REGISTERED" : null,
              gstDocUrl: avf.gstDocUrl || null, msmeDocUrl: avf.msmeDocUrl || null, tanDocUrl: avf.tanDocUrl || null, panDocUrl: avf.panDocUrl || null,
              bankName: avf.bankName, accountNumber: avf.accountNumber, ifscCode: avf.ifscCode,
              bankDocUrl: avf.bankDocUrl || null,
              bankDetails: avf.bankName || avf.accountNumber || avf.ifscCode
                ? `${avf.bankName || ""}${avf.accountNumber ? " | A/C No: " + avf.accountNumber : ""}${avf.ifscCode ? " | IFSC: " + avf.ifscCode : ""}`
                : avf.bankDetails,
              ...(editVendorId ? {} : { status: "PENDING_APPROVAL" }),
            };
            if (editVendorId) {
              const r = await api.updateVendor(editVendorId, body);
              if (r.success) {
                let finalData = r.data;
                if (resubmit) {
                  const rs = await api.resubmitVendor(editVendorId);
                  if (rs.success) finalData = rs.data;
                  else { showToast(rs.message || "Failed to send for approval", "error"); return; }
                }
                showToast(resubmit ? "Vendor updated and sent for approval ✅" : "Vendor updated successfully ✅", "success");
                setAllVendorsStatus(a => a.map(x => x.id === editVendorId ? { ...x, ...finalData } : x));
                setPendingVendorCount(c => resubmit && editVendorStatus !== "PENDING_APPROVAL" ? c + 1 : c);
                setAddVendorPage(false);
                setEditVendorId(null); setEditVendorStatus(null);
              } else showToast(r.message || "Failed to update vendor", "error");
            } else {
              const r = await api.createVendor(body);
              if (r.success) {
                showToast("Vendor saved as draft — pending approval", "success");
                setAddVendorPage(false);
                loadVendorsTab();
              } else showToast(r.message || "Failed to save vendor", "error");
            }
          } catch { showToast("Network error", "error"); }
          finally { setAddVendorLoading(false); }
        };

        const NAV = [
          { id: "company",   icon: "🏢", label: "Company Details" },
          { id: "profile",   icon: "🏭", label: "Vendor Profile" },
          { id: "statutory", icon: "📋", label: "Statutory Details" },
          { id: "bank",      icon: "🏦", label: "Bank Details" },
        ];
        const scrollTo = (id) => document.getElementById("avs-" + id)?.scrollIntoView({ behavior: "smooth", block: "start" });

        const uploadDoc = async (file, loadingKey, urlKey) => {
          setF(loadingKey, true);
          const fd = new FormData(); fd.append("file", file);
          const r = await fetch(`${BACKEND_BASE}/api/v1/upload/document`, { method: "POST", body: fd }).then(x => x.json());
          if (r.success) setF(urlKey, r.data);
          setF(loadingKey, false);
        };

        const handleBankPassbook = async (file) => {
          // Step 1: upload image for display
          setF("bankDocUploading", true);
          try {
            const fd = new FormData(); fd.append("file", file);
            const up = await fetch(`${BACKEND_BASE}/api/v1/upload/image`, { method: "POST", body: fd }).then(x => x.json());
            if (up.success) setF("bankDocUrl", up.data);
          } catch { /* ignore — still proceed with OCR */ }
          setF("bankDocUploading", false);

          // Step 2: run OCR directly on the file
          setF("bankOcrLoading", true);
          try {
            const extracted = await ocrExtractBankFields(file, () => {});
            setAddVendorForm(f => ({
              ...f,
              bankOcrLoading: false,
              bankName:      extracted.bankName      || f.bankName,
              accountNumber: extracted.accountNumber || f.accountNumber,
              ifscCode:      extracted.ifscCode      || f.ifscCode,
              bankDetails:   extracted.bankDetails   || f.bankDetails,
            }));
            if (extracted.bankName || extracted.accountNumber || extracted.ifscCode) {
              showToast("Bank details extracted successfully", "success");
            } else {
              showToast("Could not extract data — please fill manually", "info");
            }
          } catch (err) {
            setF("bankOcrLoading", false);
            showToast("OCR failed: " + err.message, "error");
          }
        };

        const F = { fontFamily: "var(--hz-font)" };
        const inp2 = { border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "10px 14px", fontSize: "var(--hz-text-md)", outline: "none", ...F, background: "#fff", width: "100%", boxSizing: "border-box", color: "var(--hz-ink)", transition: "border-color .15s" };
        const lbl2 = { fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", letterSpacing: .8, textTransform: "uppercase", marginBottom: 5, display: "block", ...F };
        const fld2 = { display: "flex", flexDirection: "column" };
        const card = { background: "#fff", borderRadius: 16, padding: "28px 32px", marginBottom: 20, boxShadow: "0 1px 3px rgba(0,0,0,.06), 0 4px 16px rgba(0,0,0,.04)" };
        const secTitle = (icon, title, color) => (
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 22 }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: color + "18", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "var(--hz-text-xl)" }}>{icon}</div>
            <div style={{ fontSize: "var(--hz-text-lg)", fontWeight: 800, color: "var(--hz-ink)", ...F }}>{title}</div>
          </div>
        );
        const divider = (label) => <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 700, color: "var(--hz-ink-2)", letterSpacing: 1, textTransform: "uppercase", marginTop: 22, marginBottom: 14, display: "flex", alignItems: "center", gap: 10 }}><span>{label}</span><div style={{ flex: 1, height: 1, background: "#f1f5f9" }} /></div>;
        const attachBtn = (uploading, label = "📎 Attach") => ({
          display: "inline-flex", alignItems: "center", gap: 6, background: uploading ? "#f1f5f9" : "#eff6ff",
          border: "1.5px dashed #93c5fd", borderRadius: 8, padding: "7px 14px", cursor: uploading ? "default" : "pointer",
          fontSize: "var(--hz-text-sm)", color: "#2563eb", fontWeight: 700, whiteSpace: "nowrap", ...F,
        });

        return (
          <div style={{ position: "fixed", inset: 0, zIndex: 1200, display: "flex", flexDirection: "column", background: "#f8fafc", ...F }}>

            {/* ── Top header ── */}
            <div style={{ background: "#fff", borderBottom: "1px solid #e2e8f0", padding: "0 32px", height: 60, display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <div style={{ width: 8, height: 8, borderRadius: "50%", background: editVendorId ? "#3b82f6" : "#f59e0b" }} />
                <span style={{ fontSize: "var(--hz-text-md)", fontWeight: 800, color: "var(--hz-ink)", ...F }}>{editVendorId ? "Edit Vendor" : "New Vendor Registration"}</span>
                {!editVendorId && <span style={{ background: "#fef3c7", color: "#b45309", fontSize: "var(--hz-text-sm)", fontWeight: 700, borderRadius: 6, padding: "3px 10px", letterSpacing: .5, ...F }}>DRAFT</span>}
              </div>
              <button onClick={() => { setAddVendorPage(false); setEditVendorId(null); setEditVendorStatus(null); }} style={{ background: "none", border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "7px 16px", color: "var(--hz-ink-2)", fontWeight: 600, fontSize: "var(--hz-text-md)", cursor: "pointer", ...F }}>✕ {editVendorId ? "Cancel" : "Discard"}</button>
            </div>

            {/* ── Body: sidebar + content ── */}
            <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>

              {/* Left nav */}
              <div style={{ width: 220, background: "#fff", borderRight: "1px solid #e2e8f0", flexShrink: 0, padding: "24px 16px", display: "flex", flexDirection: "column", gap: 4, overflowY: "auto" }}>
                <div style={{ fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "var(--hz-ink-2)", letterSpacing: 1.2, textTransform: "uppercase", marginBottom: 8, paddingLeft: 12, ...F }}>Sections</div>
                {NAV.map(n => (
                  <button key={n.id} onClick={() => scrollTo(n.id)}
                    style={{ display: "flex", alignItems: "center", gap: 10, border: "none", background: "none", borderRadius: 10, padding: "10px 14px", cursor: "pointer", textAlign: "left", width: "100%", ...F, fontSize: "var(--hz-text-md)", fontWeight: 600, color: "var(--hz-ink-2)", transition: "background .15s" }}
                    onMouseEnter={e => e.currentTarget.style.background = "#f1f5f9"}
                    onMouseLeave={e => e.currentTarget.style.background = "none"}>
                    <span style={{ fontSize: "var(--hz-text-lg)" }}>{n.icon}</span> {n.label}
                  </button>
                ))}
                <div style={{ flex: 1 }} />
                <div style={{ padding: "16px 14px", background: "#f8fafc", borderRadius: 10, marginTop: 8 }}>
                  <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", ...F, lineHeight: 1.6 }}>
                    {editVendorId ? "Changes will update the vendor record immediately." : <>Saved as <strong>Draft</strong>. Pending VP approval before vendor is activated.</>}
                  </div>
                </div>
              </div>

              {/* Content area */}
              <div style={{ flex: 1, overflowY: "auto", padding: "28px 36px 120px" }}>

              {/* ═══ SECTION A: COMPANY DETAILS ═══ */}
              <div id="avs-company" style={{ background: "#fff", borderRadius: 14, padding: "24px 28px", marginBottom: 20, boxShadow: "0 1px 6px rgba(0,0,0,.07)" }}>
                {sectionHead("A", "Company Details", "#1a6ab1")}

                {/* Company Name + Type + Rating */}
                <div style={{ ...grid2, gridTemplateColumns: "2fr 1fr", marginBottom: 14 }}>
                  <div style={fld}>
                    <label style={lbl}>Company Name *</label>
                    <input style={inp} placeholder="Enter company name" value={avf.name} onChange={e => setF("name", e.target.value)} />
                  </div>
                  <div style={fld}>
                    <label style={lbl}>Company Type</label>
                    <select style={sel} value={avf.companyType} onChange={e => setF("companyType", e.target.value)}>
                      <option value="">— Select —</option>
                      {["Proprietorship","Partnership","LLC","Pvt Ltd","Public Ltd","Individual"].map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                </div>

                {/* Star Rating */}
                <div style={{ ...fld, marginBottom: 18 }}>
                  <label style={lbl}>Rating</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    {[1,2,3,4,5].map(n => (
                      <span key={n} onClick={() => setF("ratings", n)} style={{ fontSize: "var(--hz-text-2xl)", cursor: "pointer", color: n <= avf.ratings ? "#f59e0b" : "#d1d5db", transition: "color .15s" }}>★</span>
                    ))}
                  </div>
                </div>

                {/* Product/Service Details */}
                {subHead("Product / Service Details")}
                {avf.productServices.map((ps, pi) => (
                  <div key={pi} style={{ display: "flex", gap: 12, alignItems: "flex-start", border: "1px solid #e2eaf5", borderRadius: 10, padding: "12px 14px", marginBottom: 10 }}>
                    {/* Category + Add Item */}
                    <div style={{ ...fld, width: 200, flexShrink: 0 }}>
                      <label style={lbl}>Category</label>
                      <select style={sel} value={ps.category}
                        onChange={e => setF("productServices", avf.productServices.map((x, i) => i === pi ? { ...x, category: e.target.value } : x))}>
                        <option value="">— Select —</option>
                        {["Civil","Electrical","Plumbing","HVAC","Finishing","Steel & Structural","Painting","Landscaping","Flooring","Roofing","IT/AV","Safety & Security","Furniture","Glass & Glazing","Other"].map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    {/* Items */}
                    <div style={{ ...fld, flex: 1 }}>
                      <label style={lbl}>Items / Products / Services</label>
                      {ps.items.map((item, ii) => (
                        <div key={ii} style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                          <input style={{ ...inp, flex: 1 }} placeholder={`Item ${ii + 1}`} value={item}
                            onChange={e => setF("productServices", avf.productServices.map((x, i) => i === pi ? { ...x, items: x.items.map((it, j) => j === ii ? e.target.value : it) } : x))} />
                          {ps.items.length > 1 && (
                            <button type="button" onClick={() => setF("productServices", avf.productServices.map((x, i) => i === pi ? { ...x, items: x.items.filter((_, j) => j !== ii) } : x))}
                              style={{ background: "#fee2e2", border: "none", borderRadius: 6, padding: "6px 10px", color: "var(--hz-danger)", cursor: "pointer", fontSize: "var(--hz-text-sm)" }}>✕</button>
                          )}
                        </div>
                      ))}
                    </div>
                    {/* Remove row */}
                    {avf.productServices.length > 1 && (
                      <button type="button" onClick={() => setF("productServices", avf.productServices.filter((_, i) => i !== pi))}
                        style={{ background: "#fee2e2", border: "none", borderRadius: 6, padding: "6px 10px", color: "var(--hz-danger)", cursor: "pointer", fontSize: "var(--hz-text-sm)", marginTop: 18, flexShrink: 0 }}>✕</button>
                    )}
                  </div>
                ))}
                <button type="button" onClick={() => setF("productServices", [...avf.productServices, { category: "", items: [""] }])}
                  style={{ background: "#f0fdf4", border: "1px dashed #86efac", borderRadius: 8, padding: "8px 16px", color: "#15803d", cursor: "pointer", fontSize: "var(--hz-text-md)", fontWeight: 600, fontFamily: "inherit", width: "100%" }}>+ Add Category</button>

                {/* Contact Details */}
                {subHead("Owner Details")}
                <div style={{ ...grid3, marginBottom: 14 }}>
                  <div style={fld}>
                    <label style={lbl}>Name</label>
                    <div style={{ display: "flex", gap: 6 }}>
                      <select value={avf.salutation} onChange={e => setF("salutation", e.target.value)}
                        style={{ ...inp, width: 80, flexShrink: 0 }}>
                        {["Mr.", "Mrs.", "Ms."].map(s => <option key={s} value={s}>{s}</option>)}
                      </select>
                      <input style={inp} value={avf.contactPerson} onChange={e => setF("contactPerson", e.target.value)} placeholder="Contact person name" />
                    </div>
                  </div>
                  <div style={fld}><label style={lbl}>Email</label><input style={inp} type="email" value={avf.email} onChange={e => setF("email", e.target.value)} placeholder="email@company.com" /></div>
                  <div style={fld}><label style={lbl}>Phone Number</label><input style={inp} value={avf.phoneNumber} onChange={e => setF("phoneNumber", e.target.value)} placeholder="+91 00000 00000" /></div>
                </div>

                {subHead("b) SPOC Details")}
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--hz-text-md)", color: "var(--hz-ink-2)", marginBottom: 12, cursor: "pointer" }}>
                  <input type="checkbox" checked={avf.spocSameAsCustomer}
                    onChange={e => {
                      const checked = e.target.checked;
                      setAddVendorForm(f => ({
                        ...f,
                        spocSameAsCustomer: checked,
                        spocName:  checked ? f.contactPerson : f.spocName,
                        spocEmail: checked ? f.email         : f.spocEmail,
                        spocPhone: checked ? f.phoneNumber   : f.spocPhone,
                      }));
                    }} />
                  Same as Owner Details
                </label>
                <div style={{ ...grid3, marginBottom: 14 }}>
                  <div style={fld}><label style={lbl}>SPOC Name</label><input style={{ ...inp, background: avf.spocSameAsCustomer ? "#f8fafc" : "#fff" }} value={avf.spocSameAsCustomer ? avf.contactPerson : avf.spocName} onChange={e => !avf.spocSameAsCustomer && setF("spocName", e.target.value)} readOnly={avf.spocSameAsCustomer} placeholder="SPOC name" /></div>
                  <div style={fld}><label style={lbl}>SPOC Email</label><input style={{ ...inp, background: avf.spocSameAsCustomer ? "#f8fafc" : "#fff" }} type="email" value={avf.spocSameAsCustomer ? avf.email : avf.spocEmail} onChange={e => !avf.spocSameAsCustomer && setF("spocEmail", e.target.value)} readOnly={avf.spocSameAsCustomer} placeholder="spoc@company.com" /></div>
                  <div style={fld}><label style={lbl}>SPOC Phone</label><input style={{ ...inp, background: avf.spocSameAsCustomer ? "#f8fafc" : "#fff" }} value={avf.spocSameAsCustomer ? avf.phoneNumber : avf.spocPhone} onChange={e => !avf.spocSameAsCustomer && setF("spocPhone", e.target.value)} readOnly={avf.spocSameAsCustomer} placeholder="+91 00000 00000" /></div>
                </div>

                {subHead("c) Additional Contacts")}
                {avf.contacts.map((c, ci) => (
                  <div key={ci} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr auto", gap: 8, marginBottom: 8, alignItems: "flex-end" }}>
                    <div style={fld}><label style={lbl}>Name</label><input style={inp} value={c.personName || ""} onChange={e => setF("contacts", avf.contacts.map((x, i) => i === ci ? { ...x, personName: e.target.value } : x))} placeholder="Name" /></div>
                    <div style={fld}><label style={lbl}>Email</label><input style={inp} value={c.email || ""} onChange={e => setF("contacts", avf.contacts.map((x, i) => i === ci ? { ...x, email: e.target.value } : x))} placeholder="Email" /></div>
                    <div style={fld}><label style={lbl}>Phone</label><input style={inp} value={c.contactNumber || ""} onChange={e => setF("contacts", avf.contacts.map((x, i) => i === ci ? { ...x, contactNumber: e.target.value } : x))} placeholder="Phone" /></div>
                    <button type="button" onClick={() => setF("contacts", avf.contacts.filter((_, i) => i !== ci))}
                      style={{ background: "#fee2e2", border: "none", borderRadius: 6, padding: "8px 10px", color: "var(--hz-danger)", cursor: "pointer", marginBottom: 0 }}>✕</button>
                  </div>
                ))}
                <button type="button" onClick={() => setF("contacts", [...avf.contacts, { personName: "", email: "", contactNumber: "" }])}
                  style={{ background: "#eff6ff", border: "1px dashed #93c5fd", borderRadius: 8, padding: "7px 14px", color: "#1d4ed8", cursor: "pointer", fontSize: "var(--hz-text-sm)", fontWeight: 600, fontFamily: "inherit" }}>+ Add Contact</button>

                {subHead("Registered Address")}
                <div style={{ ...grid2, marginBottom: 10 }}>
                  <div style={{ ...fld, gridColumn: "1/-1" }}><label style={lbl}>Street / Address</label><input style={inp} value={avf.street} onChange={e => setF("street", e.target.value)} placeholder="Street address" /></div>
                  <div style={fld}><label style={lbl}>City</label><input style={inp} value={avf.city} onChange={e => setF("city", e.target.value)} /></div>
                  <div style={fld}><label style={lbl}>State</label><input style={inp} value={avf.state} onChange={e => setF("state", e.target.value)} /></div>
                  <div style={fld}><label style={lbl}>ZIP Code</label><input style={inp} value={avf.zipCode} onChange={e => setF("zipCode", e.target.value)} /></div>
                  <div style={fld}><label style={lbl}>Country</label><input style={inp} value={avf.country} onChange={e => setF("country", e.target.value)} /></div>
                </div>
                <div style={fld}>
                  <label style={lbl}>Branch (if any)</label>
                  <input style={inp} value={avf.branch} onChange={e => setF("branch", e.target.value)} placeholder="Branch name or location" />
                </div>
              </div>

              {/* ═══ SECTION B: VENDOR PROFILE ═══ */}
              <div id="avs-profile" style={{ background: "#fff", borderRadius: 14, padding: "24px 28px", marginBottom: 20, boxShadow: "0 1px 6px rgba(0,0,0,.07)" }}>
                {sectionHead("B", "Vendor Profile", "#7c3aed")}

                <div style={{ ...grid3, marginBottom: 14 }}>
                  <div style={fld}>
                    <label style={lbl}>Vendor Code (Auto)</label>
                    <input style={{ ...inp, background: "#f8fafc" }} value={avf.vendorCode} onChange={e => setF("vendorCode", e.target.value)} placeholder="Auto-generated on save" />
                  </div>
                  <div style={fld}>
                    <label style={lbl}>Empanel Date</label>
                    <input style={inp} type="date" value={avf.empanelDate} onChange={e => setF("empanelDate", e.target.value)} />
                  </div>
                  <div style={fld}>
                    <label style={lbl}>Vendor Type</label>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
                      {[
                        { code: "MS", label: "MS" },
                        { code: "SC", label: "SC" },
                        { code: "LC", label: "LC" },
                      ].map(({ code, label }) => {
                        const selected = (avf.vendorType || []).includes(code);
                        return (
                          <button key={code} type="button"
                            onClick={() => setF("vendorType", selected
                              ? avf.vendorType.filter(t => t !== code)
                              : [...(avf.vendorType || []), code])}
                            style={{ border: `2px solid ${selected ? "#7c3aed" : "#dbe6f3"}`, borderRadius: 8, padding: "7px 14px", background: selected ? "#f5f3ff" : "#fff", color: selected ? "#7c3aed" : "var(--hz-muted)", fontWeight: selected ? 700 : 500, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", transition: "all .15s" }}>
                            {selected ? "✓ " : ""}{label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {subHead("Vendor Portfolio")}
                <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 16, flexWrap: "wrap" }}>
                  <span style={{ ...lbl, marginBottom: 0 }}>Portfolio Document</span>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#f5f3ff", border: "1px dashed #a78bfa", borderRadius: 8, padding: "7px 14px", cursor: "pointer", fontSize: "var(--hz-text-md)", color: "#7c3aed", fontWeight: 600 }}>
                    {avf.portfolioDocUploading ? "⏳ Uploading…" : "📁 Attach"}
                    <input type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" style={{ display: "none" }}
                      disabled={avf.portfolioDocUploading}
                      onChange={async e => {
                        const file = e.target.files[0]; if (!file) return;
                        setF("portfolioDocUploading", true);
                        const fd = new FormData(); fd.append("file", file);
                        const r = await fetch(`${BACKEND_BASE}/api/v1/upload/document`, { method: "POST", body: fd }).then(x => x.json());
                        if (r.success) setF("portfolioDocUrl", r.data);
                        setF("portfolioDocUploading", false);
                        e.target.value = "";
                      }} />
                  </label>
                  {avf.portfolioDocUrl && (
                    <div style={{ display: "flex", alignItems: "center", gap: 6, background: "#f1f5f9", borderRadius: 8, padding: "6px 12px", fontSize: "var(--hz-text-md)" }}>
                      <a href={BACKEND_BASE + avf.portfolioDocUrl} target="_blank" rel="noreferrer"
                        style={{ color: "#7c3aed", fontWeight: 600, textDecoration: "none" }}>
                        📄 {avf.portfolioDocUrl.split("/").pop()}
                      </a>
                      <button type="button" onClick={() => setF("portfolioDocUrl", "")}
                        style={{ background: "none", border: "none", color: "var(--hz-danger)", cursor: "pointer", fontSize: "var(--hz-text-md)", padding: 0 }}>✕</button>
                    </div>
                  )}
                </div>

                <div style={{ ...fld, marginBottom: 12 }}>
                  <label style={lbl}>Website</label>
                  <input style={inp} value={avf.website} onChange={e => setF("website", e.target.value)} placeholder="https://www.company.com" />
                </div>

                <label style={lbl}>Social Media Pages</label>
                {avf.socialMedia.map((url, si) => (
                  <div key={si} style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                    <input style={{ ...inp, flex: 1 }} value={url} onChange={e => setF("socialMedia", avf.socialMedia.map((u, i) => i === si ? e.target.value : u))} placeholder="https://linkedin.com/company/..." />
                    {avf.socialMedia.length > 1 && (
                      <button type="button" onClick={() => setF("socialMedia", avf.socialMedia.filter((_, i) => i !== si))}
                        style={{ background: "#fee2e2", border: "none", borderRadius: 6, padding: "6px 10px", color: "var(--hz-danger)", cursor: "pointer" }}>✕</button>
                    )}
                  </div>
                ))}
                <button type="button" onClick={() => setF("socialMedia", [...avf.socialMedia, ""])}
                  style={{ background: "#eff6ff", border: "1px dashed #93c5fd", borderRadius: 8, padding: "7px 14px", color: "#1d4ed8", cursor: "pointer", fontSize: "var(--hz-text-sm)", fontWeight: 600, fontFamily: "inherit", marginBottom: 16 }}>+ Add Social Media</button>

                <div style={{ ...fld, marginBottom: 6 }}>
                  <label style={lbl}>Catalogues / Documents</label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 8, background: "#f0fdf4", border: "1px dashed #86efac", borderRadius: 8, padding: "8px 16px", cursor: "pointer", fontSize: "var(--hz-text-md)", color: "#15803d", fontWeight: 600, alignSelf: "flex-start" }}>
                    📎 Attach Catalogue
                    <input type="file" multiple accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" style={{ display: "none" }}
                      onChange={async e => {
                        const files = Array.from(e.target.files);
                        for (const file of files) {
                          const fd = new FormData(); fd.append("file", file);
                          const r = await fetch(`${BACKEND_BASE}/api/v1/upload/document`, { method: "POST", body: fd }).then(x => x.json());
                          if (r.success) setF("catalogues", [...avf.catalogues, r.data]);
                        }
                        e.target.value = "";
                      }} />
                  </label>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                    {avf.catalogues.map((url, ci) => (
                      <div key={ci} style={{ display: "flex", alignItems: "center", gap: 6, background: "#f1f5f9", borderRadius: 6, padding: "4px 10px", fontSize: "var(--hz-text-sm)" }}>
                        <span>📄 {url.split("/").pop()}</span>
                        <button type="button" onClick={() => setF("catalogues", avf.catalogues.filter((_, i) => i !== ci))}
                          style={{ background: "none", border: "none", color: "var(--hz-danger)", cursor: "pointer", fontSize: "var(--hz-text-md)", padding: 0 }}>✕</button>
                      </div>
                    ))}
                  </div>
                </div>

                {subHead("Payment & Delivery Terms")}
                <div style={{ ...grid2, marginBottom: 0 }}>
                  <div style={fld}>
                    <label style={lbl}>Payment Terms</label>
                    <textarea style={{ ...inp, minHeight: 80, resize: "vertical" }} value={avf.paymentDetails} onChange={e => setF("paymentDetails", e.target.value)} placeholder="e.g. 30% advance, 70% on delivery" />
                  </div>
                  <div style={fld}>
                    <label style={lbl}>Delivery Terms</label>
                    <textarea style={{ ...inp, minHeight: 80, resize: "vertical" }} value={avf.deliveryTerms} onChange={e => setF("deliveryTerms", e.target.value)} placeholder="e.g. Within 7 working days from PO date" />
                  </div>
                </div>
              </div>

              {/* ═══ SECTION C: STATUTORY DETAILS ═══ */}
              <div id="avs-statutory" style={{ background: "#fff", borderRadius: 14, padding: "24px 28px", marginBottom: 20, boxShadow: "0 1px 6px rgba(0,0,0,.07)" }}>
                {sectionHead("C", "Statutory Details", "#0d9488")}
                {[
                  { label: "GST Number", key: "gstNumber", docKey: "gstDocUrl", uploadKey: "gstDocUploading", placeholder: "22AAAAA0000A1Z5", maxLen: 15 },
                  { label: "TAN Number", key: "tanNumber", docKey: "tanDocUrl", uploadKey: "tanDocUploading", placeholder: "AAAA99999A", maxLen: 10 },
                  { label: "PAN Number", key: "panNumber", docKey: "panDocUrl", uploadKey: "panDocUploading", placeholder: "AAAAA9999A", maxLen: 10 },
                ].map(({ label, key, docKey, uploadKey, placeholder, maxLen }) => (
                  <div key={key} style={{ border: "1px solid #e2eaf5", borderRadius: 10, padding: "12px 14px", marginBottom: 10 }}>
                    <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
                      <div style={{ ...fld, flex: 1, minWidth: 180 }}>
                        <label style={lbl}>{label}</label>
                        <input style={inp} value={avf[key]} onChange={e => setF(key, e.target.value.toUpperCase())} placeholder={placeholder} maxLength={maxLen} />
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, paddingBottom: 1 }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#f0fdfa", border: "1px dashed #5eead4", borderRadius: 8, padding: "7px 14px", cursor: "pointer", fontSize: "var(--hz-text-sm)", color: "#0d9488", fontWeight: 600, whiteSpace: "nowrap" }}>
                          {avf[uploadKey] ? "🔍 Reading…" : "📎 Attach & Scan"}
                          <input type="file" accept=".jpg,.jpeg,.png,.pdf" style={{ display: "none" }}
                            disabled={avf[uploadKey]}
                            onChange={async e => {
                              const file = e.target.files[0]; if (!file) return;
                              setF(uploadKey, true);
                              try {
                                // Upload file for storage
                                const fd = new FormData(); fd.append("file", file);
                                const r = await fetch(`${BACKEND_BASE}/api/v1/upload/document`, { method: "POST", body: fd }).then(x => x.json());
                                if (r.success) setF(docKey, r.data);
                                // Run OCR to extract number from image
                                if (file.type.startsWith("image/") || file.type === "application/pdf") {
                                  const extracted = await ocrExtractStatutoryField(file, key);
                                  if (extracted) {
                                    setF(key, extracted);
                                    showToast(`${label} extracted: ${extracted}`, "success");
                                  } else {
                                    showToast(`Could not read ${label} — enter manually`, "info");
                                  }
                                }
                              } catch { showToast("Scan failed — enter manually", "error"); }
                              finally { setF(uploadKey, false); e.target.value = ""; }
                            }} />
                        </label>
                        {avf[docKey] && (
                          <div style={{ display: "flex", alignItems: "center", gap: 6, background: "#f1f5f9", borderRadius: 8, padding: "5px 10px", fontSize: "var(--hz-text-sm)" }}>
                            <a href={BACKEND_BASE + avf[docKey]} target="_blank" rel="noreferrer"
                              style={{ color: "#0d9488", fontWeight: 600, textDecoration: "none" }}>📄 {avf[docKey].split("/").pop()}</a>
                            <button type="button" onClick={() => setF(docKey, "")}
                              style={{ background: "none", border: "none", color: "var(--hz-danger)", cursor: "pointer", fontSize: "var(--hz-text-md)", padding: 0 }}>✕</button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}

                {/* MSME — Yes/No + attachment */}
                <div style={{ border: "1px solid #e2eaf5", borderRadius: 10, padding: "12px 14px", marginBottom: 10 }}>
                  <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                    <div style={{ ...fld, flex: 1, minWidth: 180 }}>
                      <label style={lbl}>MSME Registered?</label>
                      <div style={{ display: "flex", gap: 8, marginTop: 2 }}>
                        {["Yes", "No"].map(opt => (
                          <button key={opt} type="button"
                            onClick={() => setF("msmeRegistered", opt)}
                            style={{ border: `2px solid ${avf.msmeRegistered === opt ? "#0d9488" : "#e2eaf5"}`, borderRadius: 8, padding: "7px 22px", background: avf.msmeRegistered === opt ? "#f0fdfa" : "#fff", color: avf.msmeRegistered === opt ? "#0d9488" : "var(--hz-muted)", fontWeight: avf.msmeRegistered === opt ? 700 : 500, fontSize: "var(--hz-text-md)", cursor: "pointer", fontFamily: "inherit", transition: "all .15s" }}>
                            {avf.msmeRegistered === opt ? "✓ " : ""}{opt}
                          </button>
                        ))}
                      </div>
                    </div>
                    {avf.msmeRegistered === "Yes" && (
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#f0fdfa", border: "1px dashed #5eead4", borderRadius: 8, padding: "7px 14px", cursor: "pointer", fontSize: "var(--hz-text-sm)", color: "#0d9488", fontWeight: 600, whiteSpace: "nowrap" }}>
                          {avf.msmeDocUploading ? "⏳ Uploading…" : "📎 Attach Certificate"}
                          <input type="file" accept=".jpg,.jpeg,.png,.pdf" style={{ display: "none" }}
                            disabled={avf.msmeDocUploading}
                            onChange={async e => {
                              const file = e.target.files[0]; if (!file) return;
                              setF("msmeDocUploading", true);
                              try {
                                const fd = new FormData(); fd.append("file", file);
                                const r = await fetch(`${BACKEND_BASE}/api/v1/upload/document`, { method: "POST", body: fd }).then(x => x.json());
                                if (r.success) setF("msmeDocUrl", r.data);
                              } catch { showToast("Upload failed", "error"); }
                              finally { setF("msmeDocUploading", false); e.target.value = ""; }
                            }} />
                        </label>
                        {avf.msmeDocUrl && (
                          <div style={{ display: "flex", alignItems: "center", gap: 6, background: "#f1f5f9", borderRadius: 8, padding: "5px 10px", fontSize: "var(--hz-text-sm)" }}>
                            <a href={BACKEND_BASE + avf.msmeDocUrl} target="_blank" rel="noreferrer"
                              style={{ color: "#0d9488", fontWeight: 600, textDecoration: "none" }}>📄 {avf.msmeDocUrl.split("/").pop()}</a>
                            <button type="button" onClick={() => setF("msmeDocUrl", "")}
                              style={{ background: "none", border: "none", color: "var(--hz-danger)", cursor: "pointer", fontSize: "var(--hz-text-md)", padding: 0 }}>✕</button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* ═══ SECTION D: BANK DETAILS ═══ */}
              <div id="avs-bank" style={{ background: "#fff", borderRadius: 14, padding: "24px 28px", marginBottom: 20, boxShadow: "0 1px 6px rgba(0,0,0,.07)" }}>
                {sectionHead("D", "Bank Details", "#0d9488")}

                {/* Passbook upload + OCR */}
                <div style={{ display: "flex", gap: 20, alignItems: "flex-start", marginBottom: 20 }}>
                  <div style={{ flexShrink: 0 }}>
                    <div style={{ fontSize: "var(--hz-text-sm)", fontWeight: 600, color: "var(--hz-ink-2)", marginBottom: 8 }}>DOCUMENT REFERENCE</div>
                    <label style={{ display: "block", width: 130, height: 100, border: "2px dashed #93c5fd", borderRadius: 10, cursor: "pointer", overflow: "hidden", background: "#f8fafc", position: "relative" }}>
                      {avf.bankDocUrl
                        ? <img src={BACKEND_BASE + avf.bankDocUrl} alt="passbook" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        : <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: 4 }}>
                            <span style={{ fontSize: "var(--hz-text-2xl)" }}>🏦</span>
                            <span style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-ink-2)", fontWeight: 600, textAlign: "center" }}>Upload Passbook</span>
                          </div>
                      }
                      {(avf.bankDocUploading || avf.bankOcrLoading) && (
                        <div style={{ position: "absolute", inset: 0, background: "rgba(255,255,255,.85)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", fontSize: "var(--hz-text-sm)", color: "#1a6ab1", fontWeight: 700 }}>
                          {avf.bankDocUploading ? "⏳ Uploading…" : "🔍 Reading…"}
                        </div>
                      )}
                      <input type="file" accept="image/*,.pdf" style={{ display: "none" }}
                        onChange={async e => { const f = e.target.files[0]; if (f) { await handleBankPassbook(f); e.target.value = ""; } }} />
                    </label>
                    {avf.bankDocUrl && !avf.bankDocUploading && (
                      <DeleteBtn onClick={() => setF("bankDocUrl", "")} title="Remove" />
                    )}
                  </div>

                  <div style={{ flex: 1 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
                      <div style={fld}>
                        <label style={lbl}>Bank Name</label>
                        <input style={inp} value={avf.bankName} onChange={e => setF("bankName", e.target.value)} placeholder="Bank Name & Branch" />
                      </div>
                      <div style={fld}>
                        <label style={lbl}>Account Number</label>
                        <input style={inp} value={avf.accountNumber} onChange={e => setF("accountNumber", e.target.value)} placeholder="Account Number" />
                      </div>
                      <div style={fld}>
                        <label style={lbl}>IFSC Code</label>
                        <input style={inp} value={avf.ifscCode} onChange={e => setF("ifscCode", e.target.value.toUpperCase())} placeholder="IFSC Code" maxLength={11} />
                      </div>
                    </div>
                    <div style={fld}>
                      <label style={lbl}>Combined Bank Details (auto-filled)</label>
                      <textarea style={{ ...inp, minHeight: 70, resize: "vertical", background: "#f8fafc", color: "var(--hz-ink-2)" }}
                        value={avf.bankName || avf.accountNumber || avf.ifscCode
                          ? `${avf.bankName || ""}${avf.accountNumber ? " | A/C No: " + avf.accountNumber : ""}${avf.ifscCode ? " | IFSC: " + avf.ifscCode : ""}`
                          : avf.bankDetails}
                        readOnly placeholder="Bank Name | A/C No: … | IFSC: …" />
                    </div>
                  </div>
                </div>
              </div>

              </div>{/* end content area */}
            </div>{/* end body flex */}

            {/* ── Fixed bottom action bar ── */}
            <div style={{ background: "#fff", borderTop: "1px solid #e2e8f0", padding: "14px 32px", display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 12, flexShrink: 0 }}>
              <button onClick={() => { setAddVendorPage(false); setEditVendorId(null); setEditVendorStatus(null); }}
                style={{ background: "none", border: "1.5px solid #e2e8f0", borderRadius: 10, padding: "10px 24px", color: "var(--hz-ink-2)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", ...F }}>
                {editVendorId ? "Cancel" : "Discard"}
              </button>
              <button onClick={() => submitDraft(false)} disabled={addVendorLoading}
                style={{ background: "linear-gradient(135deg,#7c3aed,#8b5cf6)", border: "none", borderRadius: 10, padding: "10px 28px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", ...F, opacity: addVendorLoading ? .7 : 1 }}>
                {addVendorLoading ? "Saving…" : editVendorId ? "💾 Save Changes" : "💾 Save as Draft"}
              </button>
              {editVendorId && editVendorStatus !== "APPROVED" && (
                <button onClick={() => submitDraft(true)} disabled={addVendorLoading}
                  style={{ background: "linear-gradient(135deg,#16a34a,#22c55e)", border: "none", borderRadius: 10, padding: "10px 28px", color: "var(--hz-on-dark)", fontWeight: 700, fontSize: "var(--hz-text-md)", cursor: "pointer", ...F, opacity: addVendorLoading ? .7 : 1 }}>
                  {addVendorLoading ? "Saving…" : "📤 Send for Approval"}
                </button>
              )}
            </div>

          </div>
        );
      })()}

      {/* ─── SHARED UNIT DATALIST ─── */}
      <datalist id="unit-list">
        {UNITS.map(u => <option key={u} value={u} />)}
      </datalist>

      {/* ─── TOAST ─── */}
      {toast && <div style={s.toast(toast.type)}>{toast.msg}</div>}
    </>
  );
}
