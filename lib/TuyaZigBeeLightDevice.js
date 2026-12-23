'use strict';

const TuyaZigbeeDevice = require('./tuya/TuyaZigbeeDevice');
const { CLUSTER, Cluster } = require('zigbee-clusters');
const TuyaColorControlCluster = require('./TuyaColorControlCluster');
const { onOffWithDimReadback } = require('./zigbee/ZigbeeLibBackports');

Cluster.addCluster(TuyaColorControlCluster);

const {
    calculateLevelControlTransitionTime,
    calculateColorControlTransitionTime,
    wrapAsyncWithRetry,
    wait
} = require('./util/index');

const MAX_HUE = 254;
const MAX_DIM = 254;
const MAX_SATURATION = 254;
const MAX_COLORTEMPERATURE = 254;
const ONOFF_CMD_TIMEOUT_MS = 2500;
const ONOFF_SUPERSEDE_GRACE_MS = 600;
// Homey light_temperature is normalised 0..1; non-finite passes through untouched
const clamp01 = (v) => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : v;


const onoffCapabilityDefinition = {
    capabilityId: 'onoff',
    cluster: CLUSTER.ON_OFF,
    userOpts: {
        getOpts: {
            getOnStart: true,
            getOnOnline: true // When the light is powered off, and powered on again it often issues
            // an end device announce, this is a good moment to update the capability value in Homey
        }
    }
};

const dimCapabilityDefinition = {
    capabilityId: 'dim',
    cluster: CLUSTER.LEVEL_CONTROL,
    userOpts: {
        getOpts: {
            getOnStart: true,
            getOnOnline: true // When the light is powered off, and powered on again it often issues
            // an end device announce, this is a good moment to update the capability value in Homey
        }
    }
};

const lightHueCapabilityDefinition = {
    capabilityId: 'light_hue',
    cluster: CLUSTER.COLOR_CONTROL
};

const lightSaturationCapabilityDefinition = {
    capabilityId: 'light_saturation',
    cluster: CLUSTER.COLOR_CONTROL
};

const lightTemperatureCapabilityDefinition = {
    capabilityId: 'light_temperature',
    cluster: CLUSTER.COLOR_CONTROL,
    userOpts: {
        set: 'moveToColorTemperature',
        setParser(value, opts2 = {}) {
            value = require('./quirks/FirmwareQuirks').mapColorTemperature(this, clamp01(value));
            const colorTemperature = Math.round(value * MAX_COLORTEMPERATURE);
            return {
                colorTemperature,
                transitionTime: calculateColorControlTransitionTime(opts2)
            };
        },
        get: 'colorTemperatureMireds',
        getOpts: {
            getOnStart: true,
            getOnOnline: true
        },
        report: 'colorTemperatureMireds',
        reportParser(value) {
            // WHY(P2790): invert_color_temperature firmware quirk (pair-scoped, opt-in)
            // Spec 006 (#1502-class): firmwares report mireds > 254 (e.g. 255, 370, 500) -> keep Homey 0..1
            return require('./quirks/FirmwareQuirks').mapColorTemperature(this, clamp01(1 - (value / MAX_COLORTEMPERATURE)));
        }
    }
};

