'use strict';
// P3389 lazy device class (P3389: body runs on first use; see lib/utils/LazyDeviceClass.js)
require('../../lib/utils/LazyDeviceClass').lazyDeviceClass(module, () => {
const { safeFlowCard } = require('../../lib/flow/FlowCardPresence');
const PhysicalButtonMixin = require('../../lib/mixins/PhysicalButtonMixin');
const VirtualButtonMixin = require('../../lib/mixins/VirtualButtonMixin');
"use strict";

const { ZigBeeDevice } = require('homey-zigbeedriver');
const UnifiedSwitchBase = require('../../lib/devices/UnifiedSwitchBase');
const { Cluster, debug, CLUSTER } = require("zigbee-clusters");
const TuyaWindowCoveringCluster = require("../../lib/TuyaWindowCoveringCluster");
const { mapValueRange } = require("../../lib/util/index");
const { trackCover } = require("../../lib/covers/CoverIdleSettle");

Cluster.addCluster(TuyaWindowCoveringCluster);

const UP_OPEN = "upOpen";
const DOWN_CLOSE = "downClose";
const REPORT_DEBOUNCER = 5000;

class curtain_module_2_gang extends UnifiedSwitchBase {
    invertPercentageLiftValue = false;

    constructor(...args) {
        super(...args);
        this._reportPercentageDebounce = null;
        this._reportDebounceEnabled = false;
    }

    async onNodeInit({ zclNode }) {
        await super.onNodeInit({ zclNode });

        this.printNode();

        const { subDeviceId } = this.getData();
        const endpoint = subDeviceId === "secondModule" ? 2 : 1;
    
        this.log("Device data: ", subDeviceId);
        this.log("Endpoint: ", endpoint);  

        this.registerCapability(
            "windowcoverings_set",
            CLUSTER.WINDOW_COVERING,
            {
                endpoint: endpoint,
                setParser: async (value) => {
                    // Refresh timer or set new timer to prevent reports from updating the dim slider directly
                    // when set command from Homey
                    if (this._reportPercentageDebounce) {
                        this._reportPercentageDebounce.refresh();
                    } else {
                        this._reportPercentageDebounce = this.homey.setTimeout(() => { if (this._destroyed) {return;} this._reportDebounceEnabled = false;
                                this._reportPercentageDebounce = null; }, REPORT_DEBOUNCER
                        );
                    }

                    // Used to check if reports are generated based on set command from Homey
                    this._reportDebounceEnabled = true;

                    // Override goToLiftPercentage to enforce blind to open/close completely
                    if (value === 0 || value === 1) {
                        this.debug(
                            `set -> \`windowcoverings_set\`: ${value} -> setParser -> ${
                                value === 1 ? UP_OPEN : DOWN_CLOSE
                            }`
                        );
                        const windowCoveringEndpoint =
                            endpoint ??
                            this.getClusterEndpoint(CLUSTER.WINDOW_COVERING);
                        if (windowCoveringEndpoint === null)
                            {throw new Error("missing_window_covering_cluster");}

                        const windowCoveringCommand =
                            value === 1 ? UP_OPEN : DOWN_CLOSE;
                        await this.zclNode.endpoints[
                            windowCoveringEndpoint
                        ].clusters.windowCovering[windowCoveringCommand]();

                        if (this._destroyed) {return null;}
                        await this.safeSetCapabilityValue(
                            "windowcoverings_set",
                            value
                        ).catch(() => {});
                        return null;
                    }

                    const mappedValue = mapValueRange(
                        0,
                        1,
                        0,
                        100,
                        this.invertPercentageLiftValue ? 1 - value : value
                    );
                    const gotToLiftPercentageCommand = {
                        // Round, otherwise might not be accepted by device
                        percentageLiftValue: Math.round(mappedValue),
                    };
                    this.debug(
                        `set -> \`windowcoverings_set\`: ${value} -> setParser -> goToLiftPercentage`,
                        gotToLiftPercentageCommand
                    );
                    // Send goToLiftPercentage command
                    return gotToLiftPercentageCommand;
                },
                reportParser: (value) => {
                    // Validate input
                    if (value < 0 || value > 100) {return null;}

                    // Parse input value
                    const parsedValue = mapValueRange(
                        0,
                        100,
                        0,
                        1,
                        this.invertPercentageLiftValue ? 100 - value : value
                    );
                    trackCover(this, 'position', parsedValue); // P3490: idle once the position settles

                    // Refresh timer if needed
                    if (this._reportPercentageDebounce) {
                        this._reportPercentageDebounce.refresh();
                    }

                    // If reports are not generated by set command from Homey update directly
                    if (!this._reportDebounceEnabled) {return parsedValue;}

                    // Return value
                    return null;
                },
            }
        );
        await this._configureStateCapability(this.getSetting("has_state"));

        const attrs = await this.zclNode.endpoints[endpoint].clusters.windowCovering
            .readAttributes(["calibrationTime", "motorReversal"])
            .catch((err) =>
                this.error("Error when reading settings from device", err)
            );

        if (attrs.calibrationTime) {
            await this.setSettings({ movetime: attrs.calibrationTime / 10 });
        }

        if (attrs.motorReversal) {
            this.setSettings({ reverse: attrs.motorReversal === "On" });
        }

        const moveOpen = safeFlowCard(this.homey, 'getActionCard', 'move_open_2gang');
        // WHY: listener is shared by all devices of this driver (last registration wins) - act on the Flow's device, not the registering one.
        moveOpen.registerRunListener(async (args, state) => {
            const dev = (args && args.device) || this;
            const ep = (dev.getData?.() || {}).subDeviceId === "secondModule" ? 2 : 1;
            await dev.zclNode.endpoints[ep].clusters.windowCovering[UP_OPEN]();
        });

        const moveClose = safeFlowCard(this.homey, 'getActionCard', 'move_close_2gang');
        moveClose.registerRunListener(async (args, state) => {
            const dev = (args && args.device) || this;
            const ep = (dev.getData?.() || {}).subDeviceId === "secondModule" ? 2 : 1;
            await dev.zclNode.endpoints[ep].clusters.windowCovering[
                DOWN_CLOSE
            ]();
        });
    }

    async onSettings({ oldSettings, newSettings, changedKeys }) {
        const { subDeviceId } = this.getData();
        const endpoint = subDeviceId === "secondModule" ? 2 : 1;
    
        this.log("Device data: ", subDeviceId);
        this.log("Endpoint: ", endpoint);

        try {
            if (changedKeys.includes("reverse")) {
                const motorReversed = newSettings["reverse"];
                await this.zclNode.endpoints[endpoint].clusters.windowCovering.writeAttributes(
                    { motorReversal: motorReversed ? "On" : "Off" }
                );

                if (this.motorReversed === "On") {
                    this.invertPercentageLiftValue = true;
                }
            }

            if (changedKeys.includes("calibration_mode")) {
                const calibrationMode = newSettings["calibration_mode"];
                await this.zclNode.endpoints[endpoint].clusters.windowCovering.writeAttributes(
                    { calibrationMode: calibrationMode ? "Start" : "End" }
                );
            }

            if (changedKeys.includes("movetime")) {
                const movetime = newSettings["movetime"];
                await this.zclNode.endpoints[endpoint].clusters.windowCovering.writeAttributes(
                    { calibrationTime: movetime * 10 }
                );
            }

            if (changedKeys.includes("has_state")) {
                await this._configureStateCapability(newSettings["has_state"]);
            }
        } catch (e) {
            this.error("Error during setting change", e);
        }
    }

    onDeleted() {
      super.onDeleted();
        this.log("Curtain Module removed");
    }

    async _configureStateCapability(hasState) {
        const key = "windowcoverings_state";

        if (hasState) {
            if (!this.hasCapability(key)) {
                await this.addCapability(key);
            }

            this.registerCapability(key, CLUSTER.WINDOW_COVERING, {
                report: "windowCoverStatus",
                reportParser: (val) => {
                    // P3490: unknown enum value used to return undefined -> capability write of
                    // undefined/null; null makes homey-zigbeedriver skip the write instead.
                    const st = {
                        Open: "up",
                        Stop: "idle",
                        Close: "down",
                    }[val];
                    if (!st) {return null;}
                    trackCover(this, 'state', st);
                    return st;
                },
                reportOpts: {
                    configureAttributeReporting: {
                        minInterval: 60, // Minimum interval (1 minute)
                        maxInterval: 21600, // Maximum interval (6 hours)
                        minChange: 1, // Report changes greater than 1%
                    },
                },
            });
        } else if (this.hasCapability(key)) {
            await this.removeCapability(key);
        }
    }
}

module.exports = curtain_module_2_gang;
return module.exports;
});
