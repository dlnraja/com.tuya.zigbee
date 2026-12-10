'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const TuyaDpProfileDevice = require('../../lib/devices/TuyaDpProfileDevice');
const { sendEf00DpMaxFallback } = require('../../lib/zigbee/Ef00OnlyInterview');

// P3548 exact-pair TS0601 driver for the Appartme APRM-04-005 thermostatic radiator
// valve (_TZE284_fziifcxj | TS0601). DP layout from zigbee-herdsman-converters
// tuya.ts APRM-04-005 (Koen Kanters and contributors); own implementation, credited
// in CREDITS.md.
// DP2 is ONE enum carrying both the system mode and the preset: 0 = heat+schedule,
// 3 = heat+manual, 5 = off+antifrost (Z2M fromZigbee lookup). It is exposed as the
// Homey thermostat_mode tri-state auto (Schedule) / heat (Manual) / off (Off) -- the
// established repo pattern (device_floor_heating_thermostat capabilitiesOptions).
// DP15 is the window-open STATE (trueFalseEnum1); DP6 is the battery percentage.
// DP15 is NOT the battery: the earlier universal_zigbee hosting had no DP meaning.
// DP47 local-temperature calibration is a driver setting (DP47, /10, -5..+5 C).
// DP48 valve testing is not exposed in v1 (no Homey maintenance-action shape yet).

class AppartmeAprm04005Device extends TuyaDpProfileDevice {
  get mainsPowered() { return false; }

  profileFor() {
    return {
      capabilities: ['thermostat_mode', 'target_temperature', 'measure_temperature', 'measure_battery', 'child_lock', 'window_detection', 'window_open'],
      dps: {
        2: { cap: 'thermostat_mode', kind: 'enum', map: { 0: 'auto', 3: 'heat', 5: 'off' } },
        4: { cap: 'target_temperature', kind: 'value', divisor: 10 },
        5: { cap: 'measure_temperature', kind: 'value', divisor: 10, readOnly: true },
        6: { cap: 'measure_battery', kind: 'value', divisor: 1, readOnly: true },
        7: { cap: 'child_lock', kind: 'bool' },
        14: { cap: 'window_detection', kind: 'bool' },
        15: { cap: 'window_open', kind: 'bool', readOnly: true },
      },
    };
  }

  async onSettings(args) {
    await super.onSettings?.(args);
    if (Array.isArray(args?.changedKeys) && args.changedKeys.includes('temperature_calibration')) {
      const v = Number(args.newSettings?.temperature_calibration);
      if (Number.isFinite(v)) {
        await sendEf00DpMaxFallback(this, 47, Math.round(v * 10), 'value');
      }
    }
  }
}

module.exports = AppartmeAprm04005Device;
return module.exports;
});