const lightModeCapabilityDefinition = {
    capabilityId: 'light_mode',
    cluster: CLUSTER.COLOR_CONTROL,
    userOpts: {
        set: 'moveToColorTemperature',
        async setParser(lightMode, opts = {}) {
            const colorControlEndpoint = this.getClusterEndpoint(CLUSTER.COLOR_CONTROL);
            if (colorControlEndpoint === null) {throw new Error('missing_color_control_cluster');}
            const colorControlCluster = this.zclNode.endpoints[colorControlEndpoint].clusters.colorControl;
            switch (lightMode) {
                case 'temperature': {
                    const currentTemperature = this.getCapabilityValue('light_temperature');
                    const temperature = require('./quirks/FirmwareQuirks').mapColorTemperature(this, typeof currentTemperature === 'number' ? currentTemperature : 1);
                    const colorTemperature = Math.round(
                        MAX_COLORTEMPERATURE - (temperature * MAX_COLORTEMPERATURE)
                    );
                    const moveToColorTemperatureCommand = {
                        colorTemperature,
                        transitionTime: calculateColorControlTransitionTime(opts),
                    };

                    this.debug('set -> `light_mode`: \'temperature\' -> setParser -> tuyaRgbMode', { enable: 0 });
                    await colorControlCluster.tuyaRgbMode({ enable: 0 });

                    this.debug('set -> `light_mode`: \'temperature\' -> setParser -> moveToColorTemperature', moveToColorTemperatureCommand);
                    await colorControlCluster.moveToColorTemperature(moveToColorTemperatureCommand);
                    return null;
                }
                case 'color': {
                    const lightHue = this.getCapabilityValue('light_hue');
                    const lightSaturation = this.getCapabilityValue('light_saturation');
                    const lightValue = this.getCapabilityValue('dim');
                    const moveToHueAndSaturation = {
                        hue: Math.round(lightHue * MAX_HUE),
                        saturation: Math.round(lightSaturation * MAX_SATURATION),
                        transitionTime: calculateColorControlTransitionTime(opts),
                        value: Math.round(lightValue * MAX_DIM)
                    };

                    this.debug('set -> `light_mode`: \'color\' -> setParser -> tuyaRgbMode', { enable: 1 });
                    await colorControlCluster.tuyaRgbMode({ enable: 1 });

                    this.debug('set -> `light_mode`: \'color\' -> setParser -> moveToHueAndSaturation', moveToHueAndSaturation);
                    await colorControlCluster.moveToHueAndSaturation(moveToHueAndSaturation);
                    return null;
                }
                default:
                    return null;
            }
        },
        get: 'colorMode',
        getOpts: {
            getOnStart: true,
            getOnOnline: true,
        },
        report: 'colorMode',
        async reportParser(colorMode) {
            switch (colorMode) {
                case 'currentHueAndCurrentSaturation':
                case 'currentXAndCurrentY': {
                    this.debug(`\`light_mode\` -> reportParser -> colorMode: ${colorMode} -> parsed: 'color'`);
                    return 'color';
                }
                default:
                    this.debug(`\`light_mode\` -> reportParser -> colorMode: ${colorMode} -> parsed: 'temperature'`);
                    return 'temperature';
            }
        },
    }
};


class TuyaZigBeeLightDevice extends TuyaZigbeeDevice {

    constructor(...args) {
        super(...args);
        // P104: elevate DeviceIOFacade onto light lineage (super already installs; keep idempotent)
        try {
            const { installDeviceIO } = require('./io/DeviceIOFacade');
            installDeviceIO(this);
        } catch (_e) {
            this.io = this.io || null;
        }
    }

    async onNodeInit({ zclNode }) {
        // P206: inherit L14 + universal protocol layers from TuyaZigbeeDevice
        await super.onNodeInit({ zclNode });

        // ponytail: DEBUG_PERMANENT - debug kept intentionally for Tuya light troubleshooting
        this.enableDebug();

        try {
            if (this.io) {
                this.io.attach(zclNode || this.zclNode);
                await this.io.pickProtocol(zclNode || this.zclNode).catch(() => {});
            }
        } catch (_e) { /* non-fatal */ }

        await wrapAsyncWithRetry(this.readColorControlAttributes.bind(this));

        // Register `onoff` and `dim` capabilities if device has both
        if (this.hasCapability('onoff') && this.hasCapability('dim')) {
            this.registerOnOffAndDimCapabilities();
        }

        // Register color related capabilities if device has one of the following
        if (this.hasCapability('light_hue')
            || this.hasCapability('light_saturation')
            || this.hasCapability('light_mode')
            || this.hasCapability('light_temperature')
        ) {
            await this.registerColorCapabilities({ zclNode });
        }

        await zclNode.endpoints[1].clusters.basic.readAttributes(['manufacturerName', 'zclVersion', 'appVersion', 'modelId', 'powerSource', 'attributeReportingStatus'])
        .catch(err => {
            this.error('Error when reading device attributes ', err);
        });

        this.log('TuyaZigBeeLightDevice is initialized');
    }

    get levelControlCluster() {
        const levelControlClusterEndpoint = this.getClusterEndpoint(CLUSTER.LEVEL_CONTROL);
        if (levelControlClusterEndpoint === null) {throw new Error('missing_level_control_cluster');}
        return this.zclNode.endpoints[levelControlClusterEndpoint].clusters.levelControl;
    }

