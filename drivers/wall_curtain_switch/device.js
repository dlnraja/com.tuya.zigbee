'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');
const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');
const { safeSetTimeout } = require('../../lib/utils/safe-timers');
const { trackCover } = require('../../lib/covers/CoverIdleSettle');

/**
 * WallCurtainSwitchDevice - v5.13.6 Hardened Architecture
 */
class WallCurtainSwitchDevice extends PhysicalButtonMixin(VirtualButtonMixin(TuyaZigbeeDevice)) {

  get mainsPowered() { return true; }
  get gangCount() { return 1; }

  async onNodeInit({ zclNode }) {
    // Auto-fix: Remove battery capabilities for mains-powered devices
    await this.removeCapability('measure_battery').catch(() => {});
    await this.removeCapability('alarm_battery').catch(() => {});
    this.log('[WallCurtain] [GO] Initializing hardened driver...');
    await super.onNodeInit({ zclNode });
    await this.initVirtualButtons();

    // 1. Capability Listeners
    if (this.hasCapability('windowcoverings_set')) {
      this.registerCapabilityListener('windowcoverings_set', async (value) => {
        this.log(`[WallCurtain] Setting position: ${value}`);
        trackCover(this, 'command', value); // P3490
        const endpoint = this.zclNode.endpoints[1];
        if (endpoint?.clusters?.windowCovering) {
          return endpoint.clusters.windowCovering.goToLiftPercentage({
            percentageLiftValue: Math.round(value * 100)
          });
        }
      });
    }

    if (this.hasCapability('windowcoverings_state')) {
      this.registerCapabilityListener('windowcoverings_state', async (value) => {
        this.log(`[WallCurtain] Setting state: ${value}`);
        const endpoint = this.zclNode.endpoints[1];
        if (!endpoint?.clusters?.windowCovering) {return;}
        trackCover(this, 'command', value); // P3490: idle again after the travel budget

        switch (value) {
          case 'up': return endpoint.clusters.windowCovering.upOpen();
          case 'down': return endpoint.clusters.windowCovering.downClose();
          default: return endpoint.clusters.windowCovering.stop();
        }
      });
    }

    safeSetTimeout(this, async () => {
      try {
        await this._syncCoverCalibrationFromDevice(this._getWindowCoveringCluster(zclNode));
      } catch (_e) { /* sleepy-safe */ }
    }, 2000);

    this.log('[WallCurtain] [OK] Ready');
  }

  _getWindowCoveringCluster(zclNode = this.zclNode) {
    const ep = zclNode?.endpoints?.[1];
    return ep?.clusters?.windowCovering
      || ep?.clusters?.closuresWindowCovering
      || ep?.clusters?.[258]
      || ep?.clusters?.['258']
      || null;
  }

  /**
   * P3705 (forum #2383 Seba _TZ3000_1dd0d5yi / TS130F):
   * Write a Tuya WindowCoveringCluster (0x0102) attribute by name first, then numeric ID fallback.
   * Never throws on unsupported/read-only firmware attributes so Homey settings save cleanly.
   */
  async _writeCoverAttr(cover, attrName, namedValue, attrId, numericValue) {
    if (!cover?.writeAttributes) {return false;}
    // P3714: bound the ZCL wait so a silent TS130F cannot keep onSettings pending
    // until Homey shows a settings error. Numeric keys are not valid attribute
    // names in zigbee-clusters (attributes are keyed by name), so the fallback
    // retries the named attribute with the numeric value.
    const opts = { timeout: 8000 };
    try {
      await cover.writeAttributes({ [attrName]: namedValue }, opts);
      return true;
    } catch (namedErr) {
      try {
        if (numericValue !== namedValue) {
          await cover.writeAttributes({ [attrName]: numericValue }, opts);
          return true;
        }
      } catch (_retryErr) { /* try numeric id next */ }
      try {
        await cover.writeAttributes({ [attrId]: numericValue }, opts);
        return true;
      } catch (numErr) {
        this.log(`[WallCurtain] ${attrName} (0x${attrId.toString(16)}) write skipped: ${numErr?.message || namedErr?.message}`);
        return false;
      }
    }
  }

  async _syncCoverCalibrationFromDevice(cover) {
    if (!cover?.readAttributes) {return;}
    const attrs = await cover.readAttributes(['calibrationTime', 'motorReversal']).catch(() => null);
    if (!attrs || typeof attrs !== 'object') {return;}
    const updates = {};
    if (typeof attrs.calibrationTime === 'number' && Number.isFinite(attrs.calibrationTime)) {
      const sec = Math.round(attrs.calibrationTime) / 10;
      const recentUserMovetime = this._coverUserMovetimeAt && (Date.now() - this._coverUserMovetimeAt) < 20000;
      if (!recentUserMovetime && sec >= 3 && sec <= 900 && this.getSetting?.('movetime') !== sec) {
        updates.movetime = sec;
      }
    }
    if (typeof attrs.motorReversal !== 'undefined' && attrs.motorReversal !== null) {
      const rev = attrs.motorReversal === 'On' || attrs.motorReversal === 1 || attrs.motorReversal === true;
      if (this.getSetting?.('reverse') !== rev) {
        updates.reverse = rev;
      }
    }
    if (Object.keys(updates).length > 0 && typeof this.setSettings === 'function') {
      await this.setSettings(updates).catch(() => {});
    }
  }

