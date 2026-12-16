'use strict';
/**
 * P3626 - ZG-204ZL pairing productId guard.
 * zhc hobeian.ts: zigbeeModel ["ZG-204ZL", "HS204ZL"], fingerprint
 * TS0601 + _TZD200_gfng0whq, whiteLabel HYSYIOT HS204ZL.
 * Homey matches manufacturerName x productId, so every attested
 * modelId form must stay declared or pairing recognition breaks.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

test('P3626 presence_sensor_radar declares every ZG-204ZL productId form', () => {
  const compose = readJson('drivers/presence_sensor_radar/driver.compose.json');
  const mfrs = compose.zigbee.manufacturerName;
  const pids = compose.zigbee.productId;
  assert.ok(mfrs.includes('_TZD200_gfng0whq'), 'wire-case mfr declared');
  assert.ok(mfrs.includes('_tzd200_gfng0whq'), 'lowercase mfr declared');
  for (const pid of ['TS0601', 'ZG-204ZL', 'zg-204zl', 'HS204ZL', 'hs204zl']) {
    assert.ok(pids.includes(pid), `productId ${pid} declared for pairing`);
  }
});

test('P3626 app.json mirrors the ZG-204ZL productId forms', () => {
  const app = readJson('app.json');
  const drv = app.drivers.find((d) => d.id === 'presence_sensor_radar');
  assert.ok(drv, 'presence_sensor_radar in app.json');
  assert.ok(drv.zigbee.manufacturerName.includes('_TZD200_gfng0whq'));
  for (const pid of ['TS0601', 'ZG-204ZL', 'zg-204zl', 'HS204ZL', 'hs204zl']) {
    assert.ok(drv.zigbee.productId.includes(pid), `app.json productId ${pid}`);
  }
});

test('P3626 sacred-keep and reported couples pin every pairing form', () => {
  const sacred = readJson('config/architecture/publish-sacred-keep-couples.json').couples;
  const reported = readJson('data/leads/reported-couples.json').couples;
  for (const pid of ['TS0601', 'ZG-204ZL', 'HS204ZL']) {
    assert.ok(
      sacred.some((c) => c.mfr === '_TZD200_gfng0whq' && c.pid === pid
        && c.driverId === 'presence_sensor_radar'),
      `sacred pin _TZD200_gfng0whq|${pid}`,
    );
    assert.ok(
      reported.some((c) => c.mfr === '_TZD200_gfng0whq' && c.pid === pid),
      `reported couple _TZD200_gfng0whq|${pid}`,
    );
  }
});
