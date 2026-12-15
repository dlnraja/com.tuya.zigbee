'use strict';
// P3616: Ensure bastien-home unlocks full-fleet publish (447+ drivers) while protecting every Bastien house device.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SSOT = path.join(ROOT, 'config', 'architecture', 'bastien-publish-fleet-ssot.json');
const PRUNE = path.join(ROOT, 'scripts', 'maintenance', 'bastien-publish-fleet-prune.js');
const CEIL = path.join(ROOT, 'scripts', 'ci', 'driver-count-ceiling-gate.js');

describe('P3616 Bastien full-fleet support + mandatory house mesh protection', () => {
  it('SSOT enables full_fleet mode and bastien-home app.json covers every mandatory Bastien live device', () => {
    const ssot = JSON.parse(fs.readFileSync(SSOT, 'utf8'));
    assert.strictEqual(ssot.mode, 'full_fleet');
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const byId = new Map((app.drivers || []).map((d) => [d.id, d]));

    const mesh = ssot.liveMesh2026_09_24 || {};
    for (const item of [...(mesh.remotes || []), ...(mesh.routers || []), ...(mesh.sensors || [])]) {
      const drv = byId.get(item.driver);
      assert.ok(drv, `Missing Bastien house driver: ${item.driver}`);
      const mfrs = (drv.zigbee?.manufacturerName || []).map((s) => String(s).toLowerCase());
      const pids = (drv.zigbee?.productId || []).map((s) => String(s).toLowerCase());
      assert.ok(mfrs.includes(String(item.mfr).toLowerCase()), `${item.driver} missing ${item.mfr}`);
      assert.ok(pids.includes(String(item.pid).toLowerCase()), `${item.driver} missing ${item.pid}`);
    }
    assert.ok((app.drivers || []).length >= 447, `Expected >=447 drivers, got ${(app.drivers || []).length}`);
  });

  it('pruneBastienPublishFleet preserves all drivers in full_fleet mode and guards mandatory drivers', () => {
    const { pruneBastienPublishFleet } = require(PRUNE);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p3616-'));
    const appJson = path.join(tmp, 'app.json');
    const ssot = JSON.parse(fs.readFileSync(SSOT, 'utf8'));
    const mesh = ssot.liveMesh2026_09_24 || {};
    const required = [...new Set([...(mesh.remotes || []), ...(mesh.routers || []), ...(mesh.sensors || [])].map((x) => x.driver))];

    const sample = [...required, 'air_purifier', 'pet_feeder', 'smoke_sensor'].map((id) => ({ id, zigbee: {} }));
    fs.writeFileSync(appJson, JSON.stringify({ id: 'com.dlnraja.tuya.zigbee.bastien', drivers: sample, flow: { triggers: [] } }));
    const res = pruneBastienPublishFleet(appJson);
    assert.strictEqual(res.skipped, true);
    assert.strictEqual(res.mode, 'full_fleet');
    assert.strictEqual(res.after, sample.length);

    // Also verifies P3616b orphan flow card pruning (from compacted synthetic drivers) while keeping driver_id=*
    const { findOrphanCards } = require(path.join(ROOT, 'scripts', 'maintenance', 'bastien-pruned-validate.js'));
    fs.writeFileSync(appJson, JSON.stringify({
      id: 'com.dlnraja.tuya.zigbee.bastien',
      drivers: sample,
      flow: {
        triggers: [
          { id: 'device_back_online', args: [{ type: 'device', filter: 'driver_id=*' }] },
          { id: 'air_purifier_climate_turned_on', args: [{ type: 'device', filter: 'driver_id=air_purifier_climate' }] },
        ],
      },
    }));
    const res2 = pruneBastienPublishFleet(appJson);
    assert.strictEqual(res2.orphansRemoved, 1);
    const afterManifest = JSON.parse(fs.readFileSync(appJson, 'utf8'));
    assert.strictEqual(afterManifest.flow.triggers.length, 1);
    assert.strictEqual(afterManifest.flow.triggers[0].id, 'device_back_online');
    assert.deepStrictEqual(findOrphanCards(afterManifest), []);

    // Must throw if a mandatory Bastien house driver was stripped upstream
    fs.writeFileSync(appJson, JSON.stringify({ id: 'com.dlnraja.tuya.zigbee.bastien', drivers: [{ id: 'air_purifier', zigbee: {} }] }));
    assert.throws(() => pruneBastienPublishFleet(appJson), /mandatory Bastien house driver missing/);
  });

  it('driver-count ceiling allows 447-479 Bastien drivers and prepare-publish invokes strip-inert-manifest', () => {
    const g = require(CEIL);
    const cfg = g.loadConfig();
    assert.strictEqual(g.evaluate({ id: 'com.dlnraja.tuya.zigbee.bastien', drivers: Array.from({ length: 447 }, (_, i) => ({ id: `d${i}` })) }, cfg, 'bastien-home', 29).level, 'ok');
    const prep = fs.readFileSync(path.join(ROOT, 'scripts', 'prepare-publish.js'), 'utf8');
    assert.ok(prep.includes('strip-inert-manifest.cjs'));
    assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'maintenance', 'strip-inert-manifest.cjs')));
  });
});