'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const { UnifiedSensorBase } = require('../../lib/devices/UnifiedSensorBase');
const { containsCI } = require('../../lib/utils/CaseInsensitiveMatcher');
// WHY(P3010): includesCI is (array, value) exact-match; called as (string, needle) it always
// returned false, so the ZG-223Z and RB-SRAIN01 layouts below were never selected.
// containsCI(str, sub) is the substring matcher these checks were written for.
const { boolean } = require('../../lib/converters/ValueConverterRegistry');
const { toNumber } = require('../../lib/tuya/PayloadNormalizer');

// WHY(P2972): some rain firmwares send numeric DPs as raw/bitmap bytes (Buffer, hex, base64, LE).
// anyNum keeps plain numbers unchanged and returns null (= skip) when nothing numeric is found.
const anyNum = (max) => (v) => toNumber(v, { max });
// WHY(P3698): DP1 rainwater (0=none, 1=raining) can arrive as boolean, number, enum string
// ('none'/'normal'/'dry'/'0'/'false'), or raw Buffer([0]). Plain `v !== 0` treated Buffer([0])
// and 'none' as truthy, leaving alarm_water stuck true.
const rainBool = (v) => {
  if (v === null || v === undefined || v === false || v === 0) {return false;}
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === '' || s === '0' || s === 'false' || s === 'none' || s === 'normal' || s === 'dry') {return false;}
    if (s === '1' || s === 'true' || s === 'raining' || s === 'rain' || s === 'wet') {return true;}
  }
  const n = toNumber(v, { max: 255 });
  if (n !== null) {return n > 0;}
  return Boolean(v);
};
const rainMv = (threshold) => (v) => {
  const n = toNumber(v, { max: 100000 });
  return n == null ? v !== 0 && v !== false && v !== '0' : n > threshold;
};

/**
 * Rain Sensor Device
 * v9.7.4: FIX for Issue #326 - _TZE200_u6x1zyv2 pairs but reports no values
 *         Added DP 2 -> measure_humidity (rain level %) and DP 106 mappings
 *         Fixed TS0601 rain sensors using Tuya EF00 DP protocol
 * v5.5.889: Added IAS Zone support for TS0207 devices (Dominique_C forum report)
 * v5.3.64: SIMPLIFIED base implementation
 */
class RainSensorDevice extends UnifiedSensorBase {

  get mainsPowered() { return false; }

  get sensorCapabilities() {
    return ['alarm_water', 'measure_humidity', 'measure_luminance', 'measure_battery'];
  }

