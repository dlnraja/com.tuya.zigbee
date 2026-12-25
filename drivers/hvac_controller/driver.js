'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');

class HvacControllerDriver extends ZigBeeDriver {

  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;

    // P3701: stable-v5 never registered the hvac_controller action cards, so every
    // hvac_controller_* action failed with a missing run listener. Register them here
    // without touching app.json (manifest budget).
    const action = (id, fn) => {
      try {
        const card = this.homey.flow.getActionCard(id);
        if (card && typeof card.registerRunListener === 'function') {
          card.registerRunListener(async (args) => {
            if (!args || !args.device) {return false;}
            return fn(args.device, args);
          });
        }
      } catch (e) {
        this.error('[HVAC] P3701 flow card registration failed:', id, e && e.message);
      }
    };
    const setCap = async (dev, cap, value) => {
      if (typeof dev.hasCapability === 'function' && !dev.hasCapability(cap)) {return false;}
      await dev.triggerCapabilityListener(cap, value);
      try {
        if (typeof dev.safeSetCapabilityValue === 'function') { await dev.safeSetCapabilityValue(cap, value); }
        else if (typeof dev.setCapabilityValue === 'function') { await dev.setCapabilityValue(cap, value); }
      } catch (e) { /* UI sync optional */ }
      return true;
    };

    action('hvac_controller_set_target_temperature', (dev, args) => setCap(dev, 'target_temperature', args.temperature));
    action('hvac_controller_set_temperature', (dev, args) => setCap(dev, 'target_temperature', args.temperature));
    action('hvac_controller_set_mode', (dev, args) => setCap(dev, 'thermostat_mode', args.mode));
    // P3701: no 'fan_speed' capability on this driver; the device writes DP5 (fan enum).
    action('hvac_controller_set_fan_speed', async (dev, args) => {
      if (typeof dev.setHvacFanSpeed === 'function') {
        const ok = await dev.setHvacFanSpeed(args.fan_speed);
        return ok !== false;
      }
      const fanCap = ['fan_mode', 'fan_speed'].find((c) => typeof dev.hasCapability === 'function' && dev.hasCapability(c));
      if (!fanCap) {return false;}
      return setCap(dev, fanCap, args.fan_speed);
    });
    action('hvac_controller_turn_on', (dev) => setCap(dev, 'onoff', true));
    action('hvac_controller_turn_off', (dev) => setCap(dev, 'onoff', false));
    action('hvac_controller_toggle', (dev) => setCap(dev, 'onoff', !dev.getCapabilityValue('onoff')));
  }

}

module.exports = HvacControllerDriver;
