'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class TuyaZigbeeDriver extends ZigBeeDriver {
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
    this.log('Tuya Zigbee 2-Gang Switch Driver v5.5.570 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // WHY(P2330): IDs must match driver.flow.compose.json (no double `switch_`)
    const _triggerIds = ["button_wireless_switch_2gang_gang1_turned_on","button_wireless_switch_2gang_gang1_turned_off","button_wireless_switch_2gang_gang2_turned_on","button_wireless_switch_2gang_gang2_turned_off","button_wireless_switch_2gang_physical_gang1_on","button_wireless_switch_2gang_physical_gang1_off","button_wireless_switch_2gang_physical_gang2_on","button_wireless_switch_2gang_physical_gang2_off","button_wireless_switch_2gang_turned_on","button_wireless_switch_2gang_turned_off","button_wireless_switch_2gang_power_changed","button_wireless_switch_2gang_gang1_scene","button_wireless_switch_2gang_gang2_scene","button_wireless_switch_physical_gang1_on","button_wireless_switch_physical_gang1_off","button_wireless_switch_physical_gang2_on","button_wireless_switch_physical_gang2_off"];
    for (const _tid of _triggerIds) {
      try {
        const _card = this._getFlowCard(_tid, "trigger");
        if (_card) {
          _card.registerRunListener(async (args) => {
            if (!args.device) {return;}
            args.device.emit(`flow:${  _tid}`, args);
          });
        }
      } catch (_err) { this.error(`Trigger ${  _tid  }: ${  _err.message}`); }
    }
    // END TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('button_wireless_switch_2gang_gang1_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition button_wireless_switch_switch_2gang_gang1_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('button_wireless_switch_2gang_gang2_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition button_wireless_switch_switch_2gang_gang2_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('button_wireless_switch_2gang_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition button_wireless_switch_switch_2gang_is_on: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_on_gang1');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_on_gang1: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_off_gang1');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_off_gang1: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_on_gang2');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang2', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_on_gang2: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_off_gang2');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang2', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_off_gang2: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_toggle_gang1');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_toggle_gang1: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_toggle_gang2');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang2');
          await setActuatorCapability(args.device, 'onoff.gang2', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_toggle_gang2: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_on_all');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const caps = Object.keys(args.device.getCapabilities()).filter(c => c.startsWith('onoff'));
          for (const cap of caps) { await setActuatorCapability(args.device, cap, true).catch(() => {}); }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_on_all: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_off_all');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const caps = Object.keys(args.device.getCapabilities()).filter(c => c.startsWith('onoff'));
          for (const cap of caps) { await setActuatorCapability(args.device, cap, false).catch(() => {}); }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_off_all: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_set_backlight');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setBacklightMode === 'function') {await args.device.setBacklightMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_set_backlight: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('button_wireless_switch_2gang_set_scene_mode');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setSceneMode === 'function') {await args.device.setSceneMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action button_wireless_switch_switch_2gang_set_scene_mode: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = TuyaZigbeeDriver;

