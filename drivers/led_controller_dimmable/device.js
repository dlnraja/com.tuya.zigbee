'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const { CLUSTERS } = require('../../lib/constants/ZigbeeConstants.js');
const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
const { safeSetTimeout, safeClearTimeout } = require('../../lib/utils/safe-timers');

// P3652 (GH#773 TS0501B): bound ZCL waits well below Homey 10000ms UI popup,
// debounce rapid slider drags, and cap total fallback budget under 7500ms.
const ZCL_CMD_TIMEOUT_MS = 3500;
const DIM_TOTAL_BUDGET_MS = 7200;
const DIM_DEBOUNCE_MS = 300;

// Tuya DP IDs for LED dimmers
const TUYA_DP = {
  ON_OFF: 1,
  BRIGHTNESS: 2,
  MIN_BRIGHTNESS: 3,
  MODE: 4,
  COUNTDOWN: 7
};

/**
 * LED Controller Dimmable (Single Channel) - P127: TuyaZigbeeDevice + safe-timers
 * Multi-path dim: Tuya DP -> ZCL levelControl -> writeAttributes -> throw.
 * Fixes Issue #83: WoodUpp LED Driver
 */
class LEDControllerDimmableDevice extends TuyaZigbeeDevice {

  get mainsPowered() { return true; }

  async onNodeInit({ zclNode }) {
    await super.onNodeInit({ zclNode });
    if (this._ledControllerInited) { return; }
    this._ledControllerInited = true;

    this.zclNode = zclNode;
    this.log('[LED] LED CONTROLLER DIMMABLE - P127 TuyaZigbeeDevice');

    if (this.hasCapability('measure_battery')) {
      await this.removeCapability('measure_battery').catch(() => {});
    }
    if (!this.hasCapability('onoff')) { await this.addCapability('onoff').catch(() => {}); }
    if (!this.hasCapability('dim')) { await this.addCapability('dim').catch(() => {}); }

    const endpoint = zclNode.endpoints[1];
    this._onOffCluster = endpoint?.clusters?.onOff;
    this._levelCluster = endpoint?.clusters?.levelControl;
    this._tuyaCluster = endpoint?.clusters?.tuya || endpoint?.clusters?.[CLUSTERS.TUYA_EF00];

    this.log(`[LED] onOff=${!!this._onOffCluster} level=${!!this._levelCluster} tuya=${!!this._tuyaCluster}`);

    const settings = this.getSettings() || {};
    const store = this.getStore() || {};
    this.log(`[LED] Model: ${settings.zb_model_id || store.modelId || 'unknown'}`);
    this._ledModelId = String(settings.zb_model_id || store.modelId || '').toUpperCase();
    this.log(`[LED] Manufacturer: ${settings.zb_manufacturer_name || store.manufacturerName || 'unknown'}`);

    await this._setupTuyaListener();
    this._setupAttributeListeners();
    this._registerCapabilityListeners();
    await this._readInitialValues();
    this.log('[LED] Initialization complete');
  }

  async _setupTuyaListener() {
    try {
      const endpoint = this.zclNode.endpoints[1];
      if (!endpoint) { return; }
      const tuyaCluster = endpoint.clusters['tuya'] || endpoint.clusters[CLUSTERS.TUYA_EF00];
      if (tuyaCluster) {
        this._tuyaCluster = tuyaCluster;
        this.log('[LED] Tuya cluster found, setting up DP listener...');
        tuyaCluster.on('response', this._onTuyaResponse.bind(this));
        tuyaCluster.on('datapoint', this._onTuyaDatapoint.bind(this));
        tuyaCluster.on('reporting', this._onTuyaDatapoint.bind(this));
      }
    } catch (err) {
      this.log(`[LED] Tuya setup error (non-fatal): ${err.message}`);
    }
  }

  _onTuyaResponse(data) {
    this.log(`[LED] Tuya response: ${JSON.stringify(data)}`);
  }

  _onTuyaDatapoint(data) {
    this.log(`[LED] Tuya DP received: ${JSON.stringify(data)}`);
    if (data && data.dp !== undefined) {
      const dp = data.dp;
      const value = data.value;
      if (dp === TUYA_DP.ON_OFF) {
        this.safeSetCapabilityValue('onoff', !!value).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
      } else if (dp === TUYA_DP.BRIGHTNESS) {
        const dim = Math.max(0, Math.min(1, Number(value) / 1000));
        this.safeSetCapabilityValue('dim', parseFloat(dim)).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
      }
    }
  }

