'use strict';

/**
 * P3591 - switch_4gang optional real metering (ZCL 0x0B04 electrical measurement, 0x0702 metering)
 * feeding the shared estimator lib/metering/EstimatedMetering.js.
 *
 * Evidence that _TZ3000_ltt60asa + TS0004 advertises the metering clusters on EP1:
 *   - ZHA issue zigpy/zha-device-handlers#1982 (pervolianinen): signature of _TZ3000_ltt60asa /
 *     TS0004, EP1 in_clusters include 0x0702 and 0x0b04.
 *   - ZHA zhaquirks/tuya/ts000x.py Switch_4G_Metering: TS0004 signature with 0x0702 / 0x0b04.
 *   - Z2M src/devices/tuya.ts TS0004_switch_module exposes on/off only (no power/energy).
 * Confidence: high that the clusters are advertised, medium that they report usable values; when
 * they do not, the estimator fills the tiles (marked [EST]).
 *
 * Only for the TS0004 switch-module family (isTs0004SwitchModule), so other switch_4gang couples
 * keep their current behaviour. No addCapability / removeCapability: the energy capabilities are
 * declared in the driver manifest.
 */

const { attach } = require('../metering/EstimatedMetering');
const { isTs0004SwitchModule } = require('../tuya/Ts0004SwitchModuleHeal');

const ELEC_KEYS = ['electricalMeasurement', 'haElectricalMeasurement', 2820, '2820'];
const METER_KEYS = ['metering', 'seMetering', 1794, '1794'];
const POLL_EVERY_TICKS = 5;

