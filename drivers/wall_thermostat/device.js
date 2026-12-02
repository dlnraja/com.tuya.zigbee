'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const ThermostatMeteringDps = require('../../lib/tuya/ThermostatMeteringDps');

const TuyaSpecificCluster = require('../../lib/TuyaSpecificCluster');
const TuyaOnOffCluster = require('../../lib/TuyaOnOffCluster');
const TuyaSpecificClusterDevice = require('../../lib/TuyaSpecificClusterDevice');
const { getDataValue } = require('./helpers');
const { Cluster } = require('zigbee-clusters');
const { equalsCI } = require('../../lib/utils/CaseInsensitiveMatcher');
const TuyaDeviceHelper = require('../../lib/utils/TuyaDeviceHelper');
const { isCoreMapCouple, dataPointsFor: zhtDataPointsFor, DATA_POINTS: ZHT_S01_DATA_POINTS } = require('../../lib/thermostats/ZhtS01Map');

Cluster.addCluster(TuyaOnOffCluster);
Cluster.addCluster(TuyaSpecificCluster);

/** BHT-002 / generic wall thermostat (floor/boiler) - DP2 = manual/program. */
const BHT_DATA_POINTS = {
  onOff: 1,
  mode: 2,
  targetTemperature: 16,
  currentTemperature: 24,
  childlock: 40,
};

/**
 * TYBAC-006 FCU (Z2M herdsman #6174) - sacred couples only:
 *   _TZE204_mpbki2zm|TS0601, _TZE204_qujphad5|TS0601
 * DP2 = system_mode cool/heat/fan_only; DP28 = fan_mode; DP101 = manual/schedule.
 * DP36 = 3-way valve (FCU signature - never on BHT-002).
 */
const FCU_DATA_POINTS = {
  onOff: 1,
  systemMode: 2,
  targetTemperature: 16,
  currentTemperature: 24,
  fanMode: 28,
  valve: 36,
  childlock: 40,
  manualMode: 101,
};

// P3066: _TZE204_hpkusvom = Z2M tuya.ts BAC-001 (same FCU layout: DP2 cool/heat/fan_only, DP16/24 /10, DP28 fan).
// It used to start on the BHT path (DP2 read as manual/program) until a DP28 report armed FCU; now FCU from init.
// No DP101 write: the FCU manual-mode TX stays gated on a DP101 report, which BAC-001 never sends.
const FCU_MFRS = ['_TZE204_mpbki2zm', '_TZE204_qujphad5', '_TZE204_hpkusvom'];

/**
 * WHY(P2970, Umberto Maffii store suggestion + Z2M tuya.ts "BAC-002-ALZB", whitelabel Beca BAC-003;
 * Z2M discussion #25308: Beca BAC-006AZB = TS0601 `_TZE204_dzuqwsyg`): same FCU family as TYBAC-006
 * (DP1 power, DP2 cool/heat/fan_only, DP24 temp /10, DP28 fan, DP40 lock) but three differences:
 *   - DP16 setpoint is whole °C (Z2M valueConverter.raw), NOT tenths;
 *   - DP4 is the preset bool (true = manual, false = auto/schedule);
 *   - DP101 is the raw weekly schedule blob, NOT a manual-mode bool (must never be TX'd as bool).
 * DP19 max temp, DP26 deadzone, DP27 calibration: read-only logs for now.
 */
const BAC002_MFRS = ['_TZE200_dzuqwsyg', '_TZE204_dzuqwsyg'];
const BAC002_DATA_POINTS = {
  preset: 4,
  maxTemperature: 19,
  deadzone: 26,
  calibration: 27,
  schedule: 101,
};
const BAC002_QUERY_DPS = [1, 2, 4, 16, 24, 28, 40];
const FCU_SIGNAL_DPS = new Set([28, 36, 101]);
// P3068: pilot-wire thermostats whose DP101 is a metering value, not the FCU manual flag. Before P3067 a DP101
// report armed the FCU path and persisted wall_thermo_fcu; for these the flag is ignored (capabilities kept).
const NEVER_FCU_MFRS = ['_tze204_0hcjew5p'];
const SYSTEM_MODE_RX = { 0: 'cool', 1: 'heat', 2: 'fan_only' };
const SYSTEM_MODE_TX = { cool: 0, heat: 1, fan_only: 2 };
const FAN_MODE_RX = { 0: 'low', 1: 'medium', 2: 'high', 3: 'auto' };
const FAN_MODE_TX = { low: 0, medium: 1, high: 2, auto: 3 };

