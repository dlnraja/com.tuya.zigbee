'use strict';
// P3579 - Gabriel Pedrosa Machado (gpmachado, HomeSuite author) PM 2026-12-13 + his MIT apps
// github.com/gpmachado/com.gpm.novadigital (lib/TuyaZclBase.js, lib/ExtendedOnOffCluster.js,
// lib/TuyaPowerOnStateCluster.js, lib/connectedDevices.js) and github.com/gpmachado/com.gpm.tuya docs/FINDINGS.md.
// 1) pure-ZCL TS0003 with a manifest 61184 stub is not treated as a Tuya DP node (no DP14/15/16 spray)
// 2) power-on uses ONE verified method, remembered in store, replayed alone; incoherent read-back is masked
// 3) intelligent EF00 / HYBRID / IAS detection is unchanged; a real DP frame (passive listening) unmasks EF00
// 4) 0xE001 attributes serialise as enum8 (0x30) - ZCLDataTypes.enum8 is a factory, it threw on every write
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const sel = require(path.join(ROOT, 'lib', 'zigbee', 'PowerOnMethodSelector.js'));
const { detectIntelligentProtocol } = require(path.join(ROOT, 'lib', 'protocol', 'IntelligentProtocolDetect.js'));
const UnifiedSwitchBase = require(path.join(ROOT, 'lib', 'devices', 'UnifiedSwitchBase.js'));
const TuyaE001Cluster = require(path.join(ROOT, 'lib', 'clusters', 'TuyaE001Cluster.js'));

function nodeWith(clusterNames) {
  const clusters = {};
  for (const n of clusterNames) { clusters[n] = {}; }
  return { endpoints: { 1: { clusters } } };
}
function devFor(mfr, pid, clusterNames, extra = {}) {
  const store = {};
  return Object.assign({
    zclNode: nodeWith(clusterNames),
    getSettings: () => ({ zb_manufacturer_name: mfr, zb_model_id: pid }),
    getData: () => ({ manufacturerName: mfr, productId: pid }),
    getStore: () => store,
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => { store[k] = v; },
    unsetStoreValue: async (k) => { delete store[k]; },
    log: () => {},
    _store: store,
  }, extra);
}
function withProtocol(d) { d._protocolInfo = detectIntelligentProtocol(d, d.zclNode); return d; }

class FakeOnOff {
  constructor(stored) { this.stored = stored; }
  async readAttributes(names) { const o = {}; for (const n of names) { o[n] = this.stored; } return o; }
}
FakeOnOff.ATTRIBUTES = { onOff: { id: 0 }, relayStatus: { id: 0x8002 } };

function switchFake({ ok8002 = true, okE001 = true, rb8002, rbE001 } = {}) {
  const calls = [];
  const d = withProtocol(devFor('_TZ3000_fawk5xjv', 'TS0003', ['basic', 'onOff', 'tuya', 'tuyaE001']));
  const e001 = { async readAttributes() { return { powerOnBehavior: rbE001 }; } };
  d.zclNode.endpoints[1].clusters.onOff = new FakeOnOff(rb8002);
  d.zclNode.endpoints[1].clusters.tuyaE001 = e001;
  Object.assign(d, {
    calls,
    gangCount: 3,
    tuyaEF00Manager: { sendDP: async () => { calls.push(['DP']); } },
    _isSwitchSubDevice: () => false,
    async _writeOnOffAttribute(n, v) { calls.push(['0x8002', n, v]); return ok8002; },
    async _writeE001Attribute(n, v, o) { calls.push(['E001', n, v, !!(o && o.allEndpoints)]); return okE001; },
    async _writeStartUpOnOff(m) { calls.push(['0x4003', m]); return true; },
    async _sendTuyaDP(dp, v) { calls.push(['DP', dp, v]); return true; },
  });
  return d;
}
const apply = (d, mode) => UnifiedSwitchBase.prototype._p3575ApplyPowerOn.call(d, mode, 'test');

