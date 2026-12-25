'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class RadiatorValveDriver extends ZigBeeDriver {
  getDeviceById(id) {
    try {
      return super.getDeviceById(id);
    } catch (err) {
      this.error(`[CRASH-PREVENTION] Could not get device by id: ${id} - ${err.message}`);
      return null;
      }
    }
  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('RadiatorValveDriver v5.5.572 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS

    // ACTIONS
    try {
      // A8: NaN Safety - use safeDivide/safeMultiply
  const card = null;
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await args.device['setCapabilityValue']('target_temperature', args.temperature || args.value).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action device_air_purifier_radiator_hybrid_radiator_valve_set_target_temperature: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('device_air_purifier_radiator_valve_set_temperature');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'target_temperature', args.temperature || args.value).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action device_air_purifier_radiator_radiator_valve_set_temperature: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
    }
}
module.exports = RadiatorValveDriver;
