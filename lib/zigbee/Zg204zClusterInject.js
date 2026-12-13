'use strict';

/**
 * P3577 HOBEIAN ZG-204Z runtime cluster injection (forum 140352 #2307 / #2313, sleepy PIR).
 *
 * WHY (root cause, cross-checked):
 *   - Athom docs (apps.developer.homey.app/wireless/zigbee, "Manifest"): "Only the endpoints and
 *     clusters listed here will be available on the ZCLNode instance". presence_sensor_radar declares
 *     EP1 clusters [0, 61184] only, so on a ZG-204Z (interview 0x0000 0x0003 0x0500 0x0406 0xEF00
 *     0x0001) zclNode.endpoints[1].clusters = basic + tuya (matches the 2026-12-13 diagnostics).
 *   - zigbee-clusters lib/Endpoint.js handleZCLFrame (Athom): a server->client frame for a cluster
 *     that is not in endpoint.clusters throws 'cluster_unavailable' and Endpoint.handleFrame answers
 *     with a FAILURE Default Response. So every IAS Zone Status Change Notification / occupancy report
 *     of the ZG-204Z was dropped and NACKed (the P3573 raw tap only saw it before the NACK).
 *   - The manifest cannot simply grow: Homey pairs only when app.json EP clusters are a subset of
 *     the interview (repo rule P2336, test p2340), and the same driver serves EF00-only TS0601 radars.
 *   - Z2M zigbee-herdsman-converters src/devices/hobeian.ts ZG-204Z (Koenkk): m.iasZoneAlarm
 *     zoneType occupancy alarm_1, fz.battery (genPowerCfg 0x0021/0x0020); deCONZ
 *     devices/hobeian/hobeian_ZG-204Z_presence_sensor.json (dresden-elektronik, Gold): in 0x0000
 *     0x0001 0x0500 0xEF00, presence = IAS zonestatus alarm1.
 *
 * WHAT: for the exact HOBEIAN_ZG204Z config only, instantiate the standard zigbee-clusters classes
 * (IAS Zone 0x0500, Occupancy 0x0406, Power Configuration 0x0001) on EP1 when they are absent, so
 * the normal Endpoint routing parses the frames, answers them correctly and fires the P3562
 * callbacks. This is a per-endpoint instance, never Cluster.addCluster() (registry untouched).
 * Injected instances carry _p3577Injected so the P3573 raw tap keeps decoding in parallel
 * (duplicate motion writes are idempotent).
 */

const INJECT_IDS = [0x0500, 0x0406, 0x0001];
const KEEP_SECONDS = [30, 60, 120];

function isZg204z(cfg) {
  return !!cfg && cfg.configName === 'HOBEIAN_ZG204Z';
}

function getClusterRegistry() {
  try {
    const zc = require('zigbee-clusters');
    return zc && zc.Cluster && typeof zc.Cluster.getCluster === 'function' ? zc.Cluster : null;
  } catch (_e) { return null; }
}

/**
 * Inject the missing standard clusters on EP1. Returns the list of injected cluster ids.
 * @param {object} device Homey device (log only)
 * @param {object} zclNode
 * @param {object} cfg radar config
 * @param {object} [registry] zigbee-clusters Cluster (tests inject a fake)
 */
function injectZg204zClusters(device, zclNode, cfg, registry) {
  const injected = [];
  try {
    if (!isZg204z(cfg)) {return injected;}
    const ep = zclNode && zclNode.endpoints && zclNode.endpoints[1];
    if (!ep || !ep.clusters) {return injected;}
    const Reg = registry || getClusterRegistry();
    if (!Reg) {return injected;}
    for (const id of INJECT_IDS) {
      const C = Reg.getCluster(id);
      if (!C || !C.NAME) {continue;}
      if (ep.clusters[C.NAME]) {continue;} // real interview cluster: keep Homey's instance
      const inst = new C(ep);
      try { Object.defineProperty(inst, '_p3577Injected', { value: true, enumerable: false }); } catch (_e) { inst._p3577Injected = true; }
      ep.clusters[C.NAME] = inst;
      injected.push(id);
    }
    if (injected.length) {
      device._p3577Injected = new Set(injected);
      try {
        device.log('[ZG204Z] P3577 injected EP1 clusters ' + injected.map((i) => '0x' + i.toString(16).padStart(4, '0')).join(' ')
          + ' (manifest declares only basic+tuya)');
      } catch (_e) { /* log only */ }
    }
  } catch (e) {
    try { device.log('[ZG204Z] P3577 injection skipped: ' + e.message); } catch (_e) { /* log only */ }
  }
  return injected;
}

