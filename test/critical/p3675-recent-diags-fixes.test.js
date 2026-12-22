'use strict';

// P3675: Recent diagnostic log fixes (dual-runner: node --test + Mocha)
// 1. TuyaZigbeeDevice.setCapabilityValue & SafeCapabilityMixin: sync-only depth guard
//    so concurrent async onoff/dim writes do not false-abort as P2308 recursion,
//    while true synchronous set->safeSet->set loops still abort cleanly.
// 2. TuyaZigbeeDevice._blockBizarreValue: allow real measure_temperature /
//    measure_humidity on climate-capable radar multisensors (AY204T, ZG-204ZV,
//    HS204ZV, ZG-204ZH, ZG-204ZX, climate_sensor_presence, or dpMap-declared),
//    while keeping pure presence radars blocked against ghost climate data.
// 3. UniversalDataHandler: ZCL 0x0400 illuminanceMeasurement measuredValue
//    0x0000 -> 0 lux (not 1) and 0xFFFF -> 0 (not 3,576,021).

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { describe, it } = typeof global.describe === 'function'
  ? { describe: global.describe, it: global.it }
  : require('node:test');

const ROOT = path.resolve(__dirname, '..', '..');
const SafeCapabilityMixin = require(path.join(ROOT, 'lib/mixins/SafeCapabilityMixin'));

function loadMethodFromSource(relPath, methodSignature) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const start = src.indexOf(`${methodSignature  } {`);
  assert.ok(start >= 0, `Method not found: ${  methodSignature}`);
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = braceStart; i < src.length; i++) {
    if (src[i] === '{') {depth++;}
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.ok(end > braceStart, `Unbalanced braces for: ${  methodSignature}`);
  const fnSrc = src.slice(start, end + 1);
  // Compile method via an object literal wrapper
  const obj = eval(`({ ${  fnSrc  } })`); // eslint-disable-line no-eval
  const name = methodSignature.replace(/^async\s+/, '').split('(')[0].trim();
  return obj[name];
}

