'use strict';
const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class HybridLightWindowCoveringsDriver extends ZigBeeDriver {
  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('HybridLightWindowCoveringsDriver initialized');
    this._registerFlowCards();
  }

  // P3510: windowcoverings_set is a 0..1 standard capability (Matter Bridge / HomeKitty scale it); the flow
  // arguments are 0-100 %, so the action cards must write 1 / position/100, never 100.
  _registerFlowCards() {
    try {
      const card = this.homey.flow.getActionCard('hybrid_light_windowcoverings_open');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', 1).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action open: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hybrid_light_windowcoverings_close');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', 0).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action close: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hybrid_light_windowcoverings_set_position');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'windowcoverings_set', Math.min(1, Math.max(0, Number(args.position) / 100))).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action set_position: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hybrid_light_windowcoverings_light_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action light_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('hybrid_light_windowcoverings_light_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action light_off: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = HybridLightWindowCoveringsDriver;
