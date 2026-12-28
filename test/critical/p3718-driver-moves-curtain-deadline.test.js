'use strict';

/**
 * P3718: HOBEIAN motion sensing switch (forum #2381) and Moes SFL02-Z-4 four-gang switch
 * pair with the correct drivers. Curtain settings saves are bounded even if Zigbee stalls.
 * Sources: Z2M zigbee-herdsman-converters hobeian.ts / moes.ts, SmartThings Edge,
 * Hubitat velkovb/hubitat-drivers, ZHA custom quirk hristomirchev/zha-custom-quirks.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '..', '..');
const { describe, it } = global.describe && global.it ? global : require('node:test');
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

function load(rel, stubs) {
  const file = path.join(ROOT, rel);
  const orig = Module._load;
  Module._load = function patched(request, parent, ...rest) {
    if (parent && parent.filename === file && Object.prototype.hasOwnProperty.call(stubs, request)) {
      return stubs[request];
    }
    return orig.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[require.resolve(file)];
    return require(file);
  } finally {
    Module._load = orig;
  }
}

function loadWall() {
  class Base {}
  return load('drivers/wall_switch_4_gang_tuya/device.js', {
    'zigbee-clusters': { Cluster: { addCluster() {} } },
    '../../lib/TuyaSpecificCluster': class TuyaSpecificCluster {},
    '../../lib/TuyaSpecificClusterDevice': Base,
    '../../lib/TuyaHelpers': { getDataValue: (d) => d.data[0] === 1 },
  });
}

async function makeWall(mfr, subDeviceId) {
  const Wall = loadWall();
  const d = Object.create(Wall.prototype);
  const caps = new Set(['onoff', 'button.1', 'button.2', 'button.3', 'button.4']);
  const tuya = new EventEmitter();
  Object.assign(d, {
    writes: [], values: {}, listeners: {},
    getSetting: () => null,
    getStoreValue: () => null,
    getSettings: () => ({ power_on_behavior: 'previous' }),
    getData: () => ({ manufacturerName: mfr, ...subDeviceId ? { subDeviceId } : {} }),
    isSubDevice: () => typeof subDeviceId === 'string',
    printNode() {},
    log() {},
    error(e) { throw e; },
    hasCapability: (c) => caps.has(c),
    addCapability: async (c) => { caps.add(c); },
    registerCapabilityListener(c, fn) { this.listeners[c] = fn; },
    async writeBool(dp, v) { this.writes.push([dp, v]); },
    async writeEnum(dp, v) { this.writes.push([dp, v]); },
    async safeSetCapabilityValue(c, v) { this.values[c] = v; },
  });
  await d.onNodeInit({ zclNode: { endpoints: { 1: { clusters: { tuya } } } } });
  return d;
}

describe('P3718 driver reassignment and bounded curtain settings', () => {
  it('pairs HOBEIAN and Moes devices only with their correct drivers', () => {
    const app = read('app.json');
    const evidence = require('../../scripts/maintenance/couple-removal-evidence.js');
    const ev = evidence.load();
    const cases = [
      [['_TZE200_khzbklyh'], 'presence_sensor_radar', 'motion_sensor_switch', [0, 3, 4, 5, 6, 10, 32, 1280]],
      [['_TZE200_dq8bu0pt', '_TZE284_dq8bu0pt'], 'curtain_motor', 'wall_switch_4_gang_tuya', [0, 4, 5, 61184]],
    ];
    for (const [mfrs, from, to, clusters] of cases) {
      for (const mfr of mfrs) {
        const owners = app.drivers.filter((d) => (d.zigbee?.manufacturerName || []).some((m) => m.toLowerCase() === mfr.toLowerCase()));
        assert.deepStrictEqual(owners.map((d) => d.id), [to], mfr);
        const target = read(`drivers/${  to  }/driver.compose.json`);
        const source = read(`drivers/${  from  }/driver.compose.json`);
        assert.ok(target.zigbee.manufacturerName.includes(mfr));
        assert.ok(target.zigbee.productId.includes('TS0601'));
        assert.ok(!source.zigbee.manufacturerName.some((m) => m.toLowerCase() === mfr.toLowerCase()));
        for (const c of target.zigbee.endpoints['1'].clusters) {assert.ok(clusters.includes(c), `${to  } requires ${  c}`);}
        assert.ok(evidence.hasEvidence(ev, mfr, from), `removal evidence for ${  mfr}`);
      }
    }
  });

  it('canonical registry routes the moved HOBEIAN couple to motion_sensor_switch', () => {
    const { lookup } = require('../../lib/pairing/UserMisattributionRegistry');
    assert.strictEqual(lookup('_TZE200_khzbklyh', 'TS0601').canonicalDriver, 'motion_sensor_switch');
    assert.strictEqual(lookup('_TZE200_df04ghrb', 'TS0601').canonicalDriver, 'presence_sensor_radar');
  });

  it('records source URLs for every moved Moes SFL02-Z-4 couple', () => {
    const review = require('../../scripts/ci/autonomous-review.cjs');
    const sources = read('data/ssot/couple-sources.json').couples;
    const driver = read('drivers/wall_switch_4_gang_tuya/driver.compose.json');
    for (const prefix of ['_TZE200_', '_TZE204_', '_TZE284_']) {
      const mfr = `${prefix}dq8bu0pt`;
      const entry = sources[`${mfr.toLowerCase()}|TS0601`];
      assert.ok(entry, mfr);
      assert.deepStrictEqual(entry.drivers, ['wall_switch_4_gang_tuya']);
      assert.ok(entry.sources.some((s) => String(s.url || '').startsWith('https://')), mfr);
      assert.strictEqual(entry.status, prefix === '_TZE204_' ? 'unverified' : 'verified');
      const verdict = review.reviewCouples({
        before: [],
        after: [{ id: 'wall_switch_4_gang_tuya', class: driver.class, zigbee: { manufacturerName: [mfr], productId: ['TS0601'] } }],
        sources,
      });
      assert.deepStrictEqual(verdict.problems, [], mfr);
    }
  });

  it('aligns mfs_db with the moved HOBEIAN and Moes drivers', () => {
    const db = read('data/mfs_db.json');
    assert.strictEqual(db._TZE200_khzbklyh.driverId, 'motion_sensor_switch');
    assert.strictEqual(db.devices._tze200_khzbklyh.driverHint, 'motion_sensor_switch');
    for (const key of ['_TZE200_DQ8BU0PT', '_tze204_dq8bu0pt', '_tze284_dq8bu0pt']) {
      assert.strictEqual(db[key].driverId, 'wall_switch_4_gang_tuya', key);
    }
    assert.strictEqual(db.devices._tze200_dq8bu0pt.driverHint, 'wall_switch_4_gang_tuya');
  });

  it('controls and reads all four Moes relays on DP24-27', async () => {
    for (const mfr of ['_TZE200_dq8bu0pt', '_TZE284_dq8bu0pt']) {
      const d = await makeWall(mfr);
      assert.deepStrictEqual(d.writes, [], 'no default settings written at boot');
      await d.listeners.onoff(true);
      for (let g = 2; g <= 4; g++) {await d.listeners[`onoff.gang${  g}`](true);}
      assert.deepStrictEqual(d.writes, [[24, true], [25, true], [26, true], [27, true]]);
      for (let g = 1; g <= 4; g++) {
        await d.processDatapoint({ dp: 23 + g, data: [1] });
        assert.strictEqual(d.values[g === 1 ? 'onoff' : `onoff.gang${  g}`], true);
      }
      await d.processDatapoint({ dp: 1, data: [0] });
      assert.strictEqual(d.values.onoff, true, 'scene DP1 must not change relay 1');
      await d.processDatapoint({ dp: 27, data: [0] });
      assert.strictEqual(d.values['onoff.gang4'], false);
      d.writes.length = 0;
      await d.onSettings({ newSettings: { power_on_behavior: 'on' }, changedKeys: ['power_on_behavior'] });
      assert.deepStrictEqual(d.writes, [[38, 1]]);
    }
  });

  it('keeps Moes sub-devices and existing four-gang switches unchanged', async () => {
    const sub = await makeWall('_TZE200_dq8bu0pt', 'thirdGang');
    await sub.listeners.onoff(true);
    assert.deepStrictEqual(sub.writes, [[26, true]]);
    assert.strictEqual(sub.hasCapability('onoff.gang2'), false);
    const other = await makeWall('_TZE200_shkxsgis');
    other.writes.length = 0;
    await other.listeners.onoff(true);
    assert.deepStrictEqual(other.writes, [[1, true]]);
    assert.strictEqual(other.hasCapability('onoff.gang2'), false);
  });

  it('curtain settings save resolves when a Zigbee write never completes', async () => {
    const identity = (B) => B;
    class Base { async onSettings() { return true; } }
    const Curtain = load('drivers/wall_curtain_switch/device.js', {
      '../../lib/tuya/TuyaZigbeeDevice': Base,
      '../../lib/mixins/PhysicalButtonMixin': identity,
      '../../lib/mixins/VirtualButtonMixin': identity,
    });
    const timers = new Map();
    let seq = 0;
    const d = Object.create(Curtain.prototype);
    let writes = 0;
    Object.assign(d, {
      log() {},
      homey: {
        setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, ms }); return id; },
        clearTimeout(id) { timers.delete(id); },
      },
      zclNode: { endpoints: { 1: { clusters: { windowCovering: {
        writeAttributes() { writes++; return new Promise(() => {}); },
      } } } } },
    });
    const pending = d.onSettings({ oldSettings: {}, newSettings: { movetime: 42 }, changedKeys: ['movetime'] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(writes, 1);
    const deadline = [...timers.values()].find((t) => t.ms === 10000);
    assert.ok(deadline, 'overall settings deadline is armed');
    deadline.fn();
    await pending;
    assert.strictEqual(timers.size, 0);

    d.zclNode.endpoints[1].clusters.windowCovering.writeAttributes = async (attrs) => {
      assert.deepStrictEqual(attrs, { calibrationTime: 450 });
    };
    await d.onSettings({ oldSettings: {}, newSettings: { movetime: 45 }, changedKeys: ['movetime'] });
    assert.strictEqual(timers.size, 0, 'timer cleared after a normal save');
    d._onSettingsP3714 = async () => { throw new Error('rejected'); };
    await d.onSettings({ oldSettings: {}, newSettings: {}, changedKeys: [] });
    assert.strictEqual(timers.size, 0);
  });

  it('replayed Wi-Fi fan data does not add a temperature capability', async () => {
    const { ensureSetpointCapability } = require('../../lib/utils/OnoffAndSetpointGuard');
    const caps = new Set(['onoff', 'dim']);
    const fan = {
      driver: { id: 'wifi_fan', manifest: { class: 'fan' } },
      hasCapability: (c) => caps.has(c),
      addCapability: async (c) => { caps.add(c); },
    };
    const dps = { 1: false, 2: 'normal', 3: 6, 8: 'forward', 15: false, 16: 64, 17: 0, 22: 'off' };
    for (const dp of Object.keys(dps)) {await ensureSetpointCapability(fan, dp);}
    assert.deepStrictEqual([...caps], ['onoff', 'dim']);
  });
});
