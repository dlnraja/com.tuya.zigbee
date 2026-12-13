'use strict';
// P3575 (issue #771, _TZ3000_lvhy15ix TS0003, Z2M TS0003_switch_module_2 in zhc tuya.ts): power-on behavior must
// reach ZCL-only 3-gang modules (no EF00). Z2M tuyaOnOff default powerOnBehavior = genOnOff 0x8002
// moesStartUpOnOff on EP1, one global value (off 0 / on 1 / previous 2); ZHA TuyaZBOnOffAttributeCluster
// power_on_state is the same attribute. Before: capability listener sent DP14 only, and a successful
// 0xE001 write skipped 0x8002.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');

const UnifiedSwitchBase = require(path.join(__dirname, '..', '..', 'lib', 'devices', 'UnifiedSwitchBase.js'));

class FakeOnOff {
  constructor(stored) { this.stored = stored; }
  async readAttributes(names) { const o = {}; for (const n of names) { o[n] = this.stored; } return o; }
}
FakeOnOff.ATTRIBUTES = { onOff: { id: 0 }, relayStatus: { id: 0x8002 } };

function fake({ e001 = false, onOffOk = true, ef00 = false, stored = 0 } = {}) {
  const calls = [];
  return {
    calls,
    zclNode: { endpoints: { 1: { clusters: { onOff: new FakeOnOff(stored) } } } },
    _isSwitchSubDevice: () => false,
    _hasTuyaDpCluster: () => ef00,
    async _writeE001Attribute(n, v) { calls.push(['E001', n, v]); return e001; },
    async _writeOnOffAttribute(n, v) { calls.push(['0x8002', n, v]); return onOffOk; },
    async _writeStartUpOnOff(m) { calls.push(['0x4003', m]); return true; },
    async _sendTuyaDP(dp, v) { calls.push(['DP', dp, v]); return true; },
    log: () => {},
  };
}
const apply = (dev, mode) => UnifiedSwitchBase.prototype._p3575ApplyPowerOn.call(dev, mode, 'test');

describe('P3575 #771 TS0003 _TZ3000_lvhy15ix power-on behavior on ZCL-only modules', () => {
  it('off writes genOnOff 0x8002 = 0 and reads it back (no EF00 -> E001 refused keeps 0x4003 + DP14 legacy)', async () => {
    const d = fake({ stored: 0 });
    const r = await apply(d, 'off');
    assert.ok(d.calls.some((c) => c[0] === '0x8002' && c[1] === 'powerOnState' && c[2] === 0));
    assert.strictEqual(r.readBack, 'off');
    assert.ok(r.via.includes('0x8002'));
  });

  it('P3579: 0x8002 is tried FIRST and, once confirmed, nothing else is sprayed (no E001, no 0x4003, no DP14)', async () => {
    const d = fake({ e001: true, stored: 2 });
    const r = await apply(d, 'previous');
    assert.ok(d.calls.some((c) => c[0] === '0x8002' && c[2] === 2));
    assert.ok(!d.calls.some((c) => c[0] === 'E001'));
    assert.ok(!d.calls.some((c) => c[0] === 'DP'));
    assert.ok(!d.calls.some((c) => c[0] === '0x4003'));
    assert.strictEqual(r.readBack, 'memory');
  });

  it('pure Tuya DP nodes (TS0601 / EF00 only) still get DP14', async () => {
    const d = fake({ e001: true, ef00: true });
    d._protocolInfo = { protocol: 'TUYA_DP', isPureTuyaDP: true, preferDpTx: true };
    await apply(d, 'on');
    assert.ok(d.calls.some((c) => c[0] === 'DP' && c[1] === 14 && c[2] === 1));
  });
});
