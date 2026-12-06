'use strict';
// P3501 (Homey forum 26439 #5532 / #5537, Mates1134 + Cam; Johan's topic, read only): Moes smart knob
// _TZ3000_qja6nq5z / TS004F shows extra presses. TS004F remotes repeat the same ZCL frame (same
// transaction sequence number) when no default response comes back; the knob only had a 400 ms
// press window, so a repeat 0.5-1 s later ran the Flow again. Zigbee2MQTT (hasAlreadyProcessedMessage,
// 10 s per device+endpoint) and ZHA (TS004X last_tsn) drop such repeats by TSN. ButtonDevice already
// installs ZclTsnGate (P3387); the knob extends TuyaZigbeeDevice and had no gate.
// Apple Home / Siri: class and capabilities of the driver are unchanged (standard button class).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function knobWithNode() {
  const Knob = require('../../drivers/smart_knob_rotary/device');
  const dev = Object.create(Knob.prototype);
  dev.log = () => {};
  const delivered = [];
  dev.node = { handleFrame(ep, cluster, frame) { delivered.push([ep, cluster, Buffer.from(frame).toString('hex')]); return Promise.resolve(); } };
  return { dev, delivered };
}

// cluster-specific, client->server, TSN, cmd 0xFD (Tuya press), payload 0 = single
const press = (tsn) => Buffer.from([0x01, tsn, 0xFD, 0x00]);
// Level Control step (rotation), TSN, cmd 0x02
const step = (tsn) => Buffer.from([0x01, tsn, 0x02, 0x00, 0x0D, 0x00, 0x00]);

describe('P3501 smart_knob_rotary drops retransmitted ZCL frames', () => {
  it('the knob installs the gate from onNodeInit', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/smart_knob_rotary/device.js'), 'utf8');
    const init = src.slice(src.indexOf('async onNodeInit'));
    assert.ok(/this\._installKnobTsnGate\(\)/.test(init.slice(0, 1200)), 'onNodeInit must call _installKnobTsnGate early');
  });

  it('a byte-identical repeat 0.9 s later is dropped (beyond the old 400 ms window), a new TSN passes', async () => {
    const { dev, delivered } = knobWithNode();
    assert.strictEqual(typeof dev._installKnobTsnGate, 'function');
    assert.strictEqual(dev._installKnobTsnGate(), true);
    const realNow = Date.now;
    let t = 1000000;
    Date.now = () => t;
    try {
      await dev.node.handleFrame(1, 6, press(0x21));
      t += 900;
      await dev.node.handleFrame(1, 6, press(0x21));
      assert.strictEqual(delivered.length, 1, 'same TSN repeat must not reach listeners');
      t += 100;
      await dev.node.handleFrame(1, 6, press(0x22));
      assert.strictEqual(delivered.length, 2, 'a real second press carries a new TSN');
      t += 11000;
      await dev.node.handleFrame(1, 6, press(0x22));
      assert.strictEqual(delivered.length, 3, 'TSN recycled after the 10 s window is a new press');
    } finally { Date.now = realNow; }
  });

  it('rotation steps with distinct TSNs are never swallowed, repeats of one step are', async () => {
    const { dev, delivered } = knobWithNode();
    dev._installKnobTsnGate();
    const realNow = Date.now;
    let t = 5000000;
    Date.now = () => t;
    try {
      for (let i = 0; i < 5; i++) { t += 60; await dev.node.handleFrame(1, 8, step(0x30 + i)); }
      assert.strictEqual(delivered.length, 5);
      t += 500;
      await dev.node.handleFrame(1, 8, step(0x34));
      assert.strictEqual(delivered.length, 5);
    } finally { Date.now = realNow; }
  });

  it('installing twice wraps once; missing node is harmless', () => {
    const { dev } = knobWithNode();
    dev._installKnobTsnGate();
    const first = dev.node.handleFrame;
    dev._installKnobTsnGate();
    assert.strictEqual(dev.node.handleFrame, first);
    const bare = Object.create(require('../../drivers/smart_knob_rotary/device').prototype);
    bare.log = () => {};
    assert.strictEqual(bare._installKnobTsnGate(), false);
  });

  it('Apple Home / Siri: knob keeps the standard button class and capabilities', () => {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/smart_knob_rotary/driver.compose.json'), 'utf8'));
    assert.strictEqual(c.class, 'button');
    assert.ok(c.capabilities.includes('measure_battery'));
    assert.ok(c.capabilities.includes('button.press') && c.capabilities.includes('dim'));
  });
});
