'use strict';
const { localMsg } = require('../utils/LocalizedMessage');

const TuyaZigbeeDevice = require('../tuya/TuyaZigbeeDevice');
const ManufacturerVariationManager = require('../ManufacturerVariationManager');
const { UniversalDPSender } = require('../tuya/UniversalDPSender');
const { ensureManufacturerSettings } = require('../helpers/ManufacturerNameHelper');
const { parseTuyaMultiDpFrame } = require('../TuyaDataPoints');

/**
 *UnifiedCoverBase - Base class for curtains, blinds, shutters
 * v5.7.21 - Uses UniversalDPSender for consistent DP communication
 * v5.7.20 - Fixed DP format regression (elgato7) - try OLD+NEW formats
 * v5.5.107 - Added tilt support for MOES roller blinds (Sharif's bug)
 * v5.3.66 - Fixed capability migration order + listener guards
 */
class UnifiedCoverBase extends TuyaZigbeeDevice {

  get mainsPowered() { return true; }
  get maxListeners() { return 50; }

  get coverCapabilities() {
    return ['windowcoverings_state', 'windowcoverings_set'];
  }

  // v5.5.10: Extended capabilities for MOES and other blinds
  get optionalCapabilities() {
    return ['windowcoverings_tilt_set', 'dim', 'measure_battery'];
  }

  /**
   * v5.5.130: ENRICHED DP mappings from Zigbee2MQTT TS0601_cover documentation
   * https://www.zigbee2mqtt.io/devices/TS0601_cover_1.html
   *
   * Standard Tuya Curtain DPs:
   * DP1: control (enum: 0=open/up, 1=stop, 2=close/down)
   * DP2: percent_control (0-100, write)
   * DP3: percent_state (0-100, read)
   * DP5: direction (enum: 0=forward, 1=back) - motor direction
   * DP7: work_state (enum: 0=opening, 1=closing, 2=stopped)
   * DP8: motor_speed (0-255)
   * DP10: calibration_time (seconds)
   * DP13: battery (0-100)
   */
  get dpMappings() {
    return {
      // Control command (open/stop/close)
      1: {
        capability: 'windowcoverings_state', transform: (v) => {
          // Different devices use different value mappings
          if (v === 0 || v === 'open') {return 'up';}
          if (v === 1 || v === 'stop') {return 'idle';}
          if (v === 2 || v === 'close') {return 'down';}
          return 'idle';
        }
      },
      // Position control (write)
      2: { capability: 'windowcoverings_set', divisor: 100 },
      // Position state (read) - some devices use DP3
      3: { capability: 'windowcoverings_set', divisor: 100 },
      // Some devices use DP4 for position
      4: { capability: 'windowcoverings_set', divisor: 100 },

      // Motor direction (0=forward, 1=reverse)
      5: { capability: null, setting: 'reverse_direction' },

      // Work state - different mapping than DP1
      7: {
        capability: 'windowcoverings_state', transform: (v) => {
          if (v === 0 || v === 'opening') {return 'up';}
          if (v === 1 || v === 'closing') {return 'down';}
          return 'idle'; // v === 2 or 'stopped'
        }
      },

      // Motor speed (0-255)
      8: { capability: null, setting: 'motor_speed' },

      // Calibration time (seconds)
      10: { capability: null, setting: 'calibration_time' },

      // Battery for solar/battery curtains
      13: { capability: 'measure_battery', divisor: 1 },

      // v5.5.107: MOES Roller Blind DPs (TZE200_icka1clh)
      // DP 101: opening_mode (tilt=0, lift=1) - FIXED: Don't auto-set tilt values
      101: {
        capability: null,
        internal: 'opening_mode'  // Store internally, don't set tilt capability directly
      },
      // DP 102: backlight_mode (0=off, 1=on)
      102: { capability: null, setting: 'backlight_mode' },
      // DP 103: motor_direction (alternative)
      103: { capability: null, setting: 'motor_direction' },
      // DP 105: motor_speed (alternative, 0-255)
      105: { capability: null, setting: 'motor_speed' }
    };
  }

  
  /** Safe app getter to prevent proxy crash */
  get safeApp() {
    try { if (!this.homey || this.homey.isDestroyed) {return null;} return this.homey.app; } catch(e) { return null; }
  }

  async onNodeInit({ zclNode }) {
    this.log('[COVER] [HOME]UnifiedCoverBase initializing...');
    this.log('[COVER] [PKG] App version:', this.homey.manifest.version);

    // v5.8.57: Ensure zb_manufacturer_name / zb_model_id settings populated
    await ensureManufacturerSettings(this).catch(() => {});

    // WHY(P2248/P2363): next diag must show mfr+pid - never invent, always emit identity
    try {
      const { logFleetIdentity } = require('../diagnostics/FleetIdentityLog');
      logFleetIdentity(this, 'COVER-INIT');
    } catch (_e) { /* optional */ }

    // v5.5.967: ENHANCED - Cache manufacturer info BEFORE protocol detection
    // This fixes _TZE204_xu4a5rhj being detected as ZCL instead of TUYA_DP
    // Also fixes curtain motor timeout issue where mfr shows as "unknown"
    try {
      const data = this.getData() || {};
      const store = this.getStore?.() || {};
      const settings = this.getSettings?.() || {};
      
      // v5.5.967: Try multiple sources for manufacturer info (prioritize zclNode)
      const node = zclNode?.endpoints?.[1]?.node || zclNode;
      let mfrName = node?.manufacturerName || zclNode?.manufacturerName || 
                    data.manufacturerName || store.manufacturerName || '';
      let modelId = node?.modelId || zclNode?.modelId || 
                    data.modelId || data.productId || store.modelId || '';
      
      // v5.5.967: CRITICAL FIX - Read from basic cluster with timeout protection
      // Some devices (curtain motors) don't populate zclNode properties immediately
      if ((!mfrName || !modelId) && zclNode?.endpoints?.[1]?.clusters?.basic) {
        try {
          const basic = zclNode.endpoints[1].clusters.basic;
          
          // First try cached attributes
          if (!mfrName && basic.manufacturerName) {mfrName = basic.manufacturerName;}
          if (!modelId && basic.modelId) {modelId = basic.modelId;}
          
          // v5.5.967: If still missing, actively read with short timeout
          if (!mfrName || !modelId) {
            this.log('[COVER] [ZB] Reading device info from basic cluster...');
            const readPromise = basic.readAttributes(['manufacturerName', 'modelId']);
            const timeoutPromise = new Promise((_, reject) => 
              this.homey.setTimeout(() => { if (this._destroyed) {return;} reject(new Error('Read timeout')); }, 3000)
            );
            
            try {
              const attrs = await Promise.race([readPromise, timeoutPromise]);
              if (attrs?.manufacturerName && !mfrName) {mfrName = attrs.manufacturerName;}
              if (attrs?.modelId && !modelId) {modelId = attrs.modelId;}
              this.log(`[COVER] [OK] Read from basic: mfr=${mfrName}, model=${modelId}`);
            } catch (readErr) {
              this.log(`[COVER] [WARN] Basic cluster read: ${readErr.message} - will retry later`);
              // Schedule delayed retry for sleepy/slow devices
              this._scheduleDelayedDeviceInfoRead(zclNode);
            }
          }
        } catch (e) { /* ignore */ }
      }
      
      // v5.5.967: CRITICAL - Cache these for _detectProtocol() to use
      // Settings update is async and getSettings() may return old cached values
      this._cachedMfr = mfrName;
      this._cachedModelId = modelId;
      
      const updates = {};
      if (mfrName && !settings.zb_manufacturer_name) {updates.zb_manufacturer_name = mfrName;}
      if (modelId && !settings.zb_model_id) {updates.zb_model_id = modelId;}
      if (Object.keys(updates).length > 0) {
        await this.setSettings(updates).catch(() => {});
        this.log(`[COVER] [SAVE] Saved device info: ${JSON.stringify(updates)}`);
      }
      
      // v5.5.967: Log what we found for debugging
      this.log(`[COVER] [SCAN] Device info: mfr=${mfrName || 'unknown'}, model=${modelId || 'unknown'}`);
    } catch (e) { 
      this.log(`[COVER] [WARN] Error getting device info: ${e.message}`);
    }

    const data = this.getData();
    if (data.subDeviceId !== undefined) {
      await this.setUnavailable(`[WARN] ${localMsg(this, 'phantom', 'Phantom device. Please delete it manually.')}`).catch(() => { });
      return;
    }

    // v5.6.0: Apply dynamic manufacturerName configuration
    await this._applyManufacturerConfig();

    this.zclNode = zclNode;
    // [AC] P102: I/O façade (this base does not always chain super.onNodeInit)
    if (typeof this._initDeviceIO === 'function') {
      await this._initDeviceIO(zclNode).catch(() => {});
    }
    this._bumpMaxListeners(zclNode);
    this._protocolInfo = this._detectProtocol();

    this.log(`[COVER] Model: ${this._protocolInfo.modelId} | Mode: ${this._protocolInfo.protocol}`);

    // v5.8.52: CRITICAL - Always set _isPureTuyaDP explicitly based on protocol detection
    // This overrides ManufacturerVariationManager which defaults 'mixed' to _isPureTuyaDP=true
    // Root cause (diag cf2e5ebe): TS130F _TZ3000_bs93npae was sending Tuya DP instead of ZCL cluster 258
    this._isPureTuyaDP = this._protocolInfo.isTuyaDP;
    // WHY(P2461 / MIAMO #2229): force EF00 for AM43 / battery tubular even if hybrid detect
    // sees a hollow windowCovering cluster (UNSUPPORTED_CLUSTER on ZCL TX).
    // WHY(P2467 / #533 salvagr): Moes ZTS-EUR-C interview is EF00-only (0/4/5/61184) -
    // never let hybrid detect leave it on hollow windowCovering.
    try {
      const mfr = String(
        this.getManufacturerName?.()
        || this.getSetting?.('zb_manufacturer_name')
        || this._coverManufacturerName
        || ''
      ).toLowerCase();
      if (/icka1clh|zah67ekd|fodv6bkr|libht6ua|5slehgeo|nhyj64w2|127x7wnl|upt8lzi0|i8sdouy0/.test(mfr)) {
        this._isPureTuyaDP = true;
        this._protocolInfo.isTuyaDP = true;
        this._protocolInfo.protocol = 'TUYA_DP';
      }
    } catch (_e) { /* soft */ }

    // v9.0.420 (P92.128): setup crashes must never skip listener
    // registration - a partially initialized cover must stay controllable.
    try {
      if (this._isPureTuyaDP) {
        // WHY(P2467): must await initialize(zclNode) - start()/init() do not exist on manager
        await this._setupTuyaDPMode();
      } else {
        this._setupZCLMode(zclNode);
      }
    } catch (e) {
      this.error(`[COVER] [WARN] mode setup error (continuing): ${e.message}`);
    }

    try {
      this._registerCapabilityListeners();
    } catch (e) {
      this.error(`[COVER] [ERR] Capability listeners: ${e.message}`);
    }

    // v5.8.49: ZCL attribute reporting + initial state for ZCL covers (TS130F etc.)
    if (!this._isPureTuyaDP) {
      await this._setupZCLReporting(zclNode).catch(e =>
        this.log(`[COVER] [WARN] ZCL reporting setup: ${e.message}`)
      );
      await this._readInitialPosition(zclNode).catch(e =>
        this.log(`[COVER] [WARN] Initial position read: ${e.message}`)
      );
    }

    this.log('[COVER] [OK] Ready');
  }

