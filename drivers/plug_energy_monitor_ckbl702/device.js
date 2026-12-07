'use strict';

// P3531: exact-pair driver for eWeLink|CK-BL702-SWP-01(7020) (GH#681 john1v, ELIVCO LSPA9).
// Source: zhc woolley.ts BSD29/BSD59 smart plug with metering
// (https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/devices/woolley.ts).
// Only this maker (4 case forms) x this pid, so eWeLink is not added to
// plug_energy_monitor (that would be a cartesian product with every pid of
// that driver). Same runtime as plug_energy_monitor.
module.exports = require('../plug_energy_monitor/device');
