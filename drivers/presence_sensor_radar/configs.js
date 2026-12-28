'use strict';

/**
 * Presence Sensor Configurations - v8.0.0
 * Separated from device.js for better maintainability
 */

// Helper to normalize strings for comparison
const normalize = (s) => (s || '').toLowerCase().trim();
const containsCI = (s, sub) => normalize(s).includes(normalize(sub));

const SENSOR_CONFIGS = {
  // -----------------------------------------------------------------------------
  // TYPE A: ZY-M100 Standard (most common)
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
      '_TZE204_sfiy5tfs',
      '_TZE204_ikvncluo',
      '_TZE204_no6qtgtl',
    ],
    battery: false,
    noTemperature: true,
    noHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum' },
       2: { cap: null, setting: 'sensitivity', min: 0, max: 9 },
       3: { cap: null, setting: 'near_distance', min: 0, max: 10 },
       4: { cap: null, setting: 'far_distance', min: 0, max: 10 },
       9: { cap: 'measure_luminance.distance', smartDivisor: true },
       12: { cap: 'measure_luminance', type: 'lux_direct' },
       101: { cap: null, setting: 'static_sensitivity', min: 0, max: 10 },
       102: { cap: null, setting: 'motion_sensitivity', min: 0, max: 10 },
    }
  },

  // TYPE A2: Mains-powered mmWave radars (230V ceiling/wall)
  // These devices report battery DPs but are actually mains-powered.
  // Battery capability and polling must be suppressed.
  'MAINS_POWERED_RADAR': {
    configName: 'MAINS_POWERED_RADAR',
    sensors: [
      '_TZE204_lyetpprm', '_TZE200_lyetpprm',
      '_TZE204_wukb7rhc', '_TZE200_wukb7rhc',
      '_TZE204_jva8ink8', '_TZE200_jva8ink8',
      // P102: SZR07U 24GHz (Z2M) - presence + fading_time
      '_TZE204_muvkrjr5', '_TZE200_muvkrjr5',
    ],
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    needsPolling: false,
    suppressBatteryCapability: true,
    disableBatteryReporting: true,
    invertPresence: false,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum' },
      2: { cap: null, setting: 'sensitivity', min: 0, max: 9 },
      3: { cap: null, setting: 'near_distance', min: 0, max: 10 },
      4: { cap: null, setting: 'far_distance', min: 0, max: 10 },
      9: { cap: 'measure_luminance.distance', smartDivisor: true },
      12: { cap: 'measure_luminance', type: 'lux_direct' },
      101: { cap: null, setting: 'static_sensitivity', min: 0, max: 10 },
      102: { cap: null, setting: 'motion_sensitivity', min: 0, max: 10 },
      105: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
    }
  },

  // TYPE A3: MTG075/MTG035 relay presence radar family
  // Source: Zigbee2MQTT MTG075-ZB-RL / MTG035-ZB-RL and GitHub issue #87.
  // These are mains-powered ceiling radars with a relay exposed on DP108.
  'MTG075_ZB_RL_RELAY': {
    configName: 'MTG075_ZB_RL_RELAY',
    sensors: [
      '_TZE204_sbyx0lm6', '_TZE204_clrdrnya',
      '_TZE204_dtzziy1e', '_TZE204_iaeejhvf',
      '_TZE204_mtoaryre', '_TZE200_mp902om5',
      '_TZE204_pfayrzcw', '_TZE284_4qznlkbu',
      '_TZE200_clrdrnya', '_TZE200_sbyx0lm6',
      '_TZE284_clrdrnya', // compose FP family; avoid DEFAULT DP fallback
      // WHY(P2587): Z2M often lists dtzziy1e as MTG075-ZB-RL - same relay family as VicHY clrdrnya
      '_TZE200_dtzziy1e', '_TZE284_dtzziy1e',
      '_TZE200_iaeejhvf', '_TZE284_iaeejhvf',
      '_TZE200_pfayrzcw', '_TZE284_pfayrzcw',
      '_TZE284_sbyx0lm6',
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
    suppressBatteryCapability: true,
    disableBatteryReporting: true,
    invertPresence: false,
    // WHY(P2389): VicHY/clrdrnya firmware floods DP9 distance + DP104 lux (~196 msg/min, Z2M#14742).
    // Presence (DP1) stays immediate; telemetry coalesced in device.js.
    // WHY(P2589): same Contre quoi as Z2M debounce - miss clear frame when mesh saturated.
    floodCalm: true,
    ultraAggressiveDebounce: true,
    // WHY(P2534 / VicHY #2240 diag 74e5cae7 image): Z2M MTG075 presence = DP1 only.
    // clearPresenceOnZeroDistance + syncPresenceFromDistanceInference caused bathroom
    // timeline flip-flop (Presence detected <-> No presence / motion on<->off) so Homey
    // WHEN "Presence detected" never stayed edged for flows. Sticky DP1 is handled via
    // unreliable+inference - not by treating target_distance 0m as absent.
    clearPresenceOnZeroDistance: false,
    syncPresenceFromDistanceInference: false,
    // WHY(P2577 / VicHY #2247 screenshots): sticky Sí + distance "0 [object Object]".
    // Soft-clear empty room, then ignore sticky DP1 true until entry corroboration.
    antiFalsePositive: true,
    // WHY(P2579 / Z2M MTG075-ZB-RL docs + #18677): sensor=occupied forces permanent
    // presence. Soft-clear may unlock DP115->on only when auto_unlock is on.
    healForcedOccupiedOnSoftClear: true,
    // WHY(P2584): keep DP115=occupied if user wants it, but drive Homey presence from
    // distance/lux/relay telemetry (DP1 is forced true forever under occupied - untrustworthy).
    smartPresenceWhileOccupied: true,
    quantizedDistanceSoftClear: true,
    mtg24gMinDetectionRangeM: 2.5,
    softClearZeroDistanceMs: 30000,
    softClearStableDistanceMs: 30000,
    softClearIgnoreStickyDp1Ms: 90000,
    // WHY(P2587): VMC / shower-glass micro-jitter (span <=0.45m for >=90s) -> soft-clear
    softClearMicroJitterMs: 90000,
    softClearMicroJitterWindowMs: 120000,
    softClearMicroJitterMaxSpanM: 0.45,
    // WHY(P2581): bathroom watchdog ticks soft-clear without waiting for throttled DP9
    stickyPresenceWatchdogMs: 15000,
    // WHY(P2590 Ultimate Stabilizer Module 2): miss clear frame -> force absent after
    // departure_delay + margin (never paint presence true from distance alone).
    survivalWatchdog: true,
    survivalWatchdogMarginSec: 5,
    presenceConfirmMs: 3000,
    // WHY(P2590 Module 1): distance \u0394>10cm OR 5s; lux \u0394>5 OR 10s
    dpThrottleMs: { 9: 5000, 104: 10000 },
    dpMinDelta: { 9: 0.1, 104: 5 },
    dpMap: {
      1: {
        cap: 'alarm_motion',
        type: 'presence_bool',
        useInference: true,
        // WHY(P2575 / VicHY #2246/#2247): MTG075 presence = DP1 only (Z2M / P2534).
        // unreliable:true + floodCalm DP9 throttle ignored real presence OR locked
        // false positives via reflection distance - trust DP1 clears/sets.
        // P2577 gates sticky true via antiFalsePositive (not unreliable).
        unreliable: false,
      },
      2: { cap: null, setting: 'radar_sensitivity', min: 0, max: 9 },
      3: { cap: null, setting: 'shield_range', divisor: 100, min: 0, max: 8 },
      4: { cap: null, setting: 'detection_range', divisor: 100, min: 0, max: 8 },
      6: { cap: null, internal: 'equipment_status' },
      9: { cap: 'measure_luminance.distance', divisor: 100 },
      101: { cap: null, setting: 'entry_filter_time', divisor: 10, min: 0, max: 10 },
      102: { cap: null, setting: 'departure_delay', min: 0, max: 3600 },
      103: { cap: null, internal: 'cline' },
      104: { cap: 'measure_luminance', divisor: 10 },
      105: { cap: null, setting: 'entry_sensitivity', min: 0, max: 9 },
      106: { cap: null, setting: 'entry_distance_indentation', divisor: 100, min: 0, max: 8 },
      107: {
        cap: null,
        setting: 'breaker_mode',
        type: 'enum',
        enumMap: { 0: 'standard', 1: 'local' },
        reverseEnumMap: { standard: 0, local: 1 },
      },
      108: { cap: 'onoff', type: 'enum_onoff', enumMap: { 0: false, 1: true }, writable: true },
      109: {
        cap: null,
        setting: 'status_indication',
        type: 'enum',
        enumMap: { 0: false, 1: true },
        reverseEnumMap: { false: 0, true: 1, OFF: 0, ON: 1, off: 0, on: 1 },
      },
      110: { cap: null, setting: 'illuminance_threshold', divisor: 10, min: 0, max: 420 },
      111: {
        cap: null,
        setting: 'breaker_polarity',
        type: 'enum',
        enumMap: { 0: 'NC', 1: 'NO' },
        reverseEnumMap: { NC: 0, NO: 1, nc: 0, no: 1 },
      },
      112: { cap: null, setting: 'block_time', divisor: 10, min: 0, max: 10 },
      113: { cap: null, internal: 'parameter_setting_result' },
      114: { cap: null, internal: 'factory_parameters' },
      115: {
        cap: null,
        setting: 'sensor_mode',
        type: 'enum',
        enumMap: { 0: 'on', 1: 'off', 2: 'occupied', 3: 'unoccupied' },
        reverseEnumMap: { on: 0, off: 1, occupied: 2, unoccupied: 3 },
      },
    }
  },

  // TYPE B: 24GHz Ceiling Radar (gkfbdvyx variants)
  // WHY(P2509 / Z2M#30785 / GH#547): firmware can stick DP1=present with distance=0m.
  // Mark DP1 unreliable + clear presence when distance collapses (same Contre quoi as P2453 iadro9bf).
  'ZY_M100_CEILING_24G': {
    configName: 'ZY_M100_CEILING_24G',
    sensors: [
      '_TZE200_gkfbdvyx', '_TZE204_gkfbdvyx', '_TZE284_gkfbdvyx',
      // WHY(P2675): max sibling variants - Z2M ZY-M100-24GV3 TZE200/204/284
      '_TZE204_ya4ft0w4', '_TZE200_ya4ft0w4', '_TZE284_ya4ft0w4',
      '_TZE204_laokfqwu', '_TZE200_laokfqwu', '_TZE284_laokfqwu',
    ],
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    needsPolling: true,
    // WHY(P2583 / GH#547): device left mesh / silent RX - soft DataQuery every 2 min
    pollIntervalMs: 120000,
    // WHY(P2725 / GH#550 @ 9.0.1236): ultra debounce made lux feel "locked/slow/wrong direction"
    ultraAggressiveDebounce: false,
    disableBatteryReporting: true,
    suppressBatteryCapability: true,
    invertPresence: false,
    presenceEnumMapping: { 0: false, 1: true, 2: true },
    clearPresenceOnZeroDistance: true,
    syncPresenceFromDistanceInference: true,
    // WHY(P2705 / GH#550 HiepSVG @ 9.0.1207): sticky presence hung after leave -
    // survival + soft-clear must arm on ceiling (was gated on floodCalm/relay only).
    survivalWatchdog: true,
    // WHY(P2719 / GH#550 @ 9.0.1222): soft-clear stagnant ghost distance after leave
    // (clearPresenceOnZeroDistance alone never fires when MCU sticks at 2-3m).
    softClearStableDistanceMs: 75_000,
    softClearZeroDistanceMs: 30_000,
    stickyPresenceWatchdogMs: 15_000,
    softClearIgnoreStickyDp1Ms: 120_000,
    // WHY(P2719): gate sticky DP1 / distance re-assert after soft-clear
    antiFalsePositive: true,
    // WHY(P2719 / Z2M state none|presence|move): Homey motion != human presence
    splitMotionPresence: true,
    // WHY(P2722 / GH#550 HiepSVG @ 9.0.1232): after stillness DP1 sticks at 1 -
    // re-arm alarm_motion when distance deltas while human YES (MCU often skips enum 2).
    rearmMotionOnDistanceDelta: true,
    // WHY(P2730 / GH#550 @ 9.0.1243): 0.15m missed small re-moves -> motion fails often
    // WHY(P2740 / GH#550 residual): still misses micro re-moves after stillness
    rearmMotionDistanceDeltaM: 0.05,
    // WHY(P2743 / GH#550): lux steps re-arm motion when DP9 barely moves (walk in place)
    rearmMotionOnLuxDelta: true,
    rearmMotionLuxDelta: 12,
    // WHY(P2744 / GH#550 C14): reject multipath farther ghost while walking closer
    rejectGhostFartherDistance: true,
    // WHY(P2722): Homey shows ~1.2× tape - ceiling display scale 0.9 (UI only; soft-clear uses pre-scale).
    distanceDisplayScale: 0.9,
    // WHY(P2730 / GH#550): snappier motion after stillness (was 2s/800ms -> laggy)
    // WHY(P2740): motion still fails often - tighten debounce/throttle further
    motionThrottleEnabled: true,
    motionThrottleMs: 600,
    motionDebounceMs: 200,
    ignoreMovementState: true,
    forceTimeUpdates: true,
    // WHY(P2595 / GH#550): no relay - DynCap must strip Channel 1 / Button 1
    hasRelay: false,
    // WHY(P2595): lux updates prove life when DP9 silent - paint presence from lux rate
    syncPresenceFromLuxInference: true,
    // WHY(P2597 / Z2M ZY-M100-24GV3 find_switch): DP101 OFF -> lux OK, distance forever null
    enableFindSwitchOnBoot: true,
    // WHY(P2597): ambient lux floods are small deltas - lower rate gate for lux->presence
    luxPresenceRateThreshold: 3,
    luxPresenceMinAbsDelta: 8,
    dpMap: {
      1: {
        cap: 'alarm_motion',
        type: 'presence_enum_gkfbdvyx',
        enumMap: { 0: false, 1: true, 2: true },
        useInference: true,
        unreliable: true,
      },
      // WHY(P2705 / GH#550 + Z2M#25692): MCU amnesia - Homey settings must map to DPs
      // or restore/onSettings never push range/sensitivity/timeout (looks dead >3.5m).
      2: { cap: null, setting: 'radar_sensitivity', internal: 'move_sensitivity' },
      // WHY(P2583): Z2M ÷100 vs ZHA ×0.1 - dual-scale via TuyaRadarRangeScale
      3: { cap: null, internal: 'detection_distance_min', radarRangeScale: true, maxMeters: 9 },
      4: {
        cap: null,
        setting: 'detection_range',
        internal: 'detection_distance_max',
        radarRangeScale: true,
        maxMeters: 9,
      },
      // WHY(P2595 / Z2M ZY-M100-24GV3): DP9 distance = ÷10 preferred
      // WHY(P2715 / GH#550): dual-scale when MCU sends cm (>=100) instead of dm
      9: {
        cap: 'measure_luminance.distance',
        radarDistanceScale: true,
        preferDivisor: 10,
        maxMeters: 9,
      },
      // WHY(P2618 / GH#550 Gmail): V3 illuminance is DP103 ONLY (Z2M).
      // Mapping DP10 as lux_direct painted junk (lux=1) and killed real DP103 updates.
      10: { cap: null, internal: 'illuminance_v2_compat' },
      // WHY(P2597 / Z2M DP101 find_switch): distance tracking - auto ON after pair
      101: {
        cap: null,
        internal: 'distance_tracking',
        type: 'bool',
        autoEnableFindSwitch: true,
      },
      102: { cap: null, setting: 'entry_sensitivity', internal: 'presence_sensitivity' },
      103: { cap: 'measure_luminance', type: 'lux_direct' },
      // WHY(P2604 / Z2M ZY-M100-24GV3): V3 has NO DP104 presence - do not map as alarm_motion
      // (V2 used 104; mapping it on gkfbdvyx caused silent lux/distance races after re-pair).
      104: { cap: null, internal: 'motion_state_v2_compat' },
      105: { cap: null, setting: 'departure_delay', internal: 'fading_time' },
    }
  },

  // TYPE B2: ZG-204ZV MULTISENSOR
  // P64.12: DP mapping aligned with Z2M herdsman-converters (canonical source).
  // Z2M ZG-204ZV uses: DP 102=fading_time, 104=humidity_calibration,
  // 105=temperature_calibration, 107=illuminance_interval, 108=indicator,
  // 109=temperature_unit. We previously had 102/103/104/105/107 SWAPPED.
  // WHY(P2791): ZY-M100-24GV2 exact layout for _TZE204_7gclukjs (physical interview EP1 [0,4,5,61184];
  // JohanBendz/com.tuya.zigbee#803 issuecomment 2026-09-29). The generic map read DP104 (binary presence)
  // as lux and ignored DP103 (lux). DP1 state 0 none / 1 presence / 2 move, DP9 distance ÷10.
  'ZY_M100_24GV2': {
    sensors: ['_TZE204_7gclukjs'],
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    hasIlluminance: true,
    hasRelay: false,
    noTemperature: true,
    noHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum', enumMap: { 0: false, 1: true, 2: true } },
      2: { cap: null, internal: 'move_sensitivity' },
      3: { cap: null, internal: 'detection_distance_min', divisor: 100 },
      4: { cap: null, internal: 'detection_distance_max', divisor: 100 },
      9: { cap: 'measure_luminance.distance', divisor: 10 },
      102: { cap: null, internal: 'presence_sensitivity' },
      103: { cap: 'measure_luminance', type: 'lux_direct' },
      104: { cap: 'alarm_motion', type: 'presence_bool' },
      105: { cap: null, internal: 'fading_time' },
    }
  },

  'ZG_204ZV_MULTISENSOR': {
    sensors: [
      '_TZE200_grgol3xp', '_TZE204_grgol3xp',
      '_TZE200_uli8wasj', '_TZE204_uli8wasj',
      '_TZE200_rhgsbacq', '_TZE204_rhgsbacq',
      '_TZE200_y8jijhba', '_TZE204_y8jijhba',
      // Weekly upstream 2026-11-16: HYSYIOT HS204ZV (TS0202 modelId, so the ZG-204ZV model route misses it)
      '_TZD200_vfh3tuo1',
      'HOBEIAN',
      // WHY(P2415): do NOT list _TZ3000_8bxrzyxz here - din_rail couple, not ZG-204ZV
    ],
    modelId: 'ZG-204ZV',
    battery: true,
    // WHY(forum #2392): sleepy 2xAAA end device (deCONZ sleeper:true, ZHA skip_configuration).
    // It reports its own DPs; the default 60 s dataQuery loop only drains the batteries.
    needsPolling: false,
    // WHY(forum #2392): Z2M + deCONZ use DP106 raw lux; ZCL 0x0400 stays a fallback until DP106 arrives.
    luxDpPrimary: true,
    hasIlluminance: true,
    noTemperature: false,
    noHumidity: false,
    luxSmoothingEnabled: true,
    luxMinChangePercent: 15,
    motionThrottleEnabled: true,
    motionThrottleMs: 5000,
    motionDebounceMs: 3000,
    noIasMotion: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      101: { cap: 'measure_humidity', divisor: 1 },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      108: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M onOff
      109: { cap: null, setting: 'temperature_unit' },
      110: { cap: 'measure_battery', divisor: 1 },
      111: { cap: 'measure_temperature', smartDivisor: true },
      // WHY(forum #2392): the device reported DP2=12; Z2M and ZHA define sensitivity as 0-19.
      2: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 19 },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      103: { cap: null, setting: 'anti_interference' },
      104: { cap: null, setting: 'humidity_calibration', min: -30, max: 30 },
      105: { cap: null, setting: 'temperature_calibration', min: -20, max: 20 },
      107: { cap: null, setting: 'illuminance_interval', min: 1, max: 720 },
      // Best-effort extra DPs (not in Z2M, but observed in some firmware variants)
      3: { cap: 'measure_temperature', smartDivisor: true },
      4: { cap: 'measure_humidity', multiplier: 10 },
      9: { cap: 'measure_luminance', type: 'lux_direct' },
      10: { cap: 'measure_battery', divisor: 1 },
      11: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 19 },
      17: { cap: 'alarm_generic', type: 'bool', flowTrigger: 'sos_pressed' },
      18: { cap: 'alarm_generic', type: 'bool', flowTrigger: 'sos_pressed' },
      113: { cap: null, internal: 'radar_scene' },
      119: { cap: null, internal: 'radar_breathing' },
      122: { cap: null, internal: 'radar_energy' },
      123: { cap: null, internal: 'radar_static_energy' },
      124: { cap: null, internal: 'radar_self_test' },
    }
  },

  // TYPE D: TZE284_IADRO9BF (Low DP) - with multi-zone support (Idea #21)
  'TZE284_IADRO9BF': {
    configName: 'TZE284_IADRO9BF',
    sensors: [
      '_TZE284_iadro9bf', '_TZE204_iadro9bf',
      '_TZE204_qasjif9e', '_TZE284_qasjif9e',
      '_TZE204_ztqnh5cg', '_TZE284_ztqnh5cg',
      '_TZE284_sbyx0lm6',
      '_TZE284_debczeci',
      '_TZE284_ar5przmw',
      '_TZE284_rlytpmij', '_TZE284_pzm3wab5',
      '_TZE284_twybxdzl', '_TZE284_hgeqeyuv', '_TZE284_vceqncho',
      '_TZE284_who1jxwd', '_TZE284_9ovska9w', '_TZE284_bquwrqh1',
      '_TZE284_gw05grph', '_TZE284_chcnj5st',
      '_TZE200_qasjif9e',
      '_TZE200_ya4ft0w4', '_TZE204_ya4ft0w4',
      '_TZE200_sgfmfpiy', '_TZE204_sgfmfpiy',
      '_TZE200_ikvncluo', '_TZE200_nbkshs6k', '_TZE204_nbkshs6k',
      '_TZE204_bvfld3xc', '_TZE204_sbkgeilo',
      '_TZE200_f1pvdgoh', '_TZE200_hyhl5y36',
      '_TZE204_b8vxct9l', '_TZE204_hyt4iucb',
    ],
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    hasIlluminance: true,
    hasMultiZone: true,
    noTemperature: true,
    noHumidity: true,
    needsPolling: false,
    invertPresence: false,
    useIntelligentInference: true,
    useDistanceInference: true,
    useAggressivePolling: false,
    ultraAggressiveLuxSmoothing: true,
    luxSmoothingWindowMs: 120000,
    luxOscillationLock: true,
    ultraAggressiveDebounce: true,
    firmwareQuirks: {
      74: { presenceWorking: true, inferenceWeight: 0.2 },
      78: { presenceWorking: false, inferenceWeight: 1.0 },
    },
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool', useInference: true, unreliable: true },
      2: { cap: null, setting: 'radar_sensitivity', min: 0, max: 9 },
      3: { cap: null, setting: 'min_range', divisor: 100, min: 0, max: 950 },
      4: { cap: null, setting: 'max_range', divisor: 100, feedInference: true, min: 0, max: 950 },
      6: { cap: null, internal: 'self_test' },
      9: { cap: 'measure_luminance.distance', smartDivisor: true, feedInference: true, primaryInference: true },
      12: { cap: 'measure_luminance', type: 'lux_direct', ultraSmooth: true },
      // Idea #21: Multi-zone presence detection DPs
      13: { cap: 'alarm_motion.zone1', type: 'presence_bool', zone: 1 },
      14: { cap: 'alarm_motion.zone2', type: 'presence_bool', zone: 2 },
      15: { cap: 'alarm_motion.zone3', type: 'presence_bool', zone: 3 },
      16: { cap: 'measure_luminance.distance.zone1', smartDivisor: true, zone: 1 },
      17: { cap: 'measure_luminance.distance.zone2', smartDivisor: true, zone: 2 },
      18: { cap: 'measure_luminance.distance.zone3', smartDivisor: true, zone: 3 },
      19: { cap: 'measure_motion.classification', type: 'movement_enum', zone: 0 },
      101: { cap: null, setting: 'detection_delay', divisor: 10, min: 0, max: 100 },
      102: { cap: null, setting: 'fading_time', divisor: 10, min: 5, max: 15000 },
      104: { cap: 'alarm_motion', type: 'presence_enum', enumMap: { 0: false, 1: true, 2: true } },
    }
  },

  // P3617 / Homey forum #2317 (@Thomas_Lautenbach) / Z2M PR #11141:
  // Battery-powered 24GHz PIR + mmWave presence sensor (TS0601-PIR-Sensor).
  // DP1 uses Z2M trueFalse0 (0 = present, 1 = clear) -> invertPresence: true.
  'TUYA_PIR_24GHZ_JUZAGO6I': {
    configName: 'TUYA_PIR_24GHZ_JUZAGO6I',
    sensors: [
      '_TZE200_juzago6i',
    ],
    modelId: 'TS0601-PIR-Sensor',
    battery: true,
    zclBattery: true,
    mainsPowered: false,
    noBatteryCapability: false,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    invertPresence: true,
    useTuyaDP: true,
    writableDPs: [101, 103, 105, 106],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      4: { cap: 'measure_battery', type: 'battery' },
      12: { cap: 'measure_luminance', type: 'lux_direct' },
      101: { cap: null, setting: 'detection_range', min: 1, max: 6 },
      103: { cap: null, setting: 'fading_time', min: 10, max: 180 },
      104: { cap: null, internal: 'last_time' },
      105: { cap: null, setting: 'static_detection_sensitivity', min: 1, max: 10 },
      106: { cap: null, setting: 'motion_detection_sensitivity', min: 1, max: 10 },
    },
  },

  // TYPE G: HOBEIAN_ZG204ZM (Hybrid) - Z2M herdsman tuya.ts canonical (P2421)
  // WHY: old map invented large/small/micro DPs + used DP3 as distance; Z2M locks
  // DP2=static_detection_sensitivity, DP4=static_detection_distance/100, DP101=motion_state.
  'HOBEIAN_ZG204ZM': {
    configName: 'HOBEIAN_ZG204ZM',
    sensors: [
      'HOBEIAN',
      '_TZE200_2aaelwxk', '_TZE204_2aaelwxk',
      // WHY(P3141 / Johan #1481): _TZE200_kb5noeto+TS0601 is IAS motion on pir_sensor_2, not this radar map.
      '_TZE200_tyffvoij', '_TZE204_tyffvoij',
      '_TZE200_yflzeeqj', '_TZE204_yflzeeqj',
    ],
    modelId: 'ZG-204ZM',
    battery: true,
    useZcl: true,
    useIasZone: true,
    useTuyaDP: true,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    noIasMotion: true,
    // WHY(P2591 Software Shield): ZG-204 lux spam same Contre quoi as MTG075 (Module 1+2)
    floodCalm: true,
    survivalWatchdog: true,
    survivalWatchdogMarginSec: 5,
    dpThrottleMs: { 106: 10000 },
    dpMinDelta: { 106: 5 },
    writableDPs: [2, 4, 102, 107, 122, 123],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'static_detection_sensitivity', min: 0, max: 10 },
      // WHY(P3155): Z2M ZG-204ZM DP4 divideBy100, step 0.01 m (settings step follows)
      4: { cap: null, setting: 'static_detection_distance', divisor: 100, min: 0, max: 6, step: 0.01 },
      101: { cap: 'alarm_motion', type: 'motion_state_enum', enumMap: { 0: false, 1: true, 2: true, 3: true } },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      // WHY(P3141 / forum #5538 ZG-204ZM "no control"): Z2M hobeian.ts DP107=onOff (bool),
      // DP122=lookup enum. Untyped entries were TX'd as 4-byte VALUE -> MCU ignored the write,
      // and the RX enum (number) never matched the string dropdown ids.
      107: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } },
      121: { cap: 'measure_battery', divisor: 1 },
      122: {
        cap: null,
        setting: 'motion_detection_mode',
        type: 'enum',
        enumMap: { 0: '0', 1: '1', 2: '2' },
        reverseEnumMap: { 0: 0, 1: 1, 2: 2, only_pir: 0, pir_and_radar: 1, only_radar: 2 },
      },
      123: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 10 },
    }
  },

  // TYPE G2: HOBEIAN ZG-204ZH - presence + climate (Z2M P2421)
  'HOBEIAN_ZG204ZH': {
    configName: 'HOBEIAN_ZG204ZH',
    sensors: [
      '_TZE200_vuqzj1ej', '_TZE204_vuqzj1ej',
      '_TZE200_hdih4foa', '_TZE204_hdih4foa',
    ],
    modelId: 'ZG-204ZH',
    battery: true,
    useTuyaDP: true,
    hasIlluminance: true,
    noTemperature: false,
    noHumidity: false,
    noIasMotion: true,
    // WHY(P2591 Software Shield): lux throttle + survival watchdog (Module 1+2)
    floodCalm: true,
    survivalWatchdog: true,
    survivalWatchdogMarginSec: 5,
    dpThrottleMs: { 106: 10000 },
    dpMinDelta: { 106: 5 },
    writableDPs: [2, 4, 102, 104, 105, 107, 108, 109, 112, 123],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'static_detection_sensitivity', min: 0, max: 10 },
      4: { cap: null, setting: 'static_detection_distance', divisor: 100, min: 0, max: 5 },
      101: { cap: 'measure_humidity', divisor: 1 },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      103: { cap: 'alarm_motion', type: 'motion_state_enum', enumMap: { 0: false, 1: true, 2: true, 3: true } },
      104: { cap: null, setting: 'humidity_calibration', min: -30, max: 30 },
      105: { cap: null, setting: 'temperature_calibration', divisor: 10, min: -20, max: 20 },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      107: { cap: null, setting: 'illuminance_interval', min: 1, max: 720 },
      108: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M onOff
      109: { cap: null, setting: 'temperature_unit' },
      110: { cap: 'measure_battery', divisor: 1 },
      111: { cap: 'measure_temperature', smartDivisor: true },
      // WHY(P3161): ZH DP112 semantics differ from ZM DP122 (Z2M hobeian.ts ZG-204ZH lookup
      // pir_and_radar=0, pir_or_radar=1, only_radar=2) -> own dropdown, typed enum TX, RX sync back.
      112: {
        cap: null,
        setting: 'zh_motion_detection_mode',
        type: 'enum',
        enumMap: { 0: '0', 1: '1', 2: '2' },
        reverseEnumMap: { 0: 0, 1: 1, 2: 2, pir_and_radar: 0, pir_or_radar: 1, only_radar: 2 },
      },
      123: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 10 },
    }
  },

  // TYPE G3: HOBEIAN ZG-302ZM motion sensing switch (Z2M P2421)
  'HOBEIAN_ZG302ZM': {
    configName: 'HOBEIAN_ZG302ZM',
    sensors: [
      '_TZE200_kccdzaeo', '_TZE200_s7rsrtbg', '_TZE200_tmszbtzq',
      '_TZE200_bfmfhxra', '_TZE200_ahpcyzth', '_TZE200_kijxnb8q',
    ],
    modelId: 'ZG-302ZM',
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    useTuyaDP: true,
    hasIlluminance: false,
    hasRelay: true,
    relayDp: 101,
    noTemperature: true,
    noHumidity: true,
    noIasMotion: true,
    writableDPs: [2, 4, 101, 102, 103, 108, 111, 112, 113, 114, 115],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'radar_sensitivity', min: 0, max: 19 },
      4: { cap: 'measure_luminance.distance', divisor: 100 },
      101: { cap: 'onoff', type: 'bool' },
      102: { cap: null, internal: 'switch2' },
      103: { cap: null, internal: 'switch3' },
      108: { cap: null, internal: 'trigger_switch' },
      111: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M onOff
      112: { cap: null, setting: 'power_on_behavior' },
      113: { cap: null, internal: 'auto_on' },
      114: { cap: null, setting: 'fading_time', min: 5, max: 28800 },
      115: { cap: null, internal: 'auto_off' },
    }
  },

  // TYPE G4: HOBEIAN ZG-302ZL motion sensing switch (Z2M P2421) - different DP layout
  'HOBEIAN_ZG302ZL': {
    configName: 'HOBEIAN_ZG302ZL',
    sensors: [
      '_TZE200_khzbklyh', '_TZE200_df04ghrb', '_TZE200_toeldckg',
      '_TZE200_cqtamhh5', '_TZE200_xlnzk169', '_TZE200_llvwkkde',
    ],
    modelId: 'ZG-302ZL',
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    useTuyaDP: true,
    hasIlluminance: false,
    hasRelay: true,
    relayDp: 1,
    noTemperature: true,
    noHumidity: true,
    noIasMotion: false,
    // WHY(P3711 / forum #2381): _TZE200_khzbklyh advertises ZCL IAS Zone (1280) + OnOff (6)
    useIasZone: true,
    writableDPs: [1, 2, 3, 14, 16, 102, 103, 104, 105],
    dpMap: {
      101: { cap: 'alarm_motion', type: 'presence_bool' },
      102: { cap: null, setting: 'radar_sensitivity', min: 0, max: 19 },
      1: { cap: 'onoff', type: 'bool' },
      2: { cap: null, internal: 'switch2' },
      3: { cap: null, internal: 'switch3' },
      16: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M onOff
      103: { cap: null, setting: 'fading_time', min: 5, max: 28800 },
      14: { cap: null, setting: 'power_on_behavior' },
      104: { cap: null, internal: 'auto_on' },
      105: { cap: null, internal: 'auto_off' },
    }
  },

  // TYPE H: KA8L86IU Battery Presence Sensor (haadeess #374/#382/#399/#406)
  'KA8L86IU_BATTERY': {
    // WHY(P3429): Z2M hobeian.ts + deCONZ#8573 + ZHA#4837 + HA-Battery-Notes#5171 prove
    // _TZE200_ka8l86iu is HOBEIAN ZG-204ZK (CR2450, no lux, DP1 trueFalse1). Keep key for
    // backward-compat references while HOBEIAN_ZG204ZK owns the sensors SSOT.
    configName: 'HOBEIAN_ZG204ZK',
    sensors: [],
    modelId: 'ZG-204ZK',
    battery: true,
    batteries: ['CR2450'],
    useTuyaDP: true,
    hasRelay: false,
    hasIlluminance: false,
    noTemperature: true,
    noHumidity: true,
    noIasMotion: true,
    needsPolling: false, // P3432: same sleepy CR2450 radar as HOBEIAN_ZG204ZK
    writableDPs: [2, 4, 102, 107, 122, 123],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'static_detection_sensitivity', min: 0, max: 10 },
      4: { cap: 'measure_luminance.distance', setting: 'static_detection_distance', divisor: 100, min: 0, max: 5 },
      102: { cap: null, setting: 'fading_time', min: 10, max: 28800 },
      106: { cap: null, internal: 'unused_illuminance' },
      107: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } },
      121: { cap: 'measure_battery', divisor: 1 },
      122: { cap: null, setting: 'anti_interference', type: 'bool', enumMap: { 0: false, 1: true } },
      123: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 10 },
      // WHY(P3452 / diags 0955e51a + f98aae6e, fw 0107102026): DP124 (constant 10) is not in Z2M hobeian.ts;
      // left unmapped, DP-AUTO read it as measure_battery=10 and then blocked the real DP121 80 % as a jump.
      124: { cap: null, internal: 'unknown_dp124' },
    }
  },

  // TYPE G5: HOBEIAN ZG-204ZK (P2422 / P3428 Z2M hobeian.ts)
  // TYPE G3 (P3524): ZG-205Z/A 5.8GHz/24GHz mains presence radar (TS0225 + _TZE200_2aaelwxk ...).
  // PROFILE STATUS: UNCONFIRMED (no Homey interview/diag for this exact device yet). Best-evidence profile
  // from two independent public sources that agree DP by DP, owner rule t1135u "implement even when unconfirmed":
  //  - Z2M zigbee-herdsman-converters src/devices/hobeian.ts ZG-205Z/A (Koenkk + contributors, Zigbee2MQTT #18612/#19803)
  //  - ZHA zha-device-handlers zhaquirks/tuya/tuya_motion.py (TuyaQuirkBuilder TS0225, zigpy contributors)
  // Exact couples only (zhc fingerprint lists), routed in getSensorConfig() by manufacturer + modelId,
  // never by manufacturer alone: _TZE200_2aaelwxk|TS0601 is the battery ZG-204ZM (HOBEIAN_ZG204ZM above).
  // Interview signature (Z2M #19803, ZHA #2551, Johan #506/#831, Hubitat 122283): Router, mains, EP1 device type
  // 0x0402, in-clusters 0x0000 0x0003 0x0400 0x0500 0xE000 0xE002 0xEE00 0xEF00, EP242 green power. Not the
  // Linptech/Moes _TZ3218_ TS0225 (IAS occupancy + 0xE002 attributes): that is a different map.
  // Rx/Tx layers: EF00 DP map below is primary (zhc + ZHA); IAS 0x0500 is only a fallback until the first DP1
  // frame (iasMotionFallbackOnly); ZCL 0x0400 lux is only a fallback until the first DP106 frame (luxDpPrimary,
  // Z2M #19803: ZCL value reads 100x too high). DP101 and DP122 stay internal on purpose (unconfirmed: the
  // distance inference guards could clear a real presence), settings carry the tunables.
  'HOBEIAN_ZG205ZA': {
    configName: 'HOBEIAN_ZG205ZA',
    // exact couples are routed in getSensorConfig() (ZG205ZA_COUPLES), HOBEIAN is a brand, not a manufacturer key
    sensors: [],
    modelId: 'ZG-205Z/A',
    unconfirmed: true,
    battery: false,
    mainsPowered: true,
    noBatteryCapability: true,
    suppressBatteryCapability: true,
    disableBatteryReporting: true,
    needsPolling: false,
    useZcl: true,
    useIasZone: true,
    useTuyaDP: true,
    iasMotionFallbackOnly: true,
    luxDpPrimary: true,
    exactDpMap: true,
    hasRelay: false,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    invertPresence: false,
    writableDPs: [2, 4, 102, 104, 105, 107, 108, 109, 123],
    // shared radar settings page -> zhc names (departure delay = fading_time, range = DP4 distance, sensitivity = DP2)
    settingAliases: {
      departure_delay: 'fading_time',
      detection_range: 'large_motion_distance',
      radar_sensitivity: 'large_motion_sensitivity',
    },
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'large_motion_sensitivity', min: 0, max: 10 },
      4: { cap: null, setting: 'large_motion_distance', divisor: 100, min: 0, max: 10, step: 0.01 },
      // none 0, large 1, medium 2, small 3, far 4, near 5 (zhc; ZHA names 4/5 Huge/Gigantic)
      101: { cap: null, internal: 'motion_state' },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      104: { cap: null, setting: 'medium_motion_distance', divisor: 100, min: 0, max: 6, step: 0.01 },
      105: { cap: null, setting: 'medium_motion_sensitivity', min: 0, max: 10 },
      // raw lux (zhc valueConverter.raw since the 2024-07 fix 1a923cf, ZHA illuminance_lux): never /100
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      107: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } },
      108: { cap: null, setting: 'small_detection_distance', divisor: 100, min: 0, max: 6, step: 0.01 },
      109: { cap: null, setting: 'small_detection_sensitivity', min: 0, max: 10 },
      // zhc only: target_distance /100 (m)
      122: { cap: null, internal: 'target_distance', divisor: 100 },
      123: { cap: null, setting: 'minimum_range', divisor: 100, min: 0, max: 6, step: 0.01 },
    }
  },

  'HOBEIAN_ZG204ZK': {
    configName: 'HOBEIAN_ZG204ZK',
    sensors: ['_TZE200_ka8l86iu', '_TZE200_zbfmvj13', '_TZE204_ka8l86iu', '_TZE204_zbfmvj13', '_TZE284_ka8l86iu', '_TZE284_zbfmvj13'],
    modelId: 'ZG-204ZK',
    battery: true,
    // WHY(P3429 / HA-Battery-Notes#5171 / ZHA#4837 / SmartHomeScene): physical hardware uses 1x CR2450
    batteries: ['CR2450'],
    useTuyaDP: true,
    hasRelay: false,
    hasIlluminance: false,
    noTemperature: true,
    noHumidity: true,
    // WHY(deCONZ#8573): IAS Zone 0x0500 sticks at 0x0001 after enroll; rely on Tuya DP1
    noIasMotion: true,
    // WHY(P3432 / #2283): sleepy CR2450 radar reports DPs on its own (Z2M tuyaBase, no poll) -
    // a 60 s dataQuery loop only queues frames the radio never wakes for and drains the cell.
    needsPolling: false,
    writableDPs: [2, 4, 102, 107, 122, 123],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'static_detection_sensitivity', min: 0, max: 10 },
      4: { cap: 'measure_luminance.distance', setting: 'static_detection_distance', divisor: 100, min: 0, max: 5 },
      102: { cap: null, setting: 'fading_time', min: 10, max: 28800 },
      // WHY(P3429 / SmartThings Edge general_2.lua): some ZG-204ZK firmwares emit DP106 without photodiode;
      // keep internal so _handleDP never leaks to super._handleDP / DynCap to spawn phantom lux.
      106: { cap: null, internal: 'unused_illuminance' },
      107: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M onOff
      121: { cap: 'measure_battery', divisor: 1 },
      122: { cap: null, setting: 'anti_interference', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M ZG-204ZK onOff
      123: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 10 },
      // WHY(P3452 / diags 0955e51a + f98aae6e, fw 0107102026): DP124 (constant 10) is not in Z2M hobeian.ts;
      // left unmapped, DP-AUTO read it as measure_battery=10 and then blocked the real DP121 80 % as a jump.
      124: { cap: null, internal: 'unknown_dp124' },
    }
  },

  // TYPE G5b: HOBEIAN ZG-204ZL luminance PIR (P3442, Z2M hobeian.ts ZG-204ZL/HS204ZL, exact TS0601 list)
  // WHY: _TZE200_3towulqd fell to DEFAULT: DP1 read as presence_enum (Z2M trueFalse0: 0 = occupied,
  // so motion was inverted), DP105 mapped to motion although Z2M has no DP105, and a 60 s dataQuery
  // loop on a sleepy battery PIR. DP105 = illuminance interval on the _TZE200_ firmware (ZHA tuya_motion.py
  // _TZE200_3towulqd quirk, dp 105 tuya_number; ZHA PR 5495 notes HOBEIAN units moved it to DP102).
  'HOBEIAN_ZG204ZL': {
    configName: 'HOBEIAN_ZG204ZL',
    sensors: ['_TZE200_3towulqd', '_TZE200_1ibpyhdc', '_TZE200_bh3n6gk8', '_TZE200_ttcovulf', '_TZE200_gjldowol',
      '_TZE200_s6hzw8g2', '_TZE200_jxyhl4eq', '_TZE200_qxyh4r7g', '_TZE200_na5qlzow', '_TZD200_gfng0whq'],
    modelId: 'ZG-204ZL',
    battery: true,
    useTuyaDP: true,
    hasRelay: false,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    needsPolling: false,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum', enumMap: { 0: true, 1: false } },
      4: { cap: 'measure_battery', divisor: 1 },
      9: { cap: null, internal: 'pir_sensitivity' },
      10: { cap: null, internal: 'keep_time' },
      12: { cap: 'measure_luminance', type: 'lux_direct' },
      101: { cap: 'measure_luminance', type: 'lux_direct' },
      102: { cap: null, internal: 'illuminance_interval' },
      105: { cap: null, internal: 'illuminance_interval' },
    }
  },

  // TYPE G5c: HOBEIAN ZG-204Z plain PIR (P3491, forum 140352 #2299 DomLAJO interview)
  // WHY: modelId ZG-204Z (interview: 0x0000 0x0003 0x0500 0x0406 0xEF00 0x0001, zoneType motionSensor,
  // occupancySensorType pir) fell through to the HOBEIAN brand-only HOBEIAN_ZG204ZM_FALLBACK: a
  // luminance + EF00 DP radar map, a 60 s dataQuery on a sleepy battery PIR, and noIasMotion.
  // Z2M zigbee-herdsman-converters hobeian.ts ZG-204Z (Koenkk and contributors) has no tuyaBase and no DP:
  // motion = IAS Zone ssIasZone alarm_1, battery = genPowerCfg only, no illuminance, no temperature.
  // So: IAS (+ occupancySensing 0x0406 RX fallback in the base) primary, battery from 0x0001, no EF00 TX.
  'HOBEIAN_ZG204Z': {
    configName: 'HOBEIAN_ZG204Z',
    // P3577: plain PIR - no radar distance, no lux (Z2M hobeian.ts ZG-204Z, deCONZ hobeian_ZG-204Z)
    pirOnly: true,
    // exact modelId only (routed in getSensorConfig); no manufacturer ids: HOBEIAN is a brand, not a couple
    sensors: [],
    modelId: 'ZG-204Z',
    battery: true,
    zclBattery: true,
    useZcl: true,
    useIasZone: true,
    useTuyaDP: false,
    noDpQuery: true,
    hasRelay: false,
    hasIlluminance: false,
    noTemperature: true,
    noHumidity: true,
    needsPolling: false,
    dpMap: {},
  },

  // TYPE G6: HOBEIAN ZG-204ZE (P2422 Z2M)
  'HOBEIAN_ZG204ZE': {
    configName: 'HOBEIAN_ZG204ZE',
    sensors: ['_TZE200_4pm4pekt', '_TZE200_cq8lu23i', '_TZE200_y8jijhba'],
    modelId: 'ZG-204ZE',
    battery: true,
    useTuyaDP: true,
    hasIlluminance: true,
    noTemperature: true,
    noHumidity: true,
    noIasMotion: true,
    writableDPs: [2, 102, 107, 108],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'motion_detection_sensitivity', min: 0, max: 19 },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      107: { cap: null, setting: 'illuminance_interval', min: 1, max: 720 },
      108: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M onOff
      110: { cap: 'measure_battery', divisor: 1 },
    }
  },

  // TYPE G7: HOBEIAN ZG-204ZQ PIR + climate (P2422 Z2M)
  'HOBEIAN_ZG204ZQ': {
    configName: 'HOBEIAN_ZG204ZQ',
    sensors: ['_TZE200_p9zbdqgs'],
    modelId: 'ZG-204ZQ',
    battery: true,
    useTuyaDP: true,
    hasIlluminance: true,
    noTemperature: false,
    noHumidity: false,
    noIasMotion: true,
    writableDPs: [102, 104, 105, 107, 108, 109],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      101: { cap: 'measure_humidity', divisor: 1 },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      104: { cap: null, setting: 'humidity_calibration', min: -30, max: 30 },
      105: { cap: null, setting: 'temperature_calibration', divisor: 10, min: -20, max: 20 },
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      107: { cap: null, setting: 'illuminance_interval', min: 1, max: 720 },
      108: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M onOff
      109: { cap: null, setting: 'temperature_unit' },
      110: { cap: 'measure_battery', divisor: 1 },
      111: { cap: 'measure_temperature', smartDivisor: true },
    }
  },

  // TYPE G8: HOBEIAN ZG-204ZX mmWave + T&H (P2422 Z2M)
  'HOBEIAN_ZG204ZX': {
    configName: 'HOBEIAN_ZG204ZX',
    // Weekly upstream 2026-11-16: _TZD200_5ziwcyoe = HYSYIOT HS204ZX, same Z2M ZG-204ZX definition
    sensors: ['_TZE200_w0ap83qu', '_TZD200_5ziwcyoe'],
    modelId: 'ZG-204ZX',
    battery: true,
    useTuyaDP: true,
    hasIlluminance: true,
    noTemperature: false,
    noHumidity: false,
    noIasMotion: true,
    writableDPs: [2, 4, 102, 103, 108],
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_bool' },
      2: { cap: null, setting: 'static_detection_sensitivity', min: 0, max: 10 },
      4: { cap: null, setting: 'static_detection_distance', divisor: 100, min: 0, max: 5 },
      102: { cap: null, setting: 'fading_time', min: 0, max: 28800 },
      103: { cap: null, setting: 'anti_interference', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 Z2M ZG-204ZX onOff
      109: { cap: null, setting: 'temperature_unit' }, // P3220 zhc hobeian.ts ZG-204ZX DP109 (0 C, 1 F)
      108: { cap: null, setting: 'indicator', type: 'bool', enumMap: { 0: false, 1: true } }, // P3155 additive: Z2M ZG-204ZX DP108 indicator
      106: { cap: 'measure_luminance', type: 'lux_direct' },
      // Soft climate extras observed on sibling firmwares
      101: { cap: 'measure_humidity', divisor: 1 },
      110: { cap: 'measure_battery', divisor: 1 },
      111: { cap: 'measure_temperature', smartDivisor: true },
    }
  },

  // WHY(P2812 / #2262): _TZE*_gnpflcoq+TS0601 lives on motion_sensor_radar_mmwave (P2270/P2271),
  // not presence_sensor_radar - registry forbidMode couple. DP map stays in mmwave device.js.

  // DEFAULT fallback - safe generic radar config (multi-zone only on dedicated profiles)
  'DEFAULT': {
    sensors: [],
    configName: 'DEFAULT',
    battery: false,
    hasIlluminance: true,
    hasMultiZone: false,
    needsPolling: true,
    noTemperature: true,
    noHumidity: true,
    dpMap: {
      1: { cap: 'alarm_motion', type: 'presence_enum' },
      9: { cap: 'measure_luminance.distance', smartDivisor: true },
      12: { cap: 'measure_luminance', type: 'lux_direct' },
      104: { cap: 'measure_luminance', type: 'lux_direct' },
      105: { cap: 'alarm_motion', type: 'presence_enum' },
      109: { cap: 'measure_luminance.distance', smartDivisor: true },
      112: { cap: 'alarm_motion', type: 'presence_bool' },
      119: { cap: 'alarm_motion', type: 'presence_bool' },
    }
  },
};