const FCU_QUERY_DPS = [1, 2, 16, 24, 28, 36, 40, 101];

/**
 * WallThermostatDevice - BHT-002 path + TYBAC-006 FCU couple branch.
 * WHY(P2300-P2303 / Adam K #532 xDMcGee):
 *  - must call super.onNodeInit (DeviceIO/EF00)
 *  - break safeSet recursion
 *  - FRAG/DP1 bool handled in TuyaEF00Manager
 *  - empty mfr at init -> BHT forever: arm FCU from meta + DP28/36/101 + store
 *  - TX via DeviceIO.sendDP cascade (cluster-only writeBool can soft-fail)
 */
class WallThermostatDevice extends TuyaSpecificClusterDevice {
  get mainsPowered() { return true; }

  _resolveMfrPid() {
    const data = (typeof this.getData === 'function' ? this.getData() : null) || {};
    const meta = (typeof TuyaDeviceHelper.getDeviceMeta === 'function'
      ? TuyaDeviceHelper.getDeviceMeta(this)
      : {}) || {};
    const settings = (typeof this.getSettings === 'function' ? this.getSettings() : null) || {};

    const mfr = this.getSetting?.('zb_manufacturer_name')
      || settings.zb_manufacturer_name
      || (typeof this.getManufacturerName === 'function' ? this.getManufacturerName() : '')
      || this._cachedManufacturerName
      || meta.manufacturerName
      || data.manufacturerName
      || this.getStoreValue?.('manufacturerName')
      || this.zclNode?.manufacturerName
      || this.zigbee?.manufacturerName
      || '';

    const pid = this.getSetting?.('zb_model_id')
      || settings.zb_model_id
      || this._cachedModelId
      || meta.productId
      || meta.modelId
      || data.productId
      || data.modelId
      || this.getStoreValue?.('modelId')
      || this.getStoreValue?.('productId')
      || this.zclNode?.modelId
      || this.zigbee?.productId
      || '';

    return { mfr: String(mfr || ''), pid: String(pid || '') };
  }

  /** WHY(P2970): BAC-002 / Beca BAC-006AZB exact couples (TS0601 only). */
  _isBac002Couple() {
    if (this.getStoreValue?.('wall_thermo_bac002') === true) { return true; }
    const { mfr, pid } = this._resolveMfrPid();
    const pidOk = !pid || equalsCI(pid, 'TS0601');
    return pidOk && BAC002_MFRS.some((m) => equalsCI(mfr, m));
  }

  _refreshBac002Flag() {
    const was = !!this._bac002;
    this._bac002 = this._isBac002Couple();
    if (this._bac002) {
      // DP16 is whole °C on this family - lock the scale so TX never multiplies by 10.
      this._dp16Scale = 'raw';
      if (!was) {
        try { Promise.resolve(this.setStoreValue?.('wall_thermo_bac002', true)).catch(() => {}); } catch (_) { /* ignore */ }
      }
    }
    return this._bac002;
  }

  _isNeverFcu() {
    const { mfr } = this._resolveMfrPid();
    return NEVER_FCU_MFRS.some((m) => equalsCI(mfr, m));
  }

  /**
   * P3068: a pilot-wire device wrongly armed as FCU keeps thermostat_mode / fan_mode (never removed), but
   * they are no longer updated nor listened to; once per device they are labelled unused (best effort,
   * the SDK has no way to hide a capability without removing it).
   */
  _markFcuCapsUnused() {
    if (this.getStoreValue?.('wall_thermo_fcu_unused_marked') === true) { return; }
    const titles = {
      thermostat_mode: { en: 'Mode (unused)', fr: 'Mode (inutilisé)' },
      fan_mode: { en: 'Fan mode (unused)', fr: 'Mode ventilateur (inutilisé)' },
    };
    let touched = false;
    for (const [cap, title] of Object.entries(titles)) {
      if (!this.hasCapability?.(cap)) { continue; }
      touched = true;
      Promise.resolve(this.setCapabilityOptions?.(cap, { title, preventInsights: true })).catch(() => {});
    }
    if (touched) { Promise.resolve(this.setStoreValue?.('wall_thermo_fcu_unused_marked', true)).catch(() => {}); }
  }

