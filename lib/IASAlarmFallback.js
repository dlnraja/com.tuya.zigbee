'use strict';

/**
 * IAS ALARM FALLBACK - v5.5.796 (Forum #1159 Lasse_K ZG-222Z fix)
 * Handles devices where IAS Zone bind is unsupported (INVALID_EP)
 * Fallback strategies: polling, Tuya DP mirror, attribute read
 * 
 * v5.5.796: FORUM FIX - Enhanced for Hobeian ZG-222Z water sensor
 * - Added immediate status read on init
 * - Added raw frame monitoring
 * - Enhanced wake detection with multiple triggers
 * - Added force read after CIE write
 */

class IASAlarmFallback {
  constructor(device, options = {}) {
    this.device = device;
    this.homey = device.homey;
    this.pollInterval = options.pollInterval || 60000;
    this.useTuyaMirror = options.useTuyaMirror !== false;
    this.timer = null;
    this.lastStatus = null;
    // v5.5.774: Enhanced wake detection for sleepy devices
    this.wakeDetected = false;
    this.lastWakeTime = 0;
  }

  async init() {
    this.device.log('[IAS-FALLBACK] v5.5.796: Initializing enhanced fallback (Lasse_K fix)...');
    this._setupWakeDetection();

    try {
      const BootBudget = require('./performance/BootBudget');
      const sleepy = this.device.hasCapability?.('measure_battery') && this.device.mainsPowered !== true;
      if (sleepy && !BootBudget.shouldTxSleepy(this.device)) {
        this._startPolling();
        this.device.log('[IAS-FALLBACK] sleepy boot - bind/read on wake, slow backup poll');
        return;
      }
    } catch (_e) { /* fall through to bind */ }
    
    // Try bind first
    const bindOk = await this._tryBind();
    if (bindOk) {
      this.device.log('[IAS-FALLBACK] Bind OK, fallback active as backup');
      // v5.5.796: Even if bind works, still do initial read
      await this._forceInitialRead();
      return;
    }
    
    // Setup fallback
    this.device.log('[IAS-FALLBACK] Bind failed (INVALID_EP), enabling fallback...');
    
    // WHY: IAS-only sleepy water (Peter #2184) - never wrap DP handlers / EF00.
    const iasOnly = this.device._iasOnlyProfile === true || this.device._skipTuyaDataQuery === true;
    if (this.useTuyaMirror && !iasOnly) {
      this._setupTuyaMirror();
    }
    
    // v5.5.796: Force initial status read
    await this._forceInitialRead();
    
    this._startPolling();
    this.device.log('[IAS-FALLBACK] Ready with wake detection and force read');
  }