    get dpMappings() {
    const mfr = typeof this.getSetting === 'function' ? this.getSetting('zb_manufacturer_name') || '' : '';
    const modelId = (typeof this.getSetting === 'function' ? this.getSetting('zb_product_id') || '' : '')
      || (typeof this.getData === 'function' ? this.getData()?.productId || '' : '');

    // -- HYSYIOT HS118Z (ZG-223Z whitelabel: Z2M hobeian.ts PR #13301 + ZHA PR #6009) --
    // WHY(P3698): DP1=rainwater(enum 0=none/1=raining), DP102=illuminance(lux), DP104=battery(%).
    // DP2 (sensitivity 0-9) and DP101 (illuminance_sampling 1-480 min) are settings, not humidity/lux.
    if (containsCI(mfr, 'HYSYIOT') || containsCI(modelId, 'HS118Z')) {
      return {
        1: { capability: 'alarm_water', transform: rainBool },
        102: { capability: 'measure_luminance', divisor: 1, transform: anyNum(100000) },
        104: { capability: 'measure_battery', divisor: 1, transform: anyNum(100) },
        4: { capability: 'measure_battery', divisor: 1, transform: anyNum(100) }
      };
    }

    // -- HOBEIAN ZG-223Z (Z2M: IAS rain + ZCL illuminance + battery) --
    if (containsCI(mfr, 'HOBEIAN') || containsCI(mfr, 'HYSYIOT') || containsCI(mfr, 'u6x1zyv2') || containsCI(mfr, 'jsaqgakf') || containsCI(mfr, '2pddnnrk') || containsCI(mfr, 'gt1gge3x')) {
      // gt1gge3x: Z2M ZG-223Z sibling (Koenkk/zigbee-herdsman-converters PR #13340, jomders, 2026-10-01)
      return {
        1: { capability: 'alarm_water', transform: rainBool },
        2: { capability: 'measure_humidity', divisor: 1, transform: anyNum(100000) },
        101: { capability: 'measure_luminance', divisor: 1, transform: anyNum(100000) },
        102: { capability: 'measure_luminance', divisor: 1, transform: anyNum(100000) },
        4: { capability: 'measure_battery', divisor: 1, transform: anyNum(100) },
        104: { capability: 'measure_battery', divisor: 1, transform: anyNum(100) },
        106: { capability: 'measure_humidity', divisor: 1, transform: anyNum(100000) },
        // P3010: keep the generic-fallback DPs these ids used to receive, so enabling this branch loses nothing
        15: { capability: 'measure_battery', divisor: 1, transform: anyNum(100) },
        105: { capability: 'alarm_water', transform: rainMv(0) }
      };
    }

    // -- TS0207 Solar Rain Sensor (RB-SRAIN01) --
    // _TZ3210_tgvtvdoc / _TZ3210_p68kms0l
    // Per Z2M: DP4=battery, DP101=solar mV, DP102=avg20min mV,
    //   DP103=maxToday mV, DP104=cleaning reminder, DP105=rain intensity mV
    // Rain detection: IAS Zone (cluster 0x0500, zoneType "rain") + DP105 fallback
    // v9.0.40 FIX (#417): Map solar voltage to measure_luminance (declared capability),
    //   use measure_humidity for rain intensity, keep alarm_water from DP105 + IAS Zone
    if (containsCI(mfr, 'tgvtvdoc') || containsCI(mfr, 'p68kms0l')) {
      return {
        4:  { capability: 'measure_battery', divisor: 1, transform: anyNum(100) },                    // Battery %
        101: { capability: 'measure_luminance', divisor: 1, transform: anyNum(100000) },                 // Solar voltage (mV) -> illuminance
        102: { capability: 'measure_humidity', divisor: 1, transform: anyNum(100000) },                  // Avg 20min solar mV -> humidity (secondary metric)
        105: { capability: 'alarm_water', transform: rainMv(50) } // Rain intensity > 50mV = raining
      };
    }

    // -- TS0601 generic fallback --
    return {
      // TS0601 DP layout (_TZE200_u6x1zyv2, _TZE200_jsaqgakf, etc.)
      1: { capability: 'alarm_water', transform: boolean() }, // Rain alarm boolean
      2: { capability: 'measure_humidity', divisor: 1, transform: anyNum(100000) }, // Rain level 0-100% (mapped as humidity)
      4: { capability: 'measure_battery', divisor: 1, transform: anyNum(100) },  // Battery %
      // TS0207 and some TS0601 variants
      15: { capability: 'measure_battery', divisor: 1, transform: anyNum(100) },
      101: { capability: 'measure_luminance', divisor: 1, transform: anyNum(100000) }, // Illuminance (lux)
      105: { capability: 'alarm_water', transform: rainMv(0) }, // Rain intensity -> rain alarm
      106: { capability: 'measure_humidity', divisor: 1, transform: anyNum(100000) }  // Rain level on some variants
    };
  }

  async onNodeInit({ zclNode }) {
    // --- Attribute Reporting Configuration (auto-generated) ---
    try {
      await this.configureAttributeReporting([
        {
          cluster: 'msRelativeHumidity',
          attributeName: 'measuredValue',
          minInterval: 30,
          maxInterval: 600,
          minChange: 100,
        },
        {
          cluster: 'msIlluminanceMeasurement',
          attributeName: 'measuredValue',
          minInterval: 30,
          maxInterval: 600,
          minChange: 50,
        },
        {
          cluster: 'genPowerCfg',
          attributeName: 'batteryPercentageRemaining',
          minInterval: 3600,
          maxInterval: 43200,
          minChange: 2,
        }
      ]);
      this.log('Attribute reporting configured successfully');
    } catch (err) {
      this.log('Attribute reporting config failed (device may not support it):', err.message);
    }

    await super.onNodeInit({ zclNode });
    // v8.4.1: _registerCapabilityListeners removed - UnifiedSensorBase uses
    // capability listeners via dpMappings + UnifiedSensorBase native handlers
    
    // v5.5.889: IAS Zone support for TS0207 rain sensors
    await this._setupIASZone(zclNode);
    
    this.log('[RAIN]  Rain sensor ready');
  }

