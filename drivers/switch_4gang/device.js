'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const { safeSetTimeout, safeClearTimeout } = require('../../lib/utils/safe-timers');

let UnifiedSwitchBase;
try {
  UnifiedSwitchBase = require('../../lib/devices/UnifiedSwitchBase');
  if (!UnifiedSwitchBase) {throw new Error('UnifiedSwitchBase is undefined');}
} catch (e) {
  const { ZigBeeDevice } = require('homey-zigbeedriver');
  UnifiedSwitchBase = ZigBeeDevice;
}

const { includesCI } = require('../../lib/utils/CaseInsensitiveMatcher');
const { healTs0004SwitchModule } = require('../../lib/tuya/Ts0004SwitchModuleHeal');
// P3591: optional 0x0B04/0x0702 metering + shared [EST] estimate fallback (TS0004 switch module)
const Switch4GangOptionalMetering = require('../../lib/energy/Switch4GangOptionalMetering');

/**
 * 4-GANG SWITCH - v5.9.23
 * WHY(P2395/B10): no Physical/Virtual double-wrap - already on TuyaZigbeeDevice.
 * WHY(P2634): _TZ3000_ltt60asa/mmkbptmx/liygxtcq + TS0004 - Z2M switch_module L99 heal.
 */

// P141: _TYZB01_bagt1e4o + TS0014 - Oz Smart Things 4-gang; EndDevice, ZCL OnOff only.
const ZCL_ONLY_MANUFACTURERS_4G = [
  '_TZ3002_pzao9ls1', '_TZ3002_vaq2bfcu', '_TZ3000_blhvsaqf',
  '_TZ3000_ysdv91bk', '_TZ3000_hafsqare', '_TZ3000_e98krvvk',
  '_TZ3000_qkixdnon', '_TZ3000_xk5udnd6', '_TZ3000_bseed',
  '_TYZB01_bagt1e4o',
];

const BaseClass = typeof UnifiedSwitchBase === 'function'
  ? UnifiedSwitchBase
  : UnifiedSwitchBase;

class Switch4GangDevice extends BaseClass {
  get gangCount() { return 4; }

  /**
   * WHY(P2704): Bastien salon `_TZ3000_ltt60asa`+TS0004 - snappy Homey UI / Flow -> relay.
   * Contre quoi: multi-gang pace jitter (15-50ms) + 350ms retry made channels feel laggy.
   */
  getDeviceProfile() {
    const base = (typeof super.getDeviceProfile === 'function' && super.getDeviceProfile()) || {};
    const mfr = String(
      this.getSetting?.('zb_manufacturer_name')
      || this.getStoreValue?.('zb_manufacturer_name')
      || this.getStoreValue?.('manufacturerName')
      || this.getData?.()?.manufacturerName
      || '',
    );
    if (/ltt60asa|mmkbptmx|liygxtcq/i.test(mfr)) {
      return Object.assign({}, base, {
        snappyTx: true,
        snappyRelayFlow: true,
        debounceMs: 80,
        crossPathDedupMs: 120,
        appCommandWindow: 350,
        mainsPowered: true,
        productId: 'TS0004',
        gangCount: 4,
        protocol: base.protocol || 'zcl_onoff',
        source: 'P2704_bastien_ltt60asa_snappy',
      });
    }
    return base;
  }

  /**
   * v9.7.4: _setGangOnOff for flow card compatibility in ZCL-only mode.
   * When isZclOnlyDevice is true, super.onNodeInit() is bypassed, so the
   * capability listeners from UnifiedSwitchBase._registerCapabilityListeners()
   * are never registered. The flow card switch_multi_gang_turn_on/off calls
   * _setGangOnOff() directly, which must work in both modes.
   */
  async _setGangOnOff(gang, value) {
    if (this.isZclOnlyDevice) {
      const getOnOffCluster = (epNum) => {
        const ep = this.zclNode?.endpoints?.[epNum];
        return ep?.clusters?.onOff || ep?.clusters?.genOnOff || ep?.clusters?.[6];
      };
      const onOff = getOnOffCluster(gang);
      if (onOff && typeof onOff.writeAttributes === 'function') {
        await onOff.writeAttributes({ onOff: value ? true : false });
      } else if (onOff) {
        await onOff[value ? 'setOn' : 'setOff']();
      }
      return true;
    }
    return super._setGangOnOff(gang, value);
  }

