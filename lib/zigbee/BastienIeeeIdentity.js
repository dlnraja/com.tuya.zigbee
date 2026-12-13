'use strict';

/**
 * P2667 / P2694 - Bastien Developer Tools "Unknown Node" IEEE -> sacred couple map
 *
 * Homey Zigbee tools show Unknown when interview lost mfr/pid but the IEEE
 * was previously live-interviewed. Never invent new couples - only SSOT.
 *
 * Contre quoi (Bastien live 2026-09-21 + 2026-09-23 DevTools dump):
 * - [IEEE-REDACTED] -> axpdxqgu+TS0041 (P2630) - still Unknown Node #3
 * - [IEEE-REDACTED] -> stale ghost of old TS0042 (re-paired later)
 * - [IEEE-REDACTED] -> live dzwgk7e2+TS0042 Node #17 (P2693 tip >=1.0.69)
 * - [IEEE-REDACTED] -> fllyghyj+SNZB-02 (interview lost -> Unknown #14)
 * - [IEEE-REDACTED] -> vsxvaj9i+TS0043 OFF MESH (re-pair)
 * - [IEEE-REDACTED] -> NEED_INTERVIEW (do NOT invent couple)
 */

const NODE_COUPLES = Object.freeze({
  'prior-ts0041-unknown-live': {
    mfr: '_TZ3000_axpdxqgu',
    pid: 'TS0041',
    driver: 'button_wireless_1',
    patch: 'P2630',
    status: 'UNKNOWN_LIVE',
    action: 'Remove Unknown Node -> Apps -> Zigbee Bastien -> Wireless Button 1 (wake-tap while pairing)',
  },
  // Stale IEEE after Bastien re-paired TS0042 under a new IEEE (Node 17).
  'prior-ts0042-stale-ghost': {
    mfr: '_TZ3000_dzwgk7e2',
    pid: 'TS0042',
    driver: 'button_wireless_2',
    patch: 'P2636',
    status: 'STALE_GHOST',
    action: 'Remove orphan Unknown Node only - live remote is already Node 17 [IEEE-REDACTED]',
  },
  'prior-ts0042-ok-live': {
    mfr: '_TZ3000_dzwgk7e2',
    pid: 'TS0042',
    driver: 'button_wireless_2',
    patch: 'P2693',
    status: 'OK_LIVE',
    action: 'Update Bastien >=1.0.69 + Repair/re-pair near a HOBEIAN router; Flow Button pressed (not Zigbee canaux)',
  },
  'prior-snzb02-unknown-live': {
    mfr: '_TZ3000_fllyghyj',
    pid: 'SNZB-02',
    driver: 'climate_sensor',
    patch: 'P2666',
    status: 'UNKNOWN_LIVE',
    action: 'Remove Unknown Node -> Zigbee Bastien -> Climate Sensor (SNZB-02)',
  },
  'prior-ts0043-off-mesh': {
    mfr: '_TZ3000_vsxvaj9i',
    pid: 'TS0043',
    driver: 'button_wireless_3',
    patch: 'P2625',
    status: 'OFF_MESH',
    action: 'Hold any button 5-10s -> Zigbee Bastien -> Bouton sans fil 3 (NOT Homey Zigbee). Then Flow Button pressed.',
  },
  'prior-ts0004-ok-live': {
    mfr: '_TZ3000_ltt60asa',
    pid: 'TS0004',
    driver: 'switch_4gang',
    patch: 'P2634',
    status: 'OK_LIVE',
    action: 'Already OK as Eclairage salon - verify 4 channels',
  },
  'prior-snzb02-ok-live': {
    mfr: '_TZ3000_fllyghyj',
    pid: 'SNZB-02',
    driver: 'climate_sensor',
    patch: 'P2666',
    status: 'OK_LIVE',
    action: 'OK (Sous sol)',
  },
  'prior-snzb02-ok-live-2': {
    mfr: '_TZ3000_fllyghyj',
    pid: 'SNZB-02',
    driver: 'climate_sensor',
    patch: 'P2666',
    status: 'OK_LIVE',
    action: 'OK (chambre principal)',
  },
  'prior-ewelink-ok-live': {
    mfr: 'eWeLink',
    pid: 'CK-TLSR8656-SS5-01(7014)',
    driver: 'climate_sensor',
    patch: 'P2622',
    status: 'OK_LIVE',
    action: 'OK (salon/cuisine TH)',
  },
});

/** IEEE seen live as Unknown with no verified interview - never invent mfr+pid. */
const NEED_INTERVIEW_NODES = Object.freeze([
  18, // Node 18 2026-09-23 - near TS0042 OUI, identity unknown
]);

/**
 * P3590 privacy: the map is keyed by mesh node number (non-identifying), never by IEEE.
 * lookupBastienNode(3 | '3' | 'node-3') -> entry with its key, or null.
 * The legacy IEEE lookup names stay exported for callers, but the repo no longer stores any IEEE:
 * an address can never match, so they answer null / false. Runtime code never used this table.
 */
function nodeKey(node) {
  const s = String(node === undefined || node === null ? '' : node).trim().toLowerCase();
  if (/^\d+$/.test(s)) { return 'node-' + Number(s); }
  return s;
}

function lookupBastienNode(node) {
  const key = nodeKey(node);
  if (!key || !Object.prototype.hasOwnProperty.call(NODE_COUPLES, key)) { return null; }
  return { key, ...NODE_COUPLES[key] };
}

function lookupBastienPrior(name) {
  const key = 'prior-' + String(name || '').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(NODE_COUPLES, key)) { return null; }
  return { key, ...NODE_COUPLES[key] };
}

function isNeedInterviewNode(node) {
  const s = String(node === undefined || node === null ? '' : node).trim().toLowerCase().replace(/^node-/, '');
  return /^\d+$/.test(s) && NEED_INTERVIEW_NODES.includes(Number(s));
}

function normIeee(ieee) {
  return String(ieee || '')
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/gi, '')
    .replace(/(.{2})(?=.)/g, '$1:');
}

function lookupBastienIeee(_ieee) {
  return null;
}

function isNeedInterviewIeee(_ieee) {
  return false;
}

function listUnknownNodeActions() {
  return Object.entries(NODE_COUPLES)
    .filter(([, v]) =>
      v.status === 'UNKNOWN_LIVE'
      || v.status === 'OFF_MESH'
      || v.status === 'STALE_GHOST'
      || v.status === 'WRONG_APP_HOMEY')
    .map(([key, v]) => ({ key, ...v }));
}

module.exports = {
  NODE_COUPLES,
  NEED_INTERVIEW_NODES,
  normIeee,
  nodeKey,
  lookupBastienNode,
  lookupBastienPrior,
  isNeedInterviewNode,
  lookupBastienIeee,
  isNeedInterviewIeee,
  listUnknownNodeActions,
};
