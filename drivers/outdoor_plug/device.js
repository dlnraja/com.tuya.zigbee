'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {

const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
const { CLUSTER } = require('zigbee-clusters');

const ONOFF_POLL_BASE_MS = 60 * 1000;
const ONOFF_POLL_MAX_MS = 30 * 60 * 1000;

class outdoorplug extends TuyaZigbeeDevice {

  async onNodeInit({ zclNode }) {
    await super.onNodeInit({ zclNode }).catch(() => {});

    this.printNode();

    this.registerCapability('onoff', CLUSTER.ON_OFF, {
      getOpts: {
        getOnStart: true,
        getOnOnline: true,
      },
    });

    this._startOnOffPoll(zclNode);

    const basic = zclNode?.endpoints?.[1]?.clusters?.basic;
    if (basic?.readAttributes) {
      await basic.readAttributes(['manufacturerName', 'zclVersion', 'appVersion', 'modelId', 'powerSource', 'attributeReportingStatus'])
        .catch((err) => {
          this.error('Error when reading device attributes ', err);
        });
    }
  }

  // WHY(P3692 / diag a721bd7b): unbounded 15 s onOff polling flooded unreachable plugs
  // forever (5760 TX/day per unplugged plug). Bounded exponential backoff (2/4/8/16 min,
  // capped at 30 min) resets immediately on a successful read or incoming attr.onOff.
  _startOnOffPoll(zclNode) {
    this._stopOnOffPoll();
    const onOff = zclNode?.endpoints?.[1]?.clusters?.onOff || zclNode?.endpoints?.[1]?.clusters?.genOnOff;
    if (!onOff?.readAttributes) {return;}

    this._onOffPollFailures = 0;
    this._onOffPollNextAt = 0;
    this._onOffPollWarnCount = 0;

    if (typeof onOff.on === 'function' && !this._onOffAttrResetWired) {
      this._onOffAttrResetWired = true;
      onOff.on('attr.onOff', () => {
        this._recordOnOffPollOutcome(true);
      });
    }

    if (!this.homey?.setInterval) {return;}
    this._onOffPollTimer = this.homey.setInterval(async () => {
      if (this._destroyed) {return;}
      if (Date.now() < (this._onOffPollNextAt || 0)) {return;}
      try {
        const data = await onOff.readAttributes(['onOff']);
        if (data && typeof data.onOff === 'boolean') {
          const setter = this.safeSetCapabilityValue
            ? this.safeSetCapabilityValue('onoff', data.onOff)
            : this.setCapabilityValue('onoff', data.onOff);
          await Promise.resolve(setter).catch(() => {});
          this._recordOnOffPollOutcome(true);
          return;
        }
      } catch (err) {
        if ((this._onOffPollWarnCount || 0) < 3) {
          this._onOffPollWarnCount = (this._onOffPollWarnCount || 0) + 1;
          this.log(`[OUTDOOR_PLUG] onOff poll failed (${this._onOffPollWarnCount}/3): ${err && err.message ? err.message : err}`);
        }
      }
      this._recordOnOffPollOutcome(false);
    }, ONOFF_POLL_BASE_MS);
  }

  _recordOnOffPollOutcome(ok) {
    if (ok) {
      this._onOffPollFailures = 0;
      this._onOffPollNextAt = 0;
      return;
    }
    this._onOffPollFailures = (this._onOffPollFailures || 0) + 1;
    const delay = Math.min(ONOFF_POLL_BASE_MS * Math.pow(2, this._onOffPollFailures), ONOFF_POLL_MAX_MS);
    this._onOffPollNextAt = Date.now() + delay;
  }

  _stopOnOffPoll() {
    if (this._onOffPollTimer) {
      this.homey?.clearInterval?.(this._onOffPollTimer);
      this._onOffPollTimer = null;
    }
  }

  onDeleted() {
    this._stopOnOffPoll();
    super.onDeleted();
    this.log('Outdoor plug removed');
  }

}

module.exports = outdoorplug;
return module.exports;
});