function num(v) {
  if (v === null || v === undefined) { return null; }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function findCluster(ep, keys) {
  const c = ep && ep.clusters;
  if (!c) { return null; }
  for (const k of keys) { if (c[k]) { return c[k]; } }
  return null;
}

/** Cluster instances exist only for manifest clusters; create them when missing (same as OnOff). */
function ensureClusters(zclNode) {
  const ep = zclNode && zclNode.endpoints && zclNode.endpoints[1];
  if (!ep) { return { elec: null, meter: null }; }
  if (!ep.clusters) { ep.clusters = {}; }
  let elec = findCluster(ep, ELEC_KEYS);
  let meter = findCluster(ep, METER_KEYS);
  try {
    const { Cluster } = require('zigbee-clusters');
    if (!elec) {
      const C = Cluster.getCluster('electricalMeasurement') || Cluster.getCluster(2820);
      if (C) { elec = new C(ep); ep.clusters.electricalMeasurement = elec; }
    }
    if (!meter) {
      const C = Cluster.getCluster('metering') || Cluster.getCluster(1794);
      if (C) { meter = new C(ep); ep.clusters.metering = meter; }
    }
  } catch (_e) { /* soft */ }
  return { elec: elec, meter: meter };
}

function isTarget(device) {
  try { return isTs0004SwitchModule(device); } catch (_e) { return false; }
}

async function readScales(ctx, elec, meter) {
  if (elec && typeof elec.readAttributes === 'function' && ctx.scale.p === null) {
    try {
      const a = await elec.readAttributes(['acPowerMultiplier', 'acPowerDivisor', 'acVoltageMultiplier',
        'acVoltageDivisor', 'acCurrentMultiplier', 'acCurrentDivisor']);
      if (a && a.acPowerMultiplier && a.acPowerDivisor) { ctx.scale.p = a.acPowerMultiplier / a.acPowerDivisor; }
      if (a && a.acVoltageMultiplier && a.acVoltageDivisor) { ctx.scale.v = a.acVoltageMultiplier / a.acVoltageDivisor; }
      if (a && a.acCurrentMultiplier && a.acCurrentDivisor) { ctx.scale.i = a.acCurrentMultiplier / a.acCurrentDivisor; }
    } catch (_e) { /* defaults */ }
    if (ctx.scale.p === null) { ctx.scale.p = 1; }
    if (ctx.scale.v === null) { ctx.scale.v = 1; }
    // ZCL rmsCurrent is in mA unless a real scaling says otherwise
    if (ctx.scale.i === null || ctx.scale.i >= 1) { ctx.scale.i = 0.001; }
  }
  if (meter && typeof meter.readAttributes === 'function' && ctx.scale.m === null) {
    try {
      const a = await meter.readAttributes(['multiplier', 'divisor']);
      if (a && a.multiplier && a.divisor) { ctx.scale.m = a.multiplier / a.divisor; }
    } catch (_e) { /* default */ }
    if (ctx.scale.m === null) { ctx.scale.m = 0.001; } // Wh -> kWh
  }
}

async function pollReal(device) {
  const ctx = device._p3591Meter;
  if (!ctx) { return; }
  const m = ctx.estimator;
  const elec = ctx.clusters.elec;
  const meter = ctx.clusters.meter;
  let got = false;
  if (elec && typeof elec.readAttributes === 'function' && ctx.fail.elec < 3) {
    await readScales(ctx, elec, null);
    try {
      const r = await elec.readAttributes(['activePower', 'rmsVoltage', 'rmsCurrent']);
      ctx.fail.elec = 0;
      const s = {};
      if (r && r.activePower !== undefined) { s.power = num(r.activePower) * (ctx.scale.p || 1); got = true; }
      if (r && r.rmsVoltage !== undefined) { s.voltage = num(r.rmsVoltage) * (ctx.scale.v || 1); }
      if (r && r.rmsCurrent !== undefined) { s.current = num(r.rmsCurrent) * (ctx.scale.i || 0.001); }
      if (!got) { s.absent = true; }
      await m.reportReal(s);
    } catch (_e) {
      ctx.fail.elec += 1;
      await m.reportReal({ absent: true });
    }
  } else {
    await m.reportReal({ absent: true });
  }
  if (meter && typeof meter.readAttributes === 'function' && ctx.fail.meter < 3) {
    await readScales(ctx, null, meter);
    try {
      const r = await meter.readAttributes(['currentSummationDelivered']);
      ctx.fail.meter = 0;
      if (r && r.currentSummationDelivered !== undefined) {
        await m.reportReal({ energy: num(r.currentSummationDelivered) * (ctx.scale.m || 0.001) });
      }
    } catch (_e) { ctx.fail.meter += 1; }
  }
  return got;
}

async function start(device, zclNode) {
  if (!device || device._p3591Meter || !isTarget(device)) { return null; }
  const ctx = {
    clusters: ensureClusters(zclNode || device.zclNode),
    scale: { p: null, v: null, i: null, m: null },
    fail: { elec: 0, meter: 0 },
    ticks: 0,
  };
  device._p3591Meter = ctx;
  const m = attach(device, {
    channels: [
      { id: 'gang1', capability: 'onoff' },
      { id: 'gang2', capability: 'onoff.gang2' },
      { id: 'gang3', capability: 'onoff.gang3' },
      { id: 'gang4', capability: 'onoff.gang4' },
    ],
    poll: async () => {
      ctx.ticks += 1;
      if (ctx.ticks % POLL_EVERY_TICKS === 0) { await pollReal(device); }
    },
  });
  ctx.estimator = m;

  const elec = ctx.clusters.elec;
  const meter = ctx.clusters.meter;
  if (elec) {
    try { if (typeof elec.bind === 'function') { await elec.bind(); } } catch (_e) { /* optional */ }
    try {
      if (typeof elec.configureReporting === 'function') {
        await elec.configureReporting({ activePower: { minInterval: 10, maxInterval: 300, minChange: 5 } });
      }
    } catch (_e) { /* polling fallback */ }
    try {
      if (typeof elec.on === 'function') {
        elec.on('attr.activePower', (v) => {
          readScales(ctx, elec, null).then(() => m.reportReal({ power: num(v) * (ctx.scale.p || 1) })).catch(() => {});
        });
        elec.on('attr.rmsVoltage', (v) => {
          m.reportReal({ voltage: num(v) * (ctx.scale.v || 1) }).catch(() => {});
        });
        elec.on('attr.rmsCurrent', (v) => {
          m.reportReal({ current: num(v) * (ctx.scale.i || 0.001) }).catch(() => {});
        });
      }
    } catch (_e) { /* soft */ }
  }
  if (meter) {
    try { if (typeof meter.bind === 'function') { await meter.bind(); } } catch (_e) { /* optional */ }
    try {
      if (typeof meter.configureReporting === 'function') {
        await meter.configureReporting({ currentSummationDelivered: { minInterval: 60, maxInterval: 3600, minChange: 1 } });
      }
    } catch (_e) { /* polling fallback */ }
    try {
      if (typeof meter.on === 'function') {
        meter.on('attr.currentSummationDelivered', (v) => {
          readScales(ctx, null, meter).then(() => m.reportReal({ energy: num(v) * (ctx.scale.m || 0.001) })).catch(() => {});
        });
      }
    } catch (_e) { /* soft */ }
  }

  await m.start();
  await pollReal(device);
  if (device.log) { device.log('[P3591] TS0004 optional metering started (0x0B04/0x0702 + [EST] fallback)'); }
  return ctx;
}

/** Gang state changed (capability write or report): refresh the estimate quickly. */
function onGangChanged(device) {
  const ctx = device && device._p3591Meter;
  if (!ctx) { return; }
  ctx.estimator.onChannelsChanged().catch(() => {});
}

async function stop(device) {
  const ctx = device && device._p3591Meter;
  if (!ctx) { return; }
  await ctx.estimator.stop();
}

module.exports = { start: start, stop: stop, onGangChanged: onGangChanged, pollReal: pollReal, ensureClusters: ensureClusters, isTarget: isTarget };