const MANUFACTURER_CONFIG_MAP = {};
for (const [configName, config] of Object.entries(SENSOR_CONFIGS)) {
  for (const mfr of config.sensors || []) {
    MANUFACTURER_CONFIG_MAP[normalize(mfr)] = { ...config, configName };
  }
}

// P3524 ZG-205Z/A exact couples (zhc hobeian.ts fingerprint + ZHA tuya_motion.py TS0225 quirk). Lower-case keys.
// TS0225 + _TZD200_ pair is zhc only (HYSYIOT HS205Z/A whitelabel). HOBEIAN is matched on the 7016 module only.
const ZG205ZA_COUPLES = {
  'TS0225': ['_tze200_2aaelwxk', '_tze200_crq3r3la', '_tzd200_sjq0qok6', '_tzd200_1a9lu9iy'],
  'CK-BL702-MWS-01(7016)': ['hobeian', '_tze200_crq3r3la'],
};
// zhc zigbeeModel / modelID-only fingerprints of the same definition
const ZG205ZA_MODEL_IDS = ['ZG-205Z/A', 'HS205Z/A', 'HS205Z'];
function isZg205zaCouple(cleanMfr, modelUpper) {
  if (!modelUpper) {return false;}
  if (ZG205ZA_MODEL_IDS.includes(modelUpper)) {return true;}
  const mfrs = ZG205ZA_COUPLES[modelUpper];
  return !!mfrs && mfrs.includes(normalize(cleanMfr));
}

