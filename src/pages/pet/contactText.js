// src/pages/pet/contactText.js
//
// Names and phone numbers pasted from WhatsApp, a contact card or a website often carry invisible characters
// (no-break spaces, left-to-right marks, zero-width spaces, tabs). They look right but break strict checks.
// Instead of refusing them, clean them: invisible and control characters become spaces, runs of whitespace
// collapse, the ends are trimmed. Mirrors public.pet_clean_text in migration 121, so the screen and the database
// agree on what gets stored.
var INVISIBLE = /[\u0000-\u001F\u007F-\u009F\u00A0\u1680\u180E\u2000-\u200F\u2028-\u202F\u205F-\u2064\u3000\uFEFF]/g;

export function cleanContactText(value) {
  return String(value == null ? "" : value).replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
}

export var MAX_CONTACT_NAME = 80;
export var MAX_CONTACT_NUMBER = 40;