    get onOffCluster() {
        const onOffClusterEndpoint = this.getClusterEndpoint(CLUSTER.ON_OFF);
        if (onOffClusterEndpoint === null) {throw new Error('missing_on_off_cluster');}
        return this.zclNode.endpoints[onOffClusterEndpoint].clusters.onOff;
    }

    get colorControlCluster() {
        const colorControlEndpoint = this.getClusterEndpoint(CLUSTER.COLOR_CONTROL);
        if (colorControlEndpoint === null) {throw new Error('missing_color_control_cluster');}
        return this.zclNode.endpoints[colorControlEndpoint].clusters['colorControl'];
    }

    async readColorControlAttributes() {
        this.log('readColorControlAttributes()');
        // P3661 + P3676: guard missing 0x0300 cluster or dim-only lights with no color capabilities
        const hasColorCap = typeof this.hasCapability === 'function'
            && (this.hasCapability('light_hue')
                || this.hasCapability('light_saturation')
                || this.hasCapability('light_temperature')
                || this.hasCapability('light_mode'));
        if (!hasColorCap || this.getClusterEndpoint(CLUSTER.COLOR_CONTROL) === null) {
            this.debug('readColorControlAttributes() skipped: no color capability or colorControl cluster');
            return;
        }
        return this.colorControlCluster.readAttributes( ['colorTemperatureMireds', 'currentHue', 'currentSaturation', 'colorMode', 'currentX', 'currentY'] )
            .then(async ({
                colorTemperatureMireds, currentHue, currentSaturation, colorMode, currentX, currentY
            }) => {
                //await this.setStoreValue('colorClusterConfigured', true);

                this.log('read configuration attributes', {
                    colorTemperatureMireds,
                    currentHue,
                    currentSaturation,
                    colorMode,
                    currentX,
                    currentY
                });
            })
            .catch(err => {
                this.error('Error: could not read color control attributes', err);
            });
    }

    registerOnOffAndDimCapabilities() {
        // Register multiple capabilities, they will be debounced when one of them is called
        this.registerMultipleCapabilities(
            [onoffCapabilityDefinition, dimCapabilityDefinition],
            // eslint-disable-next-line consistent-return
            (valueObj = {}, optsObj = {}) => {
                const onoffChanged = typeof valueObj.onoff === 'boolean';
                const dimChanged = typeof valueObj.dim === 'number';

                this.log('capabilities changed', { onoffChanged, dimChanged });

                if (onoffChanged && dimChanged) {
                    if (valueObj.onoff && valueObj.dim > 0) {
                        // Bulb is turned on and dimmed to a value, then just dim
                        return this.changeDimLevel(valueObj.dim, { ...optsObj.dim });
                    }
                    if (valueObj.onoff === false) {
                        // Bulb is turned off and dimmed to a value, then turn off
                        return this.changeOnOff(false); // Turn off
                    }
                    if (valueObj.onoff === true && valueObj.dim === 0) {
                        // Device is turned on and dimmed to zero, then just turn off
                        return this.changeDimLevel(0, { ...optsObj.dim });
                    }
                } else if (onoffChanged) {
                    // Device is only turned on/off, request new dim level afterwards
                    return this.changeOnOff(valueObj.onoff);
                } else if (dimChanged) {
                    // Bulb is only dimmed
                    return this.changeDimLevel(valueObj.dim, { ...optsObj.dim });
                }
            },
        );
    }

