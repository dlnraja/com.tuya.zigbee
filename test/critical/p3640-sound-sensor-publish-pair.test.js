'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

let describe, it;
if (typeof global.describe === 'function' && typeof global.it === 'function') {
  ({ describe, it } = global);
} else {
  ({ describe, it } = require('node:test'));
}

const ROOT = path.resolve(__dirname, '..', '..');

describe('P3640 sound_sensor_tuya manifest, interview parity & publish survival (_TZE204_r6kfl9ta / TS0601)', function () {
  if (typeof this.timeout === 'function') { this.timeout(30000); }

  const composePath = path.join(ROOT, 'drivers/sound_sensor_tuya/driver.compose.json');
  const appJsonPath = path.join(ROOT, 'app.json');
  const composeRaw = fs.readFileSync(composePath, 'utf8');
  const compose = JSON.parse(composeRaw);
  const app = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  const appDriver = (app.drivers || []).find((d) => d && d.id === 'sound_sensor_tuya');

  it('driver.compose.json is Latin-1 clean and keeps exact-pair TS0601 / _TZE204_r6kfl9ta without mandatory EF00', () => {
    const nonLatin1 = [...composeRaw].filter((ch) => ch.codePointAt(0) > 0xFF);
    assert.strictEqual(nonLatin1.length, 0, 'driver.compose.json must contain only Latin-1 characters');

    assert.strictEqual(compose.id, 'sound_sensor_tuya');
    assert.ok(!compose.deprecated, 'sound_sensor_tuya must not be deprecated');
    assert.ok(Array.isArray(compose.platforms) && compose.platforms.includes('local'));
    assert.ok(Array.isArray(compose.connectivity) && compose.connectivity.includes('zigbee'));

    const mfrs = compose.zigbee && compose.zigbee.manufacturerName;
    const pids = compose.zigbee && compose.zigbee.productId;
    assert.ok(Array.isArray(mfrs) && mfrs.includes('_TZE204_r6kfl9ta'));
    assert.ok(Array.isArray(pids) && pids.includes('TS0601'));

    const ep1 = compose.zigbee && compose.zigbee.endpoints && compose.zigbee.endpoints['1'];
    assert.ok(ep1 && Array.isArray(ep1.clusters), 'endpoint 1 clusters must be declared');
    for (const cid of [0, 4, 5]) {
      assert.ok(ep1.clusters.includes(cid), `endpoint 1 must declare cluster ${  cid}`);
    }
    assert.ok(!ep1.clusters.includes(61184), 'endpoint 1 must not mandate EF00 61184 (#100 exact-pair invariant)');

    assert.ok(!(compose.energy && compose.energy.batteries), 'mains-powered router must not declare batteries');
  });

  it('localized names expose both ZY-N1 and TZ-SC and match app.json', () => {
    assert.ok(appDriver, 'sound_sensor_tuya must exist in app.json');
    for (const loc of ['en', 'fr', 'nl']) {
      assert.ok(
        compose.name[loc] && compose.name[loc].includes('ZY-N1') && compose.name[loc].includes('TZ-SC'),
        `compose.name.${  loc  } must include ZY-N1 and TZ-SC`
      );
      assert.strictEqual(appDriver.name[loc], compose.name[loc], `app.json name.${  loc  } must match compose`);
    }
    if (compose.name.de) {
      assert.ok(compose.name.de.includes('ZY-N1') && compose.name.de.includes('TZ-SC'));
      assert.strictEqual(appDriver.name.de, compose.name.de);
    }
  });

  it('sound_sensor_tuya is not held out of publish and survives Zigbee compaction', () => {
    const holdPath = path.join(ROOT, 'config/publish-hold-drivers.json');
    if (fs.existsSync(holdPath)) {
      const holdDoc = JSON.parse(fs.readFileSync(holdPath, 'utf8'));
      const heldIds = (holdDoc.drivers || []).map((x) => typeof x === 'string' ? x : x && x.id);
      assert.ok(!heldIds.includes('sound_sensor_tuya'), 'sound_sensor_tuya must not be in publish-hold-drivers.json');
    }

    const compactPath = path.join(ROOT, 'scripts/maintenance/compact-zigbee-identifiers.cjs');
    if (fs.existsSync(compactPath)) {
      const { compactManifestFile } = require(compactPath);
      const tmp = path.join(os.tmpdir(), `p3640-compact-${  process.pid  }-${  Date.now()  }.json`);
      try {
        fs.copyFileSync(appJsonPath, tmp);
        compactManifestFile(tmp, { maxDriverCombos: 2000, maxTotalCombos: 55000, repoRoot: ROOT });
        const out = JSON.parse(fs.readFileSync(tmp, 'utf8'));
        const ss = (out.drivers || []).find((d) => d && d.id === 'sound_sensor_tuya');
        assert.ok(ss, 'sound_sensor_tuya must survive compactManifestFile');
        assert.ok((ss.zigbee.manufacturerName || []).includes('_TZE204_r6kfl9ta'), '_TZE204_r6kfl9ta must survive');
        assert.ok((ss.zigbee.productId || []).includes('TS0601'), 'TS0601 must survive');
      } finally {
        try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
      }
    }
  });
});