  async _configureStateCapability(enable) {
    if (enable) {
      if (!this.hasCapability?.('windowcoverings_state') && typeof this.addCapability === 'function') {
        await this.addCapability('windowcoverings_state').catch(() => {});
      }
    }
    // P3705: when has_state is false, never add windowcoverings_state.
    // An existing capability is retained; capabilities are never removed.
  }

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    // WHY(P3718 / forum #2385): zigbee-clusters starts its response timeout only after
    // sendFrame completes. A queued or stalled send, or several sequential writes, could
    // still keep Homey's settings save pending. Bound the whole save; pending writes
    // continue in the background and their errors stay contained.
    let timer = null;
    try {
      const work = Promise.resolve().then(() => this._onSettingsP3714({ oldSettings, newSettings, changedKeys }));
      work.catch(() => { /* handled below or logged after deadline */ });
      const deadline = new Promise((resolve) => {
        timer = safeSetTimeout(this, () => {
          this.log('[WallCurtain] settings write still pending; saved locally');
          resolve();
        }, 10000);
      });
      return await Promise.race([work, deadline]);
    } catch (err) {
      this.log(`[WallCurtain] settings change kept locally: ${err && err.message}`);
      return;
    } finally {
      if (timer) {
        if (this.homey && typeof this.homey.clearTimeout === 'function') {
          try { this.homey.clearTimeout(timer); } catch (_e) { /* device destroyed */ }
        } else {
          require('../../lib/utils/nativeTimer').nativeClearTimeout(timer);
        }
      }
    }
  }

  async _onSettingsP3714({ oldSettings, newSettings, changedKeys }) {
    if (typeof super.onSettings === 'function') {
      await Promise.resolve(super.onSettings({ oldSettings, newSettings, changedKeys })).catch(() => {});
    }
    const keys = Array.isArray(changedKeys) ? changedKeys : [];
    const cover = this._getWindowCoveringCluster();

    if (keys.includes('invert_position')) {
      this._invertedPosition = !!newSettings.invert_position;
      this.log(`[WallCurtain] invert_position -> ${this._invertedPosition}`);
    }

    // P3705: TS130F motorReversal (0xF002 / 61442, enum8 Off=0 On=1)
    if (keys.includes('reverse')) {
      const rev = !!newSettings.reverse;
      const ok = await this._writeCoverAttr(cover, 'motorReversal', rev ? 'On' : 'Off', 0xF002, rev ? 1 : 0);
      if (ok) {this.log(`[WallCurtain] motorReversal -> ${rev ? 'On' : 'Off'}`);}
    }

    // P3705: TS130F calibrationMode (0xF001 / 61441, enum8 Start=0 End=1)
    if (keys.includes('calibration_mode')) {
      const start = !!newSettings.calibration_mode;
      const ok = await this._writeCoverAttr(cover, 'calibrationMode', start ? 'Start' : 'End', 0xF001, start ? 0 : 1);
      if (ok) {this.log(`[WallCurtain] calibrationMode -> ${start ? 'Start' : 'End'}`);}
      if (!start && cover?.readAttributes) {
        safeSetTimeout(this, () => {
          this._syncCoverCalibrationFromDevice(cover).catch(() => {});
        }, 1500);
      }
    }

    // P3705: TS130F calibrationTime (0xF003 / 61443, uint16 tenths of a second)
    // Z2M tuya.ts notes some TS130F firmwares treat 0xF003 as read-only (ea.STATE) outside calibration_mode;
    // _writeCoverAttr tries named+numeric write and logs without failing onSettings if firmware rejects it.
    if (keys.includes('movetime')) {
      this._coverUserMovetimeAt = Date.now();
      const rawSec = Number(newSettings.movetime);
      if (Number.isFinite(rawSec)) {
        const clampedSec = Math.max(3, Math.min(900, rawSec));
        const tenths = Math.round(clampedSec * 10);
        const ok = await this._writeCoverAttr(cover, 'calibrationTime', tenths, 0xF003, tenths);
        if (ok) {this.log(`[WallCurtain] calibrationTime -> ${tenths} (${clampedSec}s)`);}
      }
    }

    if (keys.includes('has_state')) {
      await this._configureStateCapability(!!newSettings.has_state);
    }

    // D033: TS130F backlight_switch attr 0x5000 on OnOff
    if (keys.includes('backlight_mode')) {
      try {
        const ep = this.zclNode?.endpoints?.[1];
        const onOff = ep?.clusters?.onOff;
        if (onOff?.writeAttributes) {
          const mode = newSettings.backlight_mode;
          const map = { off: 0, low: 1, high: 2, normal: 1, inverted: 2 };
          const val = map[String(mode)] ?? (mode ? 1 : 0);
          await onOff.writeAttributes({ backlightSwitch: val }).catch(() => {
            // Numeric attr id fallback when cluster schema lacks manufacturer attrs
            return onOff.writeAttributes({ 0x5000: val }).catch(() => false);
          });
          this.log(`[WallCurtain] backlight 0x5000 -> ${val}`);
        }
      } catch (err) {
        this.log(`[WallCurtain] backlight write failed: ${err.message}`);
      }
    }
  }

}

module.exports = WallCurtainSwitchDevice;
return module.exports;
});