  /**
   * v5.5.889/v9.7.5/v9.7.6: IAS Zone setup for TS0207 devices
   * These devices use IAS Zone cluster (0x0500) for rain detection
   * Z2M reference: extend: [m.iasZoneAlarm({zoneType: "rain", zoneAttributes: ["alarm_1"]})]
   *
   * v9.7.6: Added onReport listener for zoneStatus attribute reports
   *         which is the primary mechanism for TS0207 rain detection
   */
  async _setupIASZone(zclNode) {
    try {
      const endpoint = zclNode?.endpoints?.[1];
      if (!endpoint) {
        this.log('[RAIN-IAS] No endpoint 1 found');
        return;
      }

      // v9.7.5: Try to bind IAS Zone cluster (0x0500) if not already present
      let iasCluster = endpoint.clusters?.iasZone || endpoint.clusters?.ssIasZone;
      if (!iasCluster && typeof endpoint.bind === 'function') {
        try {
          await endpoint.bind('iasZone');
          iasCluster = endpoint.clusters?.iasZone || endpoint.clusters?.ssIasZone;
          this.log('[RAIN-IAS] IAS Zone cluster bound successfully');
        } catch (bindErr) {
          this.log('[RAIN-IAS] IAS Zone bind attempt:', bindErr.message);
        }
      }

      // v9.7.6: Also try binding via numeric cluster ID (0x0500 = 1280)
      if (!iasCluster && typeof endpoint.bind === 'function') {
        try {
          await endpoint.bind(1280);
          iasCluster = endpoint.clusters?.iasZone || endpoint.clusters?.ssIasZone;
          if (iasCluster) {
            this.log('[RAIN-IAS] IAS Zone cluster bound via numeric ID');
          }
        } catch (bindErr) {
          this.log('[RAIN-IAS] IAS Zone bind via numeric ID attempt:', bindErr.message);
        }
      }

      if (!iasCluster) {
        this.log('[RAIN-IAS] No IAS Zone cluster available - TS0207 may use EF00 DP for rain');
        return;
      }

      this.log('[RAIN-IAS] IAS Zone cluster found - setting up rain detection');

      // Handle Zone Enroll Request (IAS Zone enrollment for coordinator)
      if (typeof iasCluster.zoneEnrollRequest === 'function' || iasCluster.onZoneEnrollRequest !== undefined) {
        iasCluster.onZoneEnrollRequest = async (payload) => {
          this.log('[RAIN-IAS] Zone Enroll Request received:', payload);
          try {
            await iasCluster.zoneEnrollResponse({
              enrollResponseCode: 0, // Success
              zoneId: 23
            });
            this.log('[RAIN-IAS] Zone Enroll Response sent');
          } catch (err) {
            this.log('[RAIN-IAS] Zone enroll response error:', err.message);
          }
        };
      }

      // Try to write CIE address
      try {
        // P3397: iasCIEAddress (iasCieAddress threw before any frame); real coordinator IEEE only.
        if (await require('../../lib/zigbee/ZoneStatusRx').writeCieAddress(this, iasCluster)) {
          this.log('[RAIN-IAS] CIE address written');
        }
      } catch (cieErr) {
        this.log('[RAIN-IAS] CIE address write (normal if already set):', cieErr.message);
      }

      // Zone Status Change Notification (rain detected via IAS Zone)
      iasCluster.onZoneStatusChangeNotification = (payload) => {
        const parsed = this._parseIASZoneStatus(payload?.zoneStatus);
        const raining = parsed.alarm1 || parsed.alarm2;

        this.log(`[RAIN-IAS] Zone status: raw=${parsed.raw} alarm1=${parsed.alarm1} alarm2=${parsed.alarm2} raining=${raining}`);

        if (this.hasCapability('alarm_water')) {
          this.safeSetCapabilityValue('alarm_water', raining).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
        }
      };

      // Attribute listener for zone status (SDK3 event-based)
      iasCluster.on('attr.zoneStatus', (status) => {
        // WHY(P3397): map16 Bitmap, `& 0x01` on it was always 0.
        const raining = require('../../lib/zigbee/ZoneStatusRx').zoneStatusMotion(status);
        if (raining === null) {return;}
        this.log(`[RAIN-IAS] Zone attr status: raining=${raining}`);

        if (this.hasCapability('alarm_water')) {
          this.safeSetCapabilityValue('alarm_water', raining).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
        }
      });

      this.log('[RAIN-IAS] IAS Zone listeners configured');

      // WHY(P3698): sync initial IAS zoneStatus on join/init while awake so alarm_water does not
      // stay stale/stuck true if an earlier alarm_1 clear notification was missed while asleep.
      if (typeof iasCluster.readAttributes === 'function') {
        try {
          const attrs = await iasCluster.readAttributes(['zoneStatus']);
          if (attrs && attrs.zoneStatus !== undefined) {
            const raining = require('../../lib/zigbee/ZoneStatusRx').zoneStatusMotion(attrs.zoneStatus);
            if (raining !== null && this.hasCapability('alarm_water')) {
              this.log(`[RAIN-IAS] Initial zoneStatus sync: raining=${raining}`);
              await this.safeSetCapabilityValue('alarm_water', raining);
            }
          }
        } catch (readErr) {
          this.log('[RAIN-IAS] Initial zoneStatus read skipped (sleepy):', readErr.message);
        }
      }

      // v9.7.6: Also try to configure attribute reporting for zoneStatus
      // This ensures the device sends zone status updates periodically
      try {
        await this.configureAttributeReporting([{
          cluster: 'iasZone',
          attributeName: 'zoneStatus',
          minInterval: 1,
          maxInterval: 300,
          minChange: 1,
        }]);
        this.log('[RAIN-IAS] Zone status attribute reporting configured');
      } catch (reportErr) {
        this.log('[RAIN-IAS] Zone status reporting config (may not be supported):', reportErr.message);
      }
    } catch (err) {
      this.log('[RAIN-IAS] Setup error:', err.message);
    }
  }


