'use strict';

// P3658b (GH #683 _TZE200_rhgsbacq ZG-204ZV 4-in-1 battery + GH #767 _TZ3000_7y90pany|TS0222 pin).

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { describe, it } = (function pickRunner() {
  if (typeof global.describe === 'function' && typeof global.it === 'function') {
    return { describe: global.describe, it: global.it };
  }
  return require('node:test');
})();

describe('P3658b: GH #683 ZG-204ZV and GH #767 TS0222 pin', () => {
  it('places _TZE200_rhgsbacq under ZG_204ZV_MULTISENSOR with DP111 temp', () => {
    const SENSOR_CONFIGS = require(path.join(ROOT, 'lib/data/SensorConfigs.js'));
    assert.ok(SENSOR_CONFIGS.ZG_204ZV_MULTISENSOR.sensors.includes('_TZE200_rhgsbacq'));
    assert.ok(!SENSOR_CONFIGS.HOBEIAN_ZG204ZM.sensors.includes('_TZE200_rhgsbacq'));
    assert.strictEqual(SENSOR_CONFIGS.ZG_204ZV_MULTISENSOR.dpMap[111].cap, 'measure_temperature');
    assert.strictEqual(SENSOR_CONFIGS.ZG_204ZV_MULTISENSOR.dpMap[110].cap, 'measure_battery');
    assert.strictEqual(SENSOR_CONFIGS.ZG_204ZV_MULTISENSOR.dpMap[101].divisor, 1);
  });

  it('uses battery (2xAAA DP110) in battery engines and presence_sensor_radar in emergency maps', () => {
    const singleLineFiles = [
      'lib/battery/BatteryCascadeEngine.js',
      'lib/battery/BatteryMasterEngine.js',
      'lib/battery/UnifiedBatteryHandler.js',
    ];
    for (const rel of singleLineFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const idx = src.indexOf("'_TZE200_rhgsbacq'");
      assert.ok(idx !== -1, `${rel} missing _TZE200_rhgsbacq`);
      const end = src.indexOf('\n', idx);
      const line = src.slice(idx, end === -1 ? idx + 220 : end);
      assert.ok(!line.includes("'USB'") && !line.includes('USB_POWERED'), `${rel} still marks _TZE200_rhgsbacq as USB`);
      assert.ok(line.includes('110'), `${rel} should reference DP 110 battery`);
    }
    const dbSrc = fs.readFileSync(path.join(ROOT, 'lib/battery/BatteryProfileDatabase.js'), 'utf8');
    const dbIdx = dbSrc.indexOf("'_TZE200_rhgsbacq'");
    assert.ok(dbIdx !== -1, 'BatteryProfileDatabase.js missing _TZE200_rhgsbacq');
    const dbEnd = dbSrc.indexOf('},', dbIdx);
    const dbBlock = dbSrc.slice(dbIdx, dbEnd === -1 ? dbIdx + 260 : dbEnd);
    assert.ok(!dbBlock.includes("'USB'") && !dbBlock.includes('USB_POWERED'), 'BatteryProfileDatabase.js still marks _TZE200_rhgsbacq as USB');
    assert.ok(dbBlock.includes('110'), 'BatteryProfileDatabase.js should reference DP 110 battery');

    const ef = fs.readFileSync(path.join(ROOT, 'lib/emergency/EmergencyDeviceFix.js'), 'utf8');
    const efIdx = ef.indexOf("'_TZE200_rhgsbacq'");
    assert.ok(ef.slice(efIdx, efIdx + 260).includes("'presence_sensor_radar'"));

    const kp = fs.readFileSync(path.join(ROOT, 'lib/protocol/KnownProtocolsDatabase.js'), 'utf8');
    const kpIdx = kp.indexOf("'_TZE200_rhgsbacq'");
    assert.ok(kp.slice(kpIdx, kpIdx + 260).includes('110'));

    const ts = fs.readFileSync(path.join(ROOT, 'lib/tuya/TS0601_EMERGENCY_FIX.js'), 'utf8');
    const tsIdx = ts.indexOf("DEVICE_DP_MAPPINGS");
    const rhIdx = ts.indexOf("'_TZE200_rhgsbacq'", tsIdx);
    assert.ok(ts.slice(rhIdx, rhIdx + 360).includes('111'));
  });

  it('pins _TZ3000_7y90pany|TS0222 on illuminance_sensor (#767)', () => {
    const sacred = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8'));
    const couples = sacred.couples || sacred;
    assert.ok(couples.some((c) => c.mfr === '_TZ3000_7y90pany' && c.pid === 'TS0222' && c.driverId === 'illuminance_sensor'));
  });

  it('maps _TZE200_rhgsbacq to ZG_204ZV in EnrichedDPMappings and TuyaEF00Manager passive mode', () => {
    const edm = fs.readFileSync(path.join(ROOT, 'lib/tuya/EnrichedDPMappings.js'), 'utf8');
    assert.ok(edm.includes('PRESENCE_SENSOR_DPS.ZG_204ZV'));
    const ef00 = fs.readFileSync(path.join(ROOT, 'lib/tuya/TuyaEF00Manager.js'), 'utf8');
    const idx = ef00.indexOf("'_TZE200_rhgsbacq'");
    assert.ok(ef00.slice(idx, idx + 360).includes('111: { capability: \'measure_temperature\''));
  });
});
