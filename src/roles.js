'use strict';
// Rollen (siehe docs/ROLLEN.md). Admin darf alles, die Turnierleitung alles außer ADMIN_ONLY;
// bei den Einstellungen nur die Felder in LEITUNG_SETTINGS. Zuschauer brauchen keine Anmeldung.
const ADMIN_ONLY = new Set(['regenTokens', 'importState', 'resetAll', 'resetGroup', 'resetFinals', 'demoSetup', 'demoPlay', 'logoUpload', 'logoReset']);
const LEITUNG_SETTINGS = new Set(['tickerMessage', 'autoCall', 'requireConfirm', 'beamerMode', 'beamerBoards', 'ton', 'tickerParts', 'matrixColor', 'matrixBg', 'matrixFinale']);

function allowed(role, action, body) {
  if (role === 'admin') return true;
  if (role !== 'leitung' || ADMIN_ONLY.has(action)) return false;
  if (action === 'settings') return Object.keys(body || {}).every((k) => LEITUNG_SETTINGS.has(k) || body[k] === undefined);
  return true;
}

module.exports = { ADMIN_ONLY, LEITUNG_SETTINGS, allowed };
