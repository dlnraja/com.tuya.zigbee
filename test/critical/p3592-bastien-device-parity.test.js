'use strict';
// P3592 - Bastien device parity (13/12/2026): every feature Z2M / ZHA expose for the non-P3591 devices of Bastien's Homey
// must exist in the app. Sources: zhc src/devices/hobeian.ts ZG-301Z = tuyaOnOff({switchType, onOffCountdown}) (Koenkk),
// zhc src/lib/tuya.ts manuSpecificTuya3 switchType 0xd030 + tz.on_off_countdown (seconds, offWaitTime = onTime),
// ZHA zhaquirks/tuya TuyaZBExternalSwitchTypeCluster 0xD030, zhc tuya.ts TS0043 (battery + 9 actions),
// ZHA zhaquirks/tuya/ts0043.py (short/double/long x 3), zhc nodon.ts + ZHA zhaquirks/nodon/pilot_wire.py (0xFC00, KB only).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const HEAL = path.join(ROOT, 'lib', 'tuya', 'HobeianZg301zHeal.js');
const hasHeal = fs.existsSync(HEAL);
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const flatSettings = (arr, out = []) => { for (const s of arr || []) { if (s.children) { flatSettings(s.children, out); } else { out.push(s); } } return out; };

function fakeDevice({ e001Accept = true, setting = 'state', store = {} } = {}) {
  const calls = [];
  const d = {
    zclNode: { endpoints: { 1: { clusters: {} } } },
    getSetting: (k) => ({ switch_mode: setting })[k] ?? null,
    getStoreValue: (k) => store[k],
    setSettings: async (o) => { calls.push(['setSettings', o]); },
    _writeE001Attribute: async (n, v) => { calls.push(['e001', n, v]); return n === 'externalSwitchType' ? e001Accept : false; },
    _writeOnOffAttribute: async (n, v) => { calls.push(['onoff', n, v]); return false; },
    log: () => {},
    calls,
  };
  return d;
}