    async registerColorCapabilities() {
        // Register debounced capabilities
        const groupedCapabilities = [];
        if (this.hasCapability('light_hue')) {
            groupedCapabilities.push(lightHueCapabilityDefinition);
        }
        if (this.hasCapability('light_saturation')) {
            groupedCapabilities.push(lightSaturationCapabilityDefinition);
        }
        if (this.hasCapability('light_temperature')) {
            groupedCapabilities.push(lightTemperatureCapabilityDefinition);
        }
        if (this.hasCapability('light_mode')) {
            groupedCapabilities.push(lightModeCapabilityDefinition);
        }

        // Register multiple capabilities, they will be debounced when one of them is called
        // eslint-disable-next-line consistent-return
        this.registerMultipleCapabilities(groupedCapabilities, (valueObj, optsObj) => {
            const lightHueChanged = typeof valueObj.light_hue === 'number';
            const lightSaturationChanged = typeof valueObj.light_saturation === 'number';
            const lightTemperatureChanged = typeof valueObj.light_temperature === 'number';
            const lightModeChanged = typeof valueObj.light_mode === 'string';

            this.log('capabilities changed', {
                lightHueChanged, lightSaturationChanged, lightTemperatureChanged, lightModeChanged
            });

            // If a color capability changed or light mode was changed to color, change the color
            if (lightHueChanged || lightSaturationChanged || (lightModeChanged && valueObj.light_mode === 'color')) {
                return this.changeColor(
                    { hue: valueObj.light_hue, saturation: valueObj.light_saturation, value: null },
                    { ...optsObj.light_saturation, ...optsObj.light_hue }
                ).catch(err => {
                    if (err && err.message && err.message.includes('FAILURE')) {
                        throw new Error('Make sure the device is turned on before changing its color.');
                    }
                    throw err;
                });
            }

            // If the light temperature was changed or the light mode was changed to temperature,
            // change the temperature
            if (lightTemperatureChanged || (lightModeChanged && valueObj.light_mode === 'temperature')) {
                return this.changeColorTemperature(
                    valueObj.light_temperature,
                    { ...optsObj.light_temperature }
                    ).catch(err => {
                        if (err && err.message && err.message.includes('FAILURE')) {
                            throw new Error('Make sure the device is turned on before changing its color temperature.');
                        }
                        throw err;
                    });
            }

        });
    }

    async changeOnOff(onoff) {
        this.log('changeOnOff() ->', onoff);
        // P3661: mark app command so PhysicalButtonMixin does not misclassify it as a physical press
        if (typeof this.markAppCommand === 'function') { this.markAppCommand(1, !!onoff); }
        // WHY(P3676 / P3682, forum 140352 #2367 & #2370 @Seba): serialize rapid on/off toggles
        // and coalesce intermediate pending commands (latest-wins). Use a bounded command timeout
        // and preempt a stalled in-flight command after a short grace window when a newer toggle
        // is waiting so a missing Default Response on OFF cannot stall a subsequent ON for 5-10 s.
        if (this._onOffInFlight) {
            if (this._pendingOnOff && typeof this._pendingOnOff.resolve === 'function') {
                this._pendingOnOff.resolve(undefined);
            }
            const slot = this._activeOnOffSlot;
            if (slot && !slot.preempted && !slot.timerArmed) {
                const graceMs = typeof this._onOffSupersedeGraceMs === 'number'
                    ? this._onOffSupersedeGraceMs
                    : ONOFF_SUPERSEDE_GRACE_MS;
                const remaining = Math.max(0, graceMs - (Date.now() - slot.startedAt));
                slot.timerArmed = true;
                const onPreempt = () => {
                    if (this._activeOnOffSlot !== slot || slot.preempted || slot.cancelled) { return; }
                    slot.preempted = true;
                    slot.timer = null;
                    this._onOffInFlight = false;
                    this._activeOnOffSlot = null;
                    const next = this._pendingOnOff;
                    if (next) {
                        this._pendingOnOff = null;
                        this.changeOnOff(next.onoff).then(next.resolve, next.reject);
                    }
                };
                if (typeof this.homey?.setTimeout === 'function') {
                    slot.timer = this.homey.setTimeout(onPreempt, remaining);
                    slot.clearTimer = () => {
                        slot.cancelled = true;
                        if (slot.timer && typeof this.homey?.clearTimeout === 'function') {
                            this.homey.clearTimeout(slot.timer);
                            slot.timer = null;
                        }
                    };
                } else {
                    slot.clearTimer = () => { slot.cancelled = true; };
                    wait(remaining).then(onPreempt).catch(() => {});
                }
            }
            return new Promise((resolve, reject) => {
                this._pendingOnOff = { onoff, resolve, reject };
            });
        }
        const slot = { startedAt: Date.now(), preempted: false, timer: null, timerArmed: false, cancelled: false };
        this._onOffInFlight = true;
        this._activeOnOffSlot = slot;
        const cmdTimeoutMs = typeof this._onOffCmdTimeoutMs === 'number'
            ? this._onOffCmdTimeoutMs
            : ONOFF_CMD_TIMEOUT_MS;
        try {
            return await onOffWithDimReadback(
                this,
                onoff,
                () => this.onOffCluster[onoff ? 'setOn' : 'setOff'](undefined, { timeout: cmdTimeoutMs }),
                () => this.levelControlCluster,
                wait,
            );
        } catch (err) {
            if (slot.preempted) { return undefined; }
            throw err;
        } finally {
            if (typeof slot.clearTimer === 'function') {
                slot.clearTimer();
            }
            if (!slot.preempted && this._activeOnOffSlot === slot) {
                this._onOffInFlight = false;
                this._activeOnOffSlot = null;
                const next = this._pendingOnOff;
                if (next) {
                    this._pendingOnOff = null;
                    this.changeOnOff(next.onoff).then(next.resolve, next.reject);
                }
            }
        }
    }

