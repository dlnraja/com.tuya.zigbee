'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class SwitchWall8gangDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('SwitchWall8gangDriver v5.5.587 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang1_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang1_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang2_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang2_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang3_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang3_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang4_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang4_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang5_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang5_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang6_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang6_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang7_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang7_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_gang8_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_gang8_is_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getConditionCard('switch_wall_8gang_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_wall_8gang_is_on: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang1');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang1: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang1');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang1: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang2');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang2', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang2: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang2');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang2', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang2: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang3');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang3', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang3: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang3');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang3', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang3: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang4');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang4', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang4: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang4');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang4', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang4: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang5');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang5', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang5: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang5');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang5', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang5: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang6');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang6', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang6: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang6');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang6', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang6: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang7');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang7', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang7: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang7');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang7', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang7: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_gang8');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang8', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_gang8: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_gang8');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff.gang8', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_gang8: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang1');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang1: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang2');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang2');
          await setActuatorCapability(args.device, 'onoff.gang2', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang2: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang3');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang3');
          await setActuatorCapability(args.device, 'onoff.gang3', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang3: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang4');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang4');
          await setActuatorCapability(args.device, 'onoff.gang4', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang4: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang5');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang5');
          await setActuatorCapability(args.device, 'onoff.gang5', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang5: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang6');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang6');
          await setActuatorCapability(args.device, 'onoff.gang6', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang6: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang7');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang7');
          await setActuatorCapability(args.device, 'onoff.gang7', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang7: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle_gang8');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff.gang8');
          await setActuatorCapability(args.device, 'onoff.gang8', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle_gang8: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on_all');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const caps = Object.keys(args.device.getCapabilities()).filter(c => c.startsWith('onoff'));
          for (const cap of caps) { await setActuatorCapability(args.device, cap, true).catch(() => {}); }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on_all: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off_all');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const caps = Object.keys(args.device.getCapabilities()).filter(c => c.startsWith('onoff'));
          for (const cap of caps) { await setActuatorCapability(args.device, cap, false).catch(() => {}); }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off_all: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_set_backlight');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setBacklightMode === 'function') {await args.device.setBacklightMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_set_backlight: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_set_backlight_color');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setBacklightMode === 'function') {await args.device.setBacklightMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_set_backlight_color: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_set_backlight_brightness');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setBacklightMode === 'function') {await args.device.setBacklightMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_set_backlight_brightness: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_wall_8gang_set_scene_mode');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setSceneMode === 'function') {await args.device.setSceneMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_wall_8gang_set_scene_mode: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = SwitchWall8gangDriver;
