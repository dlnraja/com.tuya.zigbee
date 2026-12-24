'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

// v5.5.295: Fix "Class extends value undefined" stderr error
// Use try-catch to handle potential circular dependency issues
let UnifiedCoverBase;
try {
  UnifiedCoverBase = require('../../lib/devices/UnifiedCoverBase');
} catch (error) {
  // Fallback to direct ZigBeeDevice if UnifiedCoverBase fails
  // UnifiedCoverBase load failed - using ZigBeeDevice fallback
  const { ZigBeeDevice } = require('homey-zigbeedriver');
  UnifiedCoverBase = ZigBeeDevice;
}

const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');
// v9.x (upstream PR #1431): split frames packing several DPs (Dooya DC1545R)
const { parseTuyaMultiDpFrame } = require('../../lib/TuyaDataPoints');
const { isBatteryCoverMfr } = require('../../lib/helpers/batteryPowerSource');
const SDK3BestPractices = require('../../lib/SDK3BestPractices');
const {
  isSlidingWindowPusherCouple,
  slidingWindowPusherDpMappings,
  encodePusherState,
  pusherWriteDps,
} = require('../../lib/covers/slidingWindowPusher');

/**
 * +==============================================================================+
 * |      CURTAIN / COVER MOTOR - v5.7.9 Enhanced Communication                  |
 * +==============================================================================+
 * |  v5.7.9: Exponential backoff, wake-up ping, health monitoring              |
 * |  v5.6.0: Bidirectional physical/virtual button support                     |
 * |  DPs: 1-15,101-105 | ZCL: 258,6,8,EF00                                     |
 * |  Variants: GIRIER, Lonsonho, Zemismart, MOES, Longsam                      |
 * +==============================================================================+
 */
// WHY(P3051 / GH#576): Z2M bseed.ts BSEED_TS0601_cover fingerprint, exact couples (x TS0601).
const BSEED_CURTAIN_SWITCH_MFRS = new Set(['_tze200_yenbr4om', '_tze200_bdblidq3', '_tze204_bdblidq3']);

class CurtainMotorDevice extends PhysicalButtonMixin(VirtualButtonMixin(UnifiedCoverBase)) {

  // WHY(P2296): Homey battery-status - ZM16EL/ZM85EL are Battery EndDevices (DP13 %).
  // Never default to UnifiedCoverBase mains=true for those couples.
  get mainsPowered() {
    // WHY(P2467b / #533): Moes ZTS-EUR-C is a mains wall switch. Compose still lists
    // measure_battery for tubular rollers - that made mainsPowered=false -> wake-up
    // ping before every DP TX (diag 48baba36) and delayed real EF00 motion frames.
    if (this._isSlidingWindowPusher()) {return false;}
    if (this._isMoesZtsEurC()) {return true;}
    const powerSetting = this.getSetting('power_source');
    if (powerSetting === 'battery') {return false;}
    if (powerSetting === 'ac' || powerSetting === 'dc') {return true;}
    const mfr = this.getManufacturerName?.() || this.getSetting?.('zb_manufacturer_name') || '';
    if (isBatteryCoverMfr(mfr)) {return false;}
    // Auto-detect: assume battery if measure_battery capability exists
    return !this.hasCapability('measure_battery');
  }