    async changeDimLevel(dim, opts = {}) {
        this._dimCommandAt = Date.now();
        this.log('changeDimLevel() ->', dim);
        // P3661: mark app command so PhysicalButtonMixin does not misclassify it as a physical press
        if (typeof this.markAppCommand === 'function') { this.markAppCommand(1, dim > 0); }


        const moveToLevelWithOnOffCommand = {
            level: Math.round(dim * MAX_DIM),
            transitionTime: calculateLevelControlTransitionTime(opts)
        };

        const moveToLevelCommand = {
            level: Math.round(dim * MAX_DIM),
            transitionTime: calculateLevelControlTransitionTime(opts)
        };


        if (!this.hasCapability('light_mode') && this.hasCapability('light_temperature')) {
            this.log("No light_mode and has temperature capability");

            // Execute dim
            //Changed from moveToLevelWithOnOffCommand since Tuya devices reported wrong attribute for onoff
            this.debug('changeDimLevel() -> ', dim, moveToLevelCommand);

            if (dim === 0) // Added code to turn off the device on dim to 0 since we don't use moveToLevelWithOnOffCommand
            {return this.changeOnOff(false)
                .then(async result => {
                    await this.setCapabilityValue('onoff', false).catch(err => this.error(err));
                    return result;
                });}

            //Changed from moveToLevelWithOnOffCommand since Tuya devices reported wrong attribute for onoff
            return this.levelControlCluster.moveToLevel(moveToLevelCommand)
                .then(async result => {
                    // Update onoff value
                    if (dim === 0) {
                        await this.setCapabilityValue('onoff', false).catch(err => this.error(err));
                    } else if (this.getCapabilityValue('onoff') === false && dim > 0) {
                        await this.setCapabilityValue('onoff', true).catch(err => this.error(err));
                    }
                    return result;
                });
        }
        
        if (this.hasCapability('light_mode') && this.getCapabilityValue('light_mode') === 'temperature') {
            this.log("light_mode and it's at temperature");
            // Execute dim
            //Changed from moveToLevelWithOnOffCommand since Tuya devices reported wrong attribute for onoff
            this.debug('changeDimLevel() -> ', dim, moveToLevelCommand);

            if (dim === 0) // Added code to turn off the device on dim to 0 since we don't use moveToLevelWithOnOffCommand
            {return this.changeOnOff(false)
                .then(async result => {
                    await this.setCapabilityValue('onoff', false).catch(err => this.error(err));
                    return result;
                });}

            //Changed from moveToLevelWithOnOffCommand since Tuya devices reported wrong attribute for onoff
            return this.levelControlCluster.moveToLevel(moveToLevelCommand)
                .then(async result => {
                    // Update onoff value
                    if (dim === 0) {
                        await this.setCapabilityValue('onoff', false).catch(err => this.error(err));
                    } else if (this.getCapabilityValue('onoff') === false && dim > 0) {
                        await this.setCapabilityValue('onoff', true).catch(err => this.error(err));
                    }
                    return result;
                });
        }

        if (this.hasCapability('light_mode') && this.getCapabilityValue('light_mode') === 'color') {
            this.log("Light_mode and it's at color");
            const hvc = {
                hue: null,
                saturation: null,
                value: dim
            };

            if (dim === 0) // Added code to turn off the device on dim to 0 since we don't use moveToLevelWithOnOffCommand
            {return this.changeOnOff(false)
                .then(async result => {
                    await this.setCapabilityValue('onoff', false).catch(err => this.error(err));
                    return result;
                });}

            if (this.hasCapability('light_hue')
                || this.hasCapability('light_saturation')
            )
            {return this.changeColor(hvc)
                .then(async result => {
                    // Update onoff value
                    if (dim === 0) {
                        await this.setCapabilityValue('onoff', false).catch(err => this.error(err));
                    } else if (this.getCapabilityValue('onoff') === false && dim > 0) {
                        await this.setCapabilityValue('onoff', true).catch(err => this.error(err));
                    }
                    return result;
                });}
        }

        // P3661: fallback for dim-only, RGB-only, and RGBW lights before first light_mode report
        if (dim === 0) {
            return this.changeOnOff(false)
                .then(async result => {
                    await this.setCapabilityValue('onoff', false).catch(err => this.error(err));
                    return result;
                });
        }

        if (this.getClusterEndpoint(CLUSTER.LEVEL_CONTROL) !== null) {
            const cluster = this.levelControlCluster;
            const preferWithOnOff = this.getCapabilityValue('onoff') === false;
            const primaryName = preferWithOnOff ? 'moveToLevelWithOnOff' : 'moveToLevel';
            const secondaryName = preferWithOnOff ? 'moveToLevel' : 'moveToLevelWithOnOff';
            const primaryCmd = preferWithOnOff ? moveToLevelWithOnOffCommand : moveToLevelCommand;
            const secondaryCmd = preferWithOnOff ? moveToLevelCommand : moveToLevelWithOnOffCommand;

            this.debug('changeDimLevel() fallback ->', dim, primaryName, primaryCmd);
            let result;
            if (typeof cluster[primaryName] === 'function') {
                try {
                    result = await cluster[primaryName](primaryCmd);
                } catch (err) {
                    if (typeof cluster[secondaryName] === 'function') {
                        this.debug(`changeDimLevel() fallback ${primaryName} failed, trying ${secondaryName}:`, err && err.message);
                        result = await cluster[secondaryName](secondaryCmd);
                    } else {
                        throw err;
                    }
                }
            } else if (typeof cluster[secondaryName] === 'function') {
                result = await cluster[secondaryName](secondaryCmd);
            } else {
                throw new Error('missing_level_control_command');
            }

            if (this.getCapabilityValue('onoff') === false && dim > 0) {
                await this.setCapabilityValue('onoff', true).catch(err => this.error(err));
            }
            return result;
        }

        if (this.tuyaEF00Manager && typeof this.tuyaEF00Manager.sendDP === 'function') {
            const dpLevel = Math.max(10, Math.min(1000, Math.round(dim * 1000)));
            const res = await this.tuyaEF00Manager.sendDP(2, dpLevel, 'value');
            if (this.getCapabilityValue('onoff') === false && dim > 0) {
                await this.setCapabilityValue('onoff', true).catch(err => this.error(err));
            }
            return res;
        }

        throw new Error('missing_level_control_cluster');
    }

