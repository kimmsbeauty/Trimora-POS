// src/pages/pet/extrasData.js
//
// Pure helpers for "extra services" on a boarding stay or a daycare visit (groom, nail clipping, anything in the
// service list). The database (migration 122) is the authority on prices, ownership and what can be removed;
// these give faster, friendlier feedback and work out how each extra is billed.
import { todayKey } from "./invoiceData";

// Boarding and daycare rates are the stay / visit itself, so only these categories can be added on top.
export var EXTRA_CATEGORIES = ["Grooming", "Add-on"];
export var MAX_EXTRA_QTY = 100;
export var MAX_EXTRA_NOTE = 200;

var ERROR_TEXT = {
  NOT_AUTHENTICATED: "Please sign in again.",
  STAY_NOT_FOUND: "That stay could not be found. Refresh and try again.",
  VISIT_NOT_FOUND: "That daycare visit could not be found. Refresh and try again.",
  EXTRA_SOURCE_CLOSED: "A cancelled stay or visit can't take extra services.",
  EXTRA_NOT_FOUND: "That service is no longer on the list. Refresh and try again.",
  EXTRA_BILLED_PAID: "This service is on an invoice that is already fully paid. Refund that invoice, or add the correction on a new invoice.",
  EXTRAS_BILL_WITH_MAIN: "The invoice isn't fully paid yet, so these services are added to it automatically.",
  NOTHING_TO_BILL: "There are no unbilled services to invoice.",
  SERVICE_NOT_FOUND: "That service isn't available. Pick a Grooming or Add-on service that is switched on.",
  SERVICE_SPECIES_MISMATCH: "That service isn't offered for this kind of pet.",
  INVALID_LINES: "Check the quantity: a whole number from 1 to 100.",
  INVALID_NOTES: "The note is too long (200 characters at most).",
  INVALID_SERVICE_DATE: "The date can't be in the future.",
  INVOICE_HAS_PENDING_MPESA: "An M-Pesa payment for this invoice is still waiting for the customer. Wait for it to finish, then try again.",
  EDIT_BELOW_PAID: "That would bring the invoice below what has already been paid.",
  INVALID_DISCOUNT: "The discount isn't valid. It can't be negative or more than the total.",
  SETTINGS_MISSING: "This business has no invoice settings yet. Contact support.",
  AMOUNT_TOO_LARGE: "That total is too large.",
};
export function extraErrorMessage(raw) {
  var text = String(raw || "");
  var codes = Object.keys(ERROR_TEXT);
  for (var i = 0; i < codes.length; i++) if (text.indexOf(codes[i]) !== -1) return ERROR_TEXT[codes[i]];
  if (text === "Network error") return "Couldn't reach the server. Check your connection and try again.";
  return "Something went wrong. Check your connection and try again.";
}

// Active Grooming / Add-on services that suit the pet, A to Z. `species` is the pet's species (optional).
export function extraServices(services, species) {
  return (services || []).filter(function (s) {
    if (!s || s.active === false || EXTRA_CATEGORIES.indexOf(s.category) === -1) return false;
    var list = s.species || [];
    return !list.length || !species || list.indexOf(species) !== -1;
  }).slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
}

export function lineTotal(x) { return (Number(x.quantity) || 0) * (Number(x.unit_price) || 0); }

function invoiceOf(x) {
  var l = x && x.pet_invoice_lines;
  if (Array.isArray(l)) l = l[0];
  var i = l && l.pet_invoices;
  if (Array.isArray(i)) i = i[0];
  return i || null;
}

// "unbilled": on no invoice (or only on a void / refunded one). "open": on an unpaid or part-paid invoice.
// "paid": on a fully paid invoice.
export function extraState(x) {
  var i = invoiceOf(x);
  if (!i || i.status === "void" || i.status === "refunded") return "unbilled";
  return i.status === "paid" ? "paid" : "open";
}
export function extraInvoiceNumber(x) { var i = invoiceOf(x); return i ? i.invoice_number : ""; }
export function canRemoveExtra(x) { return extraState(x) !== "paid"; }
export function unbilledExtras(extras) { return (extras || []).filter(function (x) { return extraState(x) === "unbilled"; }); }
export function extrasTotal(extras) { return (extras || []).reduce(function (sum, x) { return sum + lineTotal(x); }, 0); }

// Draft from the form -> "" when fine, otherwise a plain message.
export function validateExtra(d, now) {
  if (!d.service_id) return "Choose a service.";
  var q = Number(d.quantity);
  if (!isFinite(q) || Math.floor(q) !== q || q < 1 || q > MAX_EXTRA_QTY) return "Quantity must be a whole number from 1 to " + MAX_EXTRA_QTY + ".";
  if (d.performed_on && d.performed_on > todayKey(now)) return "The date can't be in the future.";
  if (String(d.note || "").length > MAX_EXTRA_NOTE) return "The note is too long (" + MAX_EXTRA_NOTE + " characters at most).";
  return "";
}

// What a bill shows for the extras: one line each, and the sum.
export function billableExtras(extras) { return unbilledExtras(extras).map(function (x) { return { id: x.id, description: x.description, quantity: x.quantity, unit_price: x.unit_price, total: lineTotal(x) }; }); }
