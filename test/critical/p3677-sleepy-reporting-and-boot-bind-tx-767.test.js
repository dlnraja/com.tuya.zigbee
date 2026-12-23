'use strict';

// P3677 (#767): stop silent 5-minute ReportingPlan readAttributes fallback polling
// and non-firstInit boot bind/configureReporting TX on sleepy battery end-devices.
// Dual-runner (node:test + Mocha), Latin-1 only, zero PII.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const ROOT = path.resolve(__dirname, '..', '..');
const { ReportingManager, planFor } = require(path.join(ROOT, 'lib/zigbee/cluster/ReportingPlan'));
const ClusterLayerAttach = require(path.join(ROOT, 'lib/zigbee/cluster/ClusterLayerAttach'));

const DYN_BIND_PATH = path.join(ROOT, 'lib', 'zigbee', 'DynamicBindingAdapter.js');

function loadEnforceClusterBindings() {
  const filePath = path.join(ROOT, 'lib', 'tuya', 'TuyaZigbeeDevice.js');
  const src = fs.readFileSync(filePath, 'utf8');
  const sig = 'async enforceClusterBindings()';
  const start = src.indexOf(sig);
  assert.ok(start >= 0, 'enforceClusterBindings not found');
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = braceStart; i < src.length; i++) {
    if (src[i] === '{') { depth++; }
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > braceStart, 'Unbalanced braces in enforceClusterBindings');
  const body = src.slice(braceStart + 1, end);
  const localRequire = createRequire(filePath);
  const AsyncFunction = Object.getPrototypeOf(async function () { return undefined; }).constructor;
  const fn = new AsyncFunction('require', body);
  return function enforceClusterBindings() {
    return fn.call(this, localRequire);
  };
}

function makeSleepyDevice({ driverId = 'illuminance_sensor', caps = ['measure_luminance', 'measure_battery'], batteries = ['CR2450'], firstInit = false, descriptors } = {}) {
  const logs = [];
  const intervals = [];
  return {
    logs,
    intervals,
    mainsPowered: false,
    powerType: 'BATTERY',
    driver: { id: driverId, manifest: { id: driverId, class: driverId.includes('button') ? 'button' : 'sensor', energy: { batteries } } },
    node: descriptors ? { endpointDescriptors: descriptors } : undefined,
    homey: {
      settings: { get: () => undefined },
      setInterval: (fn, ms) => { const h = { fn, ms, cleared: false }; intervals.push(h); return h; },
      clearInterval: (h) => { if (h) { h.cleared = true; } },
      setTimeout: (fn) => { const h = { fn }; return h; },
      clearTimeout: () => { /* noop */ },
    },
    isFirstInit: () => firstInit,
    getCapabilities: () => caps,
    hasCapability: (c) => caps.includes(c),
    getEnergy: () => ({ batteries }),
    getSetting: () => undefined,
    getData: () => ({ id: 'test-dev-1' }),
    getStoreValue: () => undefined,
    setStoreValue: async () => { /* noop */ },
    log: (...a) => logs.push(a.join(' ')),
  };
}

function makeZclNode({ failConfigure = true } = {}) {
  const stats = { binds: 0, cfgReports: 0, reads: 0 };
  const mkCluster = (id) => ({
    ID: id,
    bind: async () => { stats.binds++; },
    configureReporting: async () => {
      stats.cfgReports++;
      if (failConfigure) { throw new Error('Timeout: Expected response'); }
    },
    readAttributes: async () => { stats.reads++; return {}; },
    on: () => { /* noop */ },
  });
  const ep1 = {
    bindings: {},
    bind(n, i) { this.bindings[n] = i; },
    clusters: {
      illuminanceMeasurement: mkCluster(1024),
      powerConfiguration: mkCluster(1),
      onOff: mkCluster(6),
      pollControl: {},
    },
  };
  return { stats, zclNode: { endpoints: { 1: ep1 }, handleFrame: async () => 'root' } };
}

