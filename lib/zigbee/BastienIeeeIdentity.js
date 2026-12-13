'use strict';

/**
 * P2667 / P2694 / P2703 - Bastien Developer Tools mesh node -> sacred couple map
 * P3590: IEEE addresses removed from the repo (privacy); entries are keyed by node number.
 *
 * Homey Zigbee tools show Unknown / « Appareil Zigbee » when interview lost
 * OR when the device was paired under Homey native Zigbee instead of Bastien.
 * Never invent couples - only live-interviewed / DevTools-confirmed SSOT.
 *
 * Contre quoi (Chrome DevTools live 2026-09-23 18:48 Europe/Paris):
 * - Node 3  [IEEE-REDACTED] -> axpdxqgu+TS0041 as « Appareil Zigbee » (WRONG_APP)
 * - Node 7  [IEEE-REDACTED] -> vsxvaj9i+TS0043 as « Appareil Zigbee » (WRONG_APP, new IEEE)
 * - Node 18 [IEEE-REDACTED] -> dzwgk7e2+TS0042 OK « 2-Boutons... »
 * - Node 14 [IEEE-REDACTED] -> STALE ghost old TS0042
 * - Node 15 [IEEE-REDACTED] -> fllyghyj SNZB-02 Unknown
 * - Node 19 [IEEE-REDACTED] -> NEED_INTERVIEW (never invent)
 */

const NODE_COUPLES = Object.freeze({
  'node-3': {
    mfr: '_TZ3000_axpdxqgu',
    pid: 'TS0041',
    driver: 'button_wireless_1',
    patch: 'P2703',
    nodeHint: 3,
    status: 'WRONG_APP_HOMEY',
    action: 'Remove « Appareil Zigbee » -> Apps -> Zigbee Bastien -> Bouton sans fil 1 (wake-tap). NOT Homey Zigbee.',
  },
  // Stale IEEE after Bastien re-paired TS0042 under a new IEEE (Node 18 live).
  'node-14': {
    mfr: '_TZ3000_dzwgk7e2',
    pid: 'TS0042',
    driver: 'button_wireless_2',
    patch: 'P2636',
    nodeHint: 14,
    status: 'STALE_GHOST',
    action: 'Remove orphan Unknown Node only - live remote is Node 18',
  },
  'node-18': {
    mfr: '_TZ3000_dzwgk7e2',
    pid: 'TS0042',
    driver: 'button_wireless_2',
    patch: 'P2702',
    nodeHint: 18,
    status: 'OK_LIVE',
    action: 'Update Bastien >=1.0.80 for snappy Flow->relay; Flow Bouton appuyé (not Zigbee canaux)',
  },
  'node-15': {
    mfr: '_TZ3000_fllyghyj',
    pid: 'SNZB-02',
    driver: 'climate_sensor',
    patch: 'P2666',
    nodeHint: 15,
    status: 'UNKNOWN_LIVE',
    action: 'Remove Unknown Node -> Zigbee Bastien -> Climate Sensor (SNZB-02)',
  },
  // Prior IEEE (OFF_MESH as of evening scan) - keep for re-pair guidance
  'prior-ts0043': {
    mfr: '_TZ3000_vsxvaj9i',
    pid: 'TS0043',
    driver: 'button_wireless_3',
    patch: 'P2625',
    status: 'OFF_MESH',
    action: 'If this IEEE returns: pair Zigbee Bastien -> Bouton 3 (NOT Homey Zigbee).',
  },
  // WHY(P2703 / Chrome 2026-09-23 18:48): live vsxvaj9i reappeared as Homey « Appareil Zigbee » Node 7
  'node-7': {
    mfr: '_TZ3000_vsxvaj9i',
    pid: 'TS0043',
    driver: 'button_wireless_3',
    patch: 'P2703',
    nodeHint: 7,
    status: 'WRONG_APP_HOMEY',
    action: 'Remove « Appareil Zigbee » -> Zigbee Bastien -> Bouton sans fil 3. Flow Bouton appuyé (not canaux).',
  },
  'node-20': {
    mfr: '_TZ3000_ltt60asa',
    pid: 'TS0004',
    driver: 'switch_4gang',
    patch: 'P2634',
    nodeHint: 20,
    status: 'OK_LIVE',
    action: 'Already OK as Eclairage salon - verify 4 channels',
  },
  'node-10': {
    mfr: '_TZ3000_fllyghyj',
    pid: 'SNZB-02',
    driver: 'climate_sensor',
    patch: 'P2666',
    nodeHint: 10,
    status: 'OK_LIVE',
    action: 'OK (Sous sol)',
  },
  'node-12': {
    mfr: '_TZ3000_fllyghyj',
    pid: 'SNZB-02',
    driver: 'climate_sensor',
    patch: 'P2666',
    nodeHint: 12,
    status: 'OK_LIVE',
    action: 'OK (chambre principal)',
  },
  'node-4': {
    mfr: 'eWeLink',
    pid: 'CK-TLSR8656-SS5-01(7014)',
    driver: 'climate_sensor',
    patch: 'P2622',
    nodeHint: 4,
    status: 'OK_LIVE',
    action: 'OK (salon/cuisine TH)',
  },
});

/** IEEE seen live as Unknown with no verified interview - never invent mfr+pid. */
const NEED_INTERVIEW_NODES = Object.freeze([
  19, // Node 19 2026-09-23 evening - near TS0042 OUI, identity unknown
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