  /**
   * v5.6.0: Applique la configuration dynamique basée sur manufacturerName
   */
  async _applyManufacturerConfig() {
    // v5.5.916: Fixed manufacturer/model retrieval - use settings/store like other drivers
    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData() || {};
    
    const manufacturerName = settings.zb_manufacturer_name || 
                             store.manufacturerName || 
                             data.manufacturerName || 
                             'unknown';
    const productId = settings.zb_model_id || 
                      store.modelId || 
                      data.productId || 
                      'unknown';

    this.log(`[COVER] [SCAN] Config: ${manufacturerName} / ${productId}`);
    this._coverManufacturerName = manufacturerName;

    // v5.8.80: Apply registry profile if available
    const profile = this.getDeviceProfile?.() || this._deviceProfile;
    if (profile && profile.dpMappings) {
      this._dynamicDpMappings = { ...this.dpMappings, ...profile.dpMappings };
      this.log(`[COVER] [LIST] Registry profile: ${profile.id}`);
    }
    if (profile?.quirks) {this._profileQuirks = profile.quirks;}

    // Get dynamic configuration
    const config = ManufacturerVariationManager.getManufacturerConfig(
      manufacturerName,
      productId,
      'curtain_motor'
    );

    // Apply configuration
    ManufacturerVariationManager.applyManufacturerConfig(this, config);

    // Override DP mappings if dynamic ones are provided
    if (config.dpMappings && Object.keys(config.dpMappings).length > 0) {
      this._dynamicDpMappings = { ...this.dpMappings, ...config.dpMappings };
      this.log(`[COVER] [SYNC] Using dynamic DP mappings: ${Object.keys(config.dpMappings).join(', ')}`);
    }

    // P3371: exact-couple open/stop/close-only flag (config.noPosition) - position targets drive open/close
    if (config.noPosition === true) {this._coverNoPosition = true;}

    // v5.5.998: Set inverted POSITION flag for _TZE204_ Longsam etc.
    // Z2M #26660: Position (DP2) is inverted, not control (DP1)
    if (config.invertedPosition) {
      this._invertedPosition = true;
      this.log('[COVER] [SYNC] INVERTED position mode enabled (open=0%, close=100%)');
    }
    // WHY(P2412): Moes ZTS-EUR-C Z2M legacy.tz.moes_cover defaults invert=true
    if (this._isMoesZtsCover() && this._invertedPosition !== false) {
      this._invertedPosition = true;
    }
    // WHY(P2790): pair-scoped firmware quirk (lib/data/firmware-quirks.json, invert_cover_position)
    try {
      if (require('../quirks/FirmwareQuirks').coverPositionInverted(this)) {this._invertedPosition = true;}
    } catch (_e) { /* soft */ }
    this._applyInvertDefault(); // P3495: GM25TEQ, pairing default only

    this.log(`[COVER] [CFG] Protocol: ${config.protocol}`);
    this.log(`[COVER] [AC] Endpoints: ${Object.keys(config.endpoints).join(', ')}`);
    this.log(`[COVER] [ZB] ZCL Clusters: ${config.zclClusters.join(', ')}`);

    if (config.specialHandling) {
      this.log(`[COVER] * Special handling: ${config.specialHandling}`);
    }
  }

  /**
   * v5.5.933: FIXED - Protocol detection must also check zclNode and cached mfr info
   * Previous version didn't check zclNode or _cachedMfr causing _TZE204_* to be detected as ZCL
   */
  _detectProtocol() {
    const { applyIntelligentProtocol } = require('../protocol/IntelligentProtocolDetect');
    const info = applyIntelligentProtocol(this, this.zclNode);
    // WHY(P2436 / #533): Moes ZTS-EUR-C is always EF00 - never fall through to ZCL-only path
    // that skips Tuya listeners (interview has 0xEF00; wrong detect = dead TX/RX).
    const mfr = String(info.mfr || this.getManufacturerName?.() || this.getSetting?.('zb_manufacturer_name') || '').toLowerCase();
    if (/5slehgeo|nhyj64w2|127x7wnl|upt8lzi0|i8sdouy0/.test(mfr)) {
      info.protocol = 'TUYA_DP';
      info.isTuyaDP = true;
      info.reason = `${info.reason || 'detect'}+P2436_moes_force_ef00`;
    }
    this.log(`[COVER] [SCAN] Protocol: ${info.protocol} (${info.reason}) model=${info.modelId} mfr=${info.mfr}`);
    return info;
  }

  async _migrateCapabilities() {
    // v5.5.10: Enhanced capability migration with logging
    const driverCaps = this.driver?.manifest?.capabilities || [];

    // Add required capabilities
    for (const cap of this.coverCapabilities) {
      // P2772: respect a slider hidden because the device never reports position
      if (cap === 'windowcoverings_set' && this.getStoreValue?.('cover_position_hidden') === true
          && !this.getStoreValue?.('cover_position_seen')) {continue;}
      if (!this.hasCapability(cap)) {
        this.log(`[COVER] Adding missing capability: ${cap}`);
        await this.addCapability(cap).catch((e) => {
          this.error(`[COVER] Failed to add ${cap}:`, e.message);
        });
      }
    }

    // Add optional capabilities if defined in driver manifest
    for (const cap of this.optionalCapabilities) {
      if (driverCaps.includes(cap) && !this.hasCapability(cap)) {
        this.log(`[COVER] Adding optional capability: ${cap}`);
        await this.addCapability(cap).catch(() => { });
      }
    }

    // Log current capabilities for debugging
    this.log(`[COVER] Current capabilities: ${this.getCapabilities().join(', ')}`);
  }

  _bumpMaxListeners(zclNode) {
    try {
      if (!zclNode?.endpoints) {return;}
      for (const ep of Object.values(zclNode.endpoints)) {
        if (typeof ep.setMaxListeners === 'function') {ep.setMaxListeners(50);}
        for (const c of Object.values(ep?.clusters || {})) {
          if (typeof c?.setMaxListeners === 'function') {c.setMaxListeners(50);}
        }
      }
    } catch (e) { this.log('[MAX-LISTENERS] Failed to bump:', e.message); }
  }

  // WHY: Dooya RJ11 Zigbee modules (DC1545R family, JohanBendz PR #1431) ignore
  // DP2 position writes. Movement is DP1 enum 0=open/1=stop/2=close only.
  _isDooyaDp1CommandMotor() {
    const mfr = String(
      this._coverManufacturerName
      || this.getSetting?.('zb_manufacturer_name')
      || this.getStoreValue?.('manufacturerName')
      || this.getData?.()?.manufacturerName
      || ''
    ).toLowerCase();
    return /3ylew7b4|gubdgai2|xtrnjaoz/.test(mfr);
  }