describe('P3675 recent diagnostic log fixes', () => {
  describe('1. P2308 concurrent async setCapabilityValue vs true sync recursion', () => {
    const setCap = loadMethodFromSource('lib/tuya/TuyaZigbeeDevice.js', 'async setCapabilityValue(capability, value)');

    it('allows 6 concurrent async setCapabilityValue calls without P2308 false abort', async () => {
      const errors = [];
      const written = [];
      const resolvers = [];
      const dev = {
        driver: { id: 'dimmable_recessed_led' },
        error: (msg) => errors.push(msg),
        log: () => {},
        setCapabilityValue: setCap,
        safeSetCapabilityValue(cap, val) {
          return new Promise((resolve) => {
            resolvers.push(() => {
              written.push([cap, val]);
              resolve(true);
            });
          });
        },
      };

      const promises = [
        dev.setCapabilityValue('onoff', true),
        dev.setCapabilityValue('dim', 0.32),
        dev.setCapabilityValue('onoff', false),
        dev.setCapabilityValue('dim', 0.67),
        dev.setCapabilityValue('onoff', true),
        dev.setCapabilityValue('dim', 1),
      ];

      assert.strictEqual(dev.__capSetDepth, 0, '__capSetDepth must return to 0 once promises yield');
      assert.strictEqual(errors.length, 0, 'No P2308 error expected for concurrent async writes');

      while (resolvers.length) {resolvers.shift()();}
      const results = await Promise.all(promises);
      assert.deepStrictEqual(results, [true, true, true, true, true, true]);
      assert.strictEqual(written.length, 6);
    });

    it('still aborts true synchronous setCapabilityValue -> safeSetCapabilityValue -> setCapabilityValue recursion', async () => {
      const errors = [];
      const dev = {
        driver: { id: 'dimmable_recessed_led' },
        error: (msg) => errors.push(msg),
        log: () => {},
        setCapabilityValue: setCap,
        safeSetCapabilityValue(cap, val) {
          return this.setCapabilityValue(cap, val);
        },
      };

      const res = await dev.setCapabilityValue('onoff', true);
      assert.strictEqual(res, false);
      assert.strictEqual(dev.__capSetDepth, 0);
      assert.ok(errors.some((e) => e.includes('[P2308] setCapabilityValue recursion aborted: onoff')));
    });

    it('SafeCapabilityMixin allows concurrent async writes and still blocks sync re-entry', async () => {
      const resolvers = [];
      const written = [];
      const dev = {
        destroyed: false,
        hasCapability: () => true,
        getCapabilityValue: () => null,
        safeSetCapabilityValue: SafeCapabilityMixin.safeSetCapabilityValue,
        setCapabilityValue(cap, val) {
          return new Promise((resolve) => {
            resolvers.push(() => {
              written.push([cap, val]);
              resolve();
            });
          });
        },
      };

      const p1 = dev.safeSetCapabilityValue('onoff', true);
      const p2 = dev.safeSetCapabilityValue('dim', 0.5);
      while (resolvers.length) {resolvers.shift()();}
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.strictEqual(r1, true);
      assert.strictEqual(r2, true);
      assert.strictEqual(written.length, 2);

      // Sync re-entry must abort
      const loopDev = {
        destroyed: false,
        hasCapability: () => true,
        getCapabilityValue: () => null,
        safeSetCapabilityValue: SafeCapabilityMixin.safeSetCapabilityValue,
        setCapabilityValue(cap, val) {
          return this.safeSetCapabilityValue(cap, val);
        },
      };
      const loopRes = await loopDev.safeSetCapabilityValue('onoff', true);
      assert.strictEqual(loopRes, true);
      assert.strictEqual(loopDev.__safeCapDepth, undefined);
    });
  });

  describe('2. _blockBizarreValue allows climate-capable radar multisensors', () => {
    const blockBizarre = loadMethodFromSource('lib/tuya/TuyaZigbeeDevice.js', '_blockBizarreValue(capability, value)');

    it('allows measure_temperature and measure_humidity on presence_radar_aoyan_ay204t', () => {
      const logs = [];
      const dev = {
        driver: { id: 'presence_radar_aoyan_ay204t' },
        log: (m) => logs.push(m),
        getCapabilityValue: () => null,
        _blockBizarreValue: blockBizarre,
      };
      assert.strictEqual(dev._blockBizarreValue('measure_temperature', 17.5), false);
      assert.strictEqual(dev._blockBizarreValue('measure_humidity', 61), false);
      assert.strictEqual(logs.length, 0);
    });

    it('allows measure_temperature and measure_humidity on ZG-204ZV modelId and dpMap-declared radars', () => {
      const devByModel = {
        driver: { id: 'presence_sensor_radar' },
        log: () => {},
        getData: () => ({ modelId: 'ZG-204ZV' }),
        getCapabilityValue: () => null,
        _blockBizarreValue: blockBizarre,
      };
      assert.strictEqual(devByModel._blockBizarreValue('measure_temperature', 21.3), false);
      assert.strictEqual(devByModel._blockBizarreValue('measure_humidity', 55), false);

      const devByDpMap = {
        driver: { id: 'presence_sensor_radar' },
        log: () => {},
        getData: () => ({ modelId: 'TS0601' }),
        _getRadarConfig: () => ({ dpMap: { 111: { cap: 'measure_temperature' }, 101: { cap: 'measure_humidity' } } }),
        getCapabilityValue: () => null,
        _blockBizarreValue: blockBizarre,
      };
      assert.strictEqual(devByDpMap._blockBizarreValue('measure_temperature', 19.0), false);
      assert.strictEqual(devByDpMap._blockBizarreValue('measure_humidity', 48), false);
    });

    it('still blocks ghost measure_temperature and measure_humidity on pure presence radars', () => {
      const logs = [];
      const pureRadar = {
        driver: { id: 'presence_sensor_radar' },
        log: (m) => logs.push(m),
        getData: () => ({ modelId: 'ZG-204ZM' }),
        _getRadarConfig: () => ({ dpMap: { 1: { cap: 'alarm_motion' }, 106: { cap: 'measure_luminance' } } }),
        getCapabilityValue: () => null,
        _blockBizarreValue: blockBizarre,
      };
      assert.strictEqual(pureRadar._blockBizarreValue('measure_temperature', 22), true);
      assert.strictEqual(pureRadar._blockBizarreValue('measure_humidity', 50), true);
      assert.strictEqual(logs.length, 2);
    });
  });

  describe('3. UniversalDataHandler ZCL 0x0400 illuminanceMeasurement 0x0000/0xFFFF guard', () => {
    it('maps raw=0 to 0 lux, raw=3011 to 2 lux, and raw=0xFFFF to 0 lux', () => {
      const src = fs.readFileSync(path.join(ROOT, 'lib/UniversalDataHandler.js'), 'utf8');
      const m = src.match(/illuminanceMeasurement:\s*\{[^\n]+transform:\s*([^}]+)\}/);
      assert.ok(m, 'illuminanceMeasurement transform must exist in UniversalDataHandler.js');
      const transform = eval(`(${  m[1].trim()  })`); // eslint-disable-line no-eval
      assert.strictEqual(transform(0), 0);
      assert.strictEqual(transform(-5), 0);
      assert.strictEqual(transform(0xFFFF), 0);
      assert.strictEqual(transform(Number.NaN), 0);
      assert.strictEqual(transform(1), 1);
      assert.strictEqual(transform(3011), 2);
      assert.strictEqual(transform(20001), 100);
    });
  });
});
