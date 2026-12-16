'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// P3618: UnifiedSensorBase must load the real UniversalDataHandler
// (lib/UniversalDataHandler.js, EventEmitter with async initialize(zclNode)),
// not lib/utils/UniversalDataHandler.js, which is a static conversion facade
// without initialize/on. The wrong require made every UnifiedSensorBase
// device throw "initialize is not a function" (ZG-204Z diag v9.0.1695,
// log eec3ddee) and, after the P3604 guard, silently skipped the whole
// UDH listener path (dp/zcl/capability), leaving only the HYBRID fallback.

describe('P3618 UniversalDataHandler require in UnifiedSensorBase', () => {
  it('requires ../UniversalDataHandler, not the static facade in ../utils', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', '..', 'lib', 'devices', 'UnifiedSensorBase.js'),
      'utf8'
    );
    assert.match(
      src,
      /const UniversalDataHandler = lazy\(\(\) => require\('\.\.\/UniversalDataHandler'\)/,
      'UnifiedSensorBase must require the real UDH class from lib/'
    );
    assert.doesNotMatch(
      src,
      /require\('\.\.\/utils\/UniversalDataHandler'\)/,
      'the static facade in lib/utils must not be loaded as the instance handler'
    );
  });

  it('lib/UniversalDataHandler is an EventEmitter class with initialize/on', () => {
    const UniversalDataHandler = require('../../lib/UniversalDataHandler');
    assert.strictEqual(typeof UniversalDataHandler, 'function');
    const fakeDevice = {
      getName: () => 'test-device',
      getSettings: () => ({}),
      getStore: () => ({}),
      getData: () => ({}),
      log: () => {},
      error: () => {},
    };
    const handler = new UniversalDataHandler(fakeDevice, { verbose: false });
    assert.strictEqual(typeof handler.initialize, 'function');
    assert.strictEqual(typeof handler.on, 'function');
    assert.strictEqual(typeof handler.emit, 'function');
  });
});