  async _setupTuyaDPMode() {
    // WHY(P2363 / diag 05867379 @ 9.0.750): UnifiedCoverBase skips BaseUnifiedDevice
    // init, so tuyaEF00Manager was never created -> "TuyaEF00Manager not available"
    // while TX still worked via UniversalDPSender OLD path. Soft-create when possible.
    // WHY(P2467 / #533 diag d05e6530): prior code called start()/init() which do NOT
    // exist - manager never got zclNode, BoundCluster, or mcuSyncTime. Homey ACK'd
    // sendTuyaDP frames but Moes MCU ignored motion + never reported physical moves.
    if (!this.tuyaEF00Manager) {
      try {
        const TuyaEF00Manager = require('../tuya/TuyaEF00Manager');
        // Soft-create only - launchOnce decides if initialize runs
        this.tuyaEF00Manager = TuyaEF00Manager.attachPrimary(this);
        this.log('[COVER] [OK] TuyaEF00Manager created (P2363)');
      } catch (e) {
        this.log(`[COVER] [WARN] TuyaEF00Manager create failed: ${e.message}`);
      }
    }
    if (this.tuyaEF00Manager) {
      if (typeof this.tuyaEF00Manager.on === 'function' && !this._coverEf00DpHooked) {
        this._coverEf00DpHooked = true;
        this.tuyaEF00Manager.on('dpReport', ({ dpId, value }) => this._handleDP(dpId, value));
      }
      const zcl = this.zclNode;
      if (zcl) {
        try {
          const TuyaEF00Manager = require('../tuya/TuyaEF00Manager');
          await TuyaEF00Manager.launchOnce(this, zcl);
          this.log('[COVER] [OK] TuyaEF00Manager.launchOnce (P2467/P2486b)');
        } catch (e) {
          this.log(`[COVER] [WARN] TuyaEF00Manager.launchOnce failed: ${e.message}`);
        }
      } else if (typeof this.tuyaEF00Manager.start === 'function') {
        await Promise.resolve(this.tuyaEF00Manager.start()).catch(() => {});
      } else if (typeof this.tuyaEF00Manager.init === 'function') {
        await Promise.resolve(this.tuyaEF00Manager.init()).catch(() => {});
      }
      return;
    }
    // v5.8.88: FIX GH#122 elgato7 - no tuyaEF00Manager, direct cluster fallback
    const ep = this.zclNode?.endpoints?.[1]?.clusters;
    const tc = ep?.tuya || ep?.[61184] || ep?.['61184'];
    if (!tc?.on) {return;}
    const h = (d) => {
      if (d?.dp === undefined) {return;}
      // upstream PR #1431: some modules (Dooya DC1545R family) pack SEVERAL DPs
      // into one report frame - split and replay each, otherwise trailing DPs
      // (e.g. position feedback DP2/3) are silently dropped.
      if (Buffer.isBuffer(d.data) && typeof d.length === 'number' && d.data.length > d.length) {
        for (const sub of parseTuyaMultiDpFrame(d)) {
          h({ ...d, dp: sub.dp, datatype: sub.datatype, data: sub.data, length: sub.data.length });
        }
        return;
      }
      const r = Buffer.isBuffer(d.data) ? d.data.length===1?d.data[0]:d.data.readUIntBE(0,Math.min(d.data.length,4)) : d.value??d.data;
      this._handleDP(d.dp, r);
    };
    tc.on('response', (s,t,d) => h(d));
    tc.on('dataReport', h);
    this.log('[COVER] v5.8.88: Direct Tuya cluster listener (no manager)');
  }

