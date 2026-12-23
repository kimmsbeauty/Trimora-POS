// src/pages/auto/theme.js
//
// Trimora Auto's tokens. They resolve to the same values as Trimora Pet
// (../pet/theme) so both modules look like one product. Names are unchanged so
// every existing screen keeps working.
import { BACKGROUND, FOREGROUND, CARD, PRIMARY, PRIMARY_FG, MUTED_FG, DESTRUCTIVE } from "../pet/theme";
export { FONT_BODY, FONT_HEADING } from "../pet/theme";

export var INK = BACKGROUND;         // page and field background
export var STEEL = CARD;             // panel background
export var CHROME = MUTED_FG;        // secondary text; with an alpha suffix, borders
export var SIGNAL = PRIMARY;         // primary action fill
export var ON_SIGNAL = PRIMARY_FG;   // text on a SIGNAL fill
export var SIGNAL_TEXT = "#8A6214";  // gold that stays readable as text on white
export var ALERT = DESTRUCTIVE;      // errors, destructive actions
export var PAPER = FOREGROUND;       // main text
