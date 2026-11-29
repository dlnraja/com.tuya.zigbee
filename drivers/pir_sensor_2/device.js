'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const ZclBatteryMonitor = require('../../lib/battery/ZclBatteryMonitor');

const Homey = require('homey');
const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
const { debug } = require('zigbee-clusters');

class pir_sensor_2 extends TuyaZigbeeDevice {

	async onNodeInit({zclNode}) {
    await super.onNodeInit({ zclNode }).catch(() => {});
    ZclBatteryMonitor.attach(this, zclNode);

		this.printNode();

		// alarm_motion
		// P3397: parallel RX (IAS notification + attr 0x0002 report + occupancy 0x0406),
		// guarded when endpoint 1 has no iasZone (the old direct assignment threw and
		// left every capability dead). Works on existing pairings, no re-pair.
		require('../../lib/zigbee/ZoneStatusRx').attachMotionRx(this, zclNode, {
			onStatus: (motion, bits, source) => {
				// P3438: a TS020C frame means the node is awake - complete the Tuya handshake once.
				require('../../lib/zigbee/Ts020cRx').noteWake(this, zclNode, source || 'ias');
				if (source === 'ias-notify') {
					this.log('IASZoneStatusChangeNotification received:', bits && bits.value);
				}
			},
		});

		// P3401 (forum 140352 #2277): TS020C also reports occupancy as Tuya DP1 (0 = presence) and
		// illuminance on 0xE002 attr 0xE001. Receive-only, parallel to the IAS path above, TS020C only.
		require('../../lib/zigbee/Ts020cRx').attach(this, zclNode);
	}

	onIASZoneStatusChangeNotification({zoneStatus, extendedStatus, zoneId, delay,}) {
		this.log('IASZoneStatusChangeNotification received:', zoneStatus, extendedStatus, zoneId, delay);
		const bits = require('../../lib/zigbee/ZoneStatusRx').zoneStatusBits(zoneStatus);
		if (!bits) {
			return;
		}
		this.safeSetCapabilityValue('alarm_motion', bits.alarm1 || bits.alarm2).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
		this.safeSetCapabilityValue('alarm_battery', bits.battery).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
	}

	onDeleted(){
	  super.onDeleted();
		this.log("Smart PIR Motion Sensor removed")
	}

}

module.exports = pir_sensor_2;
return module.exports;
});