    async changeColorTemperature(temperature, opts = {}) {
        this.log('changeColorTemperature() ->', temperature);

        // Determine value with fallback to current light_saturation capability value or 1
        if (typeof temperature !== 'number') {
            if (typeof this.getCapabilityValue('light_temperature') === 'number') {
                temperature = this.getCapabilityValue('light_temperature');
            } else {
                temperature = 1;
            }
        }

        // Update light_mode capability if necessary
        if (this.hasCapability('light_mode')
            && this.getCapabilityValue('light_mode') !== 'temperature') {
            await this.setCapabilityValue('light_mode', 'temperature').catch(err => this.error(err));
        }

        // Execute move to color temperature command
        // WHY(P2790): invert_color_temperature firmware quirk (pair-scoped, opt-in)
        const _txTemperature = require('./quirks/FirmwareQuirks').mapColorTemperature(this, clamp01(temperature));
         const moveToColorTemperatureCommand = {
            colorTemperature: Math.round(MAX_COLORTEMPERATURE - (_txTemperature * MAX_COLORTEMPERATURE)),
            transitionTime: calculateColorControlTransitionTime(opts)
        };
        this.debug(`changeColorTemperature() -> ${temperature} ->`, moveToColorTemperatureCommand);

        try {
            // Spec 006 (#1502-class): vendor tuyaRgbMode is best-effort; CCT-only firmware may reject it,
            // which must not prevent the standard ZCL moveToColorTemperature.
            await this.colorControlCluster.tuyaRgbMode({ enable: 0 })
                .catch(err => this.debug('tuyaRgbMode(enable:0) rejected, continuing with standard CCT', err && err.message));
            return await this.colorControlCluster.moveToColorTemperature(moveToColorTemperatureCommand);
        } catch (error) {
            this.error('changeColorTemperature() failed:', error);
            throw error;
        }
    }

