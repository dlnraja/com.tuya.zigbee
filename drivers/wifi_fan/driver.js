'use strict';

const TuyaLocalDriver = require('../../lib/tuya-local/TuyaLocalDriver');

class WiFiFanDriver extends TuyaLocalDriver {
  async onInit() {
    await super.onInit();
    // Forum #2398: Homey creates no automatic Flow cards for sub-capabilities.
    require('../../lib/tuya-local/FanLightProfile').registerLightFlowCards(this);
    this.log('[WIFI-FAN-DRV] Driver initialized');
  }
}

module.exports = WiFiFanDriver;