  _isZhtS01Couple() {
    const { mfr, pid } = this._resolveMfrPid();
    // P3471: also true for Tervix 119710 (_TZE284_xr5yfele) - same path, own DP numbers.
    return isCoreMapCouple(mfr, pid);
  }

  /** P3471: per exact couple core DP map (ZHT-S01 DP117/111, Tervix 119710 DP16/50). */
  _zhtDps() {
    const { mfr, pid } = this._resolveMfrPid();
    return zhtDataPointsFor(mfr, pid) || ZHT_S01_DATA_POINTS;
  }

  _isFcuCouple() {
    if (this._isZhtS01Couple()) { return false; }
    if (this._isNeverFcu()) { return false; }
    if (this.getStoreValue?.('wall_thermo_fcu') === true || this._fcuSignalSeen) {
      return true;
    }
    if (this._isBac002Couple()) { return true; }
    const { mfr, pid } = this._resolveMfrPid();
    const mfrOk = FCU_MFRS.some((m) => equalsCI(mfr, m));
    // Pairing may omit pid briefly - FCU mfrs are sacred to TS0601 only
    const pidOk = !pid || equalsCI(pid, 'TS0601');
    return mfrOk && pidOk;
  }

  /** Prevent TuyaEF00Manager generic DP1->measure_temperature for this driver. */
  _installDpMappings() {
    const map = this._zhtS01 ? this._zhtDps() : this._fcu ? FCU_DATA_POINTS : BHT_DATA_POINTS;
    const bac002 = !!this._bac002;
    this.dpMappings = {
      [map.onOff]: { capability: 'onoff', type: 'bool' },
      [map.targetTemperature]: { capability: 'target_temperature', type: 'value', divisor: bac002 ? 1 : 10 },
      [map.currentTemperature]: { capability: 'measure_temperature', type: 'value', divisor: 10 },
      [map.childlock]: { capability: 'child_lock', type: 'bool' },
    };
    // WHY(P2333): always reserve FCU valve DP36 even before FCU arm - DynCap
    // init races ahead of _armFcu and poisoned target_temperature (a095345e).
    this.dpMappings[FCU_DATA_POINTS.valve] = { internal: true, type: 'valve' };
    this._dynCapBlockDps = new Set([
      map.onOff,
      map.targetTemperature,
      map.currentTemperature,
      map.childlock,
      FCU_DATA_POINTS.valve,
      FCU_DATA_POINTS.systemMode,
      FCU_DATA_POINTS.fanMode,
      FCU_DATA_POINTS.manualMode,
    ].filter((n) => Number.isFinite(Number(n))).map(Number));
    if (bac002) {
      for (const dp of Object.values(BAC002_DATA_POINTS)) { this._dynCapBlockDps.add(dp); }
    }
    if (this._fcu) {
      this.dpMappings[FCU_DATA_POINTS.systemMode] = { capability: 'thermostat_mode', type: 'enum' };
      this.dpMappings[FCU_DATA_POINTS.fanMode] = { capability: 'fan_mode', type: 'enum' };
      if (bac002) {
        this.dpMappings[BAC002_DATA_POINTS.preset] = { capability: 'thermostat_programming', type: 'bool' };
        this.dpMappings[BAC002_DATA_POINTS.schedule] = { internal: true, type: 'raw' };
      } else {
        this.dpMappings[FCU_DATA_POINTS.manualMode] = { capability: 'thermostat_programming', type: 'bool' };
      }
    }
    if (typeof this.dynamicCapabilityManager?.purgeDriverOwnedDiscoveries === 'function') {
      this.dynamicCapabilityManager.purgeDriverOwnedDiscoveries().catch(() => {});
    }
  }

  /**
   * WHY(P2303): Prefer DeviceIO.sendDP (manager -> cluster -> raw -> magic) over
   * cluster-only writeBool - Homey Self-Hosted + EF00 often needs the cascade.
   * WHY(P2324): Never soft-success - Adam #532 OFF/setpoint looked OK in UI while mesh TX failed.
   */
  async _txBool(dp, value) {
    const v = !!value;
    if (this.io && typeof this.io.sendDP === 'function') {
      const ok = await this.io.sendDP(dp, v, { dpType: 'bool', type: 'bool' });
      if (!ok) {throw new Error(`FCU/BHT DP${dp} bool TX failed`);}
      return true;
    }
    await this.writeBool(dp, v);
    return true;
  }

  async _txEnum(dp, value) {
    const v = Number(value);
    if (this.io && typeof this.io.sendDP === 'function') {
      const ok = await this.io.sendDP(dp, v, { dpType: 'enum', type: 'enum' });
      if (!ok) {throw new Error(`FCU/BHT DP${dp} enum TX failed`);}
      return true;
    }
    await this.writeEnum(dp, v);
    return true;
  }

  async _txValue(dp, value) {
    const v = Number(value);
    if (this.io && typeof this.io.sendDP === 'function') {
      const ok = await this.io.sendDP(dp, v, { dpType: 'value', type: 'value' });
      if (!ok) {throw new Error(`FCU/BHT DP${dp} value TX failed`);}
      return true;
    }
    await this.writeData32(dp, v);
    return true;
  }

  /**
   * WHY(P2324): Z2M still marks TYBAC DP101 (manual) as TODO. Blind DP101=true before
   * every OFF/setpoint can leave the MCU ignoring DP1/DP16 (ON works, OFF/setpoint dead).
   * Only TX DP101 after RX confirmed it, or when user sets thermostat_programming.
   */
  async _ensureFcuManualForTx() {
    if (!(this._fcu || this._fcuSignalSeen)) {return;}
    // WHY(P2970): on BAC-002 DP101 is the schedule blob - a bool TX there would corrupt it.
    if (this._bac002) { return; }
    if (!this._fcuManualDpConfirmed) {
      this.log('[WALL-THERMO] skip DP101 pre-TX (unconfirmed on this node)');
      return;
    }
    await this._txBool(FCU_DATA_POINTS.manualMode, true);
  }

  async _armFcu(reason = 'signal') {
    if (this._fcu) {return;}
    if (this._isNeverFcu()) { return; }
    this._fcu = true;
    this._fcuSignalSeen = true;
    try { await this.setStoreValue?.('wall_thermo_fcu', true); } catch (_) { /* ignore */ }
    this._installDpMappings();
    for (const cap of ['thermostat_mode', 'fan_mode']) {
      if (!this.hasCapability(cap)) {await this.addCapability(cap).catch(() => {});}
    }
    this._registerFcuListeners();
    this.log(`[WALL-THERMO] P2303 FCU armed (${reason})`);
    this._queryFcuState().catch(() => {});
  }

  async onNodeInit({ zclNode }) {
    await super.onNodeInit({ zclNode });
    this.printNode?.();

    // Persist / restore FCU arm from prior session (Adam re-pair churn)
    if (this.getStoreValue?.('wall_thermo_fcu') === true) {
      if (this._isNeverFcu()) {
        this.log('[WALL-THERMO] P3068 stored FCU flag ignored for a pilot-wire thermostat');
        this._markFcuCapsUnused();
      } else {
        this._fcuSignalSeen = true;
      }
    }
    if (this.getStoreValue?.('wall_thermo_fcu_manual_ok') === true) {
      this._fcuManualDpConfirmed = true;
    }

    this._refreshBac002Flag();
    this._zhtS01 = this._isZhtS01Couple();
    this._fcu = this._isFcuCouple();
    this._installDpMappings();
    const id = this._resolveMfrPid();
    this.log(this._zhtS01
      ? `[WALL-THERMO] ZHT-S01 path (${id.mfr}|${id.pid})`
      : this._fcu
        ? `[WALL-THERMO] FCU path (${id.mfr}|${id.pid})`
        : `[WALL-THERMO] BHT path (${id.mfr}|${id.pid}) - will arm on DP28/36/101`);
    if (this._bac002) { this.log('[WALL-THERMO] P2970 BAC-002 profile (DP16 whole °C, DP4 preset, DP101 schedule)'); }

    for (const cap of ['thermostat_programming', 'child_lock']) {
      if (!this.hasCapability(cap)) {await this.addCapability(cap).catch(() => {});}
    }
    if (this._fcu) {
      for (const cap of ['thermostat_mode', 'fan_mode']) {
        if (!this.hasCapability(cap)) {await this.addCapability(cap).catch(() => {});}
      }
    }

    this._registerSharedListeners();
    if (this._fcu) {this._registerFcuListeners();}

    this._attachTuyaRx(zclNode);

    // Soft-read Basic cluster identity if settings empty (Homey SHS often blanks zb_*)
    this._refreshIdentityFromBasic(zclNode).catch(() => {});

    // WHY(P2324 #532): after re-pair, EF00 stays hollow until magic + identity heal (same as PresentSky dimmer).
    if (this._fcu) {
      try {
        const { healZigbeeNodeIdentity } = require('../../lib/io/healZigbeeNodeIdentity');
        await healZigbeeNodeIdentity(this, { force: true }).catch(() => {});
      } catch (_) { /* optional heal */ }
      try {
        if (typeof this._ensureTuyaIo === 'function') {
          await this._ensureTuyaIo(zclNode, {
            queryAll: true,
            mcu: true,
            pollFallback: false,
            forceMagic: true,
          });
        } else if (this.io && typeof this.io.magicHandshake === 'function') {
          await this.io.magicHandshake({ force: true }).catch(() => {});
        }
      } catch (e) {
        this.log('[WALL-THERMO] FCU magic/heal deferred:', e?.message || e);
      }
      this._queryFcuState().catch((err) => {
        this.log('[WALL-THERMO] FCU DP query deferred:', err?.message || err);
      });
    }
  }

  async _refreshIdentityFromBasic(zclNode) {
    try {
      const basic = zclNode?.endpoints?.[1]?.clusters?.basic
        || zclNode?.endpoints?.[1]?.clusters?.genBasic;
      if (!basic || typeof basic.readAttributes !== 'function') {return;}
      const attrs = await basic.readAttributes(['manufacturerName', 'modelId']).catch(() => null);
      if (!attrs) {return;}
      if (attrs.manufacturerName) {
        this._cachedManufacturerName = String(attrs.manufacturerName);
        try { await this.setStoreValue?.('manufacturerName', this._cachedManufacturerName); } catch (_) { /* ignore */ }
      }
      if (attrs.modelId) {
        this._cachedModelId = String(attrs.modelId);
        try { await this.setStoreValue?.('modelId', this._cachedModelId); } catch (_) { /* ignore */ }
      }
      const wasBac = !!this._bac002;
      if (this._refreshBac002Flag() && !wasBac) { this._installDpMappings(); }
      if (!this._zhtS01 && this._isZhtS01Couple()) {
        this._zhtS01 = true;
        this._installDpMappings();
        this.log('[WALL-THERMO] ZHT-S01 path after basic identity');
      }
      if (!this._fcu && !this._zhtS01 && this._isFcuCouple()) {
        await this._armFcu('basic-cluster');
      }
    } catch (e) {
      this.log('[WALL-THERMO] basic identity read skipped:', e?.message || e);
    }
  }

  _registerSharedListeners() {
    if (this._sharedListenersReady) {return;}
    this._sharedListenersReady = true;

    this.registerCapabilityListener('onoff', async (onOff) => {
      if (this._fcuSyncing) {return;}
      this._fcuSyncing = true;
      try {
        // WHY(P2324): DP1 first (Z2M power switch). DP101 only if confirmed - never block OFF.
        // P3384: ZHT-S01 onOff is also DP1 (Z2M moes.ts).
        await this._txBool(BHT_DATA_POINTS.onOff, !!onOff);
        await this._ensureFcuManualForTx().catch((e) => {
          this.log('[WALL-THERMO] DP101 after onoff skipped:', e?.message || e);
        });
        if (this.hasCapability('thermostat_mode')) {
          const mode = onOff
            ? this._lastFcuSystemMode || 'cool'
            : 'off';
          await this.safeSetCapabilityValue('thermostat_mode', mode);
        }
        this.log('[WALL-THERMO] onoff TX', !!onOff, 'ok');
      } finally {
        this._fcuSyncing = false;
      }
    });

    this.registerCapabilityListener('thermostat_programming', async (mode) => {
      if (this._bac002) {
        // WHY(P2970): BAC-002 preset DP4 - true = manual, false = auto (Z2M BAC-002-ALZB).
        await this._txBool(BAC002_DATA_POINTS.preset, String(mode) === '0');
      } else if (this._fcu || this._fcuSignalSeen) {
        const manualOn = String(mode) === '0';
        this._fcuManualDpConfirmed = true;
        try { await this.setStoreValue?.('wall_thermo_fcu_manual_ok', true); } catch (_) { /* ignore */ }
        await this._txBool(FCU_DATA_POINTS.manualMode, manualOn);
      } else {
        await this._txEnum(BHT_DATA_POINTS.mode, Number(mode));
      }
      this.log('[WALL-THERMO] programming TX', mode);
    });

    this.registerCapabilityListener('target_temperature', async (targetTemperature) => {
      let rawValue = Math.round(Number(targetTemperature) * 10);
      if (this._dp16Scale === 'half') {
        rawValue = Math.round(Number(targetTemperature) * 2);
      } else if (this._dp16Scale === 'raw') {
        rawValue = Math.round(Number(targetTemperature));
      }
      // WHY(P2324): setpoint DP16 first; optional DP101 only when RX-confirmed.
      // P3384: ZHT-S01 setpoint is DP 111 /10 (Z2M moes.ts).
      const setpointDp = this._zhtS01 ? this._zhtDps().targetTemperature : BHT_DATA_POINTS.targetTemperature;
      if (this._zhtS01) {rawValue = Math.round(Number(targetTemperature) * 10);}
      await this._txValue(setpointDp, rawValue);
      await this._ensureFcuManualForTx().catch((e) => {
        this.log('[WALL-THERMO] DP101 after setpoint skipped:', e?.message || e);
      });
      this.log('[WALL-THERMO] target_temperature TX', targetTemperature, 'raw', rawValue, 'scale', this._dp16Scale || 'tenth');
    });

    this.registerCapabilityListener('child_lock', async (childlock) => {
      await this._txBool(this._zhtS01 ? this._zhtDps().childlock : BHT_DATA_POINTS.childlock, !!childlock);
      this.log('[WALL-THERMO] child_lock TX', childlock);
    });
  }

  _registerFcuListeners() {
    if (this._fcuListenersReady) {return;}
    this._fcuListenersReady = true;

    this.registerCapabilityListener('thermostat_mode', async (mode) => {
      if (this._fcuSyncing) {return;}
      this._fcuSyncing = true;
      try {
        // Z2M: system_mode "off" -> DP1 false; cool/heat/fan_only -> DP1 true + DP2
        if (mode === 'off') {
          await this._txBool(FCU_DATA_POINTS.onOff, false);
          await this.safeSetCapabilityValue('onoff', false);
          await this._ensureFcuManualForTx().catch(() => {});
          this.log('[WALL-THERMO] FCU system_mode TX off');
          return;
        }
        const enumVal = SYSTEM_MODE_TX[mode];
        if (enumVal === undefined) {return;}
        this._lastFcuSystemMode = mode;
        await this._txBool(FCU_DATA_POINTS.onOff, true);
        await this._txEnum(FCU_DATA_POINTS.systemMode, enumVal);
        await this._ensureFcuManualForTx().catch(() => {});
        await this.safeSetCapabilityValue('onoff', true);
        this.log('[WALL-THERMO] FCU system_mode TX', mode, enumVal);
      } finally {
        this._fcuSyncing = false;
      }
    });

    this.registerCapabilityListener('fan_mode', async (mode) => {
      const enumVal = FAN_MODE_TX[mode];
      if (enumVal === undefined) {return;}
      await this._txEnum(FCU_DATA_POINTS.fanMode, enumVal);
      this.log('[WALL-THERMO] FCU fan_mode TX', mode, enumVal);
    });
  }

  _attachTuyaRx(zclNode) {
    try {
      const cluster = (typeof this._resolveTuyaCluster === 'function'
        ? this._resolveTuyaCluster(zclNode)
        : null)
        || zclNode?.endpoints?.[1]?.clusters?.tuya
        || zclNode?.endpoints?.[1]?.clusters?.[61184]
        || null;
      if (!cluster || typeof cluster.on !== 'function') {
        this.error('[WALL-THERMO] No Tuya EF00 cluster for RX - DeviceIO compensation should retry');
        return;
      }
      const onFrame = (value) => {
        this.processResponse(value).catch((e) => this.log('[WALL-THERMO] RX error', e?.message || e));
      };
      cluster.on('reporting', onFrame);
      cluster.on('response', onFrame);
      this.log('[WALL-THERMO] EF00 reporting/response listeners armed');
    } catch (err) {
      this.error('[WALL-THERMO] attach RX failed:', err?.message || err);
    }
  }

  async _queryFcuState() {
    const dps = this._bac002 ? BAC002_QUERY_DPS : FCU_QUERY_DPS;
    if (this.io && typeof this.io.requestDP === 'function') {
      for (const dp of dps) {
        await this.io.requestDP(dp, { silent: true }).catch(() => false);
      }
      this.log('[WALL-THERMO] FCU queried via DeviceIO.requestDP', dps.join(','));
      return;
    }
    if (this.io && typeof this.io.queryAllDPs === 'function') {
      await this.io.queryAllDPs({ silent: true }).catch(() => false);
      this.log('[WALL-THERMO] FCU queried via DeviceIO.queryAllDPs');
      return;
    }
    const cluster = typeof this._resolveTuyaCluster === 'function'
      ? this._resolveTuyaCluster(this.zclNode)
      : null;
    if (cluster && typeof cluster.dataQuery === 'function') {
      await cluster.dataQuery({}).catch(() => {});
      this.log('[WALL-THERMO] FCU queried via cluster.dataQuery');
    }
  }