describe('P3579 gpmachado: pure-ZCL detection, one verified power-on method, incoherence masking', () => {
  it('TS0003 _TZ3000 with manifest 61184 stub -> zcl_only, ef00Ignored, not a DP node', () => {
    const d = withProtocol(devFor('_TZ3000_fawk5xjv', 'TS0003', ['basic', 'onOff', 'tuya', 'tuyaE001']));
    assert.strictEqual(d._protocolInfo.protocol, 'zcl_only');
    assert.strictEqual(d._protocolInfo.ef00Ignored, true);
    assert.strictEqual(sel.hasProvenEf00(d), false);
    assert.strictEqual(sel.isPureZcl(d), true);
    d.tuyaEF00Manager = {}; // BaseUnifiedDevice always attaches one
    assert.strictEqual(UnifiedSwitchBase.prototype._hasTuyaDpCluster.call(d), false);
  });

  it('passive listening: one real DP frame proves EF00 and unmasks the DP path (persisted)', () => {
    const d = withProtocol(devFor('_TZ3000_fawk5xjv', 'TS0003', ['basic', 'onOff', 'tuya']));
    d.tuyaEF00Manager = {};
    sel.markEf00Seen(d);
    assert.strictEqual(sel.hasProvenEf00(d), true);
    assert.strictEqual(sel.isPureZcl(d), false);
    assert.strictEqual(UnifiedSwitchBase.prototype._hasTuyaDpCluster.call(d), true);
    assert.strictEqual(d._store[sel.EF00_SEEN_KEY], true);
  });

  it('genuine EF00 / hybrid / IAS detection is intact (TS0601 _TZE, ZG-204Z, TS0203)', () => {
    const mcu = withProtocol(devFor('_TZE200_r731zlxk', 'TS0601', ['basic', 'tuya']));
    assert.strictEqual(mcu._protocolInfo.isPureTuyaDP, true);
    assert.strictEqual(sel.hasProvenEf00(mcu), true);
    assert.deepStrictEqual(sel.candidateMethods(mcu), ['dp14']);
    const hyb = withProtocol(devFor('_TZE204_aagrxlbd', 'TS0601', ['basic', 'onOff', 'tuya']));
    assert.notStrictEqual(hyb._protocolInfo.protocol, 'zcl_only');
    assert.strictEqual(sel.candidateMethods(hyb)[0], 'dp14');
    const radar = withProtocol(devFor('HOBEIAN', 'ZG-204Z', ['basic', 'iasZone', 'tuya']));
    assert.notStrictEqual(radar._protocolInfo.protocol, 'zcl_only');
    assert.ok(!radar._protocolInfo.ef00Ignored);
    const ias = withProtocol(devFor('_TZ3000_7tbsruql', 'TS0203', ['basic', 'iasZone', 'powerConfiguration']));
    assert.strictEqual(ias._protocolInfo.protocol, 'ZCL');
  });

  it('pure-ZCL power-on writes ONE method (0x8002), never DP14, and stores it', async () => {
    const d = switchFake({ rb8002: 'Remember' });
    const r = await apply(d, 'previous');
    assert.deepStrictEqual(d.calls.map((c) => c[0]), ['0x8002']);
    assert.strictEqual(r.method, 'onoff_8002');
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.readBack, 'memory');
    assert.strictEqual(d._store[sel.STORE_KEY].method, 'onoff_8002');
  });

  it('remembered method is replayed alone on the next change', async () => {
    const d = switchFake({ rbE001: 1 });
    d._store[sel.STORE_KEY] = { method: 'e001_d010', verified: true };
    const r = await apply(d, 'on');
    assert.deepStrictEqual(d.calls, [['E001', 'powerOnBehavior', 1, true]]);
    assert.strictEqual(r.method, 'e001_d010');
  });

  it('incoherent read-back masks that method and moves to the next one (no spray)', async () => {
    const d = switchFake({ rb8002: 0, rbE001: 2 });
    const r = await apply(d, 'memory');
    assert.deepStrictEqual(d.calls.map((c) => c[0]), ['0x8002', 'E001']);
    assert.strictEqual(r.method, 'e001_d010');
    assert.deepStrictEqual(d._store[sel.MASK_KEY], ['onoff_8002']);
    d.calls.length = 0;
    delete d._store[sel.STORE_KEY];
    await apply(d, 'memory');
    assert.strictEqual(d.calls[0][0], 'E001');
    assert.ok(!d.calls.some((c) => c[0] === 'DP'));
  });

  it('refused writes fall through, DP14 never reached without proven EF00', async () => {
    const d = switchFake({ ok8002: false, okE001: false });
    d._writeStartUpOnOff = async () => { d.calls.push(['0x4003']); return false; };
    const r = await apply(d, 'off');
    assert.strictEqual(r.method, null);
    assert.ok(!d.calls.some((c) => c[0] === 'DP'));
  });

  it('0xE001 attributes are real enum8 data types (0x30) returning numbers', () => {
    const A = TuyaE001Cluster.ATTRIBUTES;
    for (const k of ['powerOnBehavior', 'externalSwitchType']) {
      assert.strictEqual(typeof A[k].type.toBuffer, 'function', k);
      assert.strictEqual(A[k].type.id, 0x30, k);
      const b = Buffer.alloc(1);
      A[k].type.toBuffer(b, 2, 0);
      assert.strictEqual(A[k].type.fromBuffer(b, 0), 2);
    }
    assert.strictEqual(A.externalSwitchType.id, 0xD030);
  });

  it('switch_mode writes 0xD030 externalSwitchType first; child lock tries genOnOff 0x8000 before DP16', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'devices', 'UnifiedSwitchBase.js'), 'utf8');
    assert.ok(/_writeE001Attribute\('externalSwitchType', smValue\) \|\| await this\._writeE001Attribute\('switchMode', smValue\)/.test(src));
    assert.ok(/_writeOnOffAttribute\('childLock', lockValue\)\)[\s\S]{0,200}else if \(this\._hasTuyaDpCluster\(\)\)/.test(src));
  });

  it('ConnectedGangRegistry (master) mirrors EP1 values to gang siblings only', async () => {
    const p = path.join(ROOT, 'lib', 'utils', 'ConnectedGangRegistry.js');
    if (!fs.existsSync(p)) { return; }
    const { getNodeDevices, mirrorToSiblings } = require(p);
    const node = {};
    const got = [];
    const mk = (sub) => ({ zclNode: node, getData: () => { return sub ? { subDeviceId: sub } : {}; }, setSettings: async (s) => { got.push([sub, s]); } });
    const main = mk(null); const g2 = mk('secondSwitch'); const other = { zclNode: {}, getData: () => ({}), setSettings: async () => { got.push(['other']); } };
    const driver = { getDevices: () => [main, g2, other] };
    main.driver = driver; g2.driver = driver;
    assert.strictEqual(getNodeDevices(main).length, 2);
    assert.strictEqual(await mirrorToSiblings(main, { power_on_behavior: 'on' }), 1);
    assert.strictEqual(await mirrorToSiblings(g2, { power_on_behavior: 'on' }), 0);
    assert.deepStrictEqual(got, [['secondSwitch', { power_on_behavior: 'on' }]]);
  });

  it('changed P3579 files are Latin-1 and carry no IEEE address', () => {
    const files = ['lib/zigbee/PowerOnMethodSelector.js', 'lib/zigbee/NumericEnum8.js', 'lib/devices/UnifiedSwitchBase.js',
      'lib/clusters/TuyaE001Cluster.js', 'lib/protocol/HardwareDetectionShim.js', 'lib/utils/ConnectedGangRegistry.js',
      'docs/knowledge/KB/GPMACHADO_MIT_PATTERNS.md'];
    for (const f of files) {
      const p = path.join(ROOT, f);
      if (!fs.existsSync(p)) { continue; }
      const s = fs.readFileSync(p, 'utf8');
      assert.ok(![...s].some((ch) => ch.charCodeAt(0) > 0xff), f + ' non Latin-1');
      assert.ok(!/\b(?:[0-9a-f]{2}:){7}[0-9a-f]{2}\b/i.test(s), f + ' IEEE');
      assert.ok(!/\b0x[0-9a-f]{16}\b/i.test(s), f + ' IEEE hex');
    }
  });
});