  _setupAttributeListeners() {
    if (this._onOffCluster) {
      this._onOffCluster.on('attr.onOff', (value) => {
        this.log(`[LED] onOff attribute changed: ${value}`);
        this.safeSetCapabilityValue('onoff', !!value).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
      });
    }
    if (this._levelCluster) {
      this._levelCluster.on('attr.currentLevel', (value) => {
        const dim = Math.max(0, Math.min(1, Number(value) / 254));
        this.log(`[LED] currentLevel: ${value} -> dim=${dim}`);
        this.safeSetCapabilityValue('dim', parseFloat(dim)).catch(this._boundError || ((e) => { try { this.error(e); } catch (_) {} }));
      });
    }
  }

  _isTimeoutError(err) {
    if (!err) { return false; }
    if (err.code === 'ZCL_TIMEOUT') { return true; }
    return /timeout/i.test(String(err.message || ''));
  }

  _runWithTimeout(fn, timeoutMs, label) {
    const ms = Math.max(50, Number(timeoutMs) || ZCL_CMD_TIMEOUT_MS);
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      // WHY(P3659): keep timeout timer ref'd until .finally() clears it; unref() drains
      // Node 22 node:test event loop before the awaited Promise settles.
      timer = safeSetTimeout(this, () => {
        const err = new Error(`Timeout after ${ms}ms (${label})`);
        err.code = 'ZCL_TIMEOUT';
        reject(err);
      }, ms);
    });
    const workPromise = Promise.resolve().then(() => fn());
    workPromise.catch(() => {});
    return Promise.race([workPromise, timeoutPromise]).finally(() => {
      safeClearTimeout(this, timer);
    });
  }

  _clearDimDebounce() {
    if (this._dimDebounceTimer) {
      safeClearTimeout(this, this._dimDebounceTimer);
      this._dimDebounceTimer = null;
    }
    if (this._dimDebounceResolve) {
      const resolvePrev = this._dimDebounceResolve;
      this._dimDebounceResolve = null;
      resolvePrev();
    }
  }

  _scheduleDim(value) {
    const debounceMs = this._dimDebounceMs !== undefined ? Number(this._dimDebounceMs) : DIM_DEBOUNCE_MS;
    if (!(debounceMs > 0)) {
      return this._executeDim(value);
    }
    this._clearDimDebounce();
    return new Promise((resolve, reject) => {
      this._dimDebounceResolve = resolve;
      // WHY(P3659): keep debounce timer ref'd (cleared on next drag, fire, or onDeleted);
      // unref() drains Node 22 node:test event loop before the awaited Promise settles.
      const timer = safeSetTimeout(this, () => {
        this._dimDebounceTimer = null;
        this._dimDebounceResolve = null;
        if (this._destroyed) {
          resolve();
          return;
        }
        this._executeDim(value).then(resolve, reject);
      }, debounceMs);
      this._dimDebounceTimer = timer;
    });
  }

  _registerCapabilityListeners() {
    this.registerCapabilityListener('onoff', async (value) => {
      this.log(`[LED] Setting onoff: ${value}`);
      // WHY(P3651, diag 2026-12-20 TS0501B): mark software command so PhysicalButtonMixin
      // does not fire ghost physical button flows or scene-mode wake re-apply.
      if (typeof this.markAppCommand === 'function') { this.markAppCommand(1, !!value); }
      const zclTimeout = Number(this._zclCmdTimeoutMs) > 0 ? Number(this._zclCmdTimeoutMs) : ZCL_CMD_TIMEOUT_MS;
      const modelId = String(this._ledModelId || '').toUpperCase();
      const isZclLight = !modelId.startsWith('TS0601');
      if (this._onOffCluster) {
        try {
          await this._runWithTimeout(
            () => value
              ? this._onOffCluster.setOn({}, { timeout: zclTimeout })
              : this._onOffCluster.setOff({}, { timeout: zclTimeout }),
            zclTimeout,
            value ? 'setOn' : 'setOff'
          );
          this.log('[LED] onoff via ZCL');
          return;
        } catch (err) {
          this.log(`[LED] ZCL onoff failed: ${err.message}`);
          // WHY(P3652, GH#773 / Z2M #27686 TS0501B): dimmer executes physically in ~60ms but
          // drops/delays ZCL DefaultResponse. Send one non-blocking fallback instead of hitting
          // Homey 10000ms UI timeout or falling through to inert 0xEF00 Tuya DP writes.
          if (isZclLight && this._isTimeoutError(err)) {
            await this._runWithTimeout(
              () => value
                ? this._onOffCluster.setOn({}, { waitForResponse: false })
                : this._onOffCluster.setOff({}, { waitForResponse: false }),
              Math.min(1500, zclTimeout),
              value ? 'setOn:noResp' : 'setOff:noResp'
            );
            this.log('[LED] onoff ZCL timed out -> sent non-blocking fallback (waitForResponse: false)');
            return;
          }
        }
      }
      if (this._tuyaCluster) {
        await this._sendTuyaDP(TUYA_DP.ON_OFF, !!value, 'bool');
        this.log('[LED] onoff via Tuya DP1');
        return;
      }
      throw new Error('No onOff cluster or Tuya DP available');
    });

    this.registerCapabilityListener('dim', (value) => this._scheduleDim(value));
  }

  _buildTuyaDimStrategies(value, level, tuyaBrightness) {
    if (!this._tuyaCluster) { return []; }
    return [
      {
        name: 'TUYA DP2 brightness (0-1000)',
        kind: 'tuya',
        fn: async () => { await this._sendTuyaDP(TUYA_DP.BRIGHTNESS, tuyaBrightness, 'value'); }
      },
      {
        name: 'TUYA DP2 brightness (0-255)',
        kind: 'tuya',
        fn: async () => { await this._sendTuyaDP(TUYA_DP.BRIGHTNESS, level, 'value'); }
      },
      {
        name: 'TUYA DP1 on + DP2 brightness',
        kind: 'tuya',
        fn: async () => {
          if (value > 0) {
            await this._sendTuyaDP(TUYA_DP.ON_OFF, true, 'bool');
            await new Promise((r) => safeSetTimeout(this, r, 100));
            if (this._destroyed) { return; }
          }
          await this._sendTuyaDP(TUYA_DP.BRIGHTNESS, tuyaBrightness, 'value');
        }
      }
    ];
  }

  _buildZclDimStrategies(value, level) {
    if (!this._levelCluster) { return []; }
    const zclStrategies = [];
    if (typeof this._levelCluster.moveToLevelWithOnOff === 'function') {
      zclStrategies.push(
        {
          name: 'moveToLevelWithOnOff (t=0)',
          kind: 'zcl',
          fn: (t) => this._levelCluster.moveToLevelWithOnOff({ level, transitionTime: 0 }, { timeout: t }),
          noResponseFn: () => this._levelCluster.moveToLevelWithOnOff({ level, transitionTime: 0 }, { waitForResponse: false })
        },
        {
          name: 'moveToLevelWithOnOff (t=10)',
          kind: 'zcl',
          fn: (t) => this._levelCluster.moveToLevelWithOnOff({ level, transitionTime: 10 }, { timeout: t }),
          noResponseFn: () => this._levelCluster.moveToLevelWithOnOff({ level, transitionTime: 10 }, { waitForResponse: false })
        }
      );
    }
    if (typeof this._levelCluster.moveToLevel === 'function') {
      zclStrategies.push(
        {
          name: 'moveToLevel (t=0)',
          kind: 'zcl',
          fn: (t) => this._levelCluster.moveToLevel({ level, transitionTime: 0 }, { timeout: t }),
          noResponseFn: () => this._levelCluster.moveToLevel({ level, transitionTime: 0 }, { waitForResponse: false })
        },
        {
          name: 'moveToLevel (t=10)',
          kind: 'zcl',
          fn: (t) => this._levelCluster.moveToLevel({ level, transitionTime: 10 }, { timeout: t }),
          noResponseFn: () => this._levelCluster.moveToLevel({ level, transitionTime: 10 }, { waitForResponse: false })
        }
      );
    }
    if (typeof this._levelCluster.writeAttributes === 'function') {
      zclStrategies.push({
        name: 'writeAttributes(currentLevel)',
        kind: 'zcl',
        fn: (t) => this._levelCluster.writeAttributes({ currentLevel: level }, { timeout: t })
      });
    }
    if (typeof this._levelCluster.moveToLevel === 'function') {
      zclStrategies.push({
        name: 'setOn + moveToLevel',
        kind: 'zcl',
        fn: async (t) => {
          if (value > 0 && this._onOffCluster) {
            await this._onOffCluster.setOn({}, { timeout: t });
            await new Promise((r) => safeSetTimeout(this, r, 200));
            if (this._destroyed) { return; }
          }
          await this._levelCluster.moveToLevel({ level, transitionTime: 10 }, { timeout: t });
        },
        noResponseFn: () => this._levelCluster.moveToLevel({ level, transitionTime: 10 }, { waitForResponse: false })
      });
    }
    return zclStrategies;
  }

  async _tryNoResponseDimFallback(strategy, level, budgetMs, startedAt) {
    const noRespFn = strategy.noResponseFn
      || (() => this._levelCluster.moveToLevelWithOnOff?.({ level, transitionTime: 0 }, { waitForResponse: false }));
    const fbRemaining = budgetMs - (Date.now() - startedAt);
    const fbTimeout = Math.min(1500, Math.max(250, fbRemaining));
    try {
      await this._runWithTimeout(noRespFn, fbTimeout, `${strategy.name}:noResp`);
      this.log(`[LED] ${strategy.name} timed out -> sent non-blocking fallback (waitForResponse: false)`);
      this._workingDimStrategy = strategy.name;
      return `${strategy.name} (noResp)`;
    } catch (fbErr) {
      this.log(`[LED] Non-blocking fallback failed: ${fbErr.message}`);
      return null;
    }
  }

  async _executeDim(value) {
    this.log(`[LED] DIM COMMAND: ${Math.round(value * 100)}%`);
    if (typeof this.markAppCommand === 'function') { this.markAppCommand(1, value > 0); }
    const level = Math.max(1, Math.min(254, Math.round(value * 254)));
    const tuyaBrightness = Math.max(10, Math.min(1000, Math.round(value * 1000)));
    this.log(`[LED] Target: ZCL=${level} Tuya=${tuyaBrightness}`);

    const zclTimeout = Number(this._zclCmdTimeoutMs) > 0 ? Number(this._zclCmdTimeoutMs) : ZCL_CMD_TIMEOUT_MS;
    const budgetMs = Number(this._dimBudgetMs) > 0 ? Number(this._dimBudgetMs) : DIM_TOTAL_BUDGET_MS;
    const startedAt = Date.now();

    const tuyaStrategies = this._buildTuyaDimStrategies(value, level, tuyaBrightness);
    const zclStrategies = this._buildZclDimStrategies(value, level);

    // WHY(P3603, GH#773 TS0501B _TZ3210_f8dqbuze / _TZ3210_4zinq6io): TS05xx LED controllers are ZCL lights that
    // also expose an inert 0xEF00 cluster. ZCL first whenever levelControl exists and model is not pure TS0601.
    const modelId = String(this._ledModelId || '').toUpperCase();
    const zclFirst = zclStrategies.length > 0 && !modelId.startsWith('TS0601');
    const strategies = zclFirst ? zclStrategies.concat(tuyaStrategies) : tuyaStrategies.concat(zclStrategies);

    // P3652: reuse the last known-working strategy first to avoid wasting seconds probing failed paths.
    if (this._workingDimStrategy) {
      const idx = strategies.findIndex((s) => s.name === this._workingDimStrategy);
      if (idx > 0) {
        const [cached] = strategies.splice(idx, 1);
        strategies.unshift(cached);
      }
    }
    this.log(`[LED] dim order: ${zclFirst ? 'ZCL first' : 'Tuya DP first'} (model=${modelId || 'unknown'}${this._workingDimStrategy ? `, cached=${this._workingDimStrategy}` : ''})`);

    let successStrategy = null;
    for (const strategy of strategies) {
      const remaining = budgetMs - (Date.now() - startedAt);
      if (remaining <= 200) {
        this.log(`[LED] Dim fallback budget (${budgetMs}ms) reached, stopping`);
        break;
      }
      const stepTimeout = Math.min(zclTimeout, Math.max(250, remaining));
      try {
        this.log(`[LED] Trying: ${strategy.name}...`);
        await this._runWithTimeout(() => strategy.fn(stepTimeout), stepTimeout, strategy.name);
        this.log(`[LED] SUCCESS via ${strategy.name}`);
        successStrategy = strategy.name;
        this._workingDimStrategy = strategy.name;
        break;
      } catch (err) {
        this.log(`[LED] ${strategy.name} failed: ${err.message}`);
        // WHY(P3652, GH#773 / Z2M #27686 TS0501B): on ZCL timeout, send ONE non-blocking fallback
        // instead of cascading through remaining ZCL strategies or inert 0xEF00 Tuya DP writes.
        if (zclFirst && strategy.kind === 'zcl' && this._isTimeoutError(err)) {
          successStrategy = await this._tryNoResponseDimFallback(strategy, level, budgetMs, startedAt);
          break;
        }
      }
    }
    if (!successStrategy) {
      this.error('[LED] ALL dimming strategies failed!');
      throw new Error('All dimming strategies failed');
    }
  }

  async _sendTuyaDP(dp, value, dataType = 'value') {
    this.log(`[LED] Sending Tuya DP${dp} = ${value} (type: ${dataType})`);
    if (!this._tuyaCluster) { throw new Error('No Tuya cluster'); }
    try {
      if (typeof this._tuyaCluster.datapoint === 'function') {
        // WHY(P2711 follow-up): full datapoint args; legacy value/dataType keys are refused by zigbee-clusters.
        await require('../../lib/helpers/UniversalDriverInit').sendStructuredDatapoint(this._tuyaCluster, dp, value, dataType);
        return;
      }
      if (typeof this._tuyaCluster.setDatapoint === 'function') {
        await this._tuyaCluster.setDatapoint(dp, value, dataType);
        return;
      }
      if (typeof this.writeDataPoint === 'function') {
        await this.writeDataPoint(dp, value);
        return;
      }
      const seqNum = this._tuyaSeqNum = ((this._tuyaSeqNum || 0) + 1) % 65536;
      const payload = this._buildTuyaPayload(dp, value, dataType, seqNum);
      if (typeof this._tuyaCluster.writeData === 'function') {
        await this._tuyaCluster.writeData(payload);
        return;
      }
      throw new Error('No method to send Tuya DP');
    } catch (err) {
      this.log(`[LED] Tuya DP error: ${err.message}`);
      throw err;
    }
  }

  _buildTuyaPayload(dp, value, dataType, seqNum) {
    let typeId, data;
    if (dataType === 'bool') {
      typeId = 0x01;
      data = Buffer.from([value ? 1 : 0]);
    } else if (dataType === 'enum') {
      typeId = 0x04;
      data = Buffer.from([value]);
    } else {
      typeId = 0x02;
      data = Buffer.alloc(4);
      data.writeUInt32BE(value, 0);
    }
    const payload = Buffer.alloc(6 + data.length);
    payload.writeUInt16BE(seqNum, 0);
    payload.writeUInt8(dp, 2);
    payload.writeUInt8(typeId, 3);
    payload.writeUInt16BE(data.length, 4);
    data.copy(payload, 6);
    return payload;
  }

  async _readInitialValues() {
    try {
      if (this._onOffCluster) {
        const onOffAttrs = await this._onOffCluster.readAttributes(['onOff']).catch(() => ({}));
        if (onOffAttrs.onOff !== undefined) {
          await this.safeSetCapabilityValue('onoff', !!onOffAttrs.onOff).catch(() => {});
        }
      }
      if (this._levelCluster) {
        const levelAttrs = await this._levelCluster.readAttributes(['currentLevel']).catch(() => ({}));
        if (levelAttrs.currentLevel !== undefined) {
          const dim = Math.max(0, Math.min(1, Number(levelAttrs.currentLevel) / 254));
          await this.safeSetCapabilityValue('dim', parseFloat(dim)).catch(() => {});
        }
      }
    } catch (err) {
      this.log(`[LED] Could not read initial values: ${err.message}`);
    }
  }

  async onDeleted() {
    this._destroyed = true;
    this._clearDimDebounce();
    await super.onDeleted();
    this.log('Device deleted, cleaning up');
  }
}

module.exports = LEDControllerDimmableDevice;
return module.exports;
});
