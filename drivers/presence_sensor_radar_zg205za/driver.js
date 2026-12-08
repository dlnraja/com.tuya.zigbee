'use strict';

const PresenceSensorRadarDriver = require('../presence_sensor_radar/driver');

// P3547: exact-pair driver for the HOBEIAN ZG-205Z/A / HYSYIOT HS205Z/A radar
// (TS0225 + _TZD200_sjq0qok6 / _TZD200_1a9lu9iy). Reuses the radar driver class
// but registers ITS OWN flow cards: Homey binds flow cards per driver, so the
// base driver registering presence_sensor_radar_* would leave this driver's
// declared presence_sensor_radar_zg205za_* cards unwired (P2449). Only the
// cards this profile can actually fire are registered (no zones, no
// temperature/humidity, no movement classification, no distance value,
// non-split motion: motion_cleared never fires, see the P3547 lock test).
class PresenceSensorRadarZg205zaDriver extends PresenceSensorRadarDriver {
  async onInit() {
    this.log('PresenceSensorRadarZg205zaDriver initialized');
    this._registerFlowCards('presence_sensor_radar_zg205za', new Set([
      'presence_detected',
      'presence_cleared',
      'motion_detected',
      'illuminance_changed',
      'is_present',
      'motion_active',
      'illuminance_above',
      'clear_presence',
    ]));
  }
}

module.exports = PresenceSensorRadarZg205zaDriver;