  async onSettings({ oldSettings, newSettings, changedKeys }) {
    if (typeof super.onSettings === 'function') {
      await super.onSettings({ oldSettings, newSettings, changedKeys });
    }
    const keys = Array.isArray(changedKeys) ? changedKeys : [];
    const sendDp = typeof this.tuyaEF00Manager?.sendTuyaDP === 'function'
      ? (dp, type, val) => this.tuyaEF00Manager.sendTuyaDP(dp, type, val)
      : null;
    if (!sendDp) {return;}
    // WHY(P3698): Z2M hobeian.ts + ZHA PR #6009: DP 2 = sensitivity (0-9), DP 101 = illuminance_sampling (1-480 min)
    if (keys.includes('sensitivity') && Number.isFinite(Number(newSettings?.sensitivity))) {
      const val = Math.max(0, Math.min(9, Math.round(Number(newSettings.sensitivity))));
      try { await sendDp(2, 'VALUE', val); } catch (err) { this.log('[RAIN] DP2 sensitivity write deferred (sleepy):', err.message); }
    }
    if (keys.includes('illuminance_sampling') && Number.isFinite(Number(newSettings?.illuminance_sampling))) {
      const val = Math.max(1, Math.min(480, Math.round(Number(newSettings.illuminance_sampling))));
      try { await sendDp(101, 'VALUE', val); } catch (err) { this.log('[RAIN] DP101 illuminance_sampling write deferred (sleepy):', err.message); }
    }
  }

  async onDeleted() {
    this._destroyed = true;
    await super.onDeleted();
    this.log('Device deleted, cleaning up');
  }

  /**
   * v7.4.6: Refresh state when device announces itself (rejoin/wakeup)
   */
  async onEndDeviceAnnounce() {
    this.log('[REJOIN] Device announced itself, refreshing state...');
    if (typeof this._updateLastSeen === 'function') {this._updateLastSeen();}
    // Proactive data recovery if supported
    if (this._dataRecoveryManager) {
       this._dataRecoveryManager?.forceRecovery?.();
    }
  }
}

module.exports = RainSensorDevice;
return module.exports;
});