    async changeColor({ hue, saturation, value }, opts = {}) {
        this.log('changeColor() ->', { hue, saturation, value });

        // Determine value with fallback to current light_saturation capability value or 1
        if (typeof saturation !== 'number') {
            if (typeof this.getCapabilityValue('light_saturation') === 'number') {
                saturation = this.getCapabilityValue('light_saturation');
            } else {
                saturation = 1;
            }
        }

        // Determine value with fallback to current light_saturation capability value or 1
        if (typeof hue !== 'number') {
            if (typeof this.getCapabilityValue('light_hue') === 'number') {
                hue = this.getCapabilityValue('light_hue');
            } else {
                hue = 1;
            }
        }

        // Determine value with fallback to current dim capability value or 1
        if (typeof value !== 'number') {
            value = this.getCapabilityValue('dim') || 1;
        }

        // Update light_mode capability if necessary
        if (this.hasCapability('light_mode')
            && this.getCapabilityValue('light_mode') !== 'color') {
            await this.setCapabilityValue('light_mode', 'color').catch(err => this.error(err));
        }


        // Execute move to hue and saturation command
        const moveToHueAndSaturationCommand = {
            hue: Math.round(hue * MAX_HUE),
            saturation: Math.round(saturation * MAX_SATURATION),
            transitionTime: calculateColorControlTransitionTime(opts),
            value: Math.round(value * MAX_DIM)
        };

        this.debug('changeColor() -> hue and saturation', moveToHueAndSaturationCommand);

        try {
            // Enable RGB Mode
            await this.colorControlCluster.tuyaRgbMode({ enable: 1 });

            // Move to the specified hue and saturation
            await this.colorControlCluster.moveToHueAndSaturation(moveToHueAndSaturationCommand);

            return true;
        } catch (error) {
            // Log the error and rethrow
            this.error('changeColor() -> failed to change color', error);
            throw error;
        }
    }

    async onEndDeviceAnnounce() {
        // Try and get color control cluster
        let colorControlCluster;
        try {
            colorControlCluster = this.colorControlCluster;
        } catch (err) {
            // Device does not support the color control cluster, skip
            return;
        }

        let colorControlAttributes;
        try {
            colorControlAttributes = await colorControlCluster.readAttributes(
                ['currentSaturation', 'currentHue', 'colorMode', 'colorTemperatureMireds'],
            );
            this.log('onEndDeviceAnnounce -> read color control attributes', colorControlAttributes);
        } catch (err) {
            this.error('onEndDeviceAnnounce -> Error: failed to read color control attributes', err);
            return;
        }

        const {
            currentSaturation,
            currentHue,
            colorMode,
            colorTemperatureMireds
        } = colorControlAttributes;

        // If device supports hue and saturation fetch it and update the capability values
        if (typeof currentHue === 'number' && typeof currentSaturation === 'number') {
            await this.setCapabilityValue('light_hue', currentHue / MAX_HUE).catch(err => this.error(err));
            await this.setCapabilityValue('light_saturation', currentSaturation / MAX_SATURATION).catch(err => this.error(err));
        }

        // Determine the light_mode
        if (this.hasCapability('light_mode')) {
            await this.setCapabilityValue('light_mode', colorMode === 'colorTemperatureMireds' ? 'temperature' : 'color').catch(err => this.error(err));
        }

        // If device supports color temperature and current color temperature is provided
        // TYUA color temperature values are oposite of normal
        if (typeof colorTemperatureMireds === 'number') {
            await this.setCapabilityValue('light_temperature', require('./quirks/FirmwareQuirks').mapColorTemperature(this, clamp01(1-(colorTemperatureMireds / MAX_COLORTEMPERATURE)))).catch(err => this.error(err));
        }
    }

}

module.exports = TuyaZigBeeLightDevice;