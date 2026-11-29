'use strict';

/**
 * P3432 - HOBEIAN ZG-204ZK "pairs but completely dead" (forum 140352 #2283) + nt4pquef long name (#2284)
 * Sources: Z2M hobeian.ts (ZG-204ZK tuyaBase dp:true), zigpy/zha tests/data/devices/hobeian-zg-204zk.json
 * (in: 0x0000/0x0001/0x0003/0x0500/0xEF00), zha-device-handlers#4837 (0x0406 variant), deCONZ#8573.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, it } = require('../_support/dual-runner');

const ROOT = path.resolve(__dirname, '../..');
const { detectIntelligentProtocol } = require(path.join(ROOT, 'lib/protocol/IntelligentProtocolDetect'));
const { isHobeianDpRadar } = require(path.join(ROOT, 'lib/protocol/HobeianDpRadarModels'));

function fakeDevice(mfr, pid) {
  const s = { zb_manufacturer_name: mfr, zb_model_id: pid };
  return { getSetting: (k) => s[k], getSettings: () => ({ ...s }), getData: () => ({}), getStoreValue: () => null };
}
function node(clusters) {
  return { endpoints: { 1: { clusters: Object.fromEntries(clusters.map((c) => [c, {}])) } } };
}

describe('P3432 HOBEIAN DP radar protocol (ZG-204ZK #2283)', () => {
  it('ZG-204ZK with native IAS Zone + EF00 keeps Tuya DP primary and ZCL listen as fallback', () => {
    const r = detectIntelligentProtocol(fakeDevice('HOBEIAN', 'ZG-204ZK'),
      node(['basic', 'powerConfiguration', 'identify', 'iasZone', 'tuya']));
    assert.strictEqual(r.isTuyaDP, true, r.reason);
    assert.strictEqual(r.preferDpTx, true);
    assert.strictEqual(r.listenHybrid, true, 'IAS/occupancy stay armed as RX fallback');
    assert.strictEqual(r.reason, 'hobeian_dp_radar_ef00_with_zcl_fallback');
  });

  it('occupancy (0x0406) firmware variant and hidden-EF00 interview also stay DP primary', () => {
    const occ = detectIntelligentProtocol(fakeDevice('HOBEIAN', 'ZG-204ZK'),
      node(['basic', 'powerConfiguration', 'identify', 'occupancySensing', 'tuya']));
    assert.strictEqual(occ.isTuyaDP, true);
    const hidden = detectIntelligentProtocol(fakeDevice('HOBEIAN', 'ZG-204ZK'),
      node(['basic', 'powerConfiguration', 'identify', 'iasZone']));
    assert.strictEqual(hidden.isTuyaDP, true, hidden.reason);
    assert.strictEqual(hidden.listenHybrid, true);
    assert.strictEqual(hidden.reason, 'hobeian_dp_radar_hidden_ef00_hybrid');
  });

  it('is keyed on brand + exact radar modelId, never on manufacturerName alone', () => {
    assert.strictEqual(isHobeianDpRadar('HOBEIAN', 'ZG-204ZK'), true);
    assert.strictEqual(isHobeianDpRadar('hobeian', 'zg-204zk'), true);
    assert.strictEqual(isHobeianDpRadar('AOYAN', 'AY-204ZX'), true);
    assert.strictEqual(isHobeianDpRadar('HOBEIAN', 'TZ-24G-MZ G1'), true);
    assert.strictEqual(isHobeianDpRadar('HOBEIAN', ''), false);
    assert.strictEqual(isHobeianDpRadar('HOBEIAN', 'ZG-227Z'), false, 'non-radar HOBEIAN untouched');
    assert.strictEqual(isHobeianDpRadar('_TZ3000_abcdefgh', 'ZG-204ZK'), false);
    // unrelated IAS sensor with leftover EF00 keeps the old ZCL-primary verdict
    const ias = detectIntelligentProtocol(fakeDevice('HOBEIAN', 'ZG-227Z'),
      node(['basic', 'powerConfiguration', 'iasZone', 'tuya']));
    assert.strictEqual(ias.isTuyaDP, false);
    assert.strictEqual(ias.reason, 'ef00_and_zcl_present');
  });

  it('EF00 manager arms passive RX for HOBEIAN DP radars when 0xEF00 is hidden', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib/tuya/TuyaEF00Manager.js'), 'utf8');
    assert.ok(/isHobeianDpRadar\(manufacturer, model\)/.test(src));
    assert.ok(/modelUpper\.startsWith\('TS130'\) \|\| hobeianDp\)/.test(src));
  });

  it('ZG-204ZK config drops the 60 s poll (sleepy CR2450) and keeps DP1 presence', () => {
    const { getSensorConfig } = require(path.join(ROOT, 'drivers/presence_sensor_radar/configs'));
    const cfg = getSensorConfig('HOBEIAN', 'ZG-204ZK');
    assert.strictEqual(cfg.configName, 'HOBEIAN_ZG204ZK');
    assert.strictEqual(cfg.needsPolling, false);
    assert.strictEqual(cfg.dpMap[1].cap, 'alarm_motion');
    assert.strictEqual(getSensorConfig('_TZE200_ka8l86iu', 'TS0601').needsPolling, false);
  });

  it('radar sends ONE non-blocking Tuya magic read for a sleepy HOBEIAN DP radar, none for others', () => {
    const out = execFileSync(process.execPath, ['-e', `
      const Module = require('module');
      const path = require('path');
      const orig = Module._load;
      const calls = [];
      Module._load = function(req, parent, isMain) {
        if (req === 'homey') return { ZigBeeDevice: class {}, Device: class {} };
        if (req === 'homey-zigbeedriver') return { ZigBeeDevice: class {} };
        if (/TuyaMagicPacket$/.test(req)) return { sendTuyaMagicPacket: async (d, n, ep, o) => { calls.push({ ep, force: !!(o && o.force) }); return true; } };
        return orig.apply(this, arguments);
      };
      const Cls = require('./drivers/presence_sensor_radar/device');
      const mk = (mfr, pid) => {
        const d = Object.create(Cls.prototype);
        d.log = () => {}; d.error = () => {};
        d.getSetting = (k) => (k === 'zb_manufacturer_name' ? mfr : k === 'zb_model_id' ? pid : undefined);
        d.getStoreValue = () => undefined; d.setStoreValue = async () => {};
        d.getData = () => ({});
        d.mainsPowered = false;
        return d;
      };
      (async () => {
        const zcl = { endpoints: { 1: { clusters: {} } } };
        const zk = mk('HOBEIAN', 'ZG-204ZK');
        await zk._ensureRadarMagicHandshake(zcl);
        await zk._ensureRadarMagicHandshake(zcl);
        const other = mk('_TZE200_abcdefgh', 'TS0601');
        await other._ensureRadarMagicHandshake(zcl);
        await new Promise((r) => setTimeout(r, 20));
        process.stdout.write(JSON.stringify(calls));
      })().catch((e) => { console.error(e); process.exit(1); });
    `], { cwd: ROOT, encoding: 'utf8' });
    const calls = JSON.parse(out.trim().split('\n').pop());
    assert.strictEqual(calls.length, 1, JSON.stringify(calls));
    assert.strictEqual(calls[0].force, false, 'non-forced: respects the P2685 cooldown');
  });

  it('compose keeps HOBEIAN + ZG-204ZK and carries no AOYAN/HEOBIAN/odd-case parasitic forms', () => {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/driver.compose.json'), 'utf8'));
    const m = new Set(c.zigbee.manufacturerName);
    const p = new Set(c.zigbee.productId);
    assert.ok(m.has('HOBEIAN') && p.has('ZG-204ZK') && p.has('zg-204zk'));
    for (const bad of ['AOYAN', 'aoyan', 'Aoyan', 'HEOBIAN', 'heobian', 'Heobian']) {assert.ok(!m.has(bad), bad);}
    for (const bad of ['Zg-204zk', 'ZG-204zk']) {assert.ok(!p.has(bad), bad);}
  });
});

describe('P3432 _TZE2841000000_nt4pquef long-name SGS02Z (forum #2284)', () => {
  it('soil_sensor owns the long-name form next to _TZE284_nt4pquef, compose and app.json', () => {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/soil_sensor/driver.compose.json'), 'utf8'));
    for (const f of ['_TZE2841000000_nt4pquef', '_tze2841000000_nt4pquef', '_TZE284_nt4pquef']) {
      assert.ok(c.zigbee.manufacturerName.includes(f), f);
    }
    assert.ok(c.zigbee.productId.includes('TS0601'));
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const owners = app.drivers.filter((d) => (d.zigbee?.manufacturerName || []).some((x) => x.toLowerCase() === '_tze2841000000_nt4pquef'))
      .map((d) => d.id);
    assert.deepStrictEqual(owners, ['soil_sensor']);
  });
});
