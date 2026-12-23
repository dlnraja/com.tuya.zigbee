'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');

async function invokeCapability(device, capability, value) {
  if (!device) {return false;}
  if (typeof device.triggerCapabilityListener === 'function') {
    try {
      await device.triggerCapabilityListener(capability, value);
      return true;
    } catch (_e) { /* fall through to capability sync */ }
  }
  if (typeof device.safeSetCapabilityValue === 'function') {
    await device.safeSetCapabilityValue(capability, value).catch(() => {});
    return true;
  }
  if (typeof device.setCapabilityValue === 'function') {
    await device.setCapabilityValue(capability, value).catch(() => {});
    return true;
  }
  return false;
}

class DimmableRecessedLedDriver extends ZigBeeDriver {
  async onInit() {
    await super.onInit();
    if (this._flowCardsRegistered) {return;}
    this._flowCardsRegistered = true;

    // WHY(P3682 / forum 140352 #2370 @Seba): route flow actions through
    // triggerCapabilityListener so Zigbee TX executes instead of UI-only updates.
    this.homey.flow.getConditionCard('dimmable_recessed_led_is_on')?.registerRunListener(async (args) => {
      if (!args.device) {return false;}
      return args.device.getCapabilityValue('onoff') === true;
    });
    this.homey.flow.getActionCard('dimmable_recessed_led_turn_on')?.registerRunListener(async (args) => {
      return invokeCapability(args.device, 'onoff', true);
    });
    this.homey.flow.getActionCard('dimmable_recessed_led_turn_off')?.registerRunListener(async (args) => {
      return invokeCapability(args.device, 'onoff', false);
    });
    this.homey.flow.getActionCard('dimmable_recessed_led_toggle')?.registerRunListener(async (args) => {
      if (!args.device) {return false;}
      const current = !!args.device.getCapabilityValue('onoff');
      return invokeCapability(args.device, 'onoff', !current);
    });
    this.homey.flow.getActionCard('dimmable_recessed_led_set_brightness')?.registerRunListener(async (args) => {
      if (!args.device) {return false;}
      const raw = Number(args.brightness ?? args.dim ?? args.value);
      if (!Number.isFinite(raw)) {return false;}
      const dim = Math.max(0, Math.min(1, raw > 1 ? raw / 100 : raw));
      return invokeCapability(args.device, 'dim', dim);
    });
  }
}

module.exports = DimmableRecessedLedDriver;