  get sceneMode() { return this.getSetting('scene_mode') || 'auto'; }

  async setSceneMode(mode) {
    this.log('[SCENE] Setting scene mode to:', mode);
    await this.setSettings({ scene_mode: mode }).catch(() => {});
  }

  get isZclOnlyDevice() {
    const mfr = this.getSetting('zb_manufacturer_name') ||
                this.getStoreValue('zb_manufacturer_name') ||
                this.getStoreValue('manufacturerName') || '';
    return includesCI(ZCL_ONLY_MANUFACTURERS_4G, mfr);
  }

  get mainsPowered() { return true; }

  /**
   * EXTEND parent dpMappings with energy monitoring DPs (smartDivisor).
   * Contre quoi(P2696c): compose has meter_power -> check-energy-divisor must see smartDivisor.
   */
  get dpMappings() {
    const parentMappings = Object.getPrototypeOf(Object.getPrototypeOf(this)).dpMappings || {};
    return {
      ...parentMappings,
      17: { capability: 'measure_current', smartDivisor: true, unit: 'A' },
      18: { capability: 'measure_power', smartDivisor: true, unit: 'W' },
      19: { capability: 'measure_voltage', smartDivisor: true, unit: 'V' },
      20: { capability: 'meter_power', smartDivisor: true, unit: 'kWh' },
    };
  }

  /** WHY(P2463): relay-only - P2397 must not invent button.N */
  get skipGangButtonUi() { return true; }

  /**
   * WHY(P2457 / GH#541): wired 4-gang UI = relays only.
   * Compose already dropped button.*; app.json drift + leftover device store
   * still showed 9 circular tiles + scene spam. Strip on every boot.
   */
  async _stripPhantomButtonCaps() {
    const phantoms = [
      'button.1', 'button.2', 'button.3', 'button.4',
      'button.toggle', 'button.toggle_1', 'button.toggle_2', 'button.toggle_3', 'button.toggle_4',
      'button.identify', 'measure_battery', 'alarm_battery',
    ];
    for (const cap of phantoms) {
      if (this.hasCapability(cap)) {
        await this.removeCapability(cap).catch(() => {});
      }
    }
  }

  async onNodeInit({ zclNode }) {
    try {
      await this._stripPhantomButtonCaps();

      if (this.isZclOnlyDevice) {
        this.log('[SWITCH-4G] ZCL-ONLY MODE');
        this.zclNode = zclNode;
        await this._initZclOnlyMode(zclNode);
        return; // Early return to avoid duplicate listeners!
      }

      await super.onNodeInit({ zclNode });
      await this._stripPhantomButtonCaps(); // again after base may soft-add
      await this.initPhysicalButtonDetection(zclNode);
      // WHY(P2634): SML-04Z family - magic + EP1-4 bind + E001 switch_type + metering
      await healTs0004SwitchModule(this, zclNode).catch((e) => {
        this.log(`[P2634] heal soft-fail: ${e && e.message}`);
      });
      // P3591 (dlnraja 13/12/2026): generic driver showed power/voltage/current/energy tiles;
      // read the optional metering clusters and estimate (marked [EST]) when they stay at 0.
      await Switch4GangOptionalMetering.start(this, zclNode).catch((e) => {
        this.log('[P3591] metering soft-fail: ' + (e && e.message));
      });
      // WHY(P2668 / Bastien Virtual->Bastien): salon 4-gang used as lighting (ZHA quirk family).
      // Prefer light class so Homey Energy does not treat it as a metered socket tile.
      try {
        const mfr = String(
          this.getSetting?.('zb_manufacturer_name')
          || this.getData?.()?.manufacturerName
          || '',
        );
        if (/ltt60asa|mmkbptmx|liygxtcq/i.test(mfr) && typeof this.setClass === 'function') {
          const cls = String(this.getClass?.() || '');
          if (cls === 'socket') {
            await this.setClass('light').catch(() => {});
            this.log('[P2668] setClass(light) for TS0004 lighting switch');
          }
        }
      } catch (_e) { /* soft */ }
      // WHY(P2457): no virtual button tiles on wired relay UI
      this.log('[SWITCH-4G] Initialized (relay caps only)');
    } catch (err) {
      this.error('[SWITCH-4G] CRITICAL INIT ERROR:', err.message);
      this.setUnavailable('Driver initialization incomplete').catch(() => {});
    }
  }

  async _initZclOnlyMode(zclNode) {
    await this._migrateCapabilities().catch(() => {});
    // P141: TS001x ZCL-only - no electricalMeasurement; strip phantom energy caps
    for (const phantom of ['measure_power', 'measure_voltage', 'measure_current', 'meter_power']) {
      if (this.hasCapability(phantom)) {
        await this.removeCapability(phantom).catch(e => this.log(`[BSEED-4G] strip ${phantom}: ${e.message}`));
      }
    }

    const cs = (ep) => { try { return this.getCapabilityValue(ep === 1 ? 'onoff' : `onoff.gang${ep}`); } catch { return null; } };
    this._zclState = {
      lastState: { 1: cs(1), 2: cs(2), 3: cs(3), 4: cs(4) },
      pending: { 1: false, 2: false, 3: false, 4: false },
      timeout: { 1: null, 2: null, 3: null, 4: null },
      lastReport: { 1: 0, 2: 0, 3: 0, 4: 0 }
    };
    this._zclNode = zclNode;
    this._isZclOnlyMode = true;

    this._ensureOnOffClusters(zclNode);
    await this._removeGroupMemberships(zclNode);
    await this._bindAllEndpoints(zclNode);

    // Track commanded gang
    this._lastCommandedGang = null;
    this._lastCommandTime = 0;

    // Helper to get cluster
    const getOnOffCluster = (epNum) => {
      const ep = this._zclNode?.endpoints?.[epNum];
      return ep?.clusters?.onOff || ep?.clusters?.genOnOff || ep?.clusters?.[6];
    };

    // Override capability listeners to track commanded gang
    for (const epNum of [1, 2, 3, 4]) {
      const capName = epNum === 1 ? 'onoff' : `onoff.gang${epNum}`;
      this.registerCapabilityListener(capName, async (value) => {
        this.log(`[BSEED-4G] EP${epNum} app cmd: ${value}`);
        this._lastCommandedGang = epNum;
        this._lastCommandTime = Date.now();
        this._zclState.pending[epNum] = true;
        safeClearTimeout(this, this._zclState.timeout[epNum]);
        this._zclState.timeout[epNum] = safeSetTimeout(this, () => { if (this._destroyed) {return;} this._zclState.pending[epNum] = false; }, 2000);
        
        const onOff = getOnOffCluster(epNum);
        if (onOff && typeof onOff.writeAttributes === 'function') {
          try {
            await onOff.writeAttributes({ onOff: value ? true : false });
          } catch (e) {
            if (typeof onOff[value ? 'setOn' : 'setOff'] === 'function') {
              await onOff[value ? 'setOn' : 'setOff']();
            }
          }
        } else if (onOff) {
          await onOff[value ? 'setOn' : 'setOff']();
        }
        return true;
      });
    }

    // Setup attribute listeners with filtering and flows
    for (const epNum of [1, 2, 3, 4]) {
      const onOff = getOnOffCluster(epNum);
      if (!onOff || typeof onOff.on !== 'function') {
        this.log(`[BSEED-4G] EP${epNum} no attr listener (cluster not ready)`);
        continue;
      }

      const capName = epNum === 1 ? 'onoff' : `onoff.gang${epNum}`;
      onOff.on('attr.onOff', async (value) => {
        const now = Date.now();
        if (now - (this._zclState.lastReport[epNum] || 0) < 1000) {return;}
        this._zclState.lastReport[epNum] = now;

        const isPhysical = !this._zclState.pending[epNum];
        const isBroadcast = !isPhysical && this._lastCommandedGang
          && epNum !== this._lastCommandedGang
          && (now - this._lastCommandTime) < 2000;
        if (isBroadcast) {
          this.log(`[BSEED-4G] EP${epNum} attr: ${value} FILTERED (broadcast from G${this._lastCommandedGang})`);
          return;
        }
        this.log(`[BSEED-4G] EP${epNum} attr: ${value} (${isPhysical ? 'PHYSICAL' : 'APP'})`);

        if (this._zclState.lastState[epNum] !== value) {
          this._zclState.lastState[epNum] = value;
          this.safeSetCapabilityValue(capName, value).catch(() => {});

          // v9.7.4: FIXED - "magic" mode previously set capability without sending to hardware (fake capability).
          // Now sends the inverted command to hardware AND updates Homey.
          const mode = this.sceneMode;
          if (mode === 'magic') {
            const invertedValue = !value;
            this.safeSetCapabilityValue(capName, invertedValue).catch(() => {});
            const invertedCluster = getOnOffCluster(epNum);
            if (invertedCluster) {
              if (typeof invertedCluster.writeAttributes === 'function') {
                await invertedCluster.writeAttributes({ onOff: invertedValue }).catch(() => {});
              } else {
                await invertedCluster[invertedValue ? 'setOn' : 'setOff']().catch(() => {});
              }
            }
          }

          if (isPhysical && (mode === 'auto' || mode === 'both')) {
            const flowId = `switch_4gang_physical_gang${epNum}_${value ? 'on' : 'off'}`;
            try {
              const card = this.homey.flow.getDeviceTriggerCard(flowId);
              if (card) {
                await card.trigger(this, { gang: epNum, button: String(epNum), state: value }, { gang: String(epNum), button: String(epNum) }).catch(() => {});
                this.log(`[BSEED-4G] [OK] Physical G${epNum} ${value ? 'ON' : 'OFF'}`);
              }
            } catch (e) { }
          }

          if (isPhysical && (mode === 'auto' || mode === 'magic' || mode === 'both')) {
            const sceneId = `switch_4gang_gang${epNum}_scene`;
            try {
              const card = this.homey.flow.getDeviceTriggerCard(sceneId);
              if (card) {
                await card.trigger(this, { action: value ? 'on' : 'off', gang: epNum, button: String(epNum) }, { gang: String(epNum), button: String(epNum), action: value ? 'on' : 'off' }).catch(() => {});
                this.log(`[BSEED-4G] [OK] Scene G${epNum} ${value ? 'on' : 'off'}`);
              }
            } catch (e) { }
          }
        }
      });
      this.log(`[BSEED-4G] EP${epNum} attr listener registered`);
    }

    // WHY(P2457): wired relay - no button.* listeners / virtual button tiles
    await this._stripPhantomButtonCaps();
  }

  _ensureOnOffClusters(zclNode) {
    try {
      const { Cluster } = require('zigbee-clusters');
      const OnOffCluster = Cluster.getCluster('onOff') || Cluster.getCluster(6);
      if (!OnOffCluster) {return;}

      for (const epNum of [1, 2, 3, 4]) {
        const ep = zclNode.endpoints[epNum];
        if (!ep) {continue;}
        if (!ep.clusters.onOff && !ep.clusters.genOnOff && !ep.clusters[6]) {
          ep.clusters.onOff = new OnOffCluster(ep);
        }
      }
    } catch (err) { }
  }

  async _removeGroupMemberships(zclNode) {
    for (const epNum of [1, 2, 3, 4]) {
      try {
        const ep = zclNode.endpoints[epNum];
        const g = ep?.clusters.groups || ep?.clusters.genGroups;
        if (typeof g?.removeAll === 'function') {await g.removeAll().catch(() => {});}
      } catch (err) { }
    }
  }

  async _bindAllEndpoints(zclNode) {
    for (const epNum of [1, 2, 3, 4]) {
      try {
        const ep = zclNode.endpoints[epNum];
        const onOff = ep?.clusters.onOff || ep?.clusters.genOnOff;
        if (onOff?.bind) {await onOff.bind().catch(() => {});}
        if (onOff?.configureReporting) {
          await onOff.configureReporting({
            onOff: { minInterval: 0, maxInterval: 300, minChange: 1 }
          }).catch(() => {});
        }
      } catch (err) { }
    }
  }

  onDeleted() {
    if (this._zclState?.timeout) {
      for (const epNum in this._zclState.timeout) {
        if (this._zclState.timeout[epNum]) {safeClearTimeout(this, this._zclState.timeout[epNum]);}
      }
    }
    Switch4GangOptionalMetering.stop(this).catch(() => {});
    super.onDeleted?.();
  }

  /** P3591: a gang changed - refresh the [EST] estimate immediately. */
  async safeSetCapabilityValue(capability, value, meta) {
    const r = await super.safeSetCapabilityValue(capability, value, meta);
    if (typeof capability === 'string' && /^onoff(\.|$)/.test(capability)) {
      Switch4GangOptionalMetering.onGangChanged(this);
    }
    return r;
  }
}

module.exports = Switch4GangDevice;
return module.exports;
});
