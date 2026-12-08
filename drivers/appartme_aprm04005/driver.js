'use strict';

const { ZigBeeDriver } = require('homey-zigbeedriver');

// P3548 exact-pair driver (_TZE284_fziifcxj | TS0601). No existing driver carried this datapoint layout.
class AppartmeAprm04005Driver extends ZigBeeDriver {}

module.exports = AppartmeAprm04005Driver;
