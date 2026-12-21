'use strict';

/**
 * SENSOR_CONFIGS - v5.5.929
 * Centralized database of Tuya DP mappings for various presence sensors
 */
const SENSOR_CONFIGS = {
  'ZY_M100_STANDARD': {
    sensors: [
      '_TZE200_ges7h5mj', '_TZE204_ges7h5mj',
      '_TZE200_hl0ss9oa', '_TZE204_hl0ss9oa',
      '_TZE200_holel4dk', '_TZE204_holel4dk',
      '_TZE200_sfiy8puu', '_TZE204_sfiy8puu',
      '_TZE200_pnyz5qpy', '_TZE204_pnyz5qpy',
      '_TZE200_qomxlryd', '_TZE204_qomxlryd',
      '_TZE200_xpq2rber', '_TZE204_xpq2rber',
      '_TZE200_ybwa4x5a', '_TZE204_ybwa4x5a',
      '_TZE204_mrf6vtua',
      '_TZE204_r0jdjrvi', '_TZE204_sfiy5tfs',
      '_TZE204_wukb7rhc',
      '_TZE204_ikvncluo', '_TZE204_jva8ink8',
      '_TZE204_lyetpprm', '_TZE204_no6qtgtl',
    ],
    battery: false,
    noTemperature: true,
    noHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum' },
      2: { cap: 'sensitivity', internal: 'sensitivity' },
      3: { cap: 'near_distance', internal: 'near_distance' },
      4: { cap: 'far_distance', internal: 'far_distance' },
      9: { cap: 'measure_luminance.distance', divisor: 100 },
      12: { cap: 'measure_luminance', type: 'lux_direct' },
      101: { cap: 'static_sensitivity', internal: 'static_sensitivity' },
      102: { cap: 'motion_sensitivity', internal: 'motion_sensitivity' },
    }
  },
  'MTG075_ZB_RL_RELAY': {
    sensors: [
      '_TZE204_sbyx0lm6', '_TZE204_clrdrnya',
      '_TZE204_dtzziy1e', '_TZE204_iaeejhvf',
      '_TZE204_mtoaryre', '_TZE200_mp902om5',
      '_TZE204_pfayrzcw', '_TZE284_4qznlkbu',
      '_TZE200_clrdrnya', '_TZE200_sbyx0lm6',
    ],
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    hasIlluminance: true,
    hasRelay: true,
    relayDp: 108,
    relayType: 'enum',
    noTemperature: true,
    noHumidity: true,
    needsPolling: false,
    // WHY(P2534 / VicHY #2240): Z2M MTG075 presence=DP1 only - do not clear on distance 0m
    clearPresenceOnZeroDistance: false,
    syncPresenceFromDistanceInference: false,
    // WHY(P2575 / VicHY #2247 diag 8d9d0199): unreliable+floodCalm ignored real presence;
    // bathroom sticky true cleared via soft stagnant/zero distance instead.
    // WHY(P2577): antiFalsePositive + faster soft-clear + sticky-DP1 ignore after clear.
    // WHY(P2579 / Z2M): heal occupied sensor mode; quantized distance soft-clear.
    // WHY(P2584): smart Homey presence from distance/lux while Occupied stays on.
    antiFalsePositive: true,
    healForcedOccupiedOnSoftClear: true,
    smartPresenceWhileOccupied: true,
    quantizedDistanceSoftClear: true,
    mtg24gMinDetectionRangeM: 2.5,
    softClearZeroDistanceMs: 30000,
    softClearStableDistanceMs: 30000,
    softClearIgnoreStickyDp1Ms: 90000,
    stickyPresenceWatchdogMs: 15000,
    presenceConfirmMs: 3000,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool', useInference: true, unreliable: false },
      2: { cap: null, setting: 'radar_sensitivity' },
      3: { cap: null, setting: 'shield_range', divisor: 100 },
      4: { cap: null, setting: 'detection_range', divisor: 100 },
      9: { cap: 'measure_luminance.distance', divisor: 100 },
      104: { cap: 'measure_luminance', divisor: 10 },
      107: { cap: null, setting: 'breaker_mode', type: 'enum', enumMap: { 0: 'standard', 1: 'local' } },
      108: { cap: 'onoff', type: 'enum_onoff', enumMap: { 0: false, 1: true }, writable: true },
      110: { cap: null, setting: 'illuminance_threshold', divisor: 10 },
      112: { cap: null, setting: 'block_time', divisor: 10 },
    }
  },
  'ZY_M100_CEILING_24G': {
    sensors: ['_TZE200_gkfbdvyx', '_TZE204_gkfbdvyx', '_TZE204_ya4ft0w4', '_TZE200_ya4ft0w4'],
    battery: false,
    mainsPowered: true,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    // WHY(P2509): sticky DP1 + distance=0 - unreliable inference (Z2M#30785 / GH#547)
    clearPresenceOnZeroDistance: true,
    syncPresenceFromDistanceInference: true,
    // WHY(P2601 / GH#550): mirror driver ceiling profile - lux paint + find_switch
    syncPresenceFromLuxInference: true,
    enableFindSwitchOnBoot: true,
    hasRelay: false,
    // WHY(P2705): sticky + settings restore for HiepSVG
    survivalWatchdog: true,
    // WHY(P2719): stagnant soft-clear + motion/presence split
    antiFalsePositive: true,
    splitMotionPresence: true,
    softClearStableDistanceMs: 75_000,
    softClearZeroDistanceMs: 30_000,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum_gkfbdvyx', enumMap: { 0: false, 1: true, 2: true }, useInference: true, unreliable: true },
      2: { cap: 'move_sensitivity', setting: 'radar_sensitivity', internal: 'move_sensitivity' },
      3: { cap: 'detection_distance_min', internal: 'detection_distance_min', radarRangeScale: true, maxMeters: 9 },
      4: { cap: 'detection_distance_max', setting: 'detection_range', internal: 'detection_distance_max', radarRangeScale: true, maxMeters: 9 },
      // WHY(P2601 / Z2M ZY-M100-24GV3): DP9 distance ÷10 (was ÷100 -> forever "~0")
      // WHY(P2715): dual-scale when MCU sends cm
      9: { cap: 'measure_luminance.distance', radarDistanceScale: true, preferDivisor: 10, maxMeters: 9 },
      101: { cap: 'distance_tracking', internal: 'distance_tracking', type: 'bool', autoEnableFindSwitch: true },
      102: { cap: 'presence_sensitivity', setting: 'entry_sensitivity', internal: 'presence_sensitivity' },
      103: { cap: 'measure_luminance', type: 'lux_direct' },
      // WHY(P2604 / Z2M V3): no DP104 presence on gkfbdvyx/ya4ft0w4 - internal only
      104: { cap: null, internal: 'motion_state_v2_compat' },
      105: { cap: 'fading_time', setting: 'departure_delay', internal: 'fading_time' },
    }
  },
  'ZG_204ZV_MULTISENSOR': {
    sensors: [
      '_TZE200_grgol3xp', '_TZE204_grgol3xp',
      '_TZE200_uli8wasj', '_TZE204_uli8wasj',
      'HOBEIAN', '_TZ3000_8bxrzyxz', '_TZ3000_8BXRZYXZ',
      '_TZE200_y8jijhba',
      '_TZE200_gnpn9hxb',
      '_TZE200_rxqls8v0', '_TZE204_rxqls8v0', // Added from MotionSensorDevice
      '_TZE200_3towulqd', '_TZE204_3towulqd', // Permissive variant
      '_TZE200_rhgsbacq', '_TZE204_rhgsbacq', '_TZE284_rhgsbacq', // P3658b GH#683 ZG-204ZV 4-in-1 battery
    ],
    battery: true,
    hasIlluminance: true,
    isPermissive: true, // Allow dynamic capability addition
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      3: { cap: 'measure_temperature', divisor: 10 },
      4: { cap: 'measure_humidity', multiplier: 10 },
      9: { cap: 'measure_luminance', type: 'lux_direct' },
      10: { cap: 'measure_battery', divisor: 1 },
      12: { cap: 'measure_battery', divisor: 1 },
      17: { cap: 'alarm_generic', type: 'bool', flowTrigger: 'sos_pressed' },
      18: { cap: 'alarm_generic', type: 'bool', flowTrigger: 'sos_pressed' },
      101: { cap: 'measure_humidity', divisor: 1 },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      110: { cap: 'measure_battery', divisor: 1 },
      111: { cap: 'measure_temperature', divisor: 10 },
    }
  },
  'HOBEIAN_ZG204ZM': {
    sensors: [
      'HOBEIAN',
      '_TZE200_2aaelwxk', '_TZE204_2aaelwxk',
      '_TZE200_kb5noeto', '_TZE204_kb5noeto',
      '_TZE200_tyffvoij', '_TZE200_yflzeeqj',
    ],
    // WHY(P2421): battery PIR+mmWave - never mainsPowered (was wrong / phantom energy)
    battery: true,
    mainsPowered: false,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'static_detection_sensitivity', min: 0, max: 10 },
      4: { cap: null, setting: 'static_detection_distance', divisor: 100, min: 0, max: 6 },
      101: { cap: 'alarm_motion', type: 'motion_state_enum', enumMap: { 0: false, 1: true, 2: true, 3: true } },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      107: { cap: null, setting: 'indicator' },
      121: { cap: 'measure_battery', divisor: 1 },
      122: { cap: null, setting: 'motion_detection_mode' },
      123: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 10 },
    }
  },
  'HOBEIAN_ZG204ZH': {
    sensors: ['_TZE200_vuqzj1ej', '_TZE200_hdih4foa'],
    battery: true,
    hasIlluminance: true,
    hasTemperature: true,
    hasHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'static_detection_sensitivity', min: 0, max: 10 },
      4: { cap: null, setting: 'static_detection_distance', divisor: 100 },
      101: { cap: 'measure_humidity', divisor: 1 },
      102: { cap: null, setting: 'fading_time' },
      103: { cap: 'alarm_motion', type: 'motion_state_enum', enumMap: { 0: false, 1: true, 2: true, 3: true } },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      110: { cap: 'measure_battery', divisor: 1 },
      111: { cap: 'measure_temperature', divisor: 10 },
    }
  },
  'HOBEIAN_ZG302ZM': {
    sensors: [
      '_TZE200_kccdzaeo', '_TZE200_s7rsrtbg', '_TZE200_tmszbtzq',
      '_TZE200_bfmfhxra', '_TZE200_ahpcyzth', '_TZE200_kijxnb8q',
    ],
    battery: false,
    mainsPowered: true,
    hasRelay: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'radar_sensitivity' },
      4: { cap: 'measure_luminance.distance', divisor: 100 },
      101: { cap: 'onoff', type: 'bool' },
    }
  },
  'HOBEIAN_ZG302ZL': {
    sensors: [
      '_TZE200_khzbklyh', '_TZE200_df04ghrb', '_TZE200_toeldckg',
      '_TZE200_cqtamhh5', '_TZE200_xlnzk169', '_TZE200_llvwkkde',
    ],
    battery: false,
    mainsPowered: true,
    hasRelay: true,
    dpMap: {
      101: { cap: 'alarm_motion', type: 'presence_bool' },
      1: { cap: 'onoff', type: 'bool' },
      102: { cap: null, setting: 'radar_sensitivity' },
    }
  },
  'HOBEIAN_10G_MULTI': {
    sensors: ['_TZE200_7hfcudw5', '_TZE200_myd45weu', '_TZE200_nlrfgpny', 'ZG-227Z', 'ZB003-X'],
    battery: false,
    mainsPowered: true,
    hasIlluminance: true,
    hasTemperature: true,
    hasHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum' },
      3: { cap: 'measure_temperature', divisor: 10 },
      4: { cap: 'measure_humidity', multiplier: 1 },
      5: { cap: 'measure_temperature', divisor: 10 },
      6: { cap: 'measure_humidity', divisor: 1 },
      12: { cap: 'measure_luminance', type: 'lux_direct' },
      102: { cap: 'measure_luminance', type: 'lux_direct' },
    }
  },
  'ZG_204ZL_PIR': {
    sensors: [
      '_TZE200_3towulqd', '_TZE204_3towulqd', 
      '_TZE200_1ibpyhdc', '_TZE204_1ibpyhdc', 
      '_TZE200_bh3n6gk8', '_TZE200_sgpeacqp'
    ],
    battery: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      4: { cap: 'measure_battery', divisor: 1 },
      9: { cap: 'sensitivity', internal: 'sensitivity' },
      10: { cap: 'keep_time', internal: 'keep_time' },
      12: { cap: 'measure_luminance', type: 'lux_direct' },
    }
  },
  'TZE200_CRQ3R3LA': {
    sensors: ['_TZE200_crq3r3la', '_TZE204_crq3r3la'],
    battery: false,
    mainsPowered: true,
    noTemperature: true,
    noHumidity: true,
    // WHY(P2602): same ceiling 24G family as gkfbdvyx - ÷10 distance + find_switch
    hasRelay: false,
    syncPresenceFromLuxInference: true,
    enableFindSwitchOnBoot: true,
    clearPresenceOnZeroDistance: true,
    syncPresenceFromDistanceInference: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum_gkfbdvyx', enumMap: { 0: false, 1: true, 2: true }, useInference: true, unreliable: true },
      2: { cap: 'move_sensitivity', internal: 'move_sensitivity' },
      3: { cap: 'detection_distance_min', internal: 'detection_distance_min', divisor: 100 },
      4: { cap: 'detection_distance_max', internal: 'detection_distance_max', divisor: 100 },
      9: { cap: 'measure_luminance.distance', divisor: 10 },
      101: { cap: 'distance_tracking', internal: 'distance_tracking', type: 'bool', autoEnableFindSwitch: true },
      102: { cap: 'presence_sensitivity', internal: 'presence_sensitivity' },
      103: { cap: 'measure_luminance', type: 'lux_direct' },
      104: {
        cap: 'alarm_motion',
        type: 'presence_enum_gkfbdvyx',
        enumMap: { 0: false, 1: true, 2: true },
        useInference: true,
        unreliable: true,
        ignorePresenceClear: true,
      },
      105: { cap: 'fading_time', internal: 'fading_time' },
    }
  },
  'TZE284_IADRO9BF': {
    sensors: [
      '_TZE284_iadro9bf', '_TZE204_iadro9bf',
      '_TZE204_ztqnh5cg',
      '_TZE204_qasjif9e', '_TZE284_qasjif9e',
      '_TZE284_sbyx0lm6'
    ],
    battery: false,
    mainsPowered: true,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    invertPresence: true,
    useIntelligentInference: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: 'sensitivity', internal: 'sensitivity' },
      101: { cap: 'presence_keep_time', internal: 'presence_keep_time' },
      102: { cap: 'measure_luminance', type: 'lux_direct' },
      104: { cap: 'measure_luminance.distance', divisor: 100 },
      108: { cap: 'onoff', type: 'bool' }, // For RELAY models
    }
  },
  'IMMAX_MULTISENSOR': {
    sensors: ['_TZE200_ppuj1vem', 'Immax'],
    battery: true,
    hasTemperature: true,
    hasHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      4: { cap: 'measure_battery', divisor: 1 },
      5: { cap: 'measure_temperature', divisor: 10 },
      6: { cap: 'measure_humidity', divisor: 1 },
    }
  },
  'DEFAULT': {
    sensors: [],
    dpMap: {}
  }
};

module.exports = SENSOR_CONFIGS;

