'use strict';

const BaseZigBeeDriver = require('../../lib/drivers/BaseZigBeeDriver');
const { setGangOnOff, setAllGangsOnOff } = require('../../lib/drivers/FlowGangControl');

/**
 * 2-Gang Switch Driver v8.1.0
 * 
 * CRITICAL FIX: Removed local getDeviceById(id) { return null } override
 * that was causing `Cannot read properties of null (reading '_onSetCapabilityValue')` crashes.
 * The parent BaseZigBeeDriver now handles this with a proper fallback + throw pattern.
 */
class TuyaZigbeeDriver extends BaseZigBeeDriver {

  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;
    this.log('Tuya Zigbee 2-Gang Switch Driver v8.1.0 initialized');
    this._registerFlowCards();
  }

  _registerFlowCards() {
    const P = 'switch_2gang';
    const gangs = ['gang1', 'gang2'];
    
    // TRIGGERS (Ensure they are accessible)
    gangs.forEach(gang => {
      ['turned_on', 'turned_off', 'physical_on', 'physical_off', 'scene'].forEach(type => {
        try {
          const id = type === 'scene' ? `${P}_${gang}_scene` : 
                    type.startsWith('physical') ? `${P}_physical_${gang}_${type.split('_')[1]}` : `${P}_${gang}_${type}`;
          this._getFlowCard(id, 'trigger');
        } catch (e) {}
      });
    });

    // CONDITIONS
    gangs.forEach((gang, idx) => {
      try {
        const id = `${P}_${gang}_is_on`;
        const card = this._getFlowCard(id, 'condition');
        if (card) {
          card.registerRunListener(async (args) => {
            if (!args.device) {return false;}
            const cap = idx === 0 ? 'onoff' : `onoff.gang${idx + 1}`;
            return args.device.getCapabilityValue(cap) === true;
          });
        }
      } catch (err) { this.error(`Condition ${gang} failed:`, err.message); }
    });

    // ACTIONS
    gangs.forEach((gang, idx) => {
      try {
        const gangNumber = idx + 1;
        ['turn_on', 'turn_off', 'toggle'].forEach(action => {
          try {
            const id = `${P}_${action}_${gang}`;
            const card = this._getFlowCard(id, 'action');
            if (card) {
              card.registerRunListener(async (args) => {
                if (!args.device) {return false;}
                const val = action === 'turn_on' ? true : action === 'turn_off' ? false : 'toggle';
                await setGangOnOff(args.device, gangNumber, val);
                return true;
              });
            }
          } catch (e) {}
        });
      } catch (err) { this.error(`Actions ${gang} failed:`, err.message); }
    });

    // All-gangs actions
    ['turn_on_all', 'turn_off_all'].forEach(action => {
      try {
        const card = this._getFlowCard(`${P}_${action}`, 'action');
        if (card) {
          card.registerRunListener(async (args) => {
            if (!args.device) {return false;}
            await setAllGangsOnOff(args.device, 2, action === 'turn_on_all');
            return true;
          });
        }
      } catch (e) {}
    });

    // SETTINGS ACTIONS
    [{ id: 'set_backlight', fn: 'setBacklightMode' }, { id: 'set_scene_mode', fn: 'setSceneMode' }].forEach(act => {
      try {
        const card = this._getFlowCard(`${P}_${act.id}`, 'action');
        if (card) {
          card.registerRunListener(async (args) => {
            if (!args.device) {return false;}
            if (typeof args.device[act.fn] === 'function') {
              await args.device[act.fn](args.mode || args.value);
              return true;
            }
            return false;
          });
        }
      } catch (err) { this.error(`Action ${act.id} failed:`, err.message); }
    });

    // Power On Behavior action
    try {
      const card = this._getFlowCard('set_power_on_behavior', 'action');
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
    } catch (e) { this.error('Action set_power_on_behavior failed:', e.message); }
  }
}

module.exports = TuyaZigbeeDriver;