describe('P3677 sleepy battery ReportingPlan & boot bind/report TX guard (#767)', () => {
  it('ReportingManager.apply with allowPolling:false never arms a 5-min readAttributes poller', async () => {
    const timers = [];
    const mgr = new ReportingManager({
      setInterval: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearInterval: () => { /* noop */ },
    });
    const { zclNode, stats } = makeZclNode({ failConfigure: true });
    const ep = zclNode.endpoints[1];
    const entries = planFor(['measure_luminance', 'measure_battery'], (n) => !!ep.clusters[n]);
    const res = await mgr.apply(ep, entries, { allowPolling: false });
    assert.strictEqual(stats.cfgReports, 2);
    assert.strictEqual(mgr.pollerCount, 0);
    assert.strictEqual(timers.length, 0);
    assert.strictEqual(res.polled.length, 0);
    assert.deepStrictEqual(res.dropped, ['measure_luminance', 'measure_battery']);
    assert.strictEqual(stats.reads, 0);
  });

  it('ReportingManager.apply default (mains allowPolling:true) still arms bounded poller and stops on report', async () => {
    const timers = [];
    let cleared = 0;
    const mgr = new ReportingManager({
      setInterval: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearInterval: () => { cleared++; },
    });
    const { zclNode } = makeZclNode({ failConfigure: true });
    const ep = zclNode.endpoints[1];
    const entries = planFor(['onoff'], (n) => !!ep.clusters[n]);
    const res = await mgr.apply(ep, entries);
    assert.strictEqual(mgr.pollerCount, 1);
    assert.strictEqual(timers.length, 1);
    assert.deepStrictEqual(res.polled, ['onoff']);
    mgr.onReport('onOff', 'onOff');
    assert.strictEqual(mgr.pollerCount, 0);
    assert.strictEqual(cleared, 1);
  });

  it('ClusterLayerAttach skips boot bind and configureReporting on sleepy illuminance_sensor non-firstInit restart', async () => {
    const dev = makeSleepyDevice({
      driverId: 'illuminance_sensor',
      caps: ['measure_luminance', 'measure_battery'],
      batteries: ['CR2450'],
      firstInit: false,
      descriptors: [{ endpointId: 1, outputClusters: [1, 1024] }],
    });
    const { zclNode, stats } = makeZclNode({ failConfigure: true });
    const st = await ClusterLayerAttach.attach(dev, zclNode);
    assert.strictEqual(stats.binds, 0, 'no boot bind TX on sleepy non-firstInit');
    assert.strictEqual(stats.cfgReports, 0, 'no boot configureReporting TX on sleepy non-firstInit');
    assert.strictEqual(stats.reads, 0, 'no readAttributes TX on sleepy non-firstInit');
    assert.strictEqual(dev.intervals.length, 0, 'no 5-min fallback poller armed');
    assert.strictEqual(st.reporting, null);
    ClusterLayerAttach.detach(dev);
  });

  it('ClusterLayerAttach on sleepy firstInit still tries configureReporting but never arms 5-min poller on failure', async () => {
    const dev = makeSleepyDevice({
      driverId: 'illuminance_sensor',
      caps: ['measure_luminance', 'measure_battery'],
      batteries: ['CR2450'],
      firstInit: true,
      descriptors: [{ endpointId: 1, outputClusters: [1, 1024] }],
    });
    const { zclNode, stats } = makeZclNode({ failConfigure: true });
    const st = await ClusterLayerAttach.attach(dev, zclNode);
    assert.strictEqual(stats.cfgReports, 2, 'firstInit still attempts configureReporting');
    assert.strictEqual(dev.intervals.length, 0, 'never arms 5-min fallback poller on sleepy device');
    assert.strictEqual(st.reporting.pollerCount, 0);
    ClusterLayerAttach.detach(dev);
  });

  it('ClusterLayerAttach skips boot bind and configureReporting on sleepy button_wireless_3 non-firstInit restart', async () => {
    const dev = makeSleepyDevice({
      driverId: 'button_wireless_3',
      caps: ['measure_battery'],
      batteries: ['CR2032'],
      firstInit: false,
      descriptors: [{ endpointId: 1, outputClusters: [1, 6] }],
    });
    const { zclNode, stats } = makeZclNode({ failConfigure: true });
    await ClusterLayerAttach.attach(dev, zclNode);
    assert.strictEqual(stats.binds, 0);
    assert.strictEqual(stats.cfgReports, 0);
    assert.strictEqual(dev.intervals.length, 0);
    ClusterLayerAttach.detach(dev);
  });

  it('TuyaZigbeeDevice.enforceClusterBindings skips sleepy battery non-firstInit but runs for mains devices', async () => {
    const enforceClusterBindings = loadEnforceClusterBindings();
    const { zclNode: zSleepy, stats: sSleepy } = makeZclNode();
    const sleepyCtx = Object.assign(makeSleepyDevice({ driverId: 'button_wireless_3', firstInit: false }), {
      zclNode: zSleepy,
      waitForZclNode: async () => zSleepy,
    });
    await enforceClusterBindings.call(sleepyCtx);
    assert.strictEqual(sSleepy.binds, 0, 'sleepy non-firstInit must not send ZDO bind');

    const { zclNode: zMains, stats: sMains } = makeZclNode();
    const mainsCtx = {
      mainsPowered: true,
      powerType: 'AC',
      zclNode: zMains,
      isFirstInit: () => false,
      waitForZclNode: async () => zMains,
      log: () => { /* noop */ },
    };
    await enforceClusterBindings.call(mainsCtx);
    assert.ok(sMains.binds >= 1, 'mains device still enforces target cluster binds');
  });

  if (fs.existsSync(DYN_BIND_PATH)) {
    it('DynamicBindingAdapter defers sleepy battery non-firstInit to wake without immediate boot TX', async () => {
      const DBA = require(DYN_BIND_PATH);
      const { zclNode, stats } = makeZclNode();
      const dev = makeSleepyDevice({
        driverId: 'illuminance_sensor',
        firstInit: false,
        descriptors: [{ endpointId: 1, inputClusters: [1, 1024], outputClusters: [] }],
      });
      const res = await DBA.attach(dev, zclNode, {
        driverId: 'illuminance_sensor',
        table: { illuminance_sensor: { 1: [1, 1024] } },
      });
      assert.strictEqual(stats.binds, 0, 'no boot bind TX on sleepy non-firstInit');
      assert.strictEqual(stats.cfgReports, 0, 'no boot configureReporting TX on sleepy non-firstInit');
      assert.strictEqual(res.pending, 2, 'deferred 2 pairs to wake hook');
    });
  }
});