function setCap(device, cap, v) {
  try {
    if (typeof device.hasCapability === 'function' && !device.hasCapability(cap)) {return;}
    const fn = typeof device.safeSetCapabilityValue === 'function' ? device.safeSetCapabilityValue.bind(device) : device.setCapabilityValue.bind(device);
    const p = fn(cap, v);
    if (p && typeof p.catch === 'function') {p.catch(() => {});}
  } catch (_e) { /* never break RX */ }
}

/**
 * Wire the injected (or real) clusters that P3562 does not cover: IAS enroll request -> enroll
 * response (Homey >= 13.1.2 only auto-enrolls when 1280 is in the manifest, so we answer ourselves),
 * battery attribute reports, IAS settings echoes. Idempotent.
 */
function wireZg204zClusters(device, zclNode, cfg) {
  try {
    if (!isZg204z(cfg) || device._p3577Wired) {return false;}
    const ep = zclNode && zclNode.endpoints && zclNode.endpoints[1];
    if (!ep || !ep.clusters) {return false;}
    device._p3577Wired = true;
    const ias = ep.clusters.iasZone;
    if (ias) {
      const prev = ias.onZoneEnrollRequest;
      ias.onZoneEnrollRequest = (payload) => {
        if (typeof prev === 'function') { try { prev.call(ias, payload); } catch (_e) { /* soft */ } }
        // WHY: the P3573 raw tap sees the frame first and may already have answered (< 2 s): answer once.
        if (device._p3577EnrollAnswered && Date.now() - device._p3577EnrollAnswered < 2000) {return;}
        device._p3577EnrollAnswered = Date.now();
        try { device.log('[ZG204Z] P3577 Zone Enroll Request -> Enroll Response (zoneId 0)'); } catch (_e) { /* log */ }
        if (typeof ias.zoneEnrollResponse === 'function') {
          const p = ias.zoneEnrollResponse({ enrollResponseCode: 'success', zoneId: 0 });
          if (p && typeof p.catch === 'function') {p.catch(() => {});}
        }
      };
      if (typeof ias.on === 'function') {
        ias.on('attr.zoneStatus', (zs) => {
          // WHY: attribute-report form of the zone status (some firmwares report instead of notify).
          let v = null;
          if (typeof zs === 'number') { v = zs; } else if (zs && typeof zs.alarm1 === 'boolean') { v = (zs.alarm1 ? 1 : 0) | (zs.alarm2 ? 2 : 0); }
          if (v === null) {return;}
          const motion = (v & 0x03) !== 0;
          if (typeof device._handleMotionWithHoldoff === 'function') {device._handleMotionWithHoldoff(motion);}
          else {setCap(device, 'alarm_motion', motion);}
        });
      }
    }
    const pwr = ep.clusters.powerConfiguration;
    if (pwr && typeof pwr.on === 'function') {
      pwr.on('attr.batteryPercentageRemaining', (v) => {
        if (Number.isFinite(v) && v !== 0xFF) {
          device._p3577PctSeen = true;
          setCap(device, 'measure_battery', Math.max(0, Math.min(100, Math.round(v / 2))));
        }
      });
      pwr.on('attr.batteryVoltage', (v) => {
        if (device._p3577PctSeen || !Number.isFinite(v) || v <= 0 || v === 0xFF) {return;}
        // 3 V lithium: 2.1 V empty .. 3.0 V full, only until a real % arrives (same as P3573)
        setCap(device, 'measure_battery', Math.max(0, Math.min(100, Math.round((v * 100 - 2100) / 9))));
      });
    }
    return true;
  } catch (e) {
    try { device.log('[ZG204Z] P3577 wiring skipped: ' + e.message); } catch (_e) { /* log */ }
    return false;
  }
}

/** PIR-only phantoms: radar distance always, luminance only when never fed (owner rule P3040b). */
function zg204zPhantomCap(cfg, cap, currentValue) {
  if (!cfg || cfg.pirOnly !== true) {return false;}
  if (cap === 'measure_luminance.distance') {return true;}
  if (cap === 'measure_luminance') {return currentValue === null || currentValue === undefined;}
  return false;
}

module.exports = { INJECT_IDS, KEEP_SECONDS, isZg204z, injectZg204zClusters, wireZg204zClusters, zg204zPhantomCap };
