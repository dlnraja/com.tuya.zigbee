'use strict';
// WHY(P3636 / BrutusNL RSH-SC021 diag e44a8305, v9.0.1718): identity re-arm
// re-ran button setup and stacked cluster listeners each time, multiplying
// press handling until the app crashed minutes after restart.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const { EventEmitter } = require('events');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');

class Base {}
const Mixed = PhysicalButtonMixin(Base);

describe('P3636 button re-arm listener leak (RSH-SC021)', () => {
  it('same cluster+event+key armed once across re-arms', () => {
    const dev = new Mixed();
    const cluster = new EventEmitter();
    let presses = 0;
    for (let i = 0; i < 5; i++) {
      dev._onPhysicalCluster(cluster, 'commandToggle', () => { presses++; }, 'onoff-commandToggle-1');
    }
    assert.strictEqual(cluster.listenerCount('commandToggle'), 1);
    cluster.emit('commandToggle');
    assert.strictEqual(presses, 1);
  });
  it('distinct keys still arm separately', () => {
    const dev = new Mixed();
    const cluster = new EventEmitter();
    assert.strictEqual(dev._onPhysicalCluster(cluster, 'command', () => {}, 'a'), true);
    assert.strictEqual(dev._onPhysicalCluster(cluster, 'command', () => {}, 'b'), true);
    assert.strictEqual(cluster.listenerCount('command'), 2);
  });
  it('cleanup removes registered listeners and allows clean re-arm', () => {
    const dev = new Mixed();
    const cluster = new EventEmitter();
    dev._onPhysicalCluster(cluster, 'attr.onOff', () => {}, 'onoff-attr-1');
    dev._removePhysicalClusterListeners();
    assert.strictEqual(cluster.listenerCount('attr.onOff'), 0);
    assert.strictEqual(dev._onPhysicalCluster(cluster, 'attr.onOff', () => {}, 'onoff-attr-1'), true);
    assert.strictEqual(cluster.listenerCount('attr.onOff'), 1);
  });
});
