'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

// P3547: exact-pair driver for the HOBEIAN ZG-205Z/A / HYSYIOT HS205Z/A presence
// radar (TS0225 + _TZD200_sjq0qok6 / _TZD200_1a9lu9iy). Same runtime and DP map
// as presence_sensor_radar (P3524 HOBEIAN_ZG205ZA profile, UNCONFIRMED), but a
// REAL subclass, not a re-export: a re-exporting driver does not inherit the
// other driver's declared flow cards, so this class overrides flowCardPrefix
// and its driver registers the presence_sensor_radar_zg205za_* cards.
// Sources: Z2M zigbee-herdsman-converters src/devices/hobeian.ts ZG-205Z/A
// (fingerprint TS0225 [_TZD200_sjq0qok6, _TZD200_1a9lu9iy], whitelabel HS205Z/A),
// ZHA zha-device-handlers zhaquirks/tuya/tuya_motion.py TS0225 quirk.
// Credit: Koenkk/zigbee-herdsman-converters, zigpy contributors.
const PresenceSensorRadarDevice = require('../presence_sensor_radar/device');

class PresenceSensorRadarZg205zaDevice extends PresenceSensorRadarDevice {
  get flowCardPrefix() {
    return 'presence_sensor_radar_zg205za';
  }
}

module.exports = PresenceSensorRadarZg205zaDevice;
return module.exports;
});