  async processResponse(data) {
    if (!data || data.dp == null) {return;}
    const dp = Number(data.dp);
    const parsedValue = getDataValue(data);

    // P3067: pilot-wire _TZE204_0hcjew5p metering DPs 11/101/102/107 (DP101 must not arm the FCU path)
    if (ThermostatMeteringDps.handle(this, this._resolveMfrPid().mfr, dp, parsedValue)) {return;}

    // WHY(P2303 / Adam diag f84180b7): DP36 valve proved FCU while path was still BHT
    if (!this._fcu && !this._zhtS01 && FCU_SIGNAL_DPS.has(dp)) {
      await this._armFcu(`dp${dp}`);
    }

    if (this._zhtS01) {
      await this._processZhtS01Response(dp, parsedValue);
      return;
    }

    if (this._fcu) {
      await this._processFcuResponse(dp, parsedValue);
      return;
    }

    switch (dp) {
      case BHT_DATA_POINTS.onOff:
        await this.safeSetCapabilityValue('onoff', !!parsedValue).catch(() => {});
        break;
      case BHT_DATA_POINTS.mode:
        await this.safeSetCapabilityValue('thermostat_programming', parsedValue === 0 ? '0' : '1').catch(() => {});
        break;
      case BHT_DATA_POINTS.currentTemperature:
        await this.safeSetCapabilityValue('measure_temperature', Number(parsedValue) / 10).catch(() => {});
        break;
      case BHT_DATA_POINTS.targetTemperature: {
        const rawNum = Number(parsedValue);
        let targetTemp = rawNum / 10;
        if (Number.isFinite(rawNum)) {
          if (rawNum >= 100) {
            targetTemp = rawNum / 10; // Tenths (e.g. 215 -> 21.5°C)
            this._dp16Scale = 'tenth';
          } else if (rawNum > 45 && rawNum <= 90) {
            targetTemp = rawNum / 2; // Half-degrees (e.g. 43 -> 21.5°C)
            this._dp16Scale = 'half';
          } else if (rawNum >= 5 && rawNum <= 45) {
            targetTemp = rawNum; // Raw degrees (e.g. 21 -> 21°C)
            this._dp16Scale = 'raw';
          }
        }
        await this.safeSetCapabilityValue('target_temperature', targetTemp).catch(() => {});
        break;
      }
      case BHT_DATA_POINTS.childlock:
        await this.safeSetCapabilityValue('child_lock', !!parsedValue).catch(() => {});
        break;
      default:
        this.log('[WALL-THERMO] BHT DP', dp, parsedValue);
    }
  }

  async _processZhtS01Response(dp, parsedValue) {
    const dps = this._zhtDps();
    switch (dp) {
      case dps.onOff:
        await this.safeSetCapabilityValue('onoff', !!parsedValue).catch(() => {});
        break;
      case dps.currentTemperature:
        await this.safeSetCapabilityValue('measure_temperature', Number(parsedValue) / 10).catch(() => {});
        break;
      case dps.targetTemperature:
        await this.safeSetCapabilityValue('target_temperature', Number(parsedValue) / 10).catch(() => {});
        break;
      case dps.childlock:
        await this.safeSetCapabilityValue('child_lock', !!parsedValue).catch(() => {});
        break;
      default:
        this.log('[WALL-THERMO] ZHT-S01 DP', dp, parsedValue);
    }
  }