describe('P3592 HOBEIAN ZG-301Z parity (Z2M switch_type / countdown / power_on_behavior)', () => {
  it('switch_type writes 0xE001/0xD030 externalSwitchType first and stops there when accepted', async function () {
    if (!hasHeal) { return; }
    const { forceSwitchTypeState } = require(HEAL);
    const d = fakeDevice({ e001Accept: true, setting: 'toggle' });
    const ok = await forceSwitchTypeState(d, 'toggle');
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(d.calls[0], ['e001', 'externalSwitchType', 0]);
    assert.ok(!d.calls.some((c) => c[1] === 'switchMode'), 'no 0xD020 / 0x8004 write when 0xD030 accepted');
    assert.ok(!d.calls.some((c) => c[0] === 'setSettings'), 'setting already equal - not rewritten');
  });

  it('switch_type keeps 0xD020 / genOnOff fallbacks only when 0xD030 is refused', async function () {
    if (!hasHeal) { return; }
    const { forceSwitchTypeState } = require(HEAL);
    const d = fakeDevice({ e001Accept: false, setting: 'toggle' });
    await forceSwitchTypeState(d, 'state');
    assert.deepStrictEqual(d.calls[0], ['e001', 'externalSwitchType', 1]);
    assert.ok(d.calls.some((c) => c[0] === 'e001' && c[1] === 'switchMode'));
    assert.ok(d.calls.some((c) => c[0] === 'setSettings' && c[1].switch_mode === 'state'));
  });

  it('boot heal keeps the user switch_type (explicit store wins, P2632 state stays the default)', function () {
    if (!hasHeal) { return; }
    const { preferredSwitchType } = require(HEAL);
    assert.strictEqual(preferredSwitchType(fakeDevice({ setting: 'state' })), 'state');
    assert.strictEqual(preferredSwitchType(fakeDevice({ setting: null })), 'state');
    assert.strictEqual(preferredSwitchType(fakeDevice({ setting: 'toggle' })), 'toggle');
    // a seeded/leftover momentary (P2632 kitchen auto-off) is NOT re-applied at boot without an explicit choice
    assert.strictEqual(preferredSwitchType(fakeDevice({ setting: 'momentary' })), 'state');
    assert.strictEqual(preferredSwitchType(fakeDevice({ setting: 'state', store: { p3592_switch_type_user: 'momentary' } })), 'momentary');
    const src = fs.readFileSync(HEAL, 'utf8');
    assert.ok(src.includes('await forceSwitchTypeState(device, preferredSwitchType(device));'));
    const dev = fs.readFileSync(path.join(ROOT, 'drivers', 'switch_1gang', 'device.js'), 'utf8');
    assert.ok(dev.includes("setStoreValue('p3592_switch_type_user'"), 'Settings change records the explicit choice');
    const drv = fs.readFileSync(path.join(ROOT, 'drivers', 'switch_1gang', 'driver.js'), 'utf8');
    assert.ok(drv.includes("setStoreValue?.('p3592_switch_type_user'"), 'flow card records the explicit choice');
  });

  it('countdown uses onWithTimedOff in seconds with offWaitTime = onTime (zhc tz.on_off_countdown)', async function () {
    if (!hasHeal) { return; }
    const { setHobeianCountdown } = require(HEAL);
    const sent = [];
    const d = { zclNode: { endpoints: { 1: { clusters: { onOff: { onWithTimedOff: async (a) => { sent.push(a); } } } } } }, log: () => {} };
    assert.strictEqual(await setHobeianCountdown(d, 300), true);
    assert.deepStrictEqual(sent[0], { onOffControl: 0, onTime: 300, offWaitTime: 300 });
    sent.length = 0;
    await setHobeianCountdown(d, 99999);
    assert.strictEqual(sent[0].onTime, 43200, 'clamped to the Tuya 12 h maximum');
  });

  it('0xE001 re-force writes the attribute it read (0xD030) before the 0xD020 fallback', function () {
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'devices', 'UnifiedSwitchBase.js'), 'utf8');
    const i = src.indexOf("if (!await this._writeE001Attribute('externalSwitchType', SWITCH_MODE_TO_ZCL[sm.stored] ?? 0)) {");
    assert.ok(i > 0);
    assert.ok(src.indexOf("await this._writeE001Attribute('switchMode', SWITCH_MODE_TO_ZCL[sm.stored] ?? 0);", i) > i);
  });

  it('switch_1gang declares every Z2M ZG-301Z expose (switch, countdown, power_on_behavior, switch_type)', function () {
    if (!hasHeal) { return; }
    const c = readJson('drivers/switch_1gang/driver.compose.json');
    assert.ok(c.zigbee.productId.includes('ZG-301Z') && c.zigbee.manufacturerName.includes('HOBEIAN'));
    for (const cap of ['onoff', 'power_on_behavior']) { assert.ok(c.capabilities.includes(cap), cap); }
    const s = flatSettings(c.settings);
    const sm = s.find((x) => x.id === 'switch_mode');
    assert.deepStrictEqual(sm.values.map((v) => v.id).sort(), ['momentary', 'state', 'toggle']);
    const cd = s.find((x) => x.id === 'countdown_seconds');
    assert.strictEqual(cd.min, 0); assert.strictEqual(cd.max, 43200);
    const f = readJson('drivers/switch_1gang/driver.flow.compose.json');
    const actions = f.actions.map((a) => a.id);
    for (const a of ['switch_1gang_set_countdown', 'switch_1gang_set_switch_type', 'switch_1gang_set_power_on_behavior', 'switch_1gang_clear_countdown']) {
      assert.ok(actions.includes(a), a);
    }
  });
});

describe('P3592 TS0043 _TZ3000_vsxvaj9i parity (Z2M battery + 9 actions, ZHA short/double/long)', () => {
  it('button_wireless_3 covers the couple, battery and single/double/hold for buttons 1..3', function () {
    const c = readJson('drivers/button_wireless_3/driver.compose.json');
    assert.ok(c.zigbee.productId.includes('TS0043'));
    assert.ok(c.zigbee.manufacturerName.includes('_TZ3000_vsxvaj9i'));
    for (const cap of ['button.1', 'button.2', 'button.3', 'measure_battery']) { assert.ok(c.capabilities.includes(cap), cap); }
    const t = readJson('drivers/button_wireless_3/driver.flow.compose.json').triggers.map((x) => x.id);
    const p = 'button_wireless_3_button_3gang_button_';
    for (const n of [1, 2, 3]) {
      for (const k of ['pressed', 'double', 'long']) { assert.ok(t.includes(p + n + '_' + k), p + n + '_' + k); }
    }
    assert.ok(t.includes('button_wireless_3_battery_low'));
  });
  it('no 0x8004 operation-mode write for TS0043 (Z2M TS0043 exposes none; only TS004F has operation_mode)', function () {
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'button_wireless_3', 'device.js'), 'utf8');
    assert.ok(/never write 0x8004/.test(src));
  });
});