  // WHY(P2304): Moes ZTS-EUR-C (`_TZE204_5slehgeo`+TS0601) uses DP3=calib, DP7=backlight,
  // DP8=motor reverse, DP10=calib seconds - not the generic cover lux/dim map.
  _isMoesZtsEurC() {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || ''
    ).toLowerCase();
    // WHY(P2307): Moes Star Feather `_TZE284_upt8lzi0` shares ZTS DP family (1/2/3/7/8/10).
    return mfr.includes('5slehgeo')
      || mfr.includes('nhyj64w2')
      || mfr.includes('127x7wnl')
      || mfr.includes('upt8lzi0')
      || mfr.includes('i8sdouy0')
      || mfr.includes('kq1l5eu5');
  }

  // WHY(P2433 / Eduard #2228): DC tubular battery rollers (`_TZE284_fodv6bkr` / `libht6ua`)
  // share EF00 DPs with sibling motors - DP3 is position (%), NOT robot `dim`.
  // Homey has no native windowCovering (258); all TX/RX via 0xEF00.
  // WHY(P2441 / MIAMO #2229): AM43 solar/battery siblings (`icka1clh` / `zah67ekd`)
  // use the same cover_4 DP family (state/position/reverse) - never shutter driver.
  // WHY(P2514): Zemismart ZM16B `_TZE284_3mzb0sdz` - ZHA/Z2M cover DP1/8/9/13 (not IR).
  _isBatteryTubularRoller() {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || ''
    ).toLowerCase();
    return mfr.includes('fodv6bkr') || mfr.includes('libht6ua')
      || mfr.includes('icka1clh') || mfr.includes('zah67ekd')
      || mfr.includes('3mzb0sdz')
      // WHY(P3693): Sygonix SY-6872860 (_TZE284_hva0ao7p|TS0601, zhc sygonix.ts#L15 fd62d6d)
      || mfr.includes('hva0ao7p');
  }

  /** WHY(P2514): ZM16B AKE tubular - position report DP8 / set DP9 (not DP2/3). */
  _isZm16bAkeTubular() {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || ''
    ).toLowerCase();
    return mfr.includes('3mzb0sdz');
  }

  /** WHY(Johan #1472 / #1405): Quoya M515EGBZTN - 0=open, 100=closed + DP16 limits */
  _isQuoyaM515() {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || ''
    ).toLowerCase();
    return mfr.includes('gubdgai2') || mfr.includes('vdiuwbkq');
  }

  /**
   * WHY(P3051 / GH#576): BSEED TS0601 curtain switch. Sources: Z2M bseed.ts
   * BSEED_TS0601_cover (legacy tuya_cover: DP1 state, DP2 position, DP3 arrived
   * position, DP5 config, DP7 coverChange, DP105 motor speed) and ZHA
   * ts0601_cover.py (_TZE200_yenbr4om). Exact couples only, never a substring:
   * the generic map read DP3 as `dim` and DP105 as a button press here.
   */
  _isBseedCurtainSwitch() {
    const mfr = String(
      this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || ''
    ).trim().toLowerCase();
    const pid = String(this.getSetting?.('zb_model_id') || this.getData?.()?.productId || 'TS0601').trim().toUpperCase();
    return pid === 'TS0601' && BSEED_CURTAIN_SWITCH_MFRS.has(mfr);
  }


  // WHY(P3374 / forum 156967 #101 + Z2M ZC-LP01 / EPJ-ZB): exact TS0601 couples
  // only. Default curtain map treats DP102 as close_time and DP104 as lux.
  _isSlidingWindowPusher() {
    const mfr = this.getManufacturerName?.()
      || this.getSetting?.('zb_manufacturer_name')
      || this.getData?.()?.manufacturerName
      || '';
    const pid = this.getSetting?.('zb_model_id') || this.getData?.()?.productId || 'TS0601';
    return isSlidingWindowPusherCouple(mfr, pid);
  }

  getCoverWriteDps() {
    if (this._isSlidingWindowPusher()) {return pusherWriteDps();}
    return super.getCoverWriteDps(); // P3490: exact-couple zhc profile (write DP9 etc.) or null
  }

  encodeCoverState(state) {
    if (this._isSlidingWindowPusher()) {
      const invert = Boolean(this.getSetting?.('invert_position') || this.getSetting?.('moes_control_invert'));
      return encodePusherState(state, invert);
    }
    return null;
  }

  // v5.5.322: Extended DP mappings with lux sensor and button support
  // P3490: exact-couple zhc profile (lib/covers/CoverCoupleProfiles) overlaid on the map below
  get dpMappings() {
    return this._withCoverProfile(this._baseDpMappings());
  }

  _baseDpMappings() {
    if (this._isSlidingWindowPusher()) {
      const invert = Boolean(this.getSetting?.('invert_position') || this.getSetting?.('moes_control_invert'));
      return slidingWindowPusherDpMappings(invert);
    }
    if (this._isBseedCurtainSwitch()) {
      // WHY(P3051): direction kept as the generic map (no inversion) - Z2M does not list these
      // in coverPositionInvert; ZHA uses an inverted class, so the user setting invert_position stays the switch.
      return {
        1: {
          capability: 'windowcoverings_state',
          transform: (v) => v === 0 || v === 'open' ? 'up' : v === 2 || v === 'close' ? 'down' : 'idle',
        },
        2: { capability: 'windowcoverings_set', transform: (v) => Number(v) / 100 },
        3: { capability: 'windowcoverings_set', transform: (v) => Number(v) / 100 },
        5: { capability: null, internal: 'config' },
        7: { capability: null, internal: 'cover_change' },
        105: { capability: null, internal: 'motor_speed', writable: true },
      };
    }
    if (this._isQuoyaM515()) {
      return {
        1: {
          capability: 'windowcoverings_state',
          transform: (v) => v === 0 || v === 'open' ? 'up' : v === 2 || v === 'close' ? 'down' : 'idle',
        },
        2: { capability: 'windowcoverings_set', transform: (v) => (100 - Number(v)) / 100 },
        13: { capability: 'measure_battery', divisor: 1 },
        16: { capability: null, internal: 'border_limits', writable: true },
      };
    }
    if (this._isMoesZtsEurC()) {
      return {
        1: {
          capability: 'windowcoverings_state',
          transform: (v) => v === 0 || v === 'open' ? 'up' : v === 2 || v === 'close' ? 'down' : 'idle',
        },
        2: { capability: 'windowcoverings_set', transform: (v) => (100 - Number(v)) / 100 }, // Z2M moes_cover invert
        3: { capability: null, internal: 'calibration', writable: true },
        7: { capability: null, internal: 'backlight', writable: true },
        8: { capability: null, internal: 'reverse', writable: true },
        10: { capability: null, internal: 'open_time', writable: true },
      };
    }
    if (this._isZm16bAkeTubular()) {
      // Z2M/ZHA ZM16B: DP1 state, DP8 position state, DP9 position set, DP13 battery
      return {
        1: {
          capability: 'windowcoverings_state',
          transform: (v) => v === 0 || v === 'open' ? 'up' : v === 2 || v === 'close' ? 'down' : 'idle',
        },
        8: { capability: 'windowcoverings_set', transform: (v) => Number(v) / 100 },
        9: { capability: 'windowcoverings_set', transform: (v) => Number(v) / 100 },
        11: { capability: null, internal: 'reverse', writable: true },
        13: { capability: 'measure_battery', divisor: 1 },
        16: { capability: null, internal: 'border_limits', writable: true },
      };
    }
    if (this._isBatteryTubularRoller()) {
      return {
        1: {
          capability: 'windowcoverings_state',
          transform: (v) => v === 0 || v === 'open' ? 'up' : v === 2 || v === 'close' ? 'down' : 'idle',
        },
        2: { capability: 'windowcoverings_set', transform: (v) => Number(v) / 100 },
        3: { capability: 'windowcoverings_set', transform: (v) => Number(v) / 100 },
        5: { capability: null, internal: 'reverse', writable: true },
        13: { capability: 'measure_battery', divisor: 1 },
      };
    }
    return {
      1: { capability: 'windowcoverings_state', transform: (v) => v === 0 || v === 'open' ? 'up' : v === 2 || v === 'close' ? 'down' : 'idle' },
      2: { capability: 'windowcoverings_set', transform: (v) => v / 100 },
      3: { capability: 'dim', transform: (v) => v / 100 },
      4: { capability: null, internal: 'mode', writable: true },
      5: { capability: null, internal: 'reverse', writable: true },
      6: { capability: null, internal: 'border' },
      7: { capability: null, internal: 'position_reached' },
      8: { capability: 'moving', transform: (v) => v === 1 || v === 2 || v === 'opening' || v === 'closing' },
      9: { capability: 'windowcoverings_tilt_set', transform: (v) => v / 100 },
      10: { capability: null, internal: 'speed', writable: true },
      12: { capability: null, internal: 'backlight', writable: true },
      13: { capability: 'measure_battery', divisor: 1 },
      // v9.0.400 (fork ErnieV, Quoya M515EGBZTN): DP16 border/limits -
      // 0=set upper, 1=set lower, 2=delete upper, 3=delete lower, 4=remove both
      16: { capability: null, internal: 'border_limits', writable: true },
      // v5.5.322: Luminance sensor (Eftychis #779 - curtain robot has lux sensor)
      14: { capability: 'measure_luminance', divisor: 1 },
      104: { capability: 'measure_luminance', divisor: 1 }, // Alternative DP for lux
      // v5.5.322: Button press detection (physical button on curtain robot)
      15: { capability: null, internal: 'button_press', handler: '_handleButtonPress' },
      105: { capability: null, internal: 'button_press', handler: '_handleButtonPress' }, // Alternative DP
      101: { capability: null, internal: 'open_time', writable: true },
      102: { capability: null, internal: 'close_time', writable: true }
    };
  }

  get gangCount() { return 1; }

  /**
   * WHY(P2559): Z2M configureMagicPacket for TS0601 cover MCU (ZTS-EUR-C / AM43).
   * Without it Homey can ACK while MCU ignores open/stop/close (UNSUPPORTED_CLUSTER).
   */
  async _ensureCoverMagicHandshake(zclNode) {
    try {
      const { sendTuyaMagicPacket } = require('../../lib/zigbee/TuyaMagicPacket');
      const node = zclNode || this.zclNode;
      if (!node?.endpoints?.[1] && !node?.endpoints?.[2]) {return;}
      try { await this.setStoreValue?.('tuya_magic_packet_sent', false); } catch (_e) { /* noop */ }
      try { await this.unsetStoreValue?.('tuya_magic_packet_sent'); } catch (_e) { /* noop */ }
      this._tuyaMagicPacketSent = false;
      const epId = node.endpoints[1] ? 1 : 2;
      await sendTuyaMagicPacket(this, node, epId, { force: true });
      this.log('[CURTAIN] P2559 Tuya magic handshake armed');
    } catch (err) {
      this.log(`[CURTAIN] magic handshake soft-fail: ${err?.message || err}`);
    }
  }

  async onNodeInit({ zclNode }) {
    // WHY(P2296): Homey SDK - never both measure_battery + alarm_battery;
    // battery covers (ZM16EL) KEEP measure_battery; mains covers strip both.
    if (this.mainsPowered) {
      await this.removeCapability('measure_battery').catch(() => {});
      await this.removeCapability('alarm_battery').catch(() => {});
    } else {
      if (!this.hasCapability('measure_battery')) {
        await this.addCapability('measure_battery').catch(() => {});
      }
      // Prefer % UI over alarm (Homey best-practices/battery-status)
      await this.removeCapability('alarm_battery').catch(() => {});
    }
    // v5.6.0: Track state for physical button detection
    this._lastCoverState = null;

    // Parent handles ALL: cover listeners, Tuya DP, ZCL
    await super.onNodeInit({ zclNode });
    await SDK3BestPractices.ensureBatteryBestPractices(this).catch(() => {});
    this.log('[CURTAIN] v5.6.0 - DPs: 1-15,101-105 | ZCL: 258,6,8,EF00 | mains=', this.mainsPowered);

    // WHY(P2412 / #533): Z2M ZTS-EUR-C uses forceTimeUpdates - MCU may ignore motor
    // commands until time is synced (Homey ACK still succeeds on empty MCU action).
    // WHY(P2467): actually SEND mcuSyncTime (prior tip only logged + called missing helpers).
    // WHY(P2559 / Z2M configureMagicPacket): Moes ZTS + AM43 need magic before EF00 TX
    // (forum Eduard UNSUPPORTED_CLUSTER + #533 salvagr Unknown Zigbee TX silence).
    if (this._isMoesZtsEurC() || this._isBatteryTubularRoller()) {
      await this._ensureCoverMagicHandshake(zclNode).catch(() => {});
    }
    if (this._isMoesZtsEurC() || this._isQuoyaM515()) {
      this._invertedPosition = true;
      try {
        if (typeof this._sendMoesMcuSyncTime === 'function') {
          await this._sendMoesMcuSyncTime();
        } else if (typeof this._ensureMoesMcuReady === 'function') {
          await this._ensureMoesMcuReady();
        } else if (this.tuyaEF00Manager?.sendTimeSync && this.zclNode) {
          await this.tuyaEF00Manager.sendTimeSync(this.zclNode, { forceSync: true });
        } else if (this.io?.syncTime) {
          await this.io.syncTime({ forceSync: true });
        }
        this.log('[CURTAIN] P2467 Moes MCU time-sync armed');
      } catch (_e) { /* soft */ }
    }

    // v5.5.322: Add luminance + button for Tuya DP curtains (Eftychis #779)
    // v5.8.40: Skip for TS130F ZCL curtains (Tbao forum: _TZ3000_bs93npae)
    const { protocol } = this._detectProtocol?.() || {};
    const moesZts = this._isMoesZtsEurC();
    const batteryTubular = this._isBatteryTubularRoller();
    // WHY(P2461 / MIAMO #2229): lock EF00 TX before any ZCL cover path can run
    if (batteryTubular) {
      this._isPureTuyaDP = true;
    }
    // WHY(P2304/P2433): Moes ZTS + battery tubular rollers - no lux/button robot extras
    if (protocol !== 'ZCL' && !moesZts && !batteryTubular) {
      if (!this.hasCapability('measure_luminance')) {
        try {
          await this.addCapability('measure_luminance');
          this.log('[CURTAIN] [OK] Added measure_luminance capability');
        } catch (e) { /* ignore */ }
      }
      if (!this.hasCapability('button')) {
        try {
          await this.addCapability('button');
          this.log('[CURTAIN] [OK] Added button capability');
        } catch (e) { /* ignore */ }
      }
    } else {
      const strip = protocol === 'ZCL'
        ? ['measure_luminance', 'button', 'measure_battery', 'button.1']
        : batteryTubular
          ? ['measure_luminance', 'button', 'dim', 'windowcoverings_tilt_set', 'alarm_battery', 'button.1']
          : ['measure_luminance', 'button', 'dim', 'windowcoverings_tilt_set', 'measure_battery', 'alarm_battery', 'button.1'];
      for (const cap of strip) {
        if (this.hasCapability(cap)) {
          this.removeCapability(cap).catch(() => {});
          this.log(`[CURTAIN] [DEL] Removed incorrect ${cap} from ${protocol === 'ZCL' ? 'ZCL' : batteryTubular ? 'battery-tubular' : 'Moes ZTS'} curtain`);
        }
      }
    }

    // WHY(P2356): button.1 maintenanceAction without listener -> Homey UI errors on #533
    if ((moesZts || batteryTubular) && this.hasCapability('button.1')) {
      await this.removeCapability('button.1').catch(() => {});
    }

    // WHY(P2436 / #533 salvagr): soft-rearm TuyaEF00Manager + keep direct cluster
    // listener (`_setupTuyaDPListener`) so physical moves report when manager hollow.
    // Also arm passive EF00 wrap + DataQuery for Moes ZTS.
    if (protocol !== 'ZCL') {
      try {
        if (typeof this._setupTuyaDPMode === 'function') {
          await Promise.resolve(this._setupTuyaDPMode()).catch(() => {});
        }
        await this._setupTuyaDPListener();
        if (moesZts) {
          try {
            this.io?._enablePassiveTuyaListen?.({});
            const mgr = this.tuyaEF00Manager;
            if (mgr && typeof mgr.queryAll === 'function') {
              await mgr.queryAll().catch(() => {});
            } else if (mgr && typeof mgr.sendCommand === 'function') {
              await mgr.sendCommand(0x03, Buffer.alloc(0)).catch(() => {});
            }
          } catch (_e) { /* soft */ }
        }
      } catch (e) {
        this.log('[CURTAIN] [WARN] Tuya DP re-arm:', e.message);
      }
      await this._applyCalibrationSettings();
    } else {
      this.log('[CURTAIN] [INFO] ZCL device - skipping Tuya DP listener and calibration');
    }

    // v5.6.0: Initialize bidirectional button support
    await this.initPhysicalButtonDetection(zclNode);
    await this.initVirtualButtons();

    // v5.7.9: Start connection health monitor
    this._startHealthMonitor();

    this.log('[CURTAIN] v5.7.9 [OK] Ready with enhanced communication');
  }

  /**
   * WHY(P3641 / GH#840): battery blinds lost after a Homey Bridge restart never
   * recovered - _commFailures was never incremented (monitor was dead code) and
   * _wakeUpDevice swallowed timeouts. Bounded recovery, battery only: one boot
   * probe after a 10 min grace if nothing was heard since init, or a series
   * armed by a real command failure. Backoff 10/20/40/80 min, max 4 probes,
   * then park until RX/announce/next failure. No background polling of a sleepy
   * device (lesson #767), never setUnavailable on a missed probe, never replay
   * a movement command. A probe cannot resurrect an orphaned end device; it
   * nudges route rediscovery, refreshes DP state on return, warns honestly.
   */
  _startHealthMonitor() {
    this._healthGen = (this._healthGen || 0) + 1;
    this._healthAttempts = 0;
    this._healthInFlight = false;
    this._healthInitAt = Date.now();
    if (this.mainsPowered !== false) {return;}
    this._scheduleHealthProbe(10 * 60 * 1000, true);
  }

  _healthTimers() {
    return {
      set: this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : globalThis.setTimeout,
      clear: this.homey?.clearTimeout ? this.homey.clearTimeout.bind(this.homey) : globalThis.clearTimeout,
    };
  }

  _scheduleHealthProbe(delayMs, bootProbe = false) {
    if (this._destroyed || this.mainsPowered !== false || this._healthTimer) {return;}
    const gen = this._healthGen || 0;
    const { set } = this._healthTimers();
    this._healthTimer = set(() => {
      this._healthTimer = null;
      if (this._destroyed || gen !== (this._healthGen || 0)) {return;}
      this._runHealthProbe(bootProbe).catch(() => {});
    }, delayMs);
  }

  _armHealthProbe() {
    if (this.mainsPowered !== false || this._healthInFlight) {return;}
    if ((this._healthAttempts || 0) >= 4) {return;}
    this._scheduleHealthProbe(5 * 60 * 1000);
  }

  _cancelHealthProbe() {
    this._healthGen = (this._healthGen || 0) + 1;
    this._healthAttempts = 0;
    if (this._healthTimer) {
      this._healthTimers().clear(this._healthTimer);
      this._healthTimer = null;
    }
  }

  async _runHealthProbe(bootProbe = false) {
    if (this._destroyed || this._healthInFlight || this.mainsPowered !== false) {return;}
    // Heard from the device since init / recently: nothing to recover.
    if (bootProbe && (this._lastCommSuccess || 0) >= (this._healthInitAt || 0)) {return;}
    if (!bootProbe && Date.now() - (this._lastCommSuccess || 0) < 5 * 60 * 1000) {return;}
    this._healthInFlight = true;
    const hadFailures = (this._commFailures || 0) > 0 || (this._healthAttempts || 0) > 0 || bootProbe;
    try {
      this.log('[CURTAIN] [SCAN] Health probe (Basic zclVersion)...');
      const ok = await this._wakeUpDevice(10000);
      if (ok) {
        this._noteCoverCommSuccess?.();
        this._healthAttempts = 0;
        this.log('[CURTAIN] [OK] Health probe answered - device responsive');
        if (hadFailures && typeof this.tuyaEF00Manager?.requestAllDPs === 'function') {
          await this.tuyaEF00Manager.requestAllDPs({ awake: true }).catch(() => {});
        }
        return;
      }
      this._healthAttempts = (this._healthAttempts || 0) + 1;
      this._commFailures = (this._commFailures || 0) + 1;
      this.log(`[CURTAIN] [WARN] Health probe ${this._healthAttempts}/4 unanswered`);
      if (this._healthAttempts === 3) {
        this.setWarning?.('Blind not responding - check power / range, or power-cycle it locally').catch(() => {});
      }
      if (this._healthAttempts < 4) {
        const delays = [10, 20, 40, 80];
        this._scheduleHealthProbe(delays[this._healthAttempts - 1] * 60 * 1000);
      }
    } finally {
      this._healthInFlight = false;
    }
  }

  /**
   * P3657 / GH#840: Reset failure counters/warnings/timers on ZDO 0x0013 Device
   * Announce (e.g. battery blind rejoins after Homey Bridge restart) and issue
   * a single awake DP refresh without replaying movement commands.
   */
  async onEndDeviceAnnounce() {
    if (this._destroyed) {return;}
    try {
      await super.onEndDeviceAnnounce?.();
    } catch (_e) { /* soft */ }
    this._lastCommSuccess = Date.now();
    this._commFailures = 0;
    this._cancelHealthProbe();
    this.unsetWarning?.().catch(() => {});
    if (this.mainsPowered === false) {
      if (typeof this.tuyaEF00Manager?.requestAllDPs === 'function') {
        await this.tuyaEF00Manager.requestAllDPs({ awake: true }).catch(() => {});
      } else if (typeof this.io?.queryAllDPs === 'function') {
        await this.io.queryAllDPs({ awake: true }).catch(() => {});
      }
    }
  }

  /**
   * P3657 / GH#840: Homey SDK3 calls onUninit() (not onDeleted()) on app
   * reloads and Bridge restarts; clear health timers to avoid orphans.
   */
  async onUninit() {
    this._destroyed = true;
    this._cancelHealthProbe();
    if (this._healthInterval) {
      clearInterval(this._healthInterval);
      this._healthInterval = null;
    }
    await super.onUninit?.();
  }

  /**
   * v5.7.9: Cleanup on device removal
   */
  async onDeleted() {
    if (this._destroyed) {return;}
    this._destroyed = true;
    this._cancelHealthProbe();
    if (this._healthInterval) {
      clearInterval(this._healthInterval);
      this._healthInterval = null;
    }
    await super.onDeleted?.();
  }



  /**
   * v5.5.322: Setup Tuya DP listener for lux and button
   */
  async _setupTuyaDPListener() {
    try {
      const clusters = this.zclNode?.endpoints?.[1]?.clusters || {};
      const tuyaCluster = clusters.tuya
        || clusters.manuSpecificTuya
        || clusters[61184]
        || clusters['61184'];

      if (tuyaCluster && typeof tuyaCluster.on === 'function') {
        // WHY(curtain ~6x per report audit): onNodeInit re-runs (re-arm, salvage) re-registered these
        // three listeners on the same cluster object each time. Register once per cluster object.
        if (this._curtainDpListenerCluster === tuyaCluster) {
          return;
        }
        this._curtainDpListenerCluster = tuyaCluster;
        tuyaCluster.on('response', (status, transId, data) => {
          this._handleTuyaDP(data);
        });
        tuyaCluster.on('dataReport', (data) => {
          this._handleTuyaDP(data);
        });
        tuyaCluster.on('reporting', (data) => {
          this._handleTuyaDP(data);
        });
        this.log('[CURTAIN] [OK] Tuya DP listener registered');
      } else {
        // Hollow interview cluster - still arm passive frame path via I/O facade
        this.io?._enablePassiveTuyaListen?.({});
        this.log('[CURTAIN] [WARN] No live Tuya cluster object - passive EF00 listen armed');
      }
    } catch (err) {
      this.log('[CURTAIN] [WARN] Tuya DP listener setup failed:', err.message);
    }
  }

  /**
   * v5.5.322: Handle incoming Tuya DP reports
   * WHY(P2356): must route DP1/2 (+ Moes 3/7/8/10) through _handleDP so manual
   * wall-switch position updates reach windowcoverings_set (#533 salvagr).
   */
  _handleTuyaDP(data) {
    if (!data) {return;}

    // v9.x (upstream PR #1431): some curtain modules pack several DPs per frame
    if (Buffer.isBuffer(data.data) && typeof data.length === 'number' && data.data.length > data.length) {
      for (const sub of parseTuyaMultiDpFrame(data)) {
        this._handleTuyaDP({ ...data, dp: sub.dp, datatype: sub.datatype, data: sub.data, length: sub.data.length });
      }
      return;
    }

    const dp = Number(data.dp || data.datapoint);
    if (!Number.isFinite(dp)) {return;}

    // WHY(curtain duplicate audit): the same EF00 frame can arrive via 'response', 'dataReport'
    // and 'reporting' (and repeated registrations). Drop exact repeats (same seq+dp+payload) within 1.5 s.
    const seq = data.seq ?? data.transId ?? '';
    const payloadKey = Buffer.isBuffer(data.data) ? data.data.toString('hex') : String(data.value ?? data.data);
    const dupKey = `${seq}|${dp}|${payloadKey}`;
    const now = Date.now();
    if (!this._curtainRxSeen) {this._curtainRxSeen = new Map();}
    const last = this._curtainRxSeen.get(dupKey);
    if (last && now - last < 1500) {return;}
    this._curtainRxSeen.set(dupKey, now);
    if (this._curtainRxSeen.size > 64) {
      for (const [k, t] of this._curtainRxSeen) { if (now - t >= 1500) {this._curtainRxSeen.delete(k);} }
    }

    const rawBuf = Buffer.isBuffer(data.data) ? data.data : null;
    const value = rawBuf
      ? rawBuf.length === 1 ? rawBuf[0] : rawBuf.readUIntBE(0, Math.min(rawBuf.length, 4))
      : data.value ?? data.data?.[0];

    this.log(`[CURTAIN] DP${dp} = ${value}`);

    // Primary path - unified RX (state, position, internal Moes settings)
    try {
      this._handleDP(dp, rawBuf ?? value);
    } catch (err) {
      this.log(`[CURTAIN] _handleDP(${dp}) error: ${err.message}`);
    }

    if (this._isMoesZtsEurC()) {
      this._syncMoesSettingFromDp(dp, value).catch(() => {});
    }

    // Legacy lux/battery/button paths (non-Moes robot curtains)
    if ((dp === 14 || dp === 104) && this.hasCapability('measure_luminance')) {
      const lux = typeof value === 'number' ? value : parseInt(value, 10) || 0;
      this.safeSetCapabilityValue('measure_luminance', parseFloat(lux)).catch(() => { });
      this.log(`[CURTAIN] [HINT] Lux: ${lux}`);
    }

    if (dp === 13 && this.hasCapability('measure_battery')) {
      const battery = typeof value === 'number' ? value : parseInt(value, 10) || 0;
      this.safeSetCapabilityValue('measure_battery', parseFloat(Math.min(100, Math.max(0, battery)))).catch(() => { });
      this.log(`[CURTAIN] [BAT] Battery: ${battery}%`);
    }

    // WHY(P3051 / GH#576): BSEED DP105 is motor speed (Z2M bseed.ts), not a button press
    if ((dp === 15 || dp === 105) && this.hasCapability('button') && !(dp === 105 && this._isBseedCurtainSwitch())) {
      this._handleButtonPress(value);
    }
  }

  /**
   * WHY(P2356, P2424): mirror Moes ZTS DP3/7/8/10 into device settings on RX (#533).
   * Guards against setSettings() -> onSettings() -> _sendTuyaDP write loop.
   */
  async _syncMoesSettingFromDp(dp, value) {
    if (this._destroyed || !this._isMoesZtsEurC()) {return;}
    // WHY(P2478): never block Homey settings UI - defer setSettings off the Zigbee RX path
    const v = typeof value === 'number' ? value : parseInt(value, 10);
    if (!Number.isFinite(v)) {return;}
    const updates = {};
    if (dp === 7) {
      const val = v !== 0;
      if (this.getSetting?.('moes_backlight') !== val) {updates.moes_backlight = val;}
    } else if (dp === 8) {
      // WHY(P2580 / Z2M#13207): MCU may report string "back"/"forward" not only 0/1
      const { normalizeMotorDirection } = require('../../lib/tuya/TuyaMotorDirection');
      const val = normalizeMotorDirection(Number.isFinite(v) ? v : value);
      if (this.getSetting?.('moes_motor_direction') !== val) {updates.moes_motor_direction = val;}
    } else if (dp === 10) {
      const val = Math.max(10, Math.min(180, v));
      if (this.getSetting?.('moes_calibration_seconds') !== val) {updates.moes_calibration_seconds = val;}
    } else if (dp === 3) {
      const val = v === 0 ? 'start' : 'end';
      if (this.getSetting?.('moes_calibration_mode') !== val) {updates.moes_calibration_mode = val;}
    }
    if (!Object.keys(updates).length) {return;}
    const { safeSetTimeout } = require('../../lib/utils/safe-timers');
    safeSetTimeout(this, async () => {
      if (this._destroyed) {return;}
      this._isInternalSettingsSync = true;
      try {
        await this.setSettings(updates);
      } catch (err) {
        this.log('[CURTAIN] setSettings soft:', err.message);
      } finally {
        safeSetTimeout(this, () => { this._isInternalSettingsSync = false; }, 800);
      }
    }, 50);
  }

  /** WHY(P2356, P2424): push Moes wall-switch DPs 3/7/8/10 from settings UI (#533). */
  async _applyMoesZtsSettings(changedKeys = null) {
    if (!this._isMoesZtsEurC() || this._isInternalSettingsSync) {return;}
    const keys = changedKeys || [
      'moes_backlight', 'moes_motor_direction', 'moes_calibration_seconds', 'moes_calibration_mode',
      'reverse_direction', 'open_time',
    ];
    const send = async (dp, val, type) => {
      try {
        await this._sendTuyaDP(dp, val, type);
        await new Promise((r) => this.homey.setTimeout(r, 150));
      } catch (err) {
        const msg = err?.message || String(err);
        if (/timeout/i.test(msg)) {
          this.log(`[CURTAIN] [WARN] Moes DP${dp} timeout (transient): ${msg}`);
          return;
        }
        throw err;
      }
    };
    if (!changedKeys || keys.includes('moes_backlight')) {
      const on = this.getSetting('moes_backlight');
      if (typeof on === 'boolean') {await send(7, on ? 1 : 0, 'bool');}
    }
    if (!changedKeys || keys.includes('moes_motor_direction') || keys.includes('reverse_direction')) {
      const { normalizeMotorDirection, toMotorDirectionEnum } = require('../../lib/tuya/TuyaMotorDirection');
      const dir = normalizeMotorDirection(
        this.getSetting('moes_motor_direction')
        || (this.getSetting('reverse_direction') ? 'back' : 'forward'),
      );
      await send(8, toMotorDirectionEnum(dir), 'enum');
    }
    if (!changedKeys || keys.includes('moes_calibration_seconds') || keys.includes('open_time')) {
      const sec = parseInt(this.getSetting('moes_calibration_seconds') ?? this.getSetting('open_time') ?? 0, 10);
      if (sec > 0) {await send(10, sec, 'value');}
    }
    if (!changedKeys || keys.includes('moes_calibration_mode')) {
      const mode = this.getSetting('moes_calibration_mode');
      if (mode === 'start') {await send(3, 0, 'enum');}
      else if (mode === 'end') {await send(3, 1, 'enum');}
    }
  }

  /**
   * v5.5.322: Handle physical button press on curtain robot
   */
  async _handleButtonPress(value) {
    if (this._destroyed) {return;}
    this.log(`[CURTAIN] [BTN] Button pressed: ${value}`);
    try {
      // Set button capability to trigger flows
      await this._safeSetCapability('button', true);
      // Reset after short delay
      this.homey.setTimeout(() => { if (this._destroyed) {return;} this._safeSetCapability('button', false); }, 500);

      // Trigger flow card if available
      const triggerCard = this.homey.flow.getDeviceTriggerCard('curtain_motor_button_pressed');
      if (triggerCard) {
        await triggerCard.trigger(this, { button: 1, scene: 'pressed' }).catch(() => { });
      }
    } catch (err) {
      this.log('[CURTAIN] [WARN] Button trigger error:', err.message);
    }
  }

  /**
   * v5.5.321: Apply calibration settings via Tuya DP
   * DP101 = open_time (seconds)
   * DP102 = close_time (seconds)
   * DP5 = reverse direction (0/1)
   */
  async _applyCalibrationSettings() {
    try {
      if (this._isMoesZtsEurC()) {
        // WHY(P2424 / #533 salvagr): Do NOT blast DP3/7/8/10 at boot - switch keeps its
        // flash calibration and direction. Blasting 4 writes at boot saturates MCU queue
        // and triggers a setSettings echo loop that blocks DP1 (open/close).
        this.log('[CURTAIN] Moes ZTS - skipping boot calibration blast (retaining hardware config)');
        return;
      }
      const openTime = this.getSetting('open_time') || 0;
      const closeTime = this.getSetting('close_time') || 0;
      const reverse = this.getSetting('reverse_direction') || false;
      const { protocol } = this._detectProtocol?.() || {};

      // v5.12.5: ZCL curtains (TS130F) use TuyaWindowCoveringCluster attributes (Johan SDK3)
      if (protocol === 'ZCL') {
        const wcCluster = this.zclNode?.endpoints?.[1]?.clusters?.windowCovering;
        if (wcCluster?.writeAttributes) {
          if (reverse) {
            await wcCluster.writeAttributes({ motorReversal: reverse ? 'On' : 'Off' }).catch(e =>
              this.log('[CURTAIN] ZCL motorReversal:', e.message));
          }
          if (openTime > 0 || closeTime > 0) {
            const calTime = Math.max(openTime, closeTime);
            await wcCluster.writeAttributes({ calibrationTime: calTime }).catch(e =>
              this.log('[CURTAIN] ZCL calibrationTime:', e.message));
          }
          this.log('[CURTAIN] ZCL calibration settings applied');
          return;
        }
      }

      // WHY(P3067 family 6): DP101/102 are not travel times on these motors. AM43 `_TZE200_zah67ekd` /
      // `_icka1clh` (Z2M tuya.ts TS0601_cover_4): DP101 opening_mode, DP102 factory_reset - writing a
      // close time there resets the motor at every start. `libht6ua` (Z2M): DP101 motor_direction.
      // fodv6bkr / ZM16B / Quoya M515 have no DP101/102 upstream. Keep the user settings, skip the writes.
      const noTravelDps = this._isBatteryTubularRoller() || this._isQuoyaM515();
      if (noTravelDps && (openTime > 0 || closeTime > 0)) {
        this.log('[CURTAIN] open/close time not sent: DP101/102 mean something else on this motor');
      }
      if (openTime > 0 && !noTravelDps) {
        this.log(`[CURTAIN] Setting open_time: ${openTime}s`);
        await this._sendTuyaDP(101, openTime, 'value');
      }
      if (closeTime > 0 && !noTravelDps) {
        this.log(`[CURTAIN] Setting close_time: ${closeTime}s`);
        await this._sendTuyaDP(102, closeTime, 'value');
      }
      // WHY(P3150 / ZHA PR #4817): ZM25EL (68nvbio9/pw7mji0l) DP5 is enum 0=forward 1=back
      const zmDir = require('../../lib/tuya/UpstreamDpGuards').zm25elDirectionDp(
        this.getSetting?.('zb_manufacturer_name') || this.getData?.()?.manufacturerName, reverse);
      if (zmDir) {
        await this._sendTuyaDP(zmDir.dp, zmDir.value, zmDir.type);
      } else if (reverse) {
        this.log('[CURTAIN] Setting reverse direction');
        await this._sendTuyaDP(5, 1, 'bool');
      }
    } catch (err) {
      this.log('[CURTAIN] [WARN] Could not apply calibration:', err.message);
    }
  }

  /**
   * v5.5.321: Handle settings changes
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    try {
      if (this._isMoesZtsEurC()) {
        if (this._isInternalSettingsSync) {
          this.log('[CURTAIN] Skipping Moes ZTS send on settings - synced from device report');
          return;
        }
        const moesKeys = changedKeys.filter((k) => [
          'moes_backlight', 'moes_motor_direction', 'moes_calibration_seconds',
          'moes_calibration_mode', 'reverse_direction', 'open_time',
        ].includes(k));
        if (moesKeys.length) {
          this.log('[CURTAIN] Moes ZTS settings changed:', moesKeys.join(', '));
          await this._applyMoesZtsSettings(moesKeys);
        }
        return;
      }

      await super.onSettings?.({ oldSettings, newSettings, changedKeys });

      if (changedKeys.includes('open_time') || changedKeys.includes('close_time') || changedKeys.includes('reverse_direction')) {
        this.log('[CURTAIN] Calibration settings changed, applying...');
        await this._applyCalibrationSettings();
      }
    } catch (err) {
      this.error('[CURTAIN] Failed to apply settings:', err.message);
    }
  }

  // v5.5.935: REMOVED broken _sendTuyaDP override
  // Parent UnifiedCoverBase._sendTuyaDP() handles all DP communication correctly
  // The override was causing "tuya.datapoint: value is an unexpected property" errors
}

module.exports = CurtainMotorDevice;
return module.exports;
});