function getSensorConfig(manufacturerName, modelId = null) {
  // WHY(P2421/P2422): route by modelId first, then verified TZE mfr - never invent pid.
  const cleanMfr = manufacturerName && manufacturerName !== 'null' ? String(manufacturerName).trim() : '';
  const model = modelId && modelId !== 'null' ? String(modelId).trim().toUpperCase() : '';
  // WHY(P3524): exact ZG-205Z/A couples first (TS0225 + _TZE200_2aaelwxk is NOT the ZG-204ZM map). Unconfirmed profile.
  if (isZg205zaCouple(cleanMfr, model)) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG205ZA, configName: 'HOBEIAN_ZG205ZA' };
  }
  // WHY(P3491): exact modelId ZG-204Z (plain PIR) - must precede every includes() route below.
  if (model === 'ZG-204Z') {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204Z, configName: 'HOBEIAN_ZG204Z' };
  }
  if (model.includes('ZG-204ZH') || model.includes('AY208Z')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZH, configName: 'HOBEIAN_ZG204ZH' };
  }
  if (model.includes('ZG-204ZX') || model.includes('HS204ZX')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZX, configName: 'HOBEIAN_ZG204ZX' };
  }
  if (model.includes('ZG-204ZK') || model.includes('AY-204ZX') || model.includes('ZG-204ZP') || model.includes('TZ-24G-MZ')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZK, configName: 'HOBEIAN_ZG204ZK' };
  }
  if (model.includes('ZG-204ZL') || model.includes('HS204ZL')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZL, configName: 'HOBEIAN_ZG204ZL' };
  }
  if (model.includes('ZG-204ZE') || containsCI(cleanMfr, 'ZG-204ZE')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZE, configName: 'HOBEIAN_ZG204ZE' };
  }
  if (model.includes('ZG-204ZQ')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZQ, configName: 'HOBEIAN_ZG204ZQ' };
  }
  if (model.includes('ZG-204ZM') || model.includes('AY205Z')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZM, configName: 'HOBEIAN_ZG204ZM' };
  }
  if (model.includes('ZG-302ZM')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG302ZM, configName: 'HOBEIAN_ZG302ZM' };
  }
  if (model.includes('ZG-302ZL')) {
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG302ZL, configName: 'HOBEIAN_ZG302ZL' };
  }
  if (model.includes('ZG-204ZV') || model.includes('AY204T') || model.includes('HS204ZV')) {
    return { ...SENSOR_CONFIGS.ZG_204ZV_MULTISENSOR, configName: 'ZG_204ZV_MULTISENSOR' };
  }

  if (containsCI(cleanMfr, 'HOBEIAN') || containsCI(cleanMfr, 'HEOBIAN')) {
    // Brand-only: soft ZG204ZM (no climate phantoms) - never HOBEIAN_10G_MULTI
    return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZM, configName: 'HOBEIAN_ZG204ZM_FALLBACK' };
  }

  const mfrKey = normalize(cleanMfr);
  if (MANUFACTURER_CONFIG_MAP[mfrKey]) {return MANUFACTURER_CONFIG_MAP[mfrKey];}

  if (manufacturerName) {
    if (containsCI(manufacturerName, 'vuqzj1ej') || containsCI(manufacturerName, 'hdih4foa')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZH, configName: 'HOBEIAN_ZG204ZH' };
    }
    if (containsCI(cleanMfr, 'w0ap83qu') || containsCI(cleanMfr, '5ziwcyoe')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZX, configName: 'HOBEIAN_ZG204ZX' };
    }
    if (containsCI(cleanMfr, 'vfh3tuo1')) {
      return { ...SENSOR_CONFIGS.ZG_204ZV_MULTISENSOR, configName: 'ZG_204ZV_MULTISENSOR' };
    }
    if (containsCI(cleanMfr, 'ka8l86iu') || containsCI(cleanMfr, 'zbfmvj13')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZK, configName: 'HOBEIAN_ZG204ZK' };
    }
    if (containsCI(manufacturerName, '4pm4pekt') || containsCI(manufacturerName, 'cq8lu23i')
      || containsCI(manufacturerName, 'y8jijhba')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZE, configName: 'HOBEIAN_ZG204ZE' };
    }
    if (containsCI(manufacturerName, 'p9zbdqgs')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZQ, configName: 'HOBEIAN_ZG204ZQ' };
    }
    if (containsCI(manufacturerName, '2aaelwxk') || containsCI(manufacturerName, 'kb5noeto')
      || containsCI(manufacturerName, 'tyffvoij') || containsCI(manufacturerName, 'yflzeeqj')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG204ZM, configName: 'HOBEIAN_ZG204ZM' };
    }
    if (containsCI(manufacturerName, 'kccdzaeo') || containsCI(manufacturerName, 's7rsrtbg')
      || containsCI(manufacturerName, 'tmszbtzq') || containsCI(manufacturerName, 'bfmfhxra')
      || containsCI(manufacturerName, 'ahpcyzth') || containsCI(manufacturerName, 'kijxnb8q')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG302ZM, configName: 'HOBEIAN_ZG302ZM' };
    }
    if (containsCI(manufacturerName, 'khzbklyh') || containsCI(manufacturerName, 'df04ghrb')
      || containsCI(manufacturerName, 'toeldckg') || containsCI(manufacturerName, 'cqtamhh5')
      || containsCI(manufacturerName, 'xlnzk169') || containsCI(manufacturerName, 'llvwkkde')) {
      return { ...SENSOR_CONFIGS.HOBEIAN_ZG302ZL, configName: 'HOBEIAN_ZG302ZL' };
    }
    if (containsCI(manufacturerName, 'iadro9bf') || containsCI(manufacturerName, 'qasjif9e')) {
      return { ...SENSOR_CONFIGS.TZE284_IADRO9BF, configName: 'TZE284_IADRO9BF' };
    }
  }

  return SENSOR_CONFIGS.DEFAULT;
}

