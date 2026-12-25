'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');
const { setActuatorCapability } = require('../../lib/flow/ActuatorFlowHelper');

class TuyaZigbeeDriver extends ZigBeeDriver {
async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('Tuya Zigbee 1-Gang Switch Driver v5.5.570 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    // TRIGGERS
    // CONDITIONS
    try {
      const card = this.homey.flow.getConditionCard('switch_1gang_is_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          return args.device.getCapabilityValue('onoff') === true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Condition switch_1gang_is_on: ${err.message}`); } }

    // ACTIONS
    try {
      const card = this.homey.flow.getActionCard('switch_1gang_turn_on');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', true).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_turn_on: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_turn_off');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          await setActuatorCapability(args.device, 'onoff', false).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_turn_off: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_toggle');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const current = args.device.getCapabilityValue('onoff');
          await setActuatorCapability(args.device, 'onoff', !current).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_toggle: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_backlight');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setBacklightMode === 'function') {await args.device.setBacklightMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_backlight: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_backlight_color');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setBacklightMode === 'function') {await args.device.setBacklightMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_backlight_color: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_backlight_brightness');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setBacklightMode === 'function') {await args.device.setBacklightMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_backlight_brightness: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_countdown');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setCountdown === 'function') {
            await args.device.setCountdown(1, args.seconds).catch(() => {});
          }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_countdown: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_switch_type');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const { forceSwitchTypeState, isHobeianZg301z } = require('../../lib/tuya/HobeianZg301zHeal');
          const type = args.type || 'state';
          await args.device.setSettings?.({ switch_mode: type }).catch(() => {});
          // WHY(P3592): explicit user choice survives the boot heal
          await args.device.setStoreValue?.('p3592_switch_type_user', type).catch(() => {});
          if (isHobeianZg301z(args.device) || typeof forceSwitchTypeState === 'function') {
            await forceSwitchTypeState(args.device, type).catch(() => {});
          }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_switch_type: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_clear_countdown');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const { clearOnTimeCountdown, setHobeianCountdown, isHobeianZg301z } = require('../../lib/tuya/HobeianZg301zHeal');
          if (isHobeianZg301z(args.device)) {
            await setHobeianCountdown(args.device, 0).catch(() => {});
          } else {
            await clearOnTimeCountdown(args.device).catch(() => {});
          }
          await args.device.setSettings?.({ countdown_seconds: 0 }).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_clear_countdown: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_switch_type');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const { forceSwitchTypeState, isHobeianZg301z } = require('../../lib/tuya/HobeianZg301zHeal');
          const type = args.type || 'state';
          await args.device.setSettings?.({ switch_mode: type }).catch(() => {});
          // WHY(P3592): explicit user choice survives the boot heal
          await args.device.setStoreValue?.('p3592_switch_type_user', type).catch(() => {});
          if (isHobeianZg301z(args.device) || typeof forceSwitchTypeState === 'function') {
            await forceSwitchTypeState(args.device, type).catch(() => {});
          }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_switch_type: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_clear_countdown');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const { clearOnTimeCountdown, setHobeianCountdown, isHobeianZg301z } = require('../../lib/tuya/HobeianZg301zHeal');
          if (isHobeianZg301z(args.device)) {
            await setHobeianCountdown(args.device, 0).catch(() => {});
          } else {
            await clearOnTimeCountdown(args.device).catch(() => {});
          }
          await args.device.setSettings?.({ countdown_seconds: 0 }).catch(() => {});
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_clear_countdown: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_child_lock');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const enabled = args.enabled === true || args.enabled === 'true' || args.enabled === 1;
          if (typeof args.device.setChildLock === 'function') {
            await args.device.setChildLock(enabled).catch(() => {});
          }
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_child_lock: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_scene_mode');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          if (typeof args.device.setSceneMode === 'function') {await args.device.setSceneMode(args.mode || args.value);}
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action switch_1gang_set_scene_mode: ${err.message}`); } }

    try {
      const card = this.homey.flow.getActionCard('switch_1gang_set_power_on_behavior');
      if (card) {
        card.registerRunListener(async (args) => {
          if (!args.device) {return false;}
          const validValues = ['off', 'on', 'previous'];
          const behavior = validValues.includes(args.behavior) ? args.behavior : 'previous';
          // P3666: route through capability listener so hardware (0x8002/E001/0x4003/DP14) and settings update
          if (typeof args.device.triggerCapabilityListener === 'function') {
            await args.device.triggerCapabilityListener('power_on_behavior', behavior);
          }
          if (typeof args.device.safeSetCapabilityValue === 'function') {
            await args.device.safeSetCapabilityValue('power_on_behavior', behavior).catch(() => {});
          } else if (typeof args.device.setCapabilityValue === 'function') {
            await args.device.setCapabilityValue('power_on_behavior', behavior).catch(() => {});
          }
          this.log('[FLOW] Action set_power_on_behavior triggered:', behavior);
          return true;
        });
      }
    } catch (err) { if (this.developerDebugMode) { this.error(`Action set_power_on_behavior: ${err.message}`); } }

    this.log('[FLOW] All flow cards registered');
  }
}

module.exports = TuyaZigbeeDriver;
