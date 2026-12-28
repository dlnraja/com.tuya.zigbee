'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');
const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');
const { safeSetTimeout, safeClearTimeout } = require('../../lib/utils/safe-timers');
const { trackCover } = require('../../lib/covers/CoverIdleSettle');

/**
 * WallCurtainSwitchDevice - TS130F ZCL windowCovering (cluster 258)
 *
 * WHY P2275 / D011 (ZHA#5226 · Z2M TS130F invert_cover):
 * - Pourquoi: `_TZ3210_ol1uhvza`+TS130F reports inverted lift % and can stop mid-travel
 *   if Homey TX sends raw Homey 0-1 without invert.
 * - Comment: invert_position setting (+ auto for ol1uhvza) on TX goToLiftPercentage and RX attr.
 * - Pour qui: Homey cover tile users (master soak).
 * - Quand: onNodeInit + capability listeners + attr.currentPositionLiftPercentage.
 * - Contre quoi: one-way TX-only driver with no RX -> stuck UI / ~50% travel.
 *
 * D033: backlight via OnOff attr 0x5000 (TuyaOnOffExtCluster.backlightSwitch).
 */
class WallCurtainSwitchDevice extends PhysicalButtonMixin(VirtualButtonMixin(TuyaZigbeeDevice)) {

  get mainsPowered() { return true; }
  get gangCount() { return 1; }

  _mfr() {
    try {
      return String(
        this.getSetting?.('zb_manufacturer_name')
        || this.getData?.()?.manufacturerName
        || ''
      ).toLowerCase();
    } catch (_e) {
      return '';
    }
  }

  /**
   * Homey windowcoverings_set: 0=closed, 1=open.
   * ZCL currentPositionLiftPercentage: device-dependent; invert when needed.
   */
  _shouldInvertPosition() {
    // Couple default ON for ol1uhvza (ZHA#5226); checkbox enables invert for other TS130F.
    if (this._mfr().includes('ol1uhvza')) {return true;}
    return !!(typeof this.getSetting === 'function' && this.getSetting('invert_position'));
  }

  _toDevicePercent(homey01) {
    let pct = Math.round(Math.max(0, Math.min(1, Number(homey01) || 0)) * 100);
    if (this._shouldInvertPosition()) {pct = 100 - pct;}
    return pct;
  }

  _fromDevicePercent(devicePct) {
    let pct = Math.max(0, Math.min(100, Number(devicePct) || 0));
    if (this._shouldInvertPosition()) {pct = 100 - pct;}
    return pct / 100;
  }