function transformPresence(value, type, invertPresence, configName) {
  if (type === 'presence_bool') {
    return invertPresence ? !value : !!value;
  }
  if (type === 'presence_enum') {
    // WHY (P2398): many radars use 0/1/2 (absent/move/present) - 2 must be present
    const bool = value === 1 || value === 2 || value === true;
    return invertPresence ? !bool : bool;
  }
  // v9.7.6 / P2398: gkfbdvyx-style enums - value 2 = present (not only 1).
  // Primary path in device.js uses mapping.enumMap; this is the fallback.
  if (type && type.startsWith('presence_enum_')) {
    const bool = value === 1 || value === 2 || value === true;
    return invertPresence ? !bool : bool;
  }
  if (type === 'motion_state_enum') {
    return value === 1 || value === 2 || value === 3;
  }
  // Idea #21: Movement classification enum
  // 0=none, 1=stationary, 2=micro-motion (breathing), 3=small motion (limb), 4=large motion (walking)
  if (type === 'movement_enum') {
    const MOVEMENT_LABELS = ['none', 'stationary', 'micro_motion', 'small_motion', 'large_motion'];
    return MOVEMENT_LABELS[value] || 'unknown';
  }
  return !!value;
}

module.exports = {
  SENSOR_CONFIGS,
  ZG205ZA_COUPLES,
  ZG205ZA_MODEL_IDS,
  isZg205zaCouple,
  getSensorConfig,
  transformPresence,
  normalize,
  containsCI
};
