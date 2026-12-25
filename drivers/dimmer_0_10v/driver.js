'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { registerOnoffFlowCards, setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class Dimmer010vDriver extends ZigBeeDriver {
  async onInit() {
    /* P131-AUTO-FLOW-LISTENERS */

    try {
      const __card = this.homey.flow.getConditionCard('dimmer_0_10v_is_on');
      if (__card) {
        __card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (e) { this.error('[FLOW] dimmer_0_10v_is_on:', e.message); }

    try {
      const __card = this.homey.flow.getActionCard('dimmer_0_10v_turn_on');
      if (__card) {
        __card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (e) { this.error('[FLOW] dimmer_0_10v_turn_on:', e.message); }

    try {
      const __card = this.homey.flow.getActionCard('dimmer_0_10v_turn_off');
      if (__card) {
        __card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (e) { this.error('[FLOW] dimmer_0_10v_turn_off:', e.message); }

    try {
      const __card = this.homey.flow.getActionCard('dimmer_0_10v_toggle');
      if (__card) {
        __card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const v = !args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', v).catch(() => {});
          return true;
        });
      }
    } catch (e) { this.error('[FLOW] dimmer_0_10v_toggle:', e.message); }

    try {
      const __card = this.homey.flow.getActionCard('dimmer_0_10v_set_dim');
      if (__card) {
        __card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const raw = args.temperature ?? args.brightness ?? args.dim ?? args.value ?? args.speed;
          if (raw === undefined) {return false;}
          await setActuatorCapability(args.device, 'dim', raw).catch(() => {});
          return true;
        });
      }
    } catch (e) { this.error('[FLOW] dimmer_0_10v_set_dim:', e.message); }
    /* P131-AUTO-FLOW-LISTENERS-END */

    await super.onInit();
    if (this._flowCardsRegistered) { return; }
    this._flowCardsRegistered = true;
    registerOnoffFlowCards(this, 'dimmer_0_10v', { registerDim: true });
    this.log('[FLOW] 0-10V dimmer actuator cards registered (P130)');
  }
}

module.exports = Dimmer010vDriver;