  /**
   * WHY(P2393 / Salvagr #533): arm so Homey UI "release -> idle" does not cancel
   * motor travel. Explicit STOP after the window still works.
   * WHY(P2399 / #533 diag 73c6ef18): arm BEFORE TX (race).
   * WHY(P2513 / #533 Salvagr 2026-09-15): 40s skip blocked deliberate STOP -
   * Homey release idle arrives ~0.5-1.5s; keep short UI-release window only.
   */
  _armCoverMotionGuard(state) {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this._coverManufacturerName
      || ''
    ).toLowerCase();
    const moesZts = /5slehgeo|nhyj64w2|127x7wnl|upt8lzi0|i8sdouy0/.test(mfr);
    // Contre quoi: 40s idle-skip made Stop dead for whole travel (Salvagr).
    const ms = moesZts ? 2000 : 2500;
    this._coverMotionGuardUntil = Date.now() + ms;
    this._coverMotionGuardState = state;
    this.log(`[COVER] P2393/P2399/P2513 motion guard ${ms}ms after ${state}`);
  }

  /**
   * WHY(P2412 / #533 diag 4a918200 @ 9.0.807): Homey ACK on DP1/DP2 but Moes ZTS
   * motor silent - Z2M/ZHA move via DP1 state + DP2 target together; some firmwares
   * also need open/close swapped (moes_control_invert / motor_direction=back).
   */
  _isMoesZtsCover() {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || this._coverManufacturerName
      || ''
    ).toLowerCase();
    // WHY(P2514): Star Feather US `_TZE284_kq1l5eu5` shares ZTS DP1/DP2 family
    return /5slehgeo|nhyj64w2|127x7wnl|upt8lzi0|i8sdouy0|kq1l5eu5/.test(mfr);
  }

  /** WHY(P2514): Zemismart ZM16B AKE - Z2M/ZHA position set DP9 (report DP8), not DP2. */
  _isZm16bAkeCover() {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || this._coverManufacturerName
      || ''
    ).toLowerCase();
    return /3mzb0sdz/.test(mfr);
  }

  _moesControlInverted() {
    if (this.getSetting?.('moes_control_invert') === true) {return true;}
    if (this.getStoreValue?.('_moes_dp1_invert') === true) {return true;}
    const dir = this.getSetting?.('moes_motor_direction');
    if (dir === 'back') {return true;}
    if (this.getSetting?.('reverse_direction') === true) {return true;}
    return false;
  }

  /**
   * Dual TX for Moes ZTS: DP2 lift target (Z2M-inverted) then DP1 enum open/stop/close.
   * WHY(P2412 / #533 diags 03d33fcc + 4a918200 @ 9.0.807): tip ACK'd DP1-only / DP2-only
   * but motor silent. Z2M legacy.tz.moes_cover uses DP1 for state and inverted DP2 for
   * position (default invert=true). Dual-write + invert matches working Z2M path.
   * WHY(P2467 / diag d05e6530): also force mcuSyncTime before first motion - Z2M
   * tuyaBase({forceTimeUpdates:true}); without it MCU can ACK EF00 while ignoring motor.
   * @param {'up'|'down'|'idle'} state
   * @param {number|null} [homeyPosition] Homey 0-1 position; null -> extremes from state
   */
  async _sendMoesZtsMotion(state, homeyPosition = null) {
    await this._ensureMoesMcuReady().catch(() => {});

    let openCmd = 0;
    let closeCmd = 2;
    if (this._moesControlInverted()) {
      openCmd = 2;
      closeCmd = 0;
    }
    const cmd = state === 'up' ? openCmd : state === 'down' ? closeCmd : 1;

    // WHY(P2412): Z2M moes_cover default invert - open writes DP2=0, close DP2=100
    // unless user disables invert_position.
    const invertSetting = this.getSetting?.('invert_position');
    const invertPos = invertSetting === false
      ? false
      : invertSetting === true || this._invertedPosition !== false;

    let pos = null;
    if (homeyPosition != null && Number.isFinite(homeyPosition)) {
      let pct = Math.round(Math.max(0, Math.min(1, homeyPosition)) * 100);
      if (invertPos) {pct = 100 - pct;}
      pos = pct;
    }

    // WHY(P2464 / diag 48baba36+d05e6530 @ 9.0.874): state-only open/close sent DP1
    // alone (DP2=-). Homey ACK'd but Moes ZTS motor stayed dead. Z2M moes_cover always
    // pairs DP1 with extreme DP2 (default invert: open->0, close->100).
    if (pos == null && (state === 'up' || state === 'down')) {
      pos = state === 'up' ? invertPos ? 0 : 100 : invertPos ? 100 : 0;
    }

    this.log(`[COVER] P2412/P2464/P2467 Moes ZTS TX state=${state} DP1=${cmd} DP2=${pos == null ? '-' : pos} invertPos=${invertPos} invertCtrl=${this._moesControlInverted()}`);

    if (state === 'up' || state === 'down') {
      this._armCoverMotionGuard(state);
    } else {
      this._coverMotionGuardUntil = 0;
    }

    const delay = (ms) => new Promise((r) => {
      const t = this.homey?.setTimeout?.bind(this.homey) || setTimeout;
      t(r, ms);
    });

    // WHY(P2467): Z2M moes_cover - position writes DP2 only; state writes DP1 only.
    // Dual order: DP2 target FIRST then DP1 motion (MCU often needs target before enum).
    if (pos != null && state !== 'idle') {
      await this._sendTuyaDP(2, pos, 'value');
      await delay(80);
    }

    await this._sendTuyaDP(1, cmd, 'enum');

    // Stop: no DP2. Open/close already sent DP2 above.
    if (state === 'idle' && pos != null) {
      await delay(80);
      await this._sendTuyaDP(2, pos, 'value');
    }
  }

  /**
   * WHY(P2478 / #533 Salvagr f177ecd4): mid-slider % writes inverted DP2 only -
   * never DP1 open/close (that drives motor to extreme and ignores the %).
   * @param {number} homeyPosition Homey 0-1
   */
  async _sendMoesZtsPositionOnly(homeyPosition) {
    await this._ensureMoesMcuReady().catch(() => {});

    const invertSetting = this.getSetting?.('invert_position');
    const invertPos = invertSetting === false
      ? false
      : invertSetting === true || this._invertedPosition !== false;

    let pct = Math.round(Math.max(0, Math.min(1, Number(homeyPosition) || 0)) * 100);
    if (invertPos) {pct = 100 - pct;}

    // WHY(P2513): stamp so Homey follow-up open/close after slider is ignored
    this._moesPositionOnlyAt = Date.now();
    this.log(`[COVER] P2478/P2513 Moes ZTS mid-position DP2-only=${pct} invertPos=${invertPos}`);
    await this._sendTuyaDP(2, pct, 'value');
  }

  /**
   * WHY(P2513 / #533 Salvagr): after mid-% slider Homey often also fires
   * windowcoverings_state up/down -> dual DP1 open/close -> motor runs to extreme.
   */
  _shouldSkipMoesOpenCloseAfterPosition() {
    const at = Number(this._moesPositionOnlyAt) || 0;
    return at > 0 && (Date.now() - at) < 3000;
  }

  /**
   * WHY(P2467 / #533): Z2M ZTS-EUR-C forceTimeUpdates - send real mcuSyncTime (cmd 0x24)
   * once per session before motor TX. Also soft-end calibration (DP3=1) so MCU is not stuck.
   */
  async _ensureMoesMcuReady() {
    if (!this._isMoesZtsCover() || this._destroyed) {return;}
    const now = Date.now();
    if (this._moesMcuReadyAt && (now - this._moesMcuReadyAt) < 50 * 60 * 1000) {return;}

    try {
      await this._sendMoesMcuSyncTime();
    } catch (_e) { /* soft */ }

    if (!this._moesCalibEnded) {
      this._moesCalibEnded = true;
      try {
        // Z2M: calibration OFF = enum 1 (ON=0). TinyTuya: end.
        await this._sendTuyaDP(3, 1, 'enum');
      } catch (_e) { /* soft */ }
    }

    this._moesMcuReadyAt = Date.now();
  }

  async _sendMoesMcuSyncTime() {
    const zclNode = this.zclNode;
    const ep = zclNode?.endpoints?.[1] || zclNode?.endpoints?.[2];
    const cluster = ep?.clusters?.tuya
      || ep?.clusters?.tuyaManufacturer
      || ep?.clusters?.manuSpecificTuya
      || ep?.clusters?.[0xEF00]
      || ep?.clusters?.[61184];

    const utc = Math.floor(Date.now() / 1000);
    const local = utc - (new Date().getTimezoneOffset() * 60);

    // Prefer Z2M mcuSyncTime command (not DP 0x24 setData)
    if (cluster?.command) {
      try {
        await cluster.command('mcuSyncTime', { seq: 8, utc, local });
        this.log('[COVER] P2467 Moes mcuSyncTime via command()');
        return true;
      } catch (_e) { /* try next */ }
      try {
        await cluster.command('mcuSyncTime', { utc, local });
        this.log('[COVER] P2467 Moes mcuSyncTime via command(utc/local)');
        return true;
      } catch (_e) { /* try next */ }
    }
    if (typeof cluster?.mcuSyncTime === 'function') {
      try {
        await cluster.mcuSyncTime({ utc, local });
        this.log('[COVER] P2467 Moes mcuSyncTime via cluster.mcuSyncTime()');
        return true;
      } catch (_e) { /* try next */ }
    }

    // Fallback: manager / io syncTime
    if (this.tuyaEF00Manager?.sendTimeSync && zclNode) {
      await this.tuyaEF00Manager.sendTimeSync(zclNode, { forceSync: true, useFallbackChain: true });
      this.log('[COVER] P2467 Moes time via TuyaEF00Manager.sendTimeSync');
      return true;
    }
    if (this.io?.syncTime) {
      await this.io.syncTime({ forceSync: true });
      this.log('[COVER] P2467 Moes time via io.syncTime');
      return true;
    }
    this.log('[COVER] P2467 Moes mcuSyncTime soft-skip (no cluster path)');
    return false;
  }

  _shouldSkipCoverIdleStop() {
    const until = Number(this._coverMotionGuardUntil) || 0;
    return until > 0 && Date.now() < until;
  }

  /**
   * WHY(P2363): Homey UI "Time out / Data device not updated" when motor TX succeeds
   * but MCU never echoes DP reports. Optimistic capability update unblocks the UI;
   * later RX still overwrites via _handleDP / safeSetCapabilityValue.
   */
  async _optimisticCoverUpdate({ position, state } = {}) {
    try {
      if (typeof position === 'number' && this.hasCapability('windowcoverings_set')) {
        const pos = Math.max(0, Math.min(1, position));
        await this.safeSetCapabilityValue('windowcoverings_set', pos).catch(() => {});
      }
      if (state && this.hasCapability('windowcoverings_state')) {
        await this.safeSetCapabilityValue('windowcoverings_state', state).catch(() => {});
      }
      // Count as hybrid RX activity so 15-min optimizer does not starve covers
      if (this._hybridProtocolManager?._protocolStats?.tuya_cluster) {
        const s = this._hybridProtocolManager._protocolStats.tuya_cluster;
        s.received = (s.received || 0) + 1;
        s.lastTime = Date.now();
      }
    } catch (_) { /* ignore */ }
  }

  // v5.8.47: Reliable windowCovering cluster lookup - try all possible keys
  _getWindowCoveringCluster(ep) {
    if (!ep?.clusters) {return null;}
    return ep.clusters.windowCovering || ep.clusters.closuresWindowCovering
      || ep.clusters[258] || ep.clusters['258']
      || ep.clusters['0x0102'] || null;
  }

  _setupZCLMode(zclNode) {
    // v5.8.60: Use Homey SDK3 registerCapability for reliable ZCL cover control
    // Fix for Tbao TS130F _TZ3000_bs93npae: manual cluster.upOpen?.() calls silently failed
    // registerCapability handles upOpen/downClose/stop/goToLiftPercentage command mapping
    try {
      if (this.hasCapability('windowcoverings_state')) {
        this.registerCapability('windowcoverings_state', 'closuresWindowCovering');
        this.log('[COVER] [OK] ZCL windowcoverings_state registered via SDK3');
      }
      if (this.hasCapability('windowcoverings_set')) {
        this.registerCapability('windowcoverings_set', 'closuresWindowCovering');
        this.log('[COVER] [OK] ZCL windowcoverings_set registered via SDK3');
      }
      this._zclCoverRegistered = true;
    } catch (e) {
      this.log(`[COVER] [WARN] SDK3 registerCapability failed: ${e.message}, using manual fallback`);
      this._zclCoverRegistered = false;
    }

    // Keep manual attr listener as additional position update source
    const ep = zclNode?.endpoints?.[1];
    const cluster = this._getWindowCoveringCluster(ep);
    if (cluster) {
      cluster.on('attr.currentPositionLiftPercentage', async (v) => {
        this._coverMotionTrack('position', v / 100); // P3030
        await this.safeSetCapabilityValue('windowcoverings_set', v / 100).catch(() => { });
      });
    }
  }

  _handleDP(dpId, raw) {
    this._noteCoverCommSuccess?.();
    const mapping = this.dpMappings[dpId];
    if (!mapping?.capability) {
      const v = typeof raw === 'number' ? raw :
        Buffer.isBuffer(raw) ? raw.readIntBE(0, raw.length) : raw;
      this.log(`[DP-PERMISSIVE] ? DP${dpId} = ${v} (${typeof v})`);
      if (typeof v === 'number' && v >= 0 && v <= 100 && dpId === 13)
        {this.safeSetCapabilityValue('measure_battery', v);}
      return;
    }

    let value = typeof raw === 'number' ? raw : Buffer.isBuffer(raw) ? raw.readIntBE(0, raw.length) : raw;
    // P3030: "2" must decode like 2 (strict === checks in the transforms below)
    try { value = require('../covers/normalizeDpScalar').normalizeDpScalar(value); } catch (_e) { /* keep raw */ }
    if (mapping.adaptiveBattery && !this._coverBatteryFrameOk(dpId, value)) {return;} // P3495
    
    // v5.5.999: Handle inverted position on incoming DP
    // WHY(P2514): ZM16B also reports/sets via DP8/DP9
    // WHY(P3374 / forum 154077 #487-#489): once an actual-position DP has reported,
    // ignore later target-DP updates so the tile follows the motor, including hand moves.
    if (mapping.capability === 'windowcoverings_set') {
      try {
        const { CoverPositionSource } = require('../tuya-local/CoverPositionSource');
        if (!this._coverPositionSource) {
          const write = (typeof this.getCoverWriteDps === 'function' && this.getCoverWriteDps()) || {};
          let actualDp = mapping.role === 'actual' ? dpId : write.position || 3;
          let targetDp = mapping.role === 'target' ? dpId : write.position ? 2 : 2;
          // P3490: exact-couple zhc profile knows both DPs (e.g. write DP9 / report DP8)
          const pdps = this._coverProfileDps();
          if (pdps) { targetDp = pdps.setDp; actualDp = pdps.actualDp; }
          this._coverPositionSource = new CoverPositionSource({ targetDp, actualDp });
        }
        const rawNum = Number(value);
        if (this._coverPositionSource.accept(dpId, rawNum) === false) {
          this.log(`[DP] skip target DP${dpId}=${value} (actual position already reported)`);
          return;
        }
      } catch (_e) { /* optional */ }
    }
    if ((dpId === 2 || dpId === 3 || dpId === 4 || dpId === 8 || dpId === 9 || mapping.coverPosition)
        && mapping.capability === 'windowcoverings_set') {
      const inverted = this._invertedPosition || (typeof this.getSetting === 'function' && this.getSetting('invert_position'));
      if (inverted) {
        value = 100 - value;
      }
    }

    if (mapping.divisor) {value = value / mapping.divisor;}
    if (mapping.transform) {
      const _xf = typeof mapping.transform === 'object' && typeof mapping.transform.fromDevice === 'function'
        ? mapping.transform.fromDevice : mapping.transform;
      value = _xf(value);
    }

    // v5.5.107: Sanity checks for cover values
    if (value === null || value === undefined) {return;}
    if (mapping.capability === 'windowcoverings_set' && (value < 0 || value > 1)) {
      this.log(`[DP] [WARN] Cover position out of range: ${value} - clamping`);
      value = Math.max(0, Math.min(1, value));
    }
    if (mapping.capability === 'windowcoverings_tilt_set' && (value < 0 || value > 1)) {
      this.log(`[DP] [WARN] Tilt position out of range: ${value} - clamping`);
      value = Math.max(0, Math.min(1, value));
    }

    // P2772: learn whether this cover reports position at all (open/stop/close-only -> hide slider)
    try {
      const PST = require('../covers/PositionSupportTracker');
      if (mapping.capability === 'windowcoverings_set') {PST.notePosition(this);}
      else if (mapping.capability === 'windowcoverings_state') {PST.noteMovement(this);}
    } catch (_e) { /* soft */ }
    // P3371: keep the position tile consistent for open/stop/close-only covers (HomeKit reads it).
    // Only on idle after a direction - snapping during travel would let Homey send a stop (P2393).
    if (mapping.capability === 'windowcoverings_state') {this._npcFollowState(value);}

    // P3030: feed the optional motion tracker (is-moving / movement-finished cards)
    if (mapping.capability === 'windowcoverings_set') {this._coverMotionTrack('position', value);}
    else if (mapping.capability === 'windowcoverings_state') {this._coverMotionTrack('state', value);}

    // v5.5.118: Use safe setter with dynamic capability addition
    this.safeSetCapabilityValue(mapping.capability, value);
  }

  /** P3490: overlay the exact-couple zhc profile on a DP map (same object when none applies). */
  _coverMfr() {
    return this.getManufacturerName?.() || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName || this._coverManufacturerName || '';
  }

  _coverPid() {
    return this.getSetting?.('zb_model_id') || this.getData?.()?.productId || 'TS0601';
  }

  /**
   * WHY(P3495): zhc reads the position DPs of GM25TEQ-TYZ-2/25 through coverPositionInverted by default
   * (moes.ts). Applied as a DEFAULT AT PAIRING ONLY: onAdded records it in the device store, devices
   * paired before keep their behaviour. The flag is the existing _invertedPosition path (RX and TX alike).
   */
  _applyInvertDefault() {
    try {
      if (this.getStoreValue?.('p3495_invert_default') === true) {this._invertedPosition = true;}
    } catch (_e) { /* soft */ }
  }

  async onAdded() {
    try {
      if (typeof super.onAdded === 'function') {await super.onAdded();}
    } catch (e) { this.error?.('Parent onAdded failed:', e && e.message); }
    try {
      const P = require('../covers/CoverCoupleProfiles');
      if (P.invertDefault(this._coverMfr(), this._coverPid()) && this.getStoreValue?.('p3495_invert_default') == null) {
        await this.setStoreValue('p3495_invert_default', true);
        this._invertedPosition = true;
        this.log('[COVER] P3495 exact couple inverted by default (zhc coverPositionInverted), set at pairing');
      }
    } catch (_e) { /* soft */ }
  }

  /** P3495: runtime-adaptive battery DP choice (ZM25RX DP13 vs DP103). Returns false to drop the frame. */
  _coverBatteryFrameOk(dpId, value) {
    try {
      const P = require('../covers/CoverCoupleProfiles');
      const cands = P.batteryCandidates(this._coverMfr(), this._coverPid());
      if (!cands || !cands.includes(Number(dpId))) {return true;}
      if (!this._coverBatteryLock) {
        const { BatteryDpLock } = require('../covers/CoverAdaptiveDp');
        this._coverBatteryLock = new BatteryDpLock(cands, this.getStoreValue?.('p3495_battery_dp'));
      }
      const r = this._coverBatteryLock.note(dpId, value);
      if (r.lockedNow) {
        this.log(`[COVER] P3495 battery DP${dpId} confirmed by real frames, other candidate ignored`);
        Promise.resolve(this.setStoreValue?.('p3495_battery_dp', Number(dpId))).catch(() => {});
      }
      return r.accept;
    } catch (_e) { return true; }
  }

  /** P3495: forget the adaptive battery lock (reversible). */
  resetCoverAdaptive() {
    try {
      if (this._coverBatteryLock) {this._coverBatteryLock.reset();}
      this._coverBatteryLock = null;
      Promise.resolve(this.unsetStoreValue?.('p3495_battery_dp')).catch(() => {});
    } catch (_e) { /* soft */ }
  }

  _withCoverProfile(map) {
    try {
      const P = require('../covers/CoverCoupleProfiles');
      const mfr = this.getManufacturerName?.() || this.getSetting?.('zb_manufacturer_name')
        || this.getData?.()?.manufacturerName || this._coverManufacturerName || '';
      const pid = this.getSetting?.('zb_model_id') || this.getData?.()?.productId || 'TS0601';
      return P.applyCoverCoupleProfile(map, mfr, pid);
    } catch (_e) { return map; }
  }

  /** P3490: write DPs of a zhc profile whose target DP is not the generic DP2; else null. */
  getCoverWriteDps() {
    try {
      const pd = this._coverProfileDps();
      const P = require('../covers/CoverCoupleProfiles');
      const sDp = P.stateDpFor(this._coverMfr(), this._coverPid()); // P3495: YY-LT500 state on DP2
      if (pd && (pd.setDp !== 2 || sDp)) {return { state: sDp || 1, position: pd.setDp, stateType: 'enum', positionType: 'value' };}
    } catch (_e) { /* soft */ }
    return null;
  }

  /** P3490: exact-couple zhc profile (lib/covers/CoverCoupleProfiles) of this device, or null. */
  _coverProfileDps() {
    try {
      const P = require('../covers/CoverCoupleProfiles');
      const mfr = this.getManufacturerName?.() || this.getSetting?.('zb_manufacturer_name')
        || this.getData?.()?.manufacturerName || this._coverManufacturerName || '';
      const pid = this.getSetting?.('zb_model_id') || this.getData?.()?.productId || 'TS0601';
      return P.positionDps(mfr, pid);
    } catch (_e) { return null; }
  }

  /**
   * WHY(P3030): optional per-cover motion tracker (lib/covers/CoverMotionTracker).
   * Gives flows "is moving" and one "movement finished" event with a success
   * flag. Idea from Adrian Rockall's Somfy TaHoma app (topic 35206, see
   * CREDITS). Read-only: never writes a capability, never throws.
   */
  _coverMotionTrack(kind, value) {
    try {
      if (!this._coverMotion) {
        const M = require('../covers/CoverMotionTracker');
        let budgetMs;
        try { budgetMs = require('../covers/CoverTahomaActions').travelBudgetMs(this) + 5000; } catch (_e) { budgetMs = undefined; }
        this._coverMotion = M.trackerForDevice(this, {
          budgetMs,
          onFinalRead: () => this._coverFinalPositionRead(),
          // P3490: when the move ended, hand windowcoverings_state back to idle (Somfy TaHoma topic 35206 #2760)
          onFinished: (info) => require('../covers/CoverIdleSettle').scheduleIdleSettle(this, info),
        });
      }
      const t = this._coverMotion;
      if (kind === 'command') {t.noteCommand(value);}
      else if (kind === 'failed') {t.noteFailed(value);}
      else if (kind === 'state') {t.noteState(value);}
      else if (kind === 'position') {t.notePosition(value);}
    } catch (_e) { /* optional feature: never break the cover */ }
  }

  /**
   * WHY(P3030): the last ZCL position report can arrive after the move ends, or
   * get lost. One delayed re-read (same path as the initial read) fixes a slider
   * stuck mid-way. Same idea as the TaHoma app's delayed un-boost (#1087).
   */
  async _coverFinalPositionRead() {
    try {
      if (this._isPureTuyaDP || !this.zclNode) {return;}
      await this._readInitialPosition(this.zclNode);
    } catch (_e) { /* soft */ }
  }

  /**
   * v5.5.118: Capabilities that can be dynamically added for covers
   */
  static get DYNAMIC_CAPABILITIES() {
    return [
      'windowcoverings_set', 'windowcoverings_state', 'windowcoverings_tilt_set',
      'dim', 'measure_battery'
    ];
  }


  /**
   * v5.5.305: FIXED diagnostic check - no longer throws on missing device ID
   * The device ID check was too strict and caused "Device ID not available" errors
   * Now uses soft warnings instead of hard failures for non-critical checks
   */
  async _diagnosticCheck() {
    try {
      // v5.5.305: Soft check for device ID - don't throw, just warn
      const deviceId = this.getData()?.id;
      if (!deviceId) {
        this.log('[COVER] [WARN] Device ID not in getData(), using alternative identification');
        // Try alternative: use __id or zclNode address
        const altId = this.__id || this.zclNode?.networkAddress;
        if (altId) {
          this.log(`[COVER] [INFO] Using alternative ID: ${altId}`);
        }
        // Don't throw - continue with command attempt
      }

      // v5.5.305: Soft registry check - don't throw
      if (deviceId) {
        try {
          const device = this.safeApp?.getDevice?.({ id: deviceId });
          if (!device) {
            this.log('[COVER] [WARN] Device not found in registry (may be normal during init)');
          }
        } catch (registryError) {
          // Ignore registry errors - not critical
        }
      }

      // Critical check: zclNode must exist
      if (!this.zclNode) {
        throw new Error('ZCL node not available - device may be offline or need re-pairing');
      }

      const ep = this.zclNode?.endpoints?.[1];
      if (!ep) {
        throw new Error('Endpoint 1 not available - device communication issue, try power cycle');
      }

      // Check if Tuya cluster is available (soft check for Tuya devices)
      const tuyaCluster = ep?.clusters?.tuya || ep?.clusters?.manuSpecificTuya || ep?.clusters?.[61184];
      if (this._isPureTuyaDP && !tuyaCluster) {
        this.log('[COVER] [WARN] Tuya cluster not found, will try direct communication');
        // Don't throw - some devices work without explicit cluster reference
      }

      // Check TuyaEF00Manager availability for DP devices (soft check)
      if (this._isPureTuyaDP && !this.tuyaEF00Manager?.sendDP) {
        this.log('[COVER] [WARN] TuyaEF00Manager not available, using direct cluster communication');
      }

      this.log('[COVER] [SCAN] Diagnostic check passed - proceeding with command');
    } catch (diagnosticError) {
      this.error('[COVER] [ALERT] Diagnostic failed:', diagnosticError.message);
      // Set device unavailable with helpful error message
      await this.setUnavailable(localMsg(this, 'comm_error', 'Communication error: __reason__', { reason: diagnosticError.message })).catch(() => { });
      throw diagnosticError;
    }
  }

  /**
   * v5.5.967: Schedule delayed device info read for slow/sleepy devices
   * Some curtain motors don't respond immediately to basic cluster reads
   */
  _scheduleDelayedDeviceInfoRead(zclNode) {
    if (this._delayedReadScheduled) {return;}
    this._delayedReadScheduled = true;
    
    // Retry after 5 seconds, then 15 seconds, then 30 seconds
    const retryDelays = [5000, 15000, 30000];
    let attemptIndex = 0;
    
    const attemptRead = async () => {
      if (attemptIndex >= retryDelays.length) {
        this.log('[COVER] [WARN] All device info read attempts exhausted');
        return;
      }
      
      const delay = retryDelays[attemptIndex];
      attemptIndex++;
      
      (this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout)(async () => {
        if (this._destroyed) {return;}
        try {
          const basic = zclNode?.endpoints?.[1]?.clusters?.basic;
          if (!basic) {return;}
          
          this.log(`[COVER] [SYNC] Retry ${attemptIndex}/${retryDelays.length}: Reading device info...`);
          
          const attrs = await basic.readAttributes(['manufacturerName', 'modelId']);
          if (attrs?.manufacturerName || attrs?.modelId) {
            const updates = {};
            if (attrs.manufacturerName) {
              this._cachedMfr = attrs.manufacturerName;
              updates.zb_manufacturer_name = attrs.manufacturerName;
              this.log(`[COVER] [OK] Got manufacturer: ${attrs.manufacturerName}`);
            }
            if (attrs.modelId) {
              this._cachedModelId = attrs.modelId;
              updates.zb_model_id = attrs.modelId;
              this.log(`[COVER] [OK] Got model: ${attrs.modelId}`);
            }
            if (Object.keys(updates).length > 0) {
              await this.setSettings(updates).catch(() => {});
            }
            // Success - stop retrying
            return;
          }
        } catch (e) {
          this.log(`[COVER] [WARN] Retry ${attemptIndex} failed: ${e.message}`);
        }
        
        // Schedule next retry
        if (attemptIndex < retryDelays.length) {
          attemptRead();
        }
      }, delay);
    };
    
    attemptRead();
  }

  /** P3371: open/stop/close-only cover (no position DP ever seen; learned, flagged or ZCL-less). */
  _isNoPositionCover() {
    if (this._zclCoverRegistered && !this._isPureTuyaDP) {return false;}
    try { return require('../covers/PositionSupportTracker').isNoPositionDevice(this); } catch (_e) { return false; }
  }

  /** P3371: after an up/down run ends (idle), report 100 % / 0 % so bridges see the final position. */
  _npcFollowState(state) {
    try {
      if (state === 'up' || state === 'down') { this._npcLastDir = state; return; }
      if (state !== 'idle' || !this._npcLastDir || !this._isNoPositionCover()) {return;}
      const pos = require('../covers/NoPositionCover').stateToPosition(this._npcLastDir);
      this._npcLastDir = null;
      if (pos !== null && this.hasCapability('windowcoverings_set')) {
        Promise.resolve(this.safeSetCapabilityValue('windowcoverings_set', pos)).catch(() => {});
      }
    } catch (_e) { /* soft */ }
  }

  _registerCapabilityListeners() {
    // Guard against double registration
    if (this._coverListenersRegistered) {return;}
    this._coverListenersRegistered = true;

    // v5.8.60: ZCL covers use registerCapability (SDK3 handles commands)
    // Manual listener only needed for Tuya DP or if SDK3 registration failed
    if (this.hasCapability('windowcoverings_set') && (this._isPureTuyaDP || !this._zclCoverRegistered)) {
      this.registerCapabilityListener('windowcoverings_set', async (value) => {
        try {
          if (typeof this.markAppCommand === 'function') {this.markAppCommand(1, value);}
          this.log(`[COVER] Setting position: ${Math.round(value * 100)}%`);
          this._coverMotionTrack('command', value); // P3030

          // WHY(P3371, forum 146735 #503): open/stop/close-only cover - Apple Home / Matter send
          // position targets only. Translate to open/close instead of a DP2 write that does nothing.
          if (this._isPureTuyaDP && this._isNoPositionCover()) {
            const st = require('../covers/NoPositionCover').positionToState(value);
            this.log(`[COVER] P3371 no-position cover: target ${Math.round(value * 100)}% -> ${st}`);
            this._npcLastDir = st;
            if (typeof this.triggerCapabilityListener === 'function' && this.hasCapability('windowcoverings_state')) {
              await this.triggerCapabilityListener('windowcoverings_state', st);
            } else {
              this._armCoverMotionGuard(st);
              await this._sendTuyaDP(1, st === 'up' ? 0 : 2, 'enum');
              await this._optimisticCoverUpdate({ state: st });
            }
            return;
          }

          // v5.5.202: Diagnostic check before sending command
          await this._diagnosticCheck();

          if (this._isPureTuyaDP) {
            // WHY(P2399): position extremes also trip Homey idle-stop - arm first
            if (value >= 0.95 || value <= 0.05) {
              this._armCoverMotionGuard(value >= 0.95 ? 'up' : 'down');
            }
            // WHY (P217 / JohanBendz PR #1431): Dooya DC1545R family never moves on DP2.
            if (this._isDooyaDp1CommandMotor()) {
              const cmd = value >= 0.95 ? 0 : value <= 0.05 ? 2 : value >= 0.5 ? 0 : 2;
              this.log(`[COVER] Dooya DP1 command (skip DP2 position write): ${cmd}`);
              await this._sendTuyaDP(1, cmd, 'enum');
            } else if (this._isMoesZtsCover()) {
              // WHY(P2412): mid-slider DP2-only ACK'd but motor silent on some FW (diag 03d33fcc)
              // WHY(P2478 / #533 Salvagr f177ecd4): dual DP1+DP2 on mid-slider made motor
              // ignore % and run to full open/close - DP1 open/close wins over DP2 target.
              // Extremes keep dual TX; mid-travel = DP2 position only (Z2M moes_cover set).
              const cur = Number(this.getCapabilityValue?.('windowcoverings_set')) || 0;
              const isExtreme = value >= 0.95 || value <= 0.05;
              if (isExtreme) {
                let motion = value >= 0.95 ? 'up' : 'down';
                await this._sendMoesZtsMotion(motion, value);
              } else {
                await this._sendMoesZtsPositionOnly(value);
                // Soft direction for optimistic UI only
                let motion = 'idle';
                if (value > cur + 0.02) {motion = 'up';}
                else if (value < cur - 0.02) {motion = 'down';}
                this._armCoverMotionGuard?.(motion === 'idle' ? value >= 0.5 ? 'up' : 'down' : motion);
              }
            } else if (this._isZm16bAkeCover()) {
              // WHY(P2514): ZM16B Z2M - position writes DP9; extremes may also DP1 open/close
              const maxOpen = this.getSetting?.('max_open_percentage') || 100;
              let positionValue = Math.round(Math.min(value, maxOpen / 100) * 100);
              const inverted = this._invertedPosition || this.getSetting?.('invert_position');
              if (inverted) {positionValue = 100 - positionValue;}
              if (value >= 0.95 || value <= 0.05) {
                const cmd = value >= 0.95 ? 0 : 2;
                this._armCoverMotionGuard(value >= 0.95 ? 'up' : 'down');
                await this._sendTuyaDP(1, cmd, 'enum');
              }
              await this._sendTuyaDP(9, positionValue, 'value');
            } else {
            // v5.5.998: Invert position for _TZE204_ devices (Z2M #26660)
            // Standard: open=100, close=0 (Homey value * 100)
            // Inverted: open=0, close=100 (100 - Homey value * 100)
            const maxOpen = this.getSetting?.('max_open_percentage') || 100;
            let positionValue = Math.round(Math.min(value, maxOpen / 100) * 100);
            const inverted = this._invertedPosition || this.getSetting?.('invert_position');
            if (inverted) {
              positionValue = 100 - positionValue;
              this.log(`[COVER] Using INVERTED position: ${Math.round(value * 100)}% -> DP2=${positionValue}`);
            }
            // elgato7 M3 bug: sometimes requires 4 byte buffer
            if (this._require4ByteDP2) {
               // Will be handled in UniversalDPSender if we set it as 'raw' or just pass a buffer
               // Actually we will handle this in UniversalDPSender
            }
            const write = (typeof this.getCoverWriteDps === 'function' && this.getCoverWriteDps()) || {};
            const posDp = Number(write.position) || 2;
            const posType = write.positionType || 'value';
            await this._sendTuyaDP(posDp, positionValue, posType);
            }
            // WHY(P2363): optimistic UI after TX - diag 05867379 timed out waiting for RX
            // WHY(P2399): never optimistic-idle mid-travel - that re-triggers Homey stop
            await this._optimisticCoverUpdate({
              position: value,
              state: value >= 0.95 ? 'up' : value <= 0.05 ? 'down' : undefined,
            });
          } else {
            // ZCL command (fallback if registerCapability failed)
            const ep = this.zclNode?.endpoints?.[1];
            const cluster = this._getWindowCoveringCluster(ep);
            if (cluster?.goToLiftPercentage) {
              await cluster.goToLiftPercentage({ percentageLiftValue: Math.round(value * 100) });
            } else {
              throw new Error('Window covering cluster not available');
            }
            await this._optimisticCoverUpdate({ position: value });
          }
          this.log('[COVER] [OK] Position command completed successfully');
        } catch (err) {
          // v5.5.352 / P2478: Homey shows "timeout after 10000ms" (lowercase) - soft-fail
          const msg = err.message || String(err);
          if (/timeout/i.test(msg) || /reageert niet|not respond/i.test(msg)) {
            this.log('[COVER] [WARN] Position command timed out - device may still respond');
            await this._optimisticCoverUpdate({ position: value }).catch(() => {});
            // Don't throw - Moes ZTS often moves after ACK lag (#533 Salvagr)
          } else {
            this.error('[COVER] [ERR] Failed to set position:', err.message);
            this._coverMotionTrack('failed', err); // P3030
            throw err;
          }
        }
      });
    }

    if (this.hasCapability('windowcoverings_state') && (this._isPureTuyaDP || !this._zclCoverRegistered)) {
      this.registerCapabilityListener('windowcoverings_state', async (state) => {
        try {
          if (typeof this.markAppCommand === 'function') {this.markAppCommand(1, state);}
          this.log(`[COVER] Setting state: ${state}`);

          // WHY(P2393 / Salvagr #533 diag a9e4d712 @ 9.0.784): Homey cover UI is
          // momentary - press down -> DP1=close, release -> idle/stop ~1s later.
          // Moes ZTS starts then immediately STOPs -> "cover does nothing".
          if (state === 'idle' && this._shouldSkipCoverIdleStop()) {
            this.log('[COVER] P2393 skip idle stop - motion guard active (UI release)');
            return;
          }
          this._coverMotionTrack('command', state); // P3030

          // v5.5.202: Diagnostic check before sending command
          await this._diagnosticCheck();

          if (this._isPureTuyaDP) {
            // v5.5.998: Control DP1 is NORMAL for all devices: 0=open, 1=stop, 2=close
            // Z2M #26660 confirmed: _TZE204_ has inverted POSITION, not control
            // WHY(P2412): Moes ZTS needs DP1+DP2 dual TX (#533 diag 4a918200)
            if (this._isMoesZtsCover()) {
              // WHY(P2513): ignore Homey open/close echo right after mid-% slider
              if ((state === 'up' || state === 'down')
                  && typeof this._shouldSkipMoesOpenCloseAfterPosition === 'function'
                  && this._shouldSkipMoesOpenCloseAfterPosition()) {
                this.log('[COVER] P2513 skip Homey open/close after mid-position set');
                return;
              }
              await this._sendMoesZtsMotion(state);
            } else {
              const encoded = typeof this.encodeCoverState === 'function' ? this.encodeCoverState(state) : null;
              const cmd = encoded == null
                ? state === 'up' ? 0 : state === 'down' ? 2 : 1
                : encoded;
              // WHY(P2399): arm before TX so Homey idle cannot race the guard
              if (state === 'up' || state === 'down') {
                this._armCoverMotionGuard(state);
              } else {
                this._coverMotionGuardUntil = 0;
              }
              const write = (typeof this.getCoverWriteDps === 'function' && this.getCoverWriteDps()) || {};
              const stateDp = Number(write.state) || 1;
              const stateType = write.stateType || 'enum';
              await this._sendTuyaDP(stateDp, cmd, stateType);
            }
            // WHY(P2393): do NOT snap position to 0/1 - Homey treats that as "arrived" + idle
            await this._optimisticCoverUpdate({ state });
          } else {
            // ZCL command
            if (state === 'idle' && this._shouldSkipCoverIdleStop()) {
              this.log('[COVER] P2393 skip ZCL idle stop - motion guard active');
              return;
            }
            const ep = this.zclNode?.endpoints?.[1];
            const cluster = this._getWindowCoveringCluster(ep);
            if (state === 'up' || state === 'down') {
              this._armCoverMotionGuard(state);
            } else {
              this._coverMotionGuardUntil = 0;
            }
            if (cluster) {
              if (state === 'up') {await cluster.upOpen?.();}
              else if (state === 'down') {await cluster.downClose?.();}
              else {await cluster.stop?.();}
            } else {
              throw new Error('Window covering cluster not available');
            }
            await this._optimisticCoverUpdate({ state });
          }
          this.log(`[COVER] [OK] State command (${state}) completed successfully`);
        } catch (err) {
          // v5.5.352 / P2478: soft-fail lowercase "timeout after 10000ms" (#533)
          const msg = err.message || String(err);
          if (/timeout/i.test(msg) || /reageert niet|not respond/i.test(msg)) {
            if (state === 'idle') {
              this.log('[COVER] [WARN] Idle command timed out - device will stop automatically');
            } else {
              this.log(`[COVER] [WARN] State command (${state}) timed out - device may still respond`);
            }
            await this._optimisticCoverUpdate({ state }).catch(() => {});
            // Don't throw - reduces user-facing errors for transient Zigbee issues
          } else {
            this.error(`[COVER] [ERR] Failed to set state to ${state}:`, err.message);
            this._coverMotionTrack('failed', err); // P3030
            throw err;
          }
        }
      });
    }

    // v5.5.107: Tilt support for MOES roller blinds (Sharif's fix)
    if (this.hasCapability('windowcoverings_tilt_set')) {
      this.registerCapabilityListener('windowcoverings_tilt_set', async (value) => {
        if (typeof this.markAppCommand === 'function') {this.markAppCommand(1, value);}
        this.log(`[COVER] Setting tilt: ${Math.round(value * 100)}%`);
        if (this._isPureTuyaDP) {
          // DP 101: tilt=0, lift=1
          const mode = value < 0.5 ? 0 : 1;
          await this._sendTuyaDP(101, mode, 'enum');
        }
      });
    }

    // v5.5.107: Dim support (some devices use this for position)
    if (this.hasCapability('dim')) {
      this.registerCapabilityListener('dim', async (value) => {
        if (typeof this.markAppCommand === 'function') {this.markAppCommand(1, value);}
        this.log(`[COVER] Setting dim (position): ${Math.round(value * 100)}%`);
        if (this._isPureTuyaDP) {
          // v5.5.998: Apply same inversion as windowcoverings_set
          let positionValue = Math.round(value * 100);
          const inverted = this._invertedPosition || this.getSetting?.('invert_position');
          if (inverted) {
            positionValue = 100 - positionValue;
          }
          const write = (typeof this.getCoverWriteDps === 'function' && this.getCoverWriteDps()) || {};
          const posDp = Number(write.position) || 2;
          const posType = write.positionType || 'value';
          await this._sendTuyaDP(posDp, positionValue, posType);
        }
      });
    }
  }

  /**
   * v5.7.21: Unified Tuya DP communication via UniversalDPSender
   * Supports ALL formats with complete fallback chain:
   * 1. TuyaEF00Manager.sendDP() - Preferred
   * 2. Direct cluster OLD format: { dp, datatype, data }
   * 3. Direct cluster NEW format: { data: completeFrame }
   * 4. setDataValue/sendData fallbacks
   */
  async _sendTuyaDP(dpId, value, dataType = 'value') {
    // Initialize UniversalDPSender on first use
    if (!this._dpSender) {
      this._dpSender = new UniversalDPSender(this);
    }

    // Wake-up for battery/sleepy devices
    // WHY(P2467b / #533 Moes ZTS): never wake-ping mains wall switches - wastes ~1.5s
    // and can race EF00 TX (diag 48baba36 wake before every DP).
    const skipWake = typeof this._isMoesZtsCover === 'function' && this._isMoesZtsCover();
    if (!skipWake && (!this.mainsPowered || Date.now() - (this._dpSender._lastCommSuccess || 0) > 60000)) {
      await this._wakeUpDevice();
    }

    try {
      // WHY(P2380): sendDP returns false on soft-fail - must not treat as success
      // WHY(P2480 / #533 Salvagr): Moes ZTS often moves after slow ACK - 3×10s
      // retries make Homey UI scream timeout / feel like crash. One soft try.
      const retries = typeof this._isMoesZtsCover === 'function' && this._isMoesZtsCover()
        ? 1
        : 3;
      const ok = await this._dpSender.sendDP(dpId, value, dataType, { retries });
      if (ok) {
        this._dpSender._lastCommSuccess = Date.now();
        this._noteCoverCommSuccess?.();
        return;
      }

      // Hybrid fallback: ZCL windowCovering when EF00 cluster missing (diag ab5aaf04)
      if (await this._sendCoverViaZclFallback(dpId, value)) {
        this.log(`[COVER] [OK] DP${dpId} via ZCL windowCovering fallback`);
        this._noteCoverCommSuccess?.();
        return;
      }

      // WHY(P2403): cluster-missing is expected on ZCL-only covers mid-protocol detect -
      // do not throw/spam [err] every poll (diag ab5aaf04 ×14).
      if (!this._coverClusterMissingLogged) {
        this._coverClusterMissingLogged = true;
        this.log(`[COVER] EF00+ZCL unavailable for DP${dpId} - soft skip (once)`);
      }
      this._noteCoverCommFailure?.();
      return;
    } catch (err) {
      const errorMsg = err.message || String(err);
      if (/Tuya cluster not available/i.test(errorMsg)) {
        if (!this._coverClusterMissingLogged) {
          this._coverClusterMissingLogged = true;
          this.log(`[COVER] ${errorMsg} - soft skip`);
        }
        return;
      }
      this.error(`[COVER] DP${dpId} failed:`, errorMsg);
      
      const isTimeout = errorMsg.includes('Timeout') || errorMsg.includes('timeout');
      const isNotResponding = errorMsg.includes('reageert niet') || errorMsg.includes('not respond');
      
      if (isTimeout || isNotResponding) {
        this._noteCoverCommFailure?.();
        this.log('[COVER] [HINT] Suggestions: Check power, move device closer to Homey, or re-pair');
        this.log('[COVER] [WARN] Transient failure - command may still execute');
        return; // Soft fail - don't throw
      }
      
      throw err;
    }
  }

  /**
   * WHY(P2380): When 0xEF00 is missing/hollow, try standard windowCovering (258).
   * DP1 enum 0/1/2 -> up/stop/down; DP2 value 0-100 -> goToLiftPercentage.
   */
  async _sendCoverViaZclFallback(dpId, value) {
    try {
      // WHY(P2461 / MIAMO #2229): AM43 / battery tubular advertise hollow windowCovering -
      // goToLiftPercentage -> UNSUPPORTED_CLUSTER red banner. Stay EF00-only.
      const mfr = String(
        this.getManufacturerName?.()
        || this.getSetting?.('zb_manufacturer_name')
        || this._coverManufacturerName
        || ''
      ).toLowerCase();
      // WHY(P2467b): Moes ZTS interview is EF00-only (0/4/5/61184) - never ZCL 258.
      if (/icka1clh|zah67ekd|fodv6bkr|libht6ua|5slehgeo|nhyj64w2|127x7wnl|upt8lzi0|i8sdouy0/.test(mfr)) {
        return false;
      }
      const ep = this.zclNode?.endpoints?.[1] || this.zclNode?.endpoints?.[2];
      const cluster = this._getWindowCoveringCluster(ep);
      if (!cluster) {return false;}
      const dp = Number(dpId);
      if (dp === 2 && typeof cluster.goToLiftPercentage === 'function') {
        const pct = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
        await cluster.goToLiftPercentage({ percentageLiftValue: pct });
        return true;
      }
      if (dp === 1) {
        const cmd = Number(value);
        if (cmd === 0 && typeof cluster.upOpen === 'function') {
          await cluster.upOpen();
          return true;
        }
        if (cmd === 2 && typeof cluster.downClose === 'function') {
          await cluster.downClose();
          return true;
        }
        if (typeof cluster.stop === 'function') {
          await cluster.stop();
          return true;
        }
      }
    } catch (e) {
      this.log(`[COVER] ZCL fallback failed: ${e.message}`);
    }
    return false;
  }

  // WHY(P3641 / GH#840): truthful comm state. _commFailures was never incremented
  // anywhere, so the curtain health monitor was dead code, and _wakeUpDevice
  // swallowed every timeout so a failed probe looked responsive.
  // P3657: always cancel pending boot/retry probes on real RX, even when _commFailures === 0.
  _noteCoverCommSuccess() {
    const hadFailures = (this._commFailures || 0) > 0;
    this._lastCommSuccess = Date.now();
    this._commFailures = 0;
    this._cancelHealthProbe?.();
    if (hadFailures) {
      this.unsetWarning?.().catch(() => {});
    }
  }

  _noteCoverCommFailure() {
    this._commFailures = (this._commFailures || 0) + 1;
    this._armHealthProbe?.();
  }

  /**
   * v5.7.9: Wake up sleepy/battery devices before sending commands.
   * P3641: returns true only on a real Basic zclVersion reply within timeoutMs.
   * P3657: fall back to any endpoint exposing the Basic cluster if EP1 lacks it.
   */
  async _wakeUpDevice(timeoutMs = 1500) {
    const endpoints = this.zclNode?.endpoints || {};
    let basic = endpoints[1]?.clusters?.basic;
    if (!basic || typeof basic.readAttributes !== 'function') {
      const alt = Object.values(endpoints).find((ep) => ep?.clusters?.basic && typeof ep.clusters.basic.readAttributes === 'function');
      basic = alt?.clusters?.basic;
    }
    if (!basic || typeof basic.readAttributes !== 'function') {return false;}
    this.log('[COVER] [ZB] Sending wake-up ping...');
    const setTimer = this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout;
    const clearTimer = this.homey?.clearTimeout ? this.homey.clearTimeout.bind(this.homey) : globalThis.clearTimeout;
    let timer = null;
    try {
      const reply = await Promise.race([
        basic.readAttributes(['zclVersion']),
        new Promise((_, reject) => { timer = setTimer(() => reject(new Error('wake timeout')), timeoutMs); }),
      ]);
      const ok = reply !== null && reply !== undefined
        && (typeof reply !== 'object' || reply.zclVersion !== undefined);
      this.log(`[COVER] [ZB] Wake-up ping ${ok ? 'answered' : 'empty reply'}`);
      return ok;
    } catch (e) {
      this.log(`[COVER] [ZB] Wake-up ping failed: ${e.message}`);
      return false;
    } finally {
      if (timer) {clearTimer(timer);}
    }
  }

  /**
   * v5.8.49: Configure ZCL attribute reporting for cover position updates
   * Ensures Homey receives currentPositionLiftPercentage from TS130F devices
   */
  async _setupZCLReporting(zclNode) {
    const ep = zclNode?.endpoints?.[1];
    const cluster = this._getWindowCoveringCluster(ep);
    if (!cluster || typeof cluster.configureReporting !== 'function') {return;}

    await cluster.configureReporting({
      currentPositionLiftPercentage: {
        minInterval: 1,
        maxInterval: 300,
        minChange: 1
      }
    }).catch(() => {});
    this.log('[COVER] [OK] ZCL windowCovering reporting configured');
  }

  /**
   * v5.8.49: Read initial cover position from ZCL cluster on startup
   */
  async _readInitialPosition(zclNode) {
    const ep = zclNode?.endpoints?.[1];
    const cluster = this._getWindowCoveringCluster(ep);
    if (!cluster || typeof cluster.readAttributes !== 'function') {return;}

    const attrs = await cluster.readAttributes(['currentPositionLiftPercentage']).catch(() => null);
    if (attrs?.currentPositionLiftPercentage !== undefined) {
      try { require('../covers/PositionSupportTracker').notePosition(this); } catch (_e) { /* soft */ }
    }
    if (attrs?.currentPositionLiftPercentage !== undefined && this.hasCapability('windowcoverings_set')) {
      const pos = Math.max(0, Math.min(100, attrs.currentPositionLiftPercentage)) / 100;
      await this.safeSetCapabilityValue('windowcoverings_set', pos).catch(() => {});
      this.log(`[COVER] Initial position: ${Math.round(pos * 100)}%`);
    }
  }

  // v5.8.49: Handle settings changes (SDK3 best practice from Sonoff/IKEA apps)
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    // Call parent onSettings first (handles power_source, battery_type, optimization_mode)
    await super.onSettings({ oldSettings, newSettings, changedKeys });

    // P2774: "keep position slider" turned on -> bring a hidden slider back right away
    try {
      if (Array.isArray(changedKeys) && changedKeys.includes('keep_position_slider') && newSettings?.keep_position_slider === true
          && this.getStoreValue?.('cover_position_hidden') === true && !this.hasCapability('windowcoverings_set')) {
        await this.setStoreValue('cover_position_hidden', false).catch(() => {});
        await this.addCapability('windowcoverings_set').catch(() => {});
      }
    } catch (_e) { /* soft */ }

    // Moes ZTS devices use their own DP map (DP3/7/8/10) handled by CurtainMotorDevice
    if (this._isMoesZtsCover?.()) {
      return;
    }

    this.log(`[COVER] [SETTINGS] Changed: ${changedKeys.join(', ')}`);
    for (const key of changedKeys) {
      try {
        if (key === 'reverse_direction') {
          await this._sendTuyaDP(5, newSettings[key] ? 1 : 0, 'enum');
        } else if (key === 'motor_direction') {
          await this._sendTuyaDP(103, newSettings[key] ? 1 : 0, 'enum');
        } else if (key === 'motor_speed') {
          await this._sendTuyaDP(8, Math.max(0, Math.min(255, parseInt(newSettings[key]) || 0)), 'value');
        } else if (key === 'backlight_mode') {
          await this._sendTuyaDP(102, newSettings[key] ? 1 : 0, 'bool');
        } else if (key === 'calibration_time') {
          await this._sendTuyaDP(10, Math.max(0, parseInt(newSettings[key]) || 0), 'value');
        }
        this.log(`[COVER] [SETTINGS] Applied ${key} = ${newSettings[key]}`);
      } catch (err) {
        this.log(`[COVER] [SETTINGS] Error ${key}: ${err.message}`);
      }
    }
  }

  /**
   * P102 Phase 4: cover calibration hooks (also reachable via this.io.coverCalibration).
   */
  async startCalibration(opts = {}) {
    try {
      if (opts.seconds != null) {
        await this._sendTuyaDP(10, Math.max(0, parseInt(opts.seconds, 10) || 0), 'value');
      }
      if (typeof this.io?.coverCalibration === 'function') {
        return this.io.coverCalibration('start', opts);
      }
      this.log('[COVER] startCalibration applied');
      return true;
    } catch (err) {
      this.log(`[COVER] startCalibration failed: ${err.message}`);
      return false;
    }
  }

  async stopCalibration(opts = {}) {
    try {
      // Stop motor during calibration if supported (DP1 stop = 1 on many covers)
      await this._sendTuyaDP(1, 1, 'enum').catch(() => {});
      if (typeof this.io?.coverCalibration === 'function') {
        return this.io.coverCalibration('stop', opts);
      }
      this.log('[COVER] stopCalibration applied');
      return true;
    } catch (err) {
      this.log(`[COVER] stopCalibration failed: ${err.message}`);
      return false;
    }
  }

  // v5.8.64: REMOVED async - was converting synchronous TypeError from
  // assertClusterSpecification into rejected Promise, bypassing try/catch in _setupZCLMode
  // and crashing the app (crash report: expected_cluster_id_number)
  registerCapability(cap, cluster, opts) {
    if (this._isPureTuyaDP) {return;}
    return super.registerCapability(cap, cluster, opts);
  }
}

UnifiedCoverBase.UnifiedCoverBase = UnifiedCoverBase;
module.exports = UnifiedCoverBase;