// P3594 supersedes the P3592 KB-only decision (dlnraja 13/12 21:57: cover the NodOn modules too): exactly one driver.
describe('P3592/P3594 NodOn SIN-4-FP-21 - exactly one driver, no invented couple', () => {
  it('only pilot_wire_nodon claims SIN-4-FP-21, with the exact NodOn couple', function () {
    const owners = [];
    for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const p = path.join(ROOT, 'drivers', d, 'driver.compose.json');
      if (!fs.existsSync(p)) { continue; }
      const z = JSON.parse(fs.readFileSync(p, 'utf8')).zigbee || {};
      if ((z.productId || []).includes('SIN-4-FP-21')) { owners.push(d); assert.deepStrictEqual(z.manufacturerName, ['NodOn'], d); }
    }
    assert.deepStrictEqual(owners, ['pilot_wire_nodon']);
  });
});

// P3592b (P3591 finding): empty-manufacturer drivers are wildcards for every productId they list. TS0004 (Tuya 4-gang
// switch module, Z2M TS0004_switch_module) on the radar fallbacks and TS0043 (3-button remote, exact couples live on
// button_wireless_3) on the remote fallbacks made Bastien's couples propose 2-3 drivers at pairing. master already has no
// such wildcard (placeholder manufacturer lists). Bastien couples must resolve to exactly one driver, wildcards included.
describe('P3592b Bastien couples resolve to exactly one driver (wildcard drivers included)', () => {
  const BASTIEN = [
    ['_TZ3000_ltt60asa', 'TS0004', 'switch_4gang'],
    ['HOBEIAN', 'ZG-301Z', 'switch_1gang'],
    ['_TZ3000_vsxvaj9i', 'TS0043', 'button_wireless_3'],
    ['_TZ3000_fllyghyj', 'SNZB-02', 'climate_sensor'],
    ['eWeLink', 'CK-TLSR8656-SS5-01(7014)', 'climate_sensor'],
  ];
  const fromCompose = () => fs.readdirSync(path.join(ROOT, 'drivers')).map((id) => {
    const f = path.join(ROOT, 'drivers', id, 'driver.compose.json');
    if (!fs.existsSync(f)) { return null; }
    const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee;
    return z ? { id, mfr: z.manufacturerName || [], pid: z.productId || [] } : null;
  }).filter(Boolean);
  const fromApp = () => (readJson('app.json').drivers || []).filter((d) => d.zigbee)
    .map((d) => ({ id: d.id, mfr: d.zigbee.manufacturerName || [], pid: d.zigbee.productId || [] }));
  const cands = (list, m, p) => list.filter((d) => d.pid.includes(p)
    && (d.mfr.length === 0 || d.mfr.map((x) => String(x).toLowerCase()).includes(m.toLowerCase()))).map((d) => d.id).sort();
  for (const [label, load] of [['compose', fromCompose], ['app.json', fromApp]]) {
    it(label + ': each Bastien couple has exactly its driver', () => {
      const list = load();
      for (const [m, p, want] of BASTIEN) { assert.deepStrictEqual(cands(list, m, p), [want], m + '|' + p); }
    });
    it(label + ': no empty-mfr driver lists TS0004 or TS0043 (non-radar / exact-owned pids)', () => {
      const bad = load().filter((d) => d.mfr.length === 0 && (d.pid.includes('TS0004') || d.pid.includes('TS0043'))).map((d) => d.id);
      assert.deepStrictEqual(bad, []);
    });
  }
  it('radar fallbacks keep their real radar productIds (no coverage loss for radars)', () => {
    for (const id of ['radar_sensor_2', 'radar_sensor_ceiling']) {
      const f = path.join(ROOT, 'drivers', id, 'driver.compose.json');
      if (!fs.existsSync(f)) { continue; }
      const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee;
      for (const p of ['TS0225', 'TS0601']) { assert.ok(z.productId.includes(p), id + ':' + p); }
    }
  });
});

