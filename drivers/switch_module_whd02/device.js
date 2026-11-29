'use strict';
// P3389 lazy device class (P3441: wraps the lazy wall_switch_1gang_1way class; see lib/utils/LazyDeviceClass.js)

// Same runtime as wall_switch_1gang_1way (native ZCL OnOff first; optional Tuya 0xE000/0xE001 layers
// are never required for pairing). Hardware identity, our summary of public reports:
//   Koenkk/zigbee-herdsman-converters#6160 (alray31) - TS000F/_TZ3000_skueekg3 is the WHD02 wall switch module;
//   Koenkk/zigbee-herdsman-converters#6552 (pannal) - same unit can also report TS0001;
//   zigpy/zha-device-handlers#3252 - mains router, clusters 0,3,4,5,6,0x000a,0x1000,0xE000,0xE001.
// The TS0001 report stays on wall_switch_1gang_1way, which already lists this mfr with TS0001.
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
// P3441: inching (auto-off pulse) settings for WHD02, see lib/zigbee/TuyaInching.js.
const Base = require('../wall_switch_1gang_1way/device');

class SwitchModuleWhd02Device extends Base {
  async onSettings(arg) {
    const { newSettings = {}, changedKeys = [] } = arg || {};
    if (changedKeys.includes('inching_enabled') || changedKeys.includes('inching_seconds')) {
      require('../../lib/zigbee/TuyaInching').send(this, newSettings.inching_enabled === true, newSettings.inching_seconds).catch(() => {});
    }
    const rest = changedKeys.filter((k) => k !== 'inching_enabled' && k !== 'inching_seconds');
    if (rest.length && typeof super.onSettings === 'function') {
      return super.onSettings(Object.assign({}, arg, { changedKeys: rest }));
    }
    return undefined;
  }
}

module.exports = SwitchModuleWhd02Device;
return module.exports;
});