  async _processFcuResponse(dp, parsedValue) {
    if (this._bac002 && await this._processBac002Response(dp, parsedValue)) { return; }
    try {
      switch (dp) {
        case FCU_DATA_POINTS.onOff: {
          if (this._fcuSyncing) {break;}
          this._fcuSyncing = true;
          try {
            await this.safeSetCapabilityValue('onoff', !!parsedValue);
            if (this.hasCapability('thermostat_mode')) {
              const mode = parsedValue
                ? this._lastFcuSystemMode || 'cool'
                : 'off';
              await this.safeSetCapabilityValue('thermostat_mode', mode);
            }
          } finally {
            this._fcuSyncing = false;
          }
          break;
        }
        case FCU_DATA_POINTS.systemMode: {
          const mode = SYSTEM_MODE_RX[parsedValue];
          if (mode) {
            this._lastFcuSystemMode = mode;
            if (this.hasCapability('thermostat_mode') && !this._fcuSyncing) {
              await this.safeSetCapabilityValue('thermostat_mode', mode);
            }
          }
          break;
        }
        case FCU_DATA_POINTS.fanMode: {
          const fan = FAN_MODE_RX[parsedValue];
          if (fan && this.hasCapability('fan_mode')) {
            await this.safeSetCapabilityValue('fan_mode', fan);
          }
          break;
        }
        case FCU_DATA_POINTS.manualMode: {
          // WHY(P2324): RX proves DP101 exists on this MCU - safe to use for later TX.
          this._fcuManualDpConfirmed = true;
          try { await this.setStoreValue?.('wall_thermo_fcu_manual_ok', true); } catch (_) { /* ignore */ }
          await this.safeSetCapabilityValue('thermostat_programming', parsedValue ? '0' : '1');
          break;
        }
        case FCU_DATA_POINTS.valve:
          this.log('[WALL-THERMO] FCU valve', parsedValue === 0 ? 'OPEN' : 'CLOSE');
          break;
        case FCU_DATA_POINTS.currentTemperature:
          await this.safeSetCapabilityValue('measure_temperature', Number(parsedValue) / 10);
          break;
        case FCU_DATA_POINTS.targetTemperature:
          await this.safeSetCapabilityValue('target_temperature', Number(parsedValue) / 10);
          break;
        case FCU_DATA_POINTS.childlock:
          await this.safeSetCapabilityValue('child_lock', !!parsedValue);
          break;
        default:
          this.log('[WALL-THERMO] FCU DP', dp, parsedValue);
      }
    } catch (e) {
      this.log('[WALL-THERMO] FCU DP', dp, 'set failed', e?.message || e);
    }
  }

  /**
   * WHY(P2970): BAC-002 / BAC-006AZB DPs that differ from TYBAC-006. Returns true when handled.
   */
  async _processBac002Response(dp, parsedValue) {
    try {
      switch (dp) {
        case BAC002_DATA_POINTS.preset:
          await this.safeSetCapabilityValue('thermostat_programming', parsedValue ? '0' : '1');
          return true;
        case FCU_DATA_POINTS.targetTemperature: {
          const raw = Number(parsedValue);
          if (!Number.isFinite(raw)) { return true; }
          // Whole °C per Z2M; tolerate a firmware that would answer in tenths (>= 100).
          const value = raw >= 100 ? raw / 10 : raw;
          await this.safeSetCapabilityValue('target_temperature', value);
          return true;
        }
        case BAC002_DATA_POINTS.schedule: {
          const len = Buffer.isBuffer(parsedValue) ? parsedValue.length
            : (parsedValue && parsedValue.length) || 0;
          this.log('[WALL-THERMO] BAC-002 schedule DP101 bytes', len);
          return true;
        }
        case BAC002_DATA_POINTS.maxTemperature:
        case BAC002_DATA_POINTS.deadzone:
        case BAC002_DATA_POINTS.calibration:
          this.log('[WALL-THERMO] BAC-002 DP', dp, parsedValue);
          return true;
        default:
          return false;
      }
    } catch (e) {
      this.log('[WALL-THERMO] BAC-002 DP', dp, 'set failed', e?.message || e);
      return true;
    }
  }

  async _onZigbeeIdentityResolved(updates = {}) {
    if (updates.manufacturerName) {this._cachedManufacturerName = String(updates.manufacturerName);}
    if (updates.modelId || updates.productId) {
      this._cachedModelId = String(updates.modelId || updates.productId);
    }
    const wasBac = !!this._bac002;
    if (this._refreshBac002Flag() && !wasBac) { this._installDpMappings(); }
    if (!this._fcu && this._isFcuCouple()) {
      await this._armFcu('identity-resolved');
    }
  }
}

module.exports = WallThermostatDevice;
module.exports.BAC002_MFRS = BAC002_MFRS;
module.exports.FCU_MFRS = FCU_MFRS;
module.exports.BAC002_DATA_POINTS = BAC002_DATA_POINTS;
return module.exports;
});