  async onNodeInit({ zclNode }) {
    await this.removeCapability('measure_battery').catch(() => {});
    await this.removeCapability('alarm_battery').catch(() => {});
    this.log('[WallCurtain] Initializing (P2275 invert/RX)...');
    await super.onNodeInit({ zclNode });
    await this.initVirtualButtons();

    this._invertedPosition = this._shouldInvertPosition();
    if (this._invertedPosition) {
      this.log('[WallCurtain] position invert ON (setting or ol1uhvza couple)');
    }

    const ep = zclNode?.endpoints?.[1];
    const cover = ep?.clusters?.windowCovering
      || ep?.clusters?.closuresWindowCovering
      || ep?.clusters?.[258]
      || ep?.clusters?.['258'];

    if (this.hasCapability('windowcoverings_set')) {
      this.registerCapabilityListener('windowcoverings_set', async (value) => {
        if (!cover?.goToLiftPercentage) {return;}
        trackCover(this, 'command', value); // P3490
        const percentageLiftValue = this._toDevicePercent(value);
        this.log(`[WallCurtain] TX lift ${Math.round(value * 100)}% -> device ${percentageLiftValue}%`);
        return cover.goToLiftPercentage({ percentageLiftValue });
      });
    }

    if (this.hasCapability('windowcoverings_state')) {
      this.registerCapabilityListener('windowcoverings_state', async (value) => {
        if (!cover) {return;}
        trackCover(this, 'command', value); // P3490: idle again once the position settles
        switch (value) {
          case 'up': return cover.upOpen?.();
          case 'down': return cover.downClose?.();
          default: return cover.stop?.();
        }
      });
    }

    // RX: position reports (missing previously - root of stuck/mid-travel UI)
    if (cover?.on && this.hasCapability('windowcoverings_set')) {
      cover.on('attr.currentPositionLiftPercentage', async (v) => {
        try {
          const homey = this._fromDevicePercent(v);
          trackCover(this, 'position', homey); // P3490
          await this.safeSetCapabilityValue('windowcoverings_set', homey);
        } catch (_e) { /* noop */ }
      });
    }

    // Configure reporting + seed position
    safeSetTimeout(this, async () => {
      try {
        if (cover?.configureReporting) {
          await cover.configureReporting({
            currentPositionLiftPercentage: {
              minInterval: 1,
              maxInterval: 300,
              minChange: 1,
            },
          }).catch(() => {});
        }
        if (cover?.readAttributes) {
          const attrs = await cover.readAttributes(['currentPositionLiftPercentage']).catch(() => null);
          if (attrs?.currentPositionLiftPercentage != null && this.hasCapability('windowcoverings_set')) {
            await this.safeSetCapabilityValue(
              'windowcoverings_set',
              this._fromDevicePercent(attrs.currentPositionLiftPercentage),
            );
          }
        }
        await this._syncCoverCalibrationFromDevice(cover);
      } catch (_e) { /* sleepy-safe */ }
    }, 2000);

    this.log('[WallCurtain] Ready');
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
  // P3718: race a ZCL call against the global onSettings deadline so a silent
  // TS130F (or a stack ignoring opts.timeout) cannot hang the settings save.
  async _withCoverDeadline(promise, deadlineAt) {
    const remaining = deadlineAt ? deadlineAt - Date.now() : 0;
    if (!deadlineAt || remaining <= 0) {
      if (deadlineAt) {throw new Error('cover settings deadline exceeded');}
      return promise;
    }
    let timer = null;
    try {
      return await Promise.race([
        Promise.resolve(promise),
        new Promise((_resolve, reject) => {
          timer = safeSetTimeout(this, () => reject(new Error('cover settings deadline exceeded')), remaining);
          if (timer && typeof timer.unref === 'function') {timer.unref();}
          if (!this._coverDeadlineTimers) {this._coverDeadlineTimers = new Set();}
          this._coverDeadlineTimers.add(timer);
        }),
      ]);
    } finally {
      if (timer) {
        safeClearTimeout(this, timer);
        if (this._coverDeadlineTimers) {this._coverDeadlineTimers.delete(timer);}
      }
    }
  }

  async _writeCoverAttr(cover, attrName, namedValue, attrId, numericValue, deadlineAt) {
    if (!cover?.writeAttributes) {return false;}
    // P3714/P3718: bound the ZCL wait (per-attempt timeout + global deadline)
    // so a silent TS130F cannot keep onSettings pending until Homey shows a
    // settings error. Numeric keys are not valid attribute names in
    // zigbee-clusters (attributes are keyed by name), so the fallback retries
    // the named attribute with the numeric value.
    const attempt = async (attrs) => {
      const remaining = deadlineAt ? deadlineAt - Date.now() : 8000;
      if (remaining <= 0) {throw new Error('cover settings deadline exceeded');}
      const opts = { timeout: Math.min(8000, remaining) };
      return this._withCoverDeadline(cover.writeAttributes(attrs, opts), deadlineAt);
    };
    try {
      await attempt({ [attrName]: namedValue });
      return true;
    } catch (namedErr) {
      try {
        if (numericValue !== namedValue) {
          await attempt({ [attrName]: numericValue });
          return true;
        }
      } catch (_retryErr) { /* try numeric id next */ }
      try {
        await attempt({ [attrId]: numericValue });
        return true;
      } catch (numErr) {
        this.log(`[WallCurtain] ${attrName} (0x${attrId.toString(16)}) write skipped: ${numErr?.message || namedErr?.message}`);
        return false;
      }
    }
  }

  async _readCoverCalibrationTime(cover, deadlineAt) {
    if (!cover?.readAttributes) {return null;}
    try {
      const attrs = await this._withCoverDeadline(
        cover.readAttributes(['calibrationTime']), deadlineAt);
      const v = attrs && attrs.calibrationTime;
      return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
    } catch (_e) { return null; }
  }

  /**
   * P3718 (forum #2383 Seba _TZ3000_1dd0d5yi / TS130F): some firmwares only
   * accept calibrationTime (0xF003, tenths) inside calibration mode. Try the
   * direct write first; on failure (or read-back mismatch) run
   * calibrationMode Start -> calibrationTime -> calibrationMode End, then
   * read back and log accepted/rejected. Never throws.
   */
  async _writeMovetime(cover, tenths, clampedSec, deadlineAt) {
    const directOk = await this._writeCoverAttr(cover, 'calibrationTime', tenths, 0xF003, tenths, deadlineAt);
    let readBack = directOk ? await this._readCoverCalibrationTime(cover, deadlineAt) : null;
    if (directOk && (readBack === null || readBack === tenths)) {
      this.log(`[WallCurtain] calibrationTime accepted: ${tenths} (${clampedSec}s)${readBack === null ? ' (no read-back)' : ` read-back=${readBack}`}`);
      return true;
    }
    this.log(`[WallCurtain] calibrationTime direct write ${directOk ? `read-back mismatch (${readBack} != ${tenths})` : 'rejected'} - trying calibration sequence`);
    let seqOk = false;
    try {
      await this._writeCoverAttr(cover, 'calibrationMode', 'Start', 0xF001, 0, deadlineAt);
      seqOk = await this._writeCoverAttr(cover, 'calibrationTime', tenths, 0xF003, tenths, deadlineAt);
    } finally {
      await this._writeCoverAttr(cover, 'calibrationMode', 'End', 0xF001, 1, deadlineAt).catch(() => false);
    }
    readBack = await this._readCoverCalibrationTime(cover, deadlineAt);
    const accepted = seqOk && (readBack === null || readBack === tenths);
    this.log(`[WallCurtain] calibrationTime ${accepted ? 'accepted' : 'rejected'} after calibration sequence: wanted=${tenths} (${clampedSec}s) read-back=${readBack === null ? 'unavailable' : readBack}`);
    return accepted;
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
    // P3718: global ~10s deadline - a silent TS130F must not keep the Homey
    // settings save pending (forum #2383). Writes also check the deadline.
    const deadlineMs = Number(this._coverSettingsDeadlineMs) > 0
      ? Number(this._coverSettingsDeadlineMs) : 10000;
    const deadlineAt = Date.now() + deadlineMs;
    let timer = null;
    try {
      return await Promise.race([
        this._onSettingsP3714({ oldSettings, newSettings, changedKeys }, deadlineAt),
        new Promise((resolve) => {
          timer = safeSetTimeout(this, () => {
            this.log(`[WallCurtain] settings deadline (${deadlineMs}ms) reached - change kept locally`);
            resolve();
          }, deadlineMs);
          if (timer && typeof timer.unref === 'function') {timer.unref();}
        }),
      ]);
    } catch (err) {
      this.log(`[WallCurtain] settings change kept locally: ${err && err.message}`);
      return;
    } finally {
      if (timer) {safeClearTimeout(this, timer);}
      // Clear any inner write-deadline timers still armed on a hung write.
      if (this._coverDeadlineTimers) {
        for (const t of this._coverDeadlineTimers) {safeClearTimeout(this, t);}
        this._coverDeadlineTimers.clear();
      }
    }
  }

  async _onSettingsP3714({ oldSettings, newSettings, changedKeys }, deadlineAt) {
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
      const ok = await this._writeCoverAttr(cover, 'motorReversal', rev ? 'On' : 'Off', 0xF002, rev ? 1 : 0, deadlineAt);
      if (ok) {this.log(`[WallCurtain] motorReversal -> ${rev ? 'On' : 'Off'}`);}
    }

    // P3705: TS130F calibrationMode (0xF001 / 61441, enum8 Start=0 End=1)
    if (keys.includes('calibration_mode')) {
      const start = !!newSettings.calibration_mode;
      const ok = await this._writeCoverAttr(cover, 'calibrationMode', start ? 'Start' : 'End', 0xF001, start ? 0 : 1, deadlineAt);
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
        await this._writeMovetime(cover, tenths, clampedSec, deadlineAt);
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
          await this._withCoverDeadline(onOff.writeAttributes({ backlightSwitch: val }), deadlineAt).catch(() => {
            // Numeric attr id fallback when cluster schema lacks manufacturer attrs
            return this._withCoverDeadline(onOff.writeAttributes({ 0x5000: val }), deadlineAt).catch(() => false);
          });
          this.log(`[WallCurtain] backlight 0x5000 -> ${val}`);
        }
      } catch (err) {
        this.log(`[WallCurtain] backlight write failed: ${err.message}`);
      }
    }
  }

  async onDeleted() {
    this._destroyed = true;
    try {
      const cover = this._getWindowCoveringCluster();
      if (cover && typeof cover.removeAllListeners === 'function') {
        cover.removeAllListeners('attr.currentPositionLiftPercentage');
      }
    } catch (_e) { /* soft */ }
    if (typeof super.onDeleted === 'function') {await super.onDeleted();}
  }

}

module.exports = WallCurtainSwitchDevice;
return module.exports;
});
