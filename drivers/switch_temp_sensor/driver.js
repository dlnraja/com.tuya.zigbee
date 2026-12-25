'use strict';

const Homey = require('homey');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class SwitchTempSensorDriver extends Homey.Driver {
  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('Switch Temp Sensor driver v7.4.11 initialized');
    
    try {
      const card = this.homey.flow.getActionCard('switch_temp_sensor_set_temperature');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'target_temperature', args.temperature).catch(() => {});
          return true;
        });
      }
    } catch (err) {
      if (this.developerDebugMode) { this.error(`Flow card error: ${err.message}`); }
    }
  }

  async onPairListDevices() {
    return [];
  }
}

module.exports = SwitchTempSensorDriver;