  /**
   * v5.5.796: Force initial status read (Lasse_K forum fix)
   * Some ZG-222Z sensors need immediate read after init
   */
  async _forceInitialRead() {
    try {
      this.device.log('[IAS-FALLBACK] [DOC] Forcing initial status read...');
      
      const ep = this.device.zclNode?.endpoints?.[1];
      const ias = ep?.clusters?.iasZone || ep?.clusters?.ssIasZone || ep?.clusters?.[0x0500];
      
      if (ias?.readAttributes) {
        // Try multiple read attempts (sleepy device may need retry)
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const attrs = await Promise.race([
              ias.readAttributes(['zoneStatus', 'zoneState', 'zoneType']),
              new Promise((_, rej) => this.homey.setTimeout(() => { if (this._destroyed) {return;} rej(new Error('timeout')); }, 3000))
            ]);
            
            this.device.log(`[IAS-FALLBACK] [DOC] Initial read attempt ${attempt}:`, attrs);
            
            if (attrs?.zoneStatus !== undefined) {
              // v5.11.16 FIX Lasse_K: Route throughSensorBase for proper inversion
              if (typeof this.device._handleIASZoneStatus === 'function') {
                this.device._handleIASZoneStatus(attrs.zoneStatus);
              } else {
                this._handleZoneStatus(attrs.zoneStatus);
              }
              this.device.log('[IAS-FALLBACK] [OK] Initial status read success');
              return;
            }
          } catch (e) {
            this.device.log(`[IAS-FALLBACK] [WARN] Initial read attempt ${attempt} failed: ${e.message}`);
          }
          
          // Wait before retry
          if (attempt < 3) {
            await new Promise(r => this.homey.setTimeout(r, 1000));
          }
        }
      }
    } catch (e) {
      this.device.log(`[IAS-FALLBACK] [WARN] Force initial read failed: ${e.message}`);
    }
  }
  
  /**
   * v5.5.774: FORUM FIX - Lasse_K ZG-222Z water sensor
   * Detect when sleepy device wakes up and immediately read status
   * GitHub #28181: INVALID_EP devices need wake-triggered reads
   */
  _setupWakeDetection() {
    try {
      // Listen for ANY incoming message as wake indicator
      const ep = this.device.zclNode?.endpoints?.[1];
      if (!ep) {return;}
      
      // Monitor basic cluster for heartbeat/wake
      const basic = ep.clusters?.basic || ep.clusters?.genBasic || ep.clusters?.[0];
      if (basic && typeof basic.on === 'function') {
        basic.on('attr', () => {
          this._onDeviceWake('basic_attr');
        });
      }
      
      // Monitor IAS Zone for any activity
      const ias = ep.clusters?.iasZone || ep.clusters?.ssIasZone || ep.clusters?.[0x0500];
      if (ias && typeof ias.on === 'function') {
        ias.on('attr', (attrs) => {
          this._onDeviceWake('ias_attr');
          // v5.11.16 FIX Lasse_K: Route throughSensorBase for proper inversion
          if (attrs?.zoneStatus !== undefined) {
            if (typeof this.device._handleIASZoneStatus === 'function') {
              this.device._handleIASZoneStatus(attrs.zoneStatus);
            } else {
              this._handleZoneStatus(attrs.zoneStatus);
            }
          }
        });
        ias.on('zoneStatusChangeNotification', (data) => {
          this._onDeviceWake('ias_notification');
          // v5.11.16 FIX Lasse_K: Route throughSensorBase handler when available
          // to use proper XOR inversion logic instead of duplicating with wrong flags
          const status = data?.zoneStatus ?? data?.payload?.zoneStatus ?? data;
          if (status !== undefined && status !== null) {
            if (typeof this.device._handleIASZoneStatus === 'function') {
              this.device._handleIASZoneStatus(status);
            } else {
              this._handleZoneStatus(status);
            }
          }
        });
      }
      
      this.device.log('[IAS-FALLBACK] [OK] Wake detection listeners active');
    } catch (e) {
      this.device.log(`[IAS-FALLBACK] [WARN] Wake detection setup failed: ${e.message}`);
    }
  }
  
  /**
   * v5.5.774: Handle device wake event
   */
  async _onDeviceWake(source) {
    const now = Date.now();
    // Debounce: max once per 5 seconds
    if (now - this.lastWakeTime < 5000) {return;}
    this.lastWakeTime = now;
    
    this.device.log(`[IAS-FALLBACK] [ZB] Device wake detected (${source})`);
    this.wakeDetected = true;
    
    // Immediately try to read status while device is awake
    await this._poll();
  }
  
  /**
   * v5.5.796: Handle zone status with alarm bit detection (Lasse_K forum fix)
   * Enhanced with detailed bit parsing for ZG-222Z
   */
  _handleZoneStatus(rawStatus) {
    // v5.9.13: Parse Buffer/object to number first (HOBEIAN ZG-222Z fix)
    const status = this._parseZoneStatus(rawStatus);
    
    const alarm1 = (status & 0x01) > 0;
    const alarm2 = (status & 0x02) > 0;
    const tamper = (status & 0x04) > 0;
    const batteryLow = (status & 0x08) > 0;
    
    // v5.5.796: FORUM FIX - Check BOTH alarm bits (ZG-222Z uses alarm2)
    const alarm = alarm1 || alarm2;
    
    this.device.log(`[IAS-FALLBACK] [STAT] Zone status: 0x${status.toString(16)} (${status})`);
    this.device.log(`[IAS-FALLBACK]    -> Alarm1: ${alarm1}, Alarm2: ${alarm2}, Tamper: ${tamper}, BattLow: ${batteryLow}`);
    this.device.log(`[IAS-FALLBACK]    -> Combined alarm: ${alarm}`);
    
    this._updateAlarm(alarm);
    
    // v5.5.796: Also update tamper if device supports it
    if (this.device.hasCapability('alarm_tamper')) {
      const setTamper = this.device.safeSetCapabilityValue || this.device.setCapabilityValue;
      setTamper.call(this.device, 'alarm_tamper', tamper).catch(() => {});
    }
    
    // v5.5.796: Store raw status for debugging
    this.lastStatus = status;
    this.lastStatusTime = Date.now();
  }

  async _tryBind() {
    try {
      const ep = this.device.zclNode?.endpoints?.[1];
      const ias = ep?.clusters?.iasZone || ep?.clusters?.[0x0500];
      if (!ias?.bind) {return false;}
      await ias.bind();
      return true;
    } catch (e) {
      if (e.message?.includes('INVALID_EP')) {
        this.device.log('[IAS-FALLBACK] INVALID_EP detected');
      }
      return false;
    }
  }

  _setupTuyaMirror() {
    // Listen for Tuya DP that mirrors IAS status
    const dpHandler = this.device._handleDP?.bind(this.device);
    if (dpHandler) {
      const origHandler = this.device._handleDP;
      this.device._handleDP = (dp, value) => {
        // DP 101/102 often mirror IAS alarm status
        if ([101, 102, 1].includes(dp) && typeof value === 'boolean') {
          this._updateAlarm(value);
        }
        return origHandler.call(this.device, dp, value);
      };
    }
  }

  _startPolling() {
    const interval = this.pollInterval > 0 ? this.pollInterval : 6 * 60 * 60 * 1000;
    this.timer = this.homey.setInterval(() => {
      if (this._destroyed) {return;}
      try {
        const BootBudget = require('./performance/BootBudget');
        if (BootBudget.isHeapCritical()) {return;}
        const sleepy = this.device.hasCapability?.('measure_battery') && this.device.mainsPowered !== true;
        if (sleepy && !BootBudget.isRecentlyAwake(this.device)) {return;}
      } catch (_e) { /* poll anyway if helper missing */ }
      this._poll();
    }, interval);
  }

  async _poll() {
    try {
      const ep = this.device.zclNode?.endpoints?.[1];
      const ias = ep?.clusters?.iasZone || ep?.clusters?.[0x0500];
      if (!ias?.readAttributes) {return;}
      
      const attrs = await ias.readAttributes(['zoneStatus']);
      if (attrs?.zoneStatus !== undefined) {
        const status = this._parseZoneStatus(attrs.zoneStatus);
        if (status !== this.lastStatus) {
          this.lastStatus = status;
          // v5.11.16 FIX Lasse_K: Route throughSensorBase for proper inversion
          if (typeof this.device._handleIASZoneStatus === 'function') {
            this.device._handleIASZoneStatus(status);
          } else {
            const alarm = (status & 0x03) > 0;
            this._updateAlarm(alarm);
          }
        }
      }
    } catch (e) { /* ponytail: poll failure is non-fatal; device may be offline */ }
  }

  _updateAlarm(value) {
    // Priority order based on driver type
    const driverId = this.device.driver?.id || '';
    let caps = ['alarm_motion', 'alarm_contact', 'alarm_water', 'alarm_smoke'];
    
    // Prioritize based on driver
    if (driverId.includes('water')) {caps = ['alarm_water', ...caps];}
    if (driverId.includes('smoke')) {caps = ['alarm_smoke', ...caps];}
    if (driverId.includes('contact')) {caps = ['alarm_contact', ...caps];}
    if (driverId.includes('motion')) {caps = ['alarm_motion', ...caps];}
    
    for (const cap of caps) {
      if (this.device.hasCapability(cap)) {
        // v5.11.16 FIX Lasse_K: Set IAS origin flags so device overrides skip re-inversion
        if (cap === 'alarm_water') {this.device._iasOriginatedWaterAlarm = true;}
        if (cap === 'alarm_contact') {this.device._iasOriginatedAlarm = true;}
        // WHY: L14 SanityFilter / anti-flood - never bypass safeSetCapabilityValue;
        // P3679: route alarm_contact / alarm_water through driver setCapabilityValue so latch/polarity run.
        const isAlarmOverrideCap = cap === 'alarm_contact' || cap === 'alarm_water';
        const setCap = isAlarmOverrideCap && typeof this.device.setCapabilityValue === 'function'
          ? this.device.setCapabilityValue
          : this.device.safeSetCapabilityValue || this.device.setCapabilityValue;
        try {
          Promise.resolve(setCap.call(this.device, cap, value)).catch(() => {}).finally(() => {
            if (cap === 'alarm_water') {this.device._iasOriginatedWaterAlarm = false;}
            if (cap === 'alarm_contact') {this.device._iasOriginatedAlarm = false;}
          });
        } catch (_err) {
          if (cap === 'alarm_water') {this.device._iasOriginatedWaterAlarm = false;}
          if (cap === 'alarm_contact') {this.device._iasOriginatedAlarm = false;}
        }
        this.device.log?.(`[IAS-FALLBACK] ${cap} = ${value}`);
        break;
      }
    }
  }

  _parseZoneStatus(raw) {
    if (typeof raw === 'number') {return raw;}
    if (Buffer.isBuffer(raw)) {return raw.length >= 2 ? raw.readUInt16LE(0) : raw[0] || 0;}
    if (raw?.type === 'Buffer' && Array.isArray(raw.data)) {return this._parseZoneStatus(Buffer.from(raw.data));}
    if (typeof raw === 'object' && raw !== null) {
      return (raw.alarm1 ? 1 : 0) | (raw.alarm2 ? 2 : 0) | (raw.tamper ? 4 : 0) | (raw.batteryLow ? 8 : 0);
    }
    return 0;
  }

  destroy() {
    this._destroyed = true;
    if (this.timer) {clearInterval(this.timer); this.timer = null;}
  }
}

module.exports = IASAlarmFallback;
