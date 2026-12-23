'use strict';

const TU = require('../utils/TuyaNormalizer');
const { tuyaDpBool } = require('../tuya/tuyaDpBool');
const { resolveGang } = require('../utils/GangIndexResolver');
const { safeSetTimeout, safeClearTimeout } = require('../utils/safe-timers');
const DeviceOperatingMode = require('../zigbee/DeviceOperatingMode');

/**
 * +==============================================================================+
 * |   PhysicalButtonMixin v5.5.999 - Advanced Physical Button Detection         |
 * +==============================================================================+
 * |  Detects physical button presses vs app commands with support for:          |
 * |  - Single press                                                              |
 * |  - Double press                                                              |
 * |  - Long press (hold)                                                         |
 * |  - Triple press                                                              |
 * |  Manufacturer-specific timing profiles (BSEED=2000ms, default=500ms)        |
 * |  v5.5.999: Enhanced state tracking for all buttons (packetninja pattern)    |
 * +==============================================================================+
 */

/**
 * +==============================================================================+
 * |   MANUFACTURER-SPECIFIC DEVICE PROFILES                                      |
 * |   Based on Z2M, ZHA research and user feedback from forum                    |
 * +==============================================================================+
 * |   Sources:                                                                   |
 * |   - Z2M #14523: TS0003 individual channel issue                              |
 * |   - ZHA #2443: TS0003/TS0004 group toggle bug (0xE000/0xE001 clusters)       |
 * |   - Forum: BSEED, Zemismart, Moes switches user reports                      |
 * |   - PR #116: packetninja BSEED physical button detection                     |
 * +==============================================================================+
 */
const DEVICE_PROFILES = {
  // ============================================================================
  // BSEED Switches - Use ZCL only, clusters 0xE000/0xE001, slow response
  // From: PR #116, forum diagnostics, Blakadder database
  // ============================================================================
  '_TZ3000_blhvsaqf': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'BSEED'
  },
  '_TZ3000_ysdv91bk': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'BSEED'
  },
  '_TZ3000_hafsqare': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'BSEED'
  },
  '_TZ3000_e98krvvk': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'BSEED'
  },
  '_TZ3000_iedbgyxt': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'BSEED'
  },
  '_TZ3000_mrduubod': {
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'Moes/BSEED',
    productId: 'TS0014', gangCount: 4, buttonCount: 4,
    perEndpointControl: true, requiresExplicitBinding: true, source: 'homey_forum_2099'
  },
  // v5.8.1: BSEED 2-gang (Pieter_Pessers forum report)
  '_TZ3000_l9brjwau': {
    // WHY(P2455 / GH#544): wired BSEED TS0002 -> wall_switch_2gang_1way (not TS0012 invent).
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', brand: 'BSEED', productId: 'TS0002'
  },
  // v5.8.1: BSEED 3-gang
  '_TZ3000_qkixdnon': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', brand: 'BSEED', productId: 'TS0013'
  },
  '_TZ3000_v4l4b0lp': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', brand: 'BSEED', productId: 'TS0013'
  },
  '_TZ3000_zivfvd7h': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', brand: 'BSEED', productId: 'TS0013'
  },
  '_TZ3000_cfz9h9re': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', brand: 'BSEED', productId: 'TS0013'
  },

  // ============================================================================
  // Zemismart Switches - Similar to BSEED, have 0xE000/0xE001 clusters
  // ZHA #2443: "all gangs toggle together" bug - needs per-endpoint control
  // ============================================================================
  '_TZ3000_a37eix1s': { 
    appCommandWindow: 1500, doubleClickWindow: 400, longPressThreshold: 700,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'Zemismart',
    perEndpointControl: true  // Must send to specific endpoint, not broadcast
  },
  '_TZ3000_empogkya': { 
    appCommandWindow: 1500, doubleClickWindow: 400, longPressThreshold: 700,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'Zemismart',
    perEndpointControl: true
  },
  '_TZ3000_18ejxrzk': { 
    appCommandWindow: 1500, doubleClickWindow: 400, longPressThreshold: 700,
    protocol: 'zcl_only', customClusters: [0xE000, 0xE001], brand: 'Zemismart',
    perEndpointControl: true
  },

  // ============================================================================
  // Moes Switches - Various timing requirements per user feedback
  // Forum: Freddyboy / meter91 _TZ3000_zgyzgdua + TS0044 scene switch
  // WHY(P2253): hybrid RX (0xFD + E000 + raw + optional EF00) - NEVER write 0x8004
  // ============================================================================
  '_TZ3000_zgyzgdua': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', sceneSwitch: true, usesE000: true,
    productId: 'TS0044', buttonCount: 4, skip8004: true, writeSceneAttr: false,
    source: 'P2253_meter91_hybrid'
  },
  // WHY(P2554): Moes/SunBeech dfgbtub0 - HA/Z2M TS0042 + sacred TS0044 sibling.
  // Same 0xFD hybrid; never invent pid - profile is mfr-scoped, pid from interview.
  '_TZ3000_dfgbtub0': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    source: 'P2554_z2m_ha_dfgbtub0'
  },
  '_tz3000_dfgbtub0': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    source: 'P2554_z2m_ha_dfgbtub0'
  },
  // WHY: Nobø SWS-IZ diag 9cbf9eb6 - single-EP clusters 5/6/8, multi-button via
  // TS0044-RAW endpoint actions; never write genOnOff 0x8004 on this firmware.
  '_TZ3000_xffhmvhv': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Nobo', usesE000: false, productId: 'TS004F',
    buttonCount: 4, skip8004: true, source: 'gmail_diag_9cbf9eb6'
  },
  '_TZ3000_abrsvsou': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true
  },
  // WHY(P2317): Z2M TS0044_1 white-labels - same 0xFD/E000 path; never 0x8004
  '_TZ3000_mh9px7cq': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0044',
    buttonCount: 4, skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    source: 'P2317_z2m_ts0044_1'
  },
  '_TZ3000_j61x9rxn': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0044',
    buttonCount: 4, skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    source: 'P2317_z2m_ts0044'
  },
  '_TZ3000_dziaict4': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044',
    buttonCount: 4, skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    source: 'P2317_z2m_ts0044_1'
  },
  '_TZ3000_u3nv1jwk': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0044',
    buttonCount: 4, skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    source: 'P2317_z2m_ts0044'
  },
  '_TZ3000_uri7ez8u': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true
  },
  '_TZ3000_rrjr1q0u': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true
  },
  '_TZ3000_vp6clf9d': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true,
    // Hubitat kkossev: retransmits outlast TSN dedup - needs ~1200ms window
    debounceMs: 1200
  },
  // v10.4.0: Hubitat kkossev forcedDebounce family (TS0044/TS0043 flaky retransmitters)
  '_TZ3000_ur5fpg7p': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0044',
    buttonCount: 4, debounceMs: 1200, skip8004: true, writeSceneAttr: false, sceneSwitch: true
  },
  '_TZ3000_wkai4ga5': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0044',
    buttonCount: 4, debounceMs: 1200, skip8004: true, writeSceneAttr: false,
    sceneSwitch: true, source: 'P2253_z2m_moes_ts0044'
  },
  '_TZ3000_gbm10jnj': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0043',
    buttonCount: 3, debounceMs: 1200, skip8004: true, writeSceneAttr: false, sceneSwitch: true
  },
  // v5.8.0: From Hubitat kkossev TS004F driver research
  '_TZ3000_fa9mlvja': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0041'
  },
  '_TZ3000_s0i14ubi': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0041'
  },
  // WHY(P2282/P2285): Peter #2202 + Z2M SH-SC07 + Johan #1120 interview
  // EP1-4 exist in interview but physical is 1-button; presses = genOnOff 0xFD;
  // clusters EP1: 0,1,6,E000 - NO EF00; skip 0x8004; never battery reporting cfg (Z2M #8072)
  // WHY(P2440 / Peter #2230 diag 048cff91): multi-path (0xFD + onOff + level) -> flicker.
  // WHY(P2461 / #2230 @9.0.836): firmware retransmit ~3.4s later still outside 1100ms
  // window -> second flow burst (disco). Raise gang-only window to 4s.
  '_TZ3000_mrpevh8p': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya/SH-SC07', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true,
    debounceMs: 4000, crossPathDedupMs: 4000, crossPathGangOnly: true,
    whiteLabel: ['SH-SC07', 'RSH-SC021'],
    source: 'P2285_z2m_hubitat_johan1120_forum2202_P2440_P2461',
  },
  '_TZ3000_5bpeda8u': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya/SH-SC07', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true,
    debounceMs: 4000, crossPathDedupMs: 4000, crossPathGangOnly: true,
    source: 'P2285_z2m_whitelabel_SH-SC07_P2461',
  },
  '_TZ3000_b4awzgct': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya/SH-SC07', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true,
    debounceMs: 4000, crossPathDedupMs: 4000, crossPathGangOnly: true,
    source: 'P2285_z2m_whitelabel_SH-SC07_was_4ts0041_misroute_P2461',
  },
  // FIX: Add _TZ3000_yj6k7vfo for button detection (Issues #334, #410)
  '_TZ3000_yj6k7vfo': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0041', buttonCount: 4
  },
  // Forum Moes 4-button / button_wireless_4 sacred couple (TS0044)
  // WHY(P2251): skip8004 - firmware rejects genOnOff 0x8004 (scene_mode_unsupported)
  '_TZ3000_kfu8zapd': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS0044', buttonCount: 4,
    debounceMs: 750, skip8004: true, writeSceneAttr: false, source: 'P2251_diag_scene_mode'
  },
  '_TZ3000_tzvbimpq': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0042'
  },
  '_TZ3000_t8hzpgnd': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0042'
  },
  '_TZ3000_h1c2eamp': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0042'
  },
  // v5.8.0: TS0046 6-button devices (from Hubitat research)
  // WHY(P2795 / #554 / ZHA#2034): Loratap SS9600ZB-V2 interviews EP1-4 only;
  // sleepy - skip 0x8004 / EF00 TX / onOff reporting; battery on EP1 only.
  '_TZ3000_iszegwpd': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'LoraTap', usesE000: true, productId: 'TS0046', buttonCount: 6,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    noEf00Tx: true, skipBatteryReporting: true, batteryEpOnly: 1,
    skipSoftwareHoldRelease: true,
    source: 'P2795_gh554_iszegwpd_4ep_firmware',
  },
  // v5.8.1: LoraTap TS0043 3-button (GitHub #98 DVMasters)
  // WHY(P2680 / GH#551): TS0043 sticky is hybrid OnOff 0xFD + E000 - never zcl_only /
  // never write 0x8004. Contre quoi: "aucun bouton ne fonctionne" after Generic re-pair.
  // WHY(P2735): snappy parity with vsxvaj9i (Homey Flow queue + bi-dir soft UI).
  '_TZ3000_famkxci2': {
    appCommandWindow: 180, doubleClickWindow: 120, longPressThreshold: 550,
    protocol: 'hybrid', brand: 'LoraTap', usesE000: true, productId: 'TS0043',
    buttonCount: 3, debounceMs: 25, crossPathDedupMs: 40,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    collapsePhantomEndpoints: true,
    // WHY(P2691): coin remote - never configureReporting / press powerCfg TX
    noEf00Tx: true, skipBatteryReporting: true, batteryEpOnly: 1,
    skipSoftwareHoldRelease: true,
    disableLevelControlComplement: true,
    snappyRelayFlow: true,
    skipUiPulse: true,
    zcl200IsPercent: true,
    source: 'P2735_gh551_famkxci2_snappy_parity',
  },
  // WHY(P2683 / Bastien): _TZ3000_vsxvaj9i+TS0043 - Developer Tools "canaux" are NOT
  // Homey Flows. Presses = 0xFD/E000 -> Flow "Button pressed". skip8004 forever.
  // WHY(P2693/P2702): snappy debounce + reject phantom gang + no LevelControl invent.
  '_TZ3000_vsxvaj9i': {
    appCommandWindow: 180, doubleClickWindow: 120, longPressThreshold: 550,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0043',
    buttonCount: 3, debounceMs: 25, crossPathDedupMs: 40, // was debounceMs: 80, crossPathDedupMs: 120 (P2693)
    skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    collapsePhantomEndpoints: true, noEf00Tx: true, skipBatteryReporting: true,
    // WHY(P2686 / diag 885a9901): 0xFD long is discrete - never invent HOLD-RELEASE
    skipSoftwareHoldRelease: true,
    disableLevelControlComplement: true,
    snappyRelayFlow: true,
    skipUiPulse: true,
    zcl200IsPercent: true,
    batteryEpOnly: 1,
    source: 'P2707_bastien_vsxvaj9i_ultimate',
  },
  '_TZ3000_nrfkrgf4': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0046', buttonCount: 6
  },
  // v5.8.0: Sonoff SNZB-01 button (from Hubitat research)
  'eWeLink': { 
    appCommandWindow: 800, doubleClickWindow: 400, longPressThreshold: 500,
    protocol: 'zcl_only', brand: 'Sonoff', productId: 'SNZB-01'
  },
  // v5.8.0: Konke button (from Hubitat research)
  'Konke': { 
    appCommandWindow: 1000, doubleClickWindow: 400, longPressThreshold: 600,
    protocol: 'zcl_only', brand: 'Konke'
  },
  '_TZ3000_tbfw36ye': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes'
  },
  // v5.8.1: Additional E000 cluster devices from Z2M/Hubitat research
  '_TZ3000_w8jwkczz': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044'
  },
  '_TZ3000_dku2cfsc': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044'
  },
  '_TZ3000_ja5osu5g': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, source: 'P2439_one_button_ts004f'
  },
  // WHY(P2453): ZHA/Z2M + Johan #1128 - an5rjiwd is TS0041 1-btn (not TS004F / not 4-gang)
  '_TZ3000_an5rjiwd': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0041',
    buttonCount: 1, writeSceneAttr: false, source: 'P2453_ts0041_button_wireless_1'
  },
  '_tz3000_an5rjiwd': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0041',
    buttonCount: 1, writeSceneAttr: false, source: 'P2453_ts0041_button_wireless_1'
  },
  // WHY(P2638): Bastien node3 + Z2M#25720 + ZHA TuyaSmartRemote0041TO + SmartHomeScene Moes Star Ring
  // Interview EP1 [0,1,6] out ota/time - NO E000/EF00. ZHA uses TuyaNoBindPowerConfiguration.
  // Z2M: tuya.fz.on_off_action -> single/double/hold; configureMagicPacket; no battery reporting (#8072).
  // HA gist (compujunk): zha_event remote_button_{short,double,long}_press - Homey = Flow triggers (not sticky action cap).
  // UI name "3ch" is WRONG - physical is 1 button (TS0041).
  // WHY(P2684 / Bastien): 1500ms debounce felt "aucune fonctionnalité" - snappy like P2702
  '_TZ3000_axpdxqgu': {
    appCommandWindow: 180, doubleClickWindow: 120, longPressThreshold: 550,
    protocol: 'zcl_0xfd', brand: 'Moes Star Ring', usesE000: false, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true,
    debounceMs: 25, crossPathDedupMs: 40, crossPathGangOnly: true,
    snappyRelayFlow: true,
    zcl200IsPercent: true,
    whiteLabel: ['Moes Star Ring', 'ZT-YK01-class'],
    source: 'P2707_bastien_ts0041_ultimate',
  },
  '_tz3000_axpdxqgu': {
    appCommandWindow: 180, doubleClickWindow: 120, longPressThreshold: 550,
    protocol: 'zcl_0xfd', brand: 'Moes Star Ring', usesE000: false, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true,
    debounceMs: 25, crossPathDedupMs: 40, crossPathGangOnly: true,
    snappyRelayFlow: true,
    zcl200IsPercent: true,
    source: 'P2707_bastien_ts0041_ultimate',
  },
  // WHY(P2639 / HA T455202): Chinese TS0041 ships TS0044 4-EP firmware - ZHA shows 4 dead switches.
  // Medium @edwarddubilyer + ZHA#1557: use TS0044-shaped signature but keep MODEL=TS0041; Homey collapses EP2-4->btn1.
  // Sibling class: adndolvx, itb0omhv, x7mej5oc - never button_wireless_4 / never invent 4 physical gangs.
  '_TZ3000_adndolvx': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'zcl_0xfd', brand: 'Tuya/Chinese-TS0041', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true, phantomEpFirmware: true,
    debounceMs: 1500, crossPathDedupMs: 1500, crossPathGangOnly: true,
    source: 'P2639_HA_T455202_ZHA1557_Medium_chinese_TS0041',
  },
  '_tz3000_adndolvx': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'zcl_0xfd', brand: 'Tuya/Chinese-TS0041', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true, phantomEpFirmware: true,
    debounceMs: 1500, crossPathDedupMs: 1500, crossPathGangOnly: true,
    source: 'P2639_HA_T455202_ZHA1557_Medium_chinese_TS0041',
  },
  '_TZ3000_itb0omhv': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'zcl_0xfd', brand: 'Tuya/Chinese-TS0041', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true, phantomEpFirmware: true,
    source: 'P2639_HA_T455202_sibling_itb0omhv',
  },
  '_tz3000_itb0omhv': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'zcl_0xfd', brand: 'Tuya/Chinese-TS0041', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true, phantomEpFirmware: true,
    source: 'P2639_HA_T455202_sibling_itb0omhv',
  },
  '_TZ3000_x7mej5oc': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'zcl_0xfd', brand: 'Tuya/Chinese-TS0041', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true, phantomEpFirmware: true,
    source: 'P2639_ZHA1557_x7mej5oc',
  },
  '_tz3000_x7mej5oc': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'zcl_0xfd', brand: 'Tuya/Chinese-TS0041', usesE000: true, productId: 'TS0041',
    buttonCount: 1, skip8004: true, writeSceneAttr: false,
    collapsePhantomEndpoints: true, batteryEpOnly: 1, skipBatteryReporting: true,
    noEf00Tx: true, mapAllEndpointsToButton1: true, phantomEpFirmware: true,
    source: 'P2639_ZHA1557_x7mej5oc',
  },
  // WHY(P2439): Homey diag a342c411 - button press dead while classified as knob (skip 0x8004)
  '_TZ3000_kaflzta4': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, source: 'P2439_diag_a342c411'
  },
  '_tz3000_kaflzta4': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, source: 'P2439_diag_a342c411'
  },
  // WHY(P2448): ERS-10 / ZG-101ZD rotaries - allow 0x8004 write (command/dimmer), not skip
  '_TZ3000_uri7ongn': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ERS10'
  },
  '_tz3000_uri7ongn': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ERS10'
  },
  '_TZ3000_ixla93vd': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ERS10'
  },
  '_tz3000_ixla93vd': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ERS10'
  },
  '_TZ3000_g9g2xnch': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ZG101ZD'
  },
  '_tz3000_g9g2xnch': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ZG101ZD'
  },
  '_TZ3000_402vrq2i': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ERS10'
  },
  '_tz3000_402vrq2i': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_ERS10'
  },
  '_TZ3000_qja6nq5z': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_smart_knob_rotary'
  },
  '_tz3000_qja6nq5z': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_smart_knob_rotary'
  },
  '_TZ3000_gwkzibhs': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_smart_knob_rotary'
  },
  '_tz3000_gwkzibhs': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_smart_knob_rotary'
  },
  '_TZ3000_ugi8ky6u': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_smart_knob_rotary'
  },
  '_tz3000_ugi8ky6u': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F',
    buttonCount: 1, writeSceneAttr: true, rotary: true, source: 'P2448_smart_knob_rotary'
  },
  '_TZ3000_nuombroo': { 
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044'
  },
  '_TZ3000_pcqjmcud': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044'
  },
  // v10.1.0: FIX TS0044 4-button remote (_TZ3000_u3nv1jwk) - buttons not detected
  // Device sends button actions via cluster 0xE000 + scenes cluster + Tuya DP
  // All endpoints list cluster 57344 (0xE000) in compose.json
  '_TZ3000_u3nv1jwk': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_BI6LPSEW': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_VP6CLF9D': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_A4XYCPRS': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_UFHTXR59': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_dziaict4': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_j61x9rxn': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_11PG3IMA': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_CZUYT8LZ': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_ET7AFZXZ': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_0ht8dnxj': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  '_TZ3000_b3mgfu0d': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0044', buttonCount: 4
  },
  // v10.1.0: FIX TS004F variants missing profiles
  // WHY(P2251): same 0x8004 reject class as Nobø/kfu8zapd - endpoint 0xFD path only
  '_TZ3000_xabckq1v': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F', buttonCount: 4,
    skip8004: true, writeSceneAttr: false, source: 'P2251_diag_scene_mode'
  },

  // ============================================================================
  // Lonsonho/Tuya Generic - Standard timing, Tuya DP protocol
  // ============================================================================
  '_TZ3000_cfnprab5': { 
    appCommandWindow: 500, doubleClickWindow: 400, longPressThreshold: 600,
    protocol: 'tuya_dp', brand: 'Lonsonho'
  },
  '_TZ3000_vjhcxkzb': { 
    appCommandWindow: 500, doubleClickWindow: 400, longPressThreshold: 600,
    protocol: 'tuya_dp', brand: 'Lonsonho'
  },

  // ============================================================================
  // TS0726 - BSEED 4-gang with special bindings (Hartmut_Dunker forum)
  // Needs explicit onOff cluster binding per endpoint
  // ============================================================================
  '_TZ3002_pzao9ls1': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', brand: 'BSEED', productId: 'TS0726',
    requiresExplicitBinding: true,
    perEndpointControl: true  // v5.8.87: Hartmut - fw toggles ALL gangs on single EP cmd
  },
  '_TZ3002_vaq2bfcu': { 
    appCommandWindow: 2000, doubleClickWindow: 500, longPressThreshold: 800,
    protocol: 'zcl_only', brand: 'BSEED', productId: 'TS0726',
    requiresExplicitBinding: true,
    perEndpointControl: true
  },

  // ============================================================================
  // HOBEIAN Switches - Bastien house lights (ZG-301Z / WHD02)
  // WHY(P2704): snappy Homey<->relay; 1s appCommandWindow made physical feel laggy
  // after UI toggle. Contre quoi: kitchen/salon lights slow after Flow/UI.
  // ============================================================================
  'HOBEIAN': {
    appCommandWindow: 350, doubleClickWindow: 280, longPressThreshold: 550,
    debounceMs: 80, crossPathDedupMs: 120,
    protocol: 'zcl_onoff', brand: 'HOBEIAN', productId: 'ZG-301Z',
    snappyTx: true, snappyRelayFlow: true,
    noEf00Tx: true, mainsPowered: true, skipBatteryReporting: true,
    source: 'P2704_bastien_hobeian_fleet_snappy',
  },
  // WHY(P2704 / Bastien Node20): [pièce A] 4-gang module - serialize TX without 15-50ms
  // pace + long retry; physical<->UI stays reactive.
  '_TZ3000_ltt60asa': {
    appCommandWindow: 350, doubleClickWindow: 280, longPressThreshold: 550,
    debounceMs: 80, crossPathDedupMs: 120, crossPathGangOnly: false,
    protocol: 'zcl_onoff', brand: 'Tuya', productId: 'TS0004', gangCount: 4,
    snappyTx: true, snappyRelayFlow: true, mainsPowered: true,
    source: 'P2704_bastien_ltt60asa_snappy',
  },
  '_tz3000_ltt60asa': {
    appCommandWindow: 350, doubleClickWindow: 280, longPressThreshold: 550,
    debounceMs: 80, crossPathDedupMs: 120,
    protocol: 'zcl_onoff', brand: 'Tuya', productId: 'TS0004', gangCount: 4,
    snappyTx: true, snappyRelayFlow: true, mainsPowered: true,
    source: 'P2704_bastien_ltt60asa_snappy',
  },
  '_TZ3000_mmkbptmx': {
    appCommandWindow: 350, doubleClickWindow: 280, longPressThreshold: 550,
    debounceMs: 80, crossPathDedupMs: 120,
    protocol: 'zcl_onoff', brand: 'Tuya', productId: 'TS0004', gangCount: 4,
    snappyTx: true, snappyRelayFlow: true, mainsPowered: true,
    source: 'P2704_bastien_ts0004_module_snappy',
  },
  '_TZ3000_liygxtcq': {
    appCommandWindow: 350, doubleClickWindow: 280, longPressThreshold: 550,
    debounceMs: 80, crossPathDedupMs: 120,
    protocol: 'zcl_onoff', brand: 'Tuya', productId: 'TS0004', gangCount: 4,
    snappyTx: true, snappyRelayFlow: true, mainsPowered: true,
    source: 'P2704_bastien_ts0004_module_snappy',
  },

  // ============================================================================
  // _TZ3000_h1ipgkwn / _TZ3000_iwtv2jwo - TS0002 USB 2-Port Relay + Zigbee Repeater
  // Has physical button (cycle USB ports), clusters 0xE000/0xE001 for moesStartUpOnOff
  // Z2M #23625, #31782: ZCL-only (OnOff EP1 & EP2), mains-powered, NO battery
  // slsys.io: 2-port USB relay with physical button + blue LED
  // ============================================================================
  '_TZ3000_h1ipgkwn': { 
    appCommandWindow: 800, doubleClickWindow: 400, longPressThreshold: 600,
    protocol: 'zcl_only', brand: 'Tuya', productId: 'TS0002', perEndpointControl: true,
    customClusters: [0xE000, 0xE001], usbRelay: true, gangCount: 2
  },
  '_TZ3000_iwtv2jwo': {
    appCommandWindow: 800, doubleClickWindow: 400, longPressThreshold: 600,
    protocol: 'zcl_only', brand: 'Tuya', productId: 'TS0002', perEndpointControl: true,
    customClusters: [0xE000, 0xE001], usbRelay: true, gangCount: 2
  },

  // ============================================================================
  // v10.2.0: Z2M Cross-Referenced Manufacturer Profiles
  // Sourced from zigbee-herdsman-converters (Z2M) device definitions and
  // ZHA quirks database. These extend coverage for devices that were previously
  // falling back to the generic 'default' profile.
  // ============================================================================

  // -- LoraTap Z2M converters: scene-capable switches with multi-press --
  '_TZ3000_buge3vuq': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'LoraTap', usesE000: true, productId: 'TS0044', buttonCount: 4,
    source: 'z2m_tuya_ts0044'
  },
  '_TZ3000_oxslg1pe': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'LoraTap', usesE000: true, productId: 'TS0044', buttonCount: 4,
    source: 'z2m_tuya_ts0044'
  },

  // -- Tuya Z2M: TS004F 1/2/4-button scene remotes --
  '_TZ3000_p65xmirz': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F', buttonCount: 1,
    source: 'z2m_tuya_ts004f'
  },
  '_TZ3000_4l3pgnas': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F', buttonCount: 2,
    source: 'z2m_tuya_ts004f'
  },
  '_TZ3000_cx9vufus': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS004F', buttonCount: 4,
    source: 'z2m_tuya_ts004f'
  },

  // -- Tuya Z2M: TS0041 1-button with scene mode --
  '_TZ3000_r42zji12': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0041',
    source: 'z2m_tuya_ts0041'
  },

  // -- Tuya Z2M: TS0042 2-button --
  '_TZ3000_lfsabhkv': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0042',
    source: 'z2m_tuya_ts0042'
  },
  // WHY(P2681 / Bastien diag 8f0915fa): 2-btn sticky - hybrid 0xFD; phantom EP3/4 FW
  // WHY(P2702 / diag 1f4dcf2e @1.0.76): 200ms still "latence enorme" button->relay - 80/120
  '_TZ3000_dzwgk7e2': {
    appCommandWindow: 180, doubleClickWindow: 120, longPressThreshold: 550,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0042',
    buttonCount: 2, debounceMs: 25, crossPathDedupMs: 40, // was debounceMs: 80, crossPathDedupMs: 120 (P2693)
    skip8004: true, writeSceneAttr: false, sceneSwitch: true,
    collapsePhantomEndpoints: true, noEf00Tx: true, skipBatteryReporting: true,
    // WHY(P2686 / Bastien 885a9901): single press was firing button_2_release ghost
    // (leftover invent timer) + powerCfg TX lag ~6s - discrete 0xFD, no soft release
    skipSoftwareHoldRelease: true,
    // WHY(P2693): LevelControl stop->release invent toggled the other lamp
    disableLevelControlComplement: true,
    snappyRelayFlow: true,
    skipUiPulse: true,
    zcl200IsPercent: true,
    batteryEpOnly: 1,
    source: 'P2707_bastien_dzwgk7e2_crash_safe',
  },

  // -- Tuya / Zemismart Z2M: TS0043 3-button sticky wall remote --
  '_TZ3000_a7ouggvs': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Zemismart', usesE000: true, productId: 'TS0043', buttonCount: 3,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true, source: 'P2253_z2m_zemismart_ts0043'
  },
  // WHY(P2253): Blakadder ZM-ZS-3 - same 3-EP hybrid path as a7ouggvs
  '_TZ3400_key8kk7r': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Zemismart', usesE000: true, productId: 'TS0043', buttonCount: 3,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true, source: 'P2253_blakadder_zm_zs3'
  },
  '_TZ3000_bczr4e10': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0043', buttonCount: 3,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true, source: 'P2253_INT170'
  },
  '_TZ3000_qzjcsmar': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Zemismart', usesE000: true, productId: 'TS0043', buttonCount: 3,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true, source: 'z2m_zemismart_ts0043'
  },
  '_TZ3000_xkwjqeqd': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0043', buttonCount: 3,
    skip8004: true, writeSceneAttr: false, sceneSwitch: true, source: 'z2m_tuya_ts0043'
  },

  // -- Tuya Z2M: TS0046 6-button remote --
  '_TZ3000_2se8efxk': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Tuya', usesE000: true, productId: 'TS0046', buttonCount: 6,
    source: 'z2m_tuya_ts0046'
  },

  // -- Zemismart Z2M: 4-gang scene switch --
  '_TZ3000_vt1sgyto': {
    appCommandWindow: 1500, doubleClickWindow: 400, longPressThreshold: 700,
    protocol: 'zcl_only', brand: 'Zemismart', customClusters: [0xE000, 0xE001],
    perEndpointControl: true, source: 'z2m_zemismart_scene'
  },

  // -- Moes Z2M: TS004F 4-button scene remote --
  '_TZ3000_oteubstp': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Moes', usesE000: true, productId: 'TS004F', buttonCount: 4,
    source: 'z2m_moes_ts004f'
  },

  // -- Lonsonho Z2M: curtain/cover switches --
  '_TZ3000_ikvnogmv': {
    appCommandWindow: 500, doubleClickWindow: 400, longPressThreshold: 600,
    protocol: 'tuya_dp', brand: 'Lonsonho', productId: 'TS130F',
    source: 'z2m_lonsonho_ts130f'
  },

  // -- Zemismart Z2M: TS004F 4-button --
  '_TZ3000_wkdbocra': {
    appCommandWindow: 1000, doubleClickWindow: 350, longPressThreshold: 600,
    protocol: 'hybrid', brand: 'Zemismart', usesE000: true, productId: 'TS004F', buttonCount: 4,
    source: 'z2m_zemismart_ts004f'
  },

  // ============================================================================
  // Default profile for unknown manufacturers
  // ============================================================================
  'default': {
    appCommandWindow: 500, doubleClickWindow: 400, longPressThreshold: 600,
    protocol: 'auto', brand: 'Generic'
  }
};

const DiagnosticLogger = require('../diagnostics/DiagnosticLogger');

const PhysicalButtonMixin = (SuperClass) => {
  // v9.0.404: same guard as VirtualButtonMixin - a non-constructor base used
  // to crash with "Class extends value # is not a constructor or null".
  if (!SuperClass || typeof SuperClass !== 'function') {
    return class PhysicalButtonFallback {
      async initPhysicalButtonDetection() {
        // Fallback mode - no-op when base class unavailable
      }
    };
  }
  return class extends SuperClass {

  /**
   * v5.5.999: Get the last known onoff state for a specific gang
   * @param {number} gang - Gang number (1-based)
   * @returns {boolean|null} Last known state or null if unknown
   */
  getLastOnoffState(gang = 1) {
    return this._physicalButtonState?.[gang]?.lastState ?? null;
  }

  /**
   * v5.5.999: Get all gang states as an object
   * @returns {Object} Object with gang numbers as keys and states as values
   */
  getAllGangStates() {
    const states = {};
    const gangCount = this.gangCount || 1;
    for (let g = 1; g <= gangCount; g++) {
      states[g] = this.getLastOnoffState(g);
    }
    return states;
  }

  /**
   * v5.5.999: Check if an app command is pending for a gang
   * @param {number} gang - Gang number (1-based)
   * @returns {boolean} True if app command is pending
   */
  isAppCommandPending(gang = 1) {
    return this._physicalButtonState?.[gang]?.appCommandPending ?? false;
  }

  /**
   * v5.5.999: Get the last physical button event for a gang
   * @param {number} gang - Gang number (1-based)
   * @returns {Object|null} Last event info or null
   */
  getLastPhysicalEvent(gang = 1) {
    return this._physicalButtonState?.[gang]?.lastPhysicalEvent ?? null;
  }

  /**
   * v10.4.0: Tuya magic packet - one-shot genBasic read that keeps sleepy
   * Tuya remotes awake/paired (z2m configureMagicPacket, ZHA TuyaQuirk).
   * Only sent to Tuya-family manufacturers; harmless no-op elsewhere.
   * @param {Object} zclNode
   */
  async _sendTuyaMagicPacket(zclNode, opts = {}) {
    try {
      // WHY(P3402 / Bastien idle CR2032 drain): sleepy noEf00Tx/skipBatteryReporting remotes
      // should not burn CR2032 retries on every app restart once magic packet already succeeded.
      const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
      const isSleepyCoin = !!(profile?.skipBatteryReporting && profile?.noEf00Tx);
      if (isSleepyCoin && !opts.forceAlways && this.getStoreValue?.('magic_packet_sent') === true) {
        this.log('[PHYSICAL] P3402 skip repeat magic packet on sleepy CR2032 restart');
        return;
      }
      const { sendTuyaMagicPacket } = require('../zigbee/TuyaMagicPacket');
      // WHY(P2554 / Z2M configureMagicPacket / HA first-action-ignored):
      // force on init so 0xFFDE=0x13 always lands - idempotent skip drops first press.
      const ok = await sendTuyaMagicPacket(this, zclNode, 1, { force: true, ...opts });
      if (ok && isSleepyCoin && typeof this.setStoreValue === 'function') {
        await this.setStoreValue('magic_packet_sent', true).catch(() => {});
      }
    } catch (e) {
      // best-effort only
    }
  }

  /**
   * Initialize physical button detection for all gangs
   * Call this in onNodeInit after super.onNodeInit()
   */
  _shouldSkipCoverMotorPhysicalDpDetection() {
    if (!this.hasCapability?.('windowcoverings_state') || !this.hasCapability?.('windowcoverings_set')) {
      return false;
    }
    if (this.hasCapability?.('onoff') || this.hasCapability?.('onoff.1')) {
      return false;
    }
    const driverId = String(this.driver?.id || '');
    if (driverId === 'curtain_motor_wall') { return false; }
    return /^(curtain_motor|curtain_motor_shutter|smart_screen_switch)$/.test(driverId)
      || (driverId.startsWith('curtain_motor') && driverId !== 'curtain_motor_wall');
  }

  /**
   * WHY(P3636 / BrutusNL RSH-SC021 diag e44a8305): identity re-arm resets the
   * init flags and re-runs gang setup, but cluster .on() listeners were never
   * removed - every re-arm stacked another full listener set on the same
   * clusters, multiplying press handling until the app died shortly after a
   * restart (deferred MFR-ENSURE at ~6 min). Register through this registry:
   * same cluster+event+key is armed once; cleanup removes what it added.
   */
  _onPhysicalCluster(cluster, event, handler, key) {
    if (!cluster || typeof cluster.on !== 'function' || typeof handler !== 'function') {return false;}
    if (!Array.isArray(this._physicalClusterListeners)) {this._physicalClusterListeners = [];}
    const k = key || event;
    if (this._physicalClusterListeners.some((e) => e.cluster === cluster && e.event === event && e.key === k)) {
      return false;
    }
    cluster.on(event, handler);
    this._physicalClusterListeners.push({ cluster, event, handler, key: k });
    return true;
  }

  _removePhysicalClusterListeners() {
    const list = Array.isArray(this._physicalClusterListeners) ? this._physicalClusterListeners : [];
    for (const e of list) {
      try {
        if (typeof e.cluster.removeListener === 'function') {e.cluster.removeListener(e.event, e.handler);}
        else if (typeof e.cluster.off === 'function') {e.cluster.off(e.event, e.handler);}
      } catch (_e) { /* soft */ }
    }
    this._physicalClusterListeners = [];
  }

  async initPhysicalButtonDetection(zclNode) {
    // WHY(P2395): UnifiedSwitchBase._setupZCLMode skips duplicate ZCL command
    // listeners when this flag is set - must stamp on the real mixin path
    // (HybridSwitchBase alone was insufficient -> double physical RX risk).
    this._hasPhysicalButtonMixin = true;

    // v10.3.0 FIX (B10): Guard against double initialization.
    // Some drivers call this directly on top of TuyaZigbeeDevice.onNodeInit,
    // and wall_switch drivers used to double-wrap the mixin - both produced
    // duplicate listeners on the same endpoints.
    if (this._physicalButtonDetectionInitialized) {
      this.log(' Already initialized, skipping duplicate setup');
      return;
    }

    // Initialize diagnostic logger for button events
    if (!this._buttonDiagLogger) {
      this._buttonDiagLogger = new DiagnosticLogger(this, 'PhysicalButtonMixin');
    }

    // Check if physical button detection is enabled in settings
    const enabled = this.getSetting?.('physical_button_enabled') ?? true;
    if (!enabled) {
      this._buttonDiagLogger.info('Physical button detection DISABLED in settings');
      // P115: do NOT mark initialized - allow re-init when setting flips on.
      // Still seed empty state so markAppCommand never silent-no-ops.
      this._physicalButtonState = this._physicalButtonState || {};
      return;
    }

    // WHY(P2374 / diag 05867379): curtain_motor DP1=state enum, DP2=position - not bool
    // button gangs. PhysicalButtonMixin was spamming [PHYSICAL-DP] and starving hybrid RX.
    if (this._shouldSkipCoverMotorPhysicalDpDetection()) {
      this._buttonDiagLogger.info('Skip Tuya DP button detection (cover motor DP semantics)');
      this._physicalButtonDetectionInitialized = true;
      this._physicalButtonState = this._physicalButtonState || {};
      return;
    }

    this._physicalButtonDetectionInitialized = true;

    // WHY(P2285/P2290): SH-SC07 / mrpevh8p - interview lists EP2-4 but physical is 1 btn
    // WHY(P2683): any profile.buttonCount (TS0042/43 stickies) must clamp gangCount -
    // Contre quoi: resolveGangCount Math.max + phantom EP4 -> bind EP3/4 -> ghost lamp Flows
    const earlyProfile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
    if (earlyProfile?.buttonCount && Number(earlyProfile.buttonCount) > 0) {
      const n = Number(earlyProfile.buttonCount);
      this.buttonCount = n;
      if (earlyProfile.collapsePhantomEndpoints || earlyProfile.mapAllEndpointsToButton1
        || earlyProfile.sceneSwitch || /^TS004[12346F]$/i.test(String(earlyProfile.productId || ''))) {
        this.gangCount = n;
      }
    }

    // Get timing profile from settings or manufacturer defaults
    this._timingProfile = this._getTimingProfile();
    this._buttonDiagLogger.info('Physical button detection initialized', {
      gangCount: this.gangCount || this.buttonCount || 1,
      appWindow: this._timingProfile.appCommandWindow,
      doubleClick: this._timingProfile.doubleClickWindow,
      longPress: this._timingProfile.longPressThreshold,
      brand: this._timingProfile.brand
    });

    // v9.0.40: TSN-level deduplication - tracks last-seen transactionSequenceNumber per endpoint
    // Prevents duplicate button events at the protocol level before any other processing
    this._lastTSN = new Map();

    // v10.4.0: Tuya "magic packet" (z2m configureMagicPacket / ZHA quirk).
    // A one-shot genBasic read of [0x0004, 0x0000, 0x0001, 0x0005, 0x0007, 0xfffe]
    // right after init keeps sleepy Tuya remotes properly paired and reporting -
    // without it some units silently stop sending press events. Best-effort,
    // fire-and-forget; failures are normal on mains/non-Tuya devices.
    this._sendTuyaMagicPacket(zclNode).catch(() => {});

    // WHY(P2283): remotes use buttonCount; wall switches use gangCount - cover Math.max
    const { resolveGangCount, ensureDedup } = require('../utils/BidirectionalButtonState');
    let gangCount = resolveGangCount(this);
    // WHY(P2290/P2683): clamp after Math.max so phantom EP4 never wins over sticky buttonCount
    if (earlyProfile?.buttonCount && Number(earlyProfile.buttonCount) > 0
      && (earlyProfile.collapsePhantomEndpoints || earlyProfile.mapAllEndpointsToButton1
        || earlyProfile.sceneSwitch || /^TS004[12346F]$/i.test(String(earlyProfile.productId || '')))) {
      gangCount = Number(earlyProfile.buttonCount) || 1;
      this.buttonCount = gangCount;
      this.gangCount = gangCount;
    }
    ensureDedup(this);
    this._physicalButtonState = {};

    for (let gang = 1; gang <= gangCount; gang++) {
      // WHY(P2681): seed from Homey capability so first ZCL report is not null->value PHYSICAL
      let seedState = null;
      try {
        const caps = [
          gang === 1 ? 'onoff' : null,
          `onoff.${gang}`,
          `onoff.gang${gang}`,
        ].filter(Boolean);
        for (const cap of caps) {
          if (this.hasCapability?.(cap)) {
            const v = this.getCapabilityValue(cap);
            if (typeof v === 'boolean') { seedState = v; break; }
          }
        }
      } catch (_e) { /* soft */ }
      this._physicalButtonState[gang] = {
        lastState: seedState,
        appCommandPending: false,
        appCommandTimeout: null,
        pressStartTime: null,
        clickCount: 0,
        clickTimeout: null,
        lastClickTime: 0,
        // v5.5.999: Enhanced state tracking (packetninja pattern)
        lastPhysicalEvent: null,      // { type: 'on'|'off'|'single'|'double'|'long_press'|'triple', timestamp: Date.now() }
        lastAppEvent: null,           // { type: 'on'|'off', timestamp: Date.now() }
        stateHistory: [],             // Last 10 state changes for debugging
        totalPhysicalPresses: 0,      // Counter for diagnostics
        totalAppCommands: 0           // Counter for diagnostics
      };

      // v6.0.0: Restore cumulative metrics from store if available
      const storedMetrics = this.getStoreValue(`physical_metrics_gang${gang}`);
      if (storedMetrics) {
        this._physicalButtonState[gang].totalPhysicalPresses = storedMetrics.totalPhysicalPresses || 0;
        this._physicalButtonState[gang].totalAppCommands = storedMetrics.totalAppCommands || 0;
      }
    }

    // v6.0.0: Persistent Memory Sync Task (FIX: stored for cleanup + dedup cleanup)
    if (this._metricsSyncInterval) {try { (this.homey?.clearInterval ? this.homey.clearInterval.bind(this.homey) : globalThis.clearInterval)(this._metricsSyncInterval); } catch (_e) {}}
    this._metricsSyncInterval = (this.homey?.setInterval ? this.homey.setInterval.bind(this.homey) : globalThis.setInterval)(() => {
      if (this._destroyed) {return;}
      if (!this._physicalButtonState) {return;}
      for (let gang = 1; gang <= gangCount; gang++) {
        const state = this._physicalButtonState[gang];
        if (!state) {continue;} // P3636: re-arm may shrink gangCount; never throw in interval
        try {
          Promise.resolve(this.setStoreValue(`physical_metrics_gang${gang}`, {
            totalPhysicalPresses: state.totalPhysicalPresses,
            totalAppCommands: state.totalAppCommands,
            lastSync: Date.now()
          })).catch(() => {});
        } catch (_e) { /* soft */ }
      }
      // FIX: Clean up _sceneDedup entries older than 60 seconds
      if (this._sceneDedup) {
        const cutoff = Date.now() - 60000;
        for (const key in this._sceneDedup) {
          if (this._sceneDedup[key] < cutoff) {delete this._sceneDedup[key];}
        }
      }
    }, 1000 * 60 * 10); // Every 10 minutes

    // WHY(P2395): apply preferredLevels gates BEFORE gang DP/ZCL wiring so L7
    // EF00 skip is known for TS004x remotes (residual interview noise).
    try {
      const { enrichCaptureCascade } = require('./ButtonCaptureCascade');
      await enrichCaptureCascade(this, zclNode);
    } catch (e) {
      this.log(`[CASCADE] enrich skipped: ${e.message}`);
    }

    // Setup detection for each endpoint
    for (let gang = 1; gang <= gangCount; gang++) {
      await this._setupGangPhysicalDetection(zclNode, gang);
    }

    // WHY: Tuya remotes send manufacturer cmd 0xFD on genOnOff (cluster 6).
    // Register lib/clusters/OnOffBoundCluster (has handleFrame 0xFD) + raw catcher.
    await this._setupOnOffFdBoundCluster(zclNode);

    // v7.0.0: TX/RX Debounce tracking
    this._lastReportTimestamp = 0;
    this._reportDebounceMs = 200; // 200ms debounce for rapid-fire ZCL reports

    this.log(` Initialized for ${gangCount} gang(s) - SDK 3 Ready`);

    // v5.13.7: Universal Scene Mode Switching (hardened fleet)
    await this.initSceneModeManagement(zclNode);

    // P2221: log parallel RX stack (Homey-native gaps compensated)
    this._logBidirectionalButtonStack?.(gangCount);
  }

  /**
   * P2221 - Vision checklist: Homey does not natively decode Tuya mfr OnOff 0xFD/0xFC.
   * We run complementary layers in parallel (BoundCluster + raw + scenes + ZCL + EF00).
   */
  _logBidirectionalButtonStack(gangCount) {
    const layers = {
      physicalInit: !!this._physicalButtonDetectionInitialized,
      onOffFdBound: !!this._onOffFdBoundClusterInitialized,
      onOffFdRaw: !!this._onOffFdRawCatcherHooked,
      virtualReady: typeof this.initVirtualButtons === 'function' || typeof this._handleVirtualToggle === 'function',
      uiListeners: this._buttonCapListenersRegistered === true
        || (this._buttonCapListenersRegistered instanceof Set && this._buttonCapListenersRegistered.size > 0),
      markAppCommand: typeof this.markAppCommand === 'function',
      dedup: !!this._virtualPhysicalDedup || true,
      gangs: gangCount || this.gangCount || 1,
    };
    this.log(`[BIDIR-BTN] stack ${JSON.stringify(layers)}`);
  }

  /**
   * Scene / command mode: TS004F writes genOnOff 0x8004.
   * TS0041/42/43/44 are per-endpoint remotes - do NOT write 0x8004.
   * Wall TS000x use E001 switchType; 0x8004 there is switchMode, not scene.
   * WHY(P2254): DEVICE_PROFILES.skip8004 is an active gate (not metadata-only).
   */
  async initSceneModeManagement(zclNode) {
    const settings = this.getSettings?.() || {};
    const mode = String(settings.button_mode || 'auto').toLowerCase();

    DeviceOperatingMode.registerOperationModeListener(this, zclNode);

    const family = DeviceOperatingMode.classifyOperatingFamily(this);
    const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
    const profileSkip = !!(profile?.skip8004 || profile?.writeSceneAttr === false);
    if (!family.writeSceneAttr || profileSkip) {
      this.log(`[PHYSICAL-MODE] skip 0x8004 (family=${family.family}${profileSkip ? ',profileSkip' : ''})`);
      return;
    }

    if (mode === 'dimmer' || mode === 'command') {
      this.log('[PHYSICAL-MODE] Dimmer/command mode selected, writing 0x8004=0');
      await this._switchToSceneMode(zclNode);
      return;
    }

    this.log(`[PHYSICAL-MODE] ${family.family} needs event/scene mode`);
    await this._switchToSceneMode(zclNode);
    this._scheduleSceneModeRecovery(zclNode);
  }

  /**
   * Apply Homey button_mode onto TS004F only (genOnOff 0x8004).
   * WHY(P2253): TS0041-44 / scene_switch_4 are endpoint remotes - writeSceneAttr=false.
   * Writing 0x8004 on those kills physical presses (5.x \u201cworked better\u201d = less wake spam).
   */
  async _switchToSceneMode(zclNode) {
    const node = zclNode && zclNode.endpoints ? zclNode : this.zclNode;
    if (!node) {return;}
    try {
      const r = await DeviceOperatingMode.applyDesiredMode(this, node);
      if (r.skipped) {
        this.log(`[PHYSICAL-MODE] skip 0x8004 (${r.skipped})`);
        return;
      }
      if (r.ok) {
        this.log(`[PHYSICAL-MODE] operation mode ${r.desired} via ${r.via}`);
        this._lastSceneModeApply = Date.now();
        return;
      }
      this.log(`[PHYSICAL-MODE] mode write skipped: ${r.unsupported ? 'unsupported' : r.reason}`);
    } catch (err) {
      this.log(` Mode switch failed: ${err.message}`);
    }
  }

  /**
   * v10.2.0: Periodic scene mode recovery
   * Battery devices use 1h interval (they lose state on deep sleep).
   * Mains-powered devices keep the interval at 4h.
   */
  _scheduleSceneModeRecovery(zclNode) {
    if (this._sceneRecoveryTimer) {clearInterval(this._sceneRecoveryTimer);}

    // Determine if this is a battery device
    const hasBattery = this.hasCapability?.('measure_battery') ||
                       this.hasCapability?.('alarm_battery');
    const isBatteryDevice = (hasBattery &&
                            !this.hasCapability?.('measure_voltage') &&
                            !this.driver?.manifest?.data?.zigbee?.categories?.includes('socket'))
                            || !this.mainsPowered;

    // WHY(P2756 battery drain elimination): Battery devices sleep (SED) and must NEVER receive
    // periodic unsolicited ZCL write packets every 1 hour! Unsolicited TX forces coordinator/routers
    // to queue frames and set Data Pending = 1, forcing battery buttons into continuous high-current polling.
    // Scene mode is re-applied naturally on wake via _reapplySceneModeOnWake().
    if (isBatteryDevice) {
      this.log('[PHYSICAL-MODE] Skipping periodic scene recovery for battery device (preserves CR2032 life; mode re-applied on wake)');
      return;
    }

    const recoveryIntervalMs = 4 * 60 * 60 * 1000; // 4 hours for mains-powered devices
    this.log('[PHYSICAL-MODE] Scene recovery interval: 4h (mains)');

    this._sceneRecoveryTimer = (this.homey?.setInterval ? this.homey.setInterval.bind(this.homey) : globalThis.setInterval)(async () => {
      if (this._destroyed) {return;}
      this.log('[PHYSICAL-MODE] Periodic recovery check...');
      await this._switchToSceneMode(zclNode);
    }, recoveryIntervalMs);
  }

  /**
   * v5.13.7: Re-apply scene mode on wake (button press)
   */
  async _reapplySceneModeOnWake() {
    const now = Date.now();
    const lastApply = this._lastSceneModeApply || 0;
    
    // Debounce re-application (max once per 10 minutes)
    if (now - lastApply < 10 * 60 * 1000) {return;}

    this.log(' Re-applying scene mode on wake...');
    await this._switchToSceneMode(this.zclNode);
  }

  /**
   * v9.0.47: Per-gang report debounce check
   *
   * CAUSE RACINE #2 (régression multi-gang) :
   *   L'ancien `_isDebounced()` utilisait un seul `_lastReportTimestamp` global
   *   pour tout le device. Sur un interrupteur multi-gang, un rapport ZCL arrivant
   *   sur le gang 1 désactivait la détection sur les gangs 2-6 pendant 200 ms.
   *   Conséquence : les clics quasi-simultanés sur plusieurs boutons étaient perdus.
   *
   * FIX : Un Map par-gang (`_lastReportTimestampPerGang`) isole le debounce.
   * Chaque gang a sa propre fenêtre anti-rebond, indépendante des autres.
   *
   * @param {number} gang - Numéro de gang (1-based) pour le debounce ciblé
   * @returns {boolean} true si le rapport doit être ignoré (debounce actif)
   */
  _isDebounced(gang = 1) {
    const now = Date.now();
    // Migration transparente : initialise le Map par-gang si nécessaire
    if (!this._lastReportTimestampPerGang) {
      this._lastReportTimestampPerGang = new Map();
      // Préserve la dernière valeur globale connue pour éviter un reset brutal
      if (typeof this._lastReportTimestamp === 'number' && this._lastReportTimestamp > 0) {
        this._lastReportTimestampPerGang.set(gang, this._lastReportTimestamp);
      }
    }

    const lastForGang = this._lastReportTimestampPerGang.get(gang) || 0;
    // v10.4.0: profile-aware debounce - Hubitat kkossev found several TS0044/43
    // manufacturers need ~1200ms (retransmits beyond TSN dedup). Profiles may
    // set `debounceMs`; default stays 200ms (_reportDebounceMs).
    // WHY(P2721): snappyRelayFlow must NOT inherit a fat Hubitat-class debounce -
    // report path uses snappy floor so rapid toggle isn't blocked for seconds.
    const profile = this.getDeviceProfile?.() || {};
    let debounceMs = this._reportDebounceMs || 200;
    if (profile.snappyRelayFlow) {
      debounceMs = Math.min(Number(profile.debounceMs) || 25, 80);
    } else if (Number(profile.debounceMs) > 0) {
      debounceMs = Number(profile.debounceMs);
    }
    if (now - lastForGang < debounceMs) {
      this.log(` Debounce actif gang ${gang}: skip (${now - lastForGang}ms < ${debounceMs}ms)`);
      return true;
    }
    this._lastReportTimestampPerGang.set(gang, now);
    return false;
  }

  /**
   * Get the full device profile for this manufacturer
   * Returns profile with timing, protocol, and special flags
   */
  getDeviceProfile(overrides = null) {
    // WHY(P2290): same mfr chain as DeviceOperatingMode / MfrHelper - settings lag
    // at onNodeInit left SH-SC07 on default profile -> phantom EP presses miss gang1 flows.
    // WHY(P2378): accept late-identity overrides (P2298) when getSetting is still stale.
    const ov = overrides || this._identityOverrides || null;
    let manufacturerName = '';
    let modelId = '';
    try {
      const MfrHelper = require('../helpers/ManufacturerNameHelper');
      manufacturerName = (ov && ov.zb_manufacturer_name)
        || MfrHelper.getManufacturerName(this) || '';
      modelId = (ov && ov.zb_model_id)
        || MfrHelper.getModelId(this) || '';
    } catch (_e) {
      manufacturerName = (ov && ov.zb_manufacturer_name)
        || this.getSetting?.('zb_manufacturer_name')
        || this.getStoreValue?.('zb_manufacturer_name')
        || this.getStoreValue?.('manufacturerName')
        || this.getData?.()?.manufacturerName
        || this.zclNode?.endpoints?.[1]?.clusters?.basic?.attributes?.manufacturerName
        || '';
      modelId = (ov && ov.zb_model_id)
        || this.getSetting?.('zb_model_id')
        || this.getData?.()?.productId
        || this.getData?.()?.modelId
        || '';
    }

    // WHY(P2718 Bastien 27b0bd04 @1.0.82 OOM): getDeviceProfile was called 8+ times
    // per press, each time spreading DEVICE_PROFILES + logging -> heap/CPU storm.
    // Cache by mfr|pid until identity changes. Contre quoi: blank remotes after crash.
    const cacheKey = `${String(manufacturerName || '').toLowerCase()}|${String(modelId || '').toUpperCase()}|${String(this.driver?.id || this.driverId || '')}`;
    if (!overrides && this._deviceProfileCache && this._deviceProfileCacheKey === cacheKey) {
      return this._deviceProfileCache;
    }

    // Exact case-insensitive mfr match (avoid substring false positives)
    // WHY(P2736 / Bastien L99): exact mfr hit used to RETURN raw profile and skip
    // P2714 snappy floor - lagging siblings (pre-P2735 famkxci2, TS0043 OEM) kept
    // appWindow=1000 / no snappyRelayFlow while vsxvaj9i was fast. Contre quoi:
    // Homey Flow queue lag + black remotes "still slow" after tip update.
    const driverId = String(this.driver?.id || this.driverId || '');
    const modelUp = String(modelId || '').toUpperCase();

    const applyTs004xSnappyParity = (profile) => {
      if (!profile || typeof profile !== 'object') {return profile;}
      const pid = String(profile.productId || modelUp || '').toUpperCase();
      // Never force snappy on knobs / scene-only TS004F rotary
      if (/TS004F/i.test(pid) || /knob|rotary/i.test(String(profile.brand || '')) || /knob|rotary/i.test(driverId)) {
        return profile;
      }
      const bc = Number(profile.buttonCount) || 0;
      const isTs004Scene = /^TS004[123]$/i.test(pid)
        || (profile.sceneSwitch === true && bc >= 1 && /^TS004/i.test(pid));
      if (!isTs004Scene) {return profile;}
      if (profile.snappyRelayFlow === true && (bc <= 1 || profile.skipUiPulse === true)
          && Number(profile.debounceMs || 999) <= 40) {
        return profile;
      }
      const multi = bc > 1;
      return {
        ...profile,
        appCommandWindow: Math.min(Number(profile.appCommandWindow) || 1000, 180),
        doubleClickWindow: Math.min(Number(profile.doubleClickWindow) || 400, 120),
        longPressThreshold: Math.min(Number(profile.longPressThreshold) || 600, 550),
        debounceMs: Math.min(Number(profile.debounceMs) || 999, 25),
        crossPathDedupMs: Math.min(Number(profile.crossPathDedupMs) || 200, 40),
        skip8004: true,
        writeSceneAttr: false,
        skipBatteryReporting: true,
        noEf00Tx: true,
        skipSoftwareHoldRelease: true,
        disableLevelControlComplement: true,
        snappyRelayFlow: true,
        skipUiPulse: multi ? true : !!profile.skipUiPulse,
        zcl200IsPercent: profile.zcl200IsPercent !== false,
        source: `${profile.source || 'profile'}+P2736_snappy_parity`,
      };
    };

    const finish = (resolved) => {
      const out = applyTs004xSnappyParity(resolved);
      if (!overrides && out) {
        this._deviceProfileCache = out;
        this._deviceProfileCacheKey = cacheKey;
      }
      return out;
    };

    for (const [mfr, profile] of Object.entries(DEVICE_PROFILES)) {
      if (mfr !== 'default' && TU.equalsIgnoreCase(manufacturerName, mfr)) {
        if (!this._profileMatchLogged) {
          this.log?.(`[PROFILE] Matched ${mfr} for "${manufacturerName}"`);
          this._profileMatchLogged = true;
        }
        return finish({ ...profile, manufacturerName: mfr, detectedName: manufacturerName });
      }
    }

    // WHY(P2290): Peter #2203 - button_wireless_1 + TS0041 always 1 physical btn
    // even when zb_manufacturer_name settings are still empty after pair/update.

    // WHY(P2714 / Bastien diag e1654535+1f4dcf2e @1.0.76/80): TS0042/43 felt
    // much slower than TS0041 because (1) empty mfr used default appWindow=1000
    // until late MFR-ENSURE re-arm, (2) class fallback debounce was still 80ms
    // without snappyRelayFlow. Match axpdxqgu / vsxvaj9i floor immediately.
    const ts004RemoteFallback = (productId, buttonCount, source) => {
      const pid = String(productId || '').toUpperCase();
      if (pid && !/^TS004[12346F]$/i.test(pid)) { return null; }
      const multi = Number(buttonCount) > 1;
      return {
        ...DEVICE_PROFILES.default,
        protocol: 'hybrid',
        brand: 'Tuya remote',
        productId: pid || (buttonCount === 1 ? 'TS0041' : buttonCount === 2 ? 'TS0042' : buttonCount === 3 ? 'TS0043' : 'TS0044'),
        buttonCount,
        appCommandWindow: 180,
        doubleClickWindow: 120,
        longPressThreshold: 550,
        debounceMs: 25,
        crossPathDedupMs: 40,
        skip8004: true,
        writeSceneAttr: false,
        sceneSwitch: multi,
        usesE000: true,
        skipBatteryReporting: true,
        noEf00Tx: true,
        batteryEpOnly: 1,
        collapsePhantomEndpoints: true,
        skipSoftwareHoldRelease: true,
        disableLevelControlComplement: true,
        snappyRelayFlow: true,
        skipUiPulse: multi,
        zcl200IsPercent: true,
        manufacturerName: manufacturerName || 'unknown',
        detectedName: manufacturerName || 'unknown',
        source,
      };
    };

    const driverButtonCount = {
      button_wireless_1: 1,
      button_wireless_2: 2,
      button_wireless_3: 3,
      button_wireless_4: 4,
      button_wireless_6: 6,
      button_wireless_8: 8,
      scene_switch_4: 4,
    };
    for (const [prefix, count] of Object.entries(driverButtonCount)) {
      if (!driverId.includes(prefix)) {continue;}
      // Prefer known pid; else still snappy from driver class (empty zb_model_id at boot)
      const pidHint = modelUp.startsWith('TS004') ? modelUp : '';
      const fb = ts004RemoteFallback(pidHint, count, pidHint
        ? `P2714_${prefix}_${pidHint}`
        : `P2714_${prefix}_driver_snappy`);
      if (fb) {
        if (!this._profileFallbackLogged) {
          this.log?.(`[PROFILE] P2714 ${prefix}${pidHint ? `+${pidHint}` : ''} snappy fallback`);
          this._profileFallbackLogged = true;
        }
        return finish(fb);
      }
    }

    if (/button_wireless_1/.test(driverId) && /^TS0041$/.test(modelUp)) {
      if (!this._profileFallbackLogged) {
        this.log?.(`[PROFILE] P2290 driver+TS0041 fallback for "${manufacturerName || 'mfr?'}"`);
        this._profileFallbackLogged = true;
      }
      return finish({
        ...DEVICE_PROFILES.default,
        protocol: 'hybrid',
        brand: 'Tuya/SH-SC07',
        productId: 'TS0041',
        buttonCount: 1,
        skip8004: true,
        writeSceneAttr: false,
        collapsePhantomEndpoints: true,
        batteryEpOnly: 1,
        skipBatteryReporting: true,
        noEf00Tx: true,
        mapAllEndpointsToButton1: true,
        manufacturerName: manufacturerName || 'unknown',
        detectedName: manufacturerName || 'unknown',
        source: 'P2290_button_wireless_1_ts0041',
      });
    }

    // WHY(P2395): SOS remotes - never write 0x8004; cascade skips L7 EF00 residual
    if (/button_emergency_sos|emergency_sos/i.test(driverId)) {
      if (!this._profileFallbackLogged) {
        this.log?.(`[PROFILE] P2395 SOS skip8004 fallback for "${manufacturerName || 'mfr?'}"`);
        this._profileFallbackLogged = true;
      }
      return finish({
        ...DEVICE_PROFILES.default,
        protocol: 'hybrid',
        brand: 'Tuya SOS',
        productId: modelUp || 'TS0215A',
        buttonCount: 1,
        skip8004: true,
        writeSceneAttr: false,
        noEf00Tx: true,
        manufacturerName: manufacturerName || 'unknown',
        detectedName: manufacturerName || 'unknown',
        source: 'P2395_button_emergency_sos',
      });
    }

    return finish({ ...DEVICE_PROFILES.default, manufacturerName: 'unknown', detectedName: manufacturerName,
      // WHY(P2645): unknown button remotes still skip battery configureReporting
      skipBatteryReporting: true, skip8004: true, writeSceneAttr: false, batteryEpOnly: 1,
    });
  }

  /**
   * Get timing profile from device settings or manufacturer defaults
   * Settings override manufacturer defaults for full user control
   */
  _getTimingProfile() {
    // First check device settings (user-configurable)
    const settingsAppWindow = this.getSetting?.('app_command_timeout');
    const settingsDoubleClick = this.getSetting?.('double_click_window');
    const settingsLongPress = this.getSetting?.('long_press_threshold');

    // WHY(P2681): never crash / log "undefined" when BaseUnifiedDevice returns null
    const raw = (typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null) || {};
    const deviceProfile = {
      ...DEVICE_PROFILES.default || {},
      ...raw,
      brand: raw.brand || DEVICE_PROFILES.default?.brand || 'Generic',
      manufacturerName: raw.manufacturerName || raw.detectedName || 'unknown',
      appCommandWindow: raw.appCommandWindow || DEVICE_PROFILES.default?.appCommandWindow || 500,
      doubleClickWindow: raw.doubleClickWindow || DEVICE_PROFILES.default?.doubleClickWindow || 400,
      longPressThreshold: raw.longPressThreshold || DEVICE_PROFILES.default?.longPressThreshold || 600,
    };

    // If settings configured, override defaults (but keep profile metadata)
    if (settingsAppWindow || settingsDoubleClick || settingsLongPress) {
      const profile = {
        ...deviceProfile,
        appCommandWindow: settingsAppWindow || deviceProfile.appCommandWindow,
        doubleClickWindow: settingsDoubleClick || deviceProfile.doubleClickWindow,
        longPressThreshold: settingsLongPress || deviceProfile.longPressThreshold
      };
      this.log(`[PHYSICAL] Using SETTINGS profile (base: ${deviceProfile.brand})`);
      return profile;
    }

    this.log(`[PHYSICAL] Using ${deviceProfile.brand} device profile (mfr: ${deviceProfile.manufacturerName})`);
    return deviceProfile;
  }

  /**
   * v9.8.0 + P104: Safe flow card trigger - heuristic candidate chain.
   * Guards against missing homey.flow / getDeviceTriggerCard / hybrid IDs.
   */
  _safeTriggerFlow(triggerId, tokens = {}, debug = {}) {
    try {
      if (!this.homey?.flow) {
        this.log(` Cannot trigger flow '${triggerId}': homey.flow unavailable`);
        return Promise.resolve(false);
      }
      let flowState = {};
      try {
        const { stateFromFlowTokens } = require('../flow/FlowCardDeviceResolve');
        flowState = stateFromFlowTokens(tokens, {
          button: debug.gang != null ? String(debug.gang) : undefined,
          gang: debug.gang != null ? String(debug.gang) : undefined,
          pressType: debug.pressType,
        });
      } catch (_e) {
        flowState = {
          button: tokens.button != null ? String(tokens.button) : debug.gang != null ? String(debug.gang) : undefined,
          gang: tokens.gang != null ? String(tokens.gang) : debug.gang != null ? String(debug.gang) : undefined,
        };
      }
      let candidates = Array.isArray(triggerId) ? triggerId : [triggerId];
      try {
        const { buildPhysicalFlowCandidates, triggerFlowCardHeuristic } = require('../flow/FlowCardHeuristics');
        if (debug && debug.pressType != null && debug.gang != null && candidates.length === 1) {
          const driverId = this._hostedAs || this.driver?.id || 'switch_1gang'; // P3331: hosted held driver keeps its own card ids
          const extra = buildPhysicalFlowCandidates(driverId, debug.gang, debug.pressType, {
            gangCount: this.gangCount || this.buttonCount || 1,
            isButtonDevice: !!(this.constructor?.name?.includes('Button')
              || this._forcedDeviceType === 'BUTTON'
              || /button_wireless|scene_switch|remote_button|smart_remote/i.test(String(driverId))),
          });
          candidates = [...candidates, ...extra.filter((x) => !candidates.includes(x))];
        }
        return triggerFlowCardHeuristic(this, candidates, tokens, 'trigger', flowState);
      } catch (_e) {
        // Fallback to legacy single-ID path
      }
      const { safeGetFlowCard, isNoopFlowCard } = require('../io/HomeyCompensationLayer');
      const { collectDeclaredFlowIds, findDeclaredCI } = require('../flow/FlowCardHeuristics');
      const declared = collectDeclaredFlowIds(this.homey, this);
      const target = findDeclaredCI(declared, candidates[0]) || (declared.size ? null : candidates[0]);
      // WHY(P2381): allow driver-scoped ID when not yet in merged declared set
      const driverId = String(this._hostedAs || this.driver?.id || ''); // P3331
      const fallback = !target && driverId
        && String(candidates[0] || '').toLowerCase().startsWith(`${driverId.toLowerCase()}_`)
        ? candidates[0]
        : null;
      const useId = target || fallback;
      if (!useId) {return Promise.resolve(false);}
      const triggerCard = safeGetFlowCard(
        this.homey,
        useId,
        'trigger',
        target ? declared : null,
      );
      if (isNoopFlowCard(triggerCard) || typeof triggerCard?.trigger !== 'function') {
        this.log(` Flow '${useId}' trigger method unavailable`);
        return Promise.resolve(false);
      }
      return triggerCard.trigger(this, tokens, flowState)
        .then(() => true)
        .catch((err) => {
          this.error(`[PHYSICAL] Flow '${useId}' failed: ${err.message}`);
          return false;
        });
    } catch (err) {
      this.log(`[PHYSICAL] [INFO] Flow card not available: '${triggerId}' (${err.message})`);
      return Promise.resolve(false);
    }
  }

  /**
   * Trigger a physical button flow card
   * v5.5.999: Enhanced with lastPhysicalEvent tracking (packetninja pattern)
   * v9.8.0: DEFENSIVE - Uses _safeTriggerFlow to prevent "getDeviceTriggerCard is not a function"
   */
  _triggerPhysicalFlow(gang, pressType, tokens = {}) {
    // WHY(P2693 / Bastien vsxvaj9i+dzwgk7e2): phantom EP3/4 must never fire Flow
    // Contre quoi: btn1 press toggles "the other" lamp via ghost gang 3/4
    try {
      const profileGate = this.getDeviceProfile?.() || {};
      const maxBtn = Math.max(1, Number(
        profileGate.buttonCount || this.buttonCount || this.gangCount || 1,
      ) || 1);
      const g = Number(gang) || 1;
      if ((profileGate.collapsePhantomEndpoints || profileGate.sceneSwitch
        || /^TS004[12346]$/i.test(String(profileGate.productId || '')))
        && g > maxBtn) {
        this.log(`[PHYSICAL] P2693 reject phantom gang ${g} > buttonCount ${maxBtn}`);
        return Promise.resolve(false);
      }
    } catch (_gate) { /* soft */ }

    // WHY(P2440 / Peter #2230 diag 048cff91): parallel RX (0xFD + onOff + levelControl)
    // fires multiple flow cards for one finger press -> lights disco/flicker.
    // 1-btn remotes: gang-only window (different clusters invent different pressTypes).
    // Multi-gang: keep type-aware key so true double/long still land after the window.
    if (tokens?.source !== 'virtual' && !tokens?._internalTrigger) {
      try {
        const profile = this.getDeviceProfile?.() || {};
        // P2926: per-device dynamic window (ButtonEventRouter) when no explicit profile value.
        let _bRouter = null;
        try { _bRouter = require('../buttons/ButtonEventRouter').routerFor(this); } catch (_br) { /* soft */ }
        const win = Number(profile.crossPathDedupMs || profile.debounceMs || this._crossPathDedupMs
          || (_bRouter ? _bRouter.windowMs() : 900));
        if (_bRouter && tokens && tokens.path) {
          const v = _bRouter.admit({ button: Number(gang) || 1, type: String(pressType || 'single').replace(/^long_press$/i, 'long').replace(/^(on|toggle|commandOn|commandToggle)$/i, 'single').replace(/^(off|commandOff)$/i, 'double').toLowerCase(),
            path: String(tokens.path), endpoint: tokens.endpoint, seq: tokens.seq });
          if (!v.admit) {
            this.log(`[ROUTER] P2926 drop btn${gang}/${pressType}: ${v.reason}`);
            return Promise.resolve(false);
          }
        }
        const norm = String(pressType || 'single')
          .replace(/^long_press$/i, 'long')
          .replace(/^(on|toggle|commandOn|commandToggle)$/i, 'single')
          .replace(/^(off|commandOff)$/i, 'double')
          .toLowerCase();
        const oneBtn = profile.crossPathGangOnly === true
          || Number(profile.buttonCount) === 1
          || !!profile.mapAllEndpointsToButton1
          || /button_wireless_1/i.test(String(this.driver?.id || ''));
        this._crossPathPress = this._crossPathPress || {};
        const key = oneBtn ? `g${gang}` : `g${gang}:${norm}`;
        const now = Date.now();
        const last = this._crossPathPress[key] || 0;
        if (win > 0 && now - last < win) {
          this.log(`[PHYSICAL] P2440 cross-path dedup ${key} skip ${norm} (${now - last}ms < ${win}ms)`);
          return Promise.resolve(false);
        }
        this._crossPathPress[key] = now;
        // WHY(P2440 / P2733 / P2754 / Bastien TS0042 & TS0043 diag e57f9c1a):
        // 1) Legacy gate `!(profile.snappyRelayFlow || profile.skipBatteryReporting || profile.noEf00Tx)`
        //    and `oneBtn` check completely starved multi-gang remotes (TS0042 2-btn, TS0043 3-btn, TS0044 4-btn)
        //    from reading battery while awake.
        // 2) To ensure snappy button clicks (<10ms) and zero UI stall, awake battery work is scheduled
        //    non-blockingly via setTimer (15ms).
        // 3) Only trigger for battery-operated remotes (!mainsPowered).
        const isBatteryRemote = (this.hasCapability?.('measure_battery') || this.isBatteryDevice?.())
          && !this.mainsPowered
          && profile?.mainsPowered !== true;
        if (isBatteryRemote && typeof this._readBatteryWhileAwake === 'function') {
          // WHY(P2756 battery drain elimination): If UI already has a valid percentage (>0%)
          // or policy says skip proactive battery TX, do NOT schedule awake read on every button press!
          const curVal = this.getCapabilityValue?.('measure_battery');
          const hasUi = curVal != null && curVal !== undefined && Number(curVal) > 0;
          let skipSleepy = false;
          try {
            const { shouldSkipSleepyRemoteBatteryTx } = require('../zigbee/PowerClusterPolicy');
            skipSleepy = shouldSkipSleepyRemoteBatteryTx(profile, { device: this, homey: this.homey });
          } catch (_e) { /* soft */ }

          if (!skipSleepy || !hasUi) {
            const setTimer = this.homey?.setTimeout ? this.homey.setTimeout.bind(this.homey) : setTimeout;
            setTimer(() => {
              if (this._destroyed) {return;}
              try { this._readBatteryWhileAwake().catch(() => {}); } catch (_b) { /* soft */ }
            }, 15);
          }
        }
      } catch (_e) { /* soft */ }
    }

    // v9.0.411 (P92.115): stamp the shared virtual/physical dedup structure so
    // a UI press right after this physical press is dropped (bidirectional).
    try {
      const { ensureDedup, stampPhysical } = require('../utils/BidirectionalButtonState');
      ensureDedup(this);
      // Only stamp "physical" presses. Virtual triggers must not pollute the
      // physical dedup gate, otherwise a UI press can mask a real physical press.
      if (tokens?.source !== 'virtual') {
        stampPhysical(this, gang);
      }
    } catch (_e) {
      if (!this._virtualPhysicalDedup) {
        this._virtualPhysicalDedup = { lastVirtualPress: {}, lastPhysicalPress: {}, dedupWindow: 2000 };
      }
      if (tokens?.source !== 'virtual') {
        this._virtualPhysicalDedup.lastPhysicalPress[gang] = Date.now();
      }
    }

    // WHY(P2492): Homey charter - physical -> UI sync (onoff tiles + elegant pulse)
    // WHY(P2707 / Bastien): full charter on multi-gang snappy OOMed Homey.
    // WHY(P2734): skipUiPulse -> soft complementary pulse (bi-dir tiles) - never silent.
    if (tokens?.source !== 'virtual') {
      let derivedValue = undefined;
      let isToggle = false;
      if (tokens && typeof tokens.value === 'boolean') {derivedValue = tokens.value;}
      else if (tokens && typeof tokens.onoff === 'boolean') {derivedValue = tokens.onoff;}
      else if (typeof pressType === 'string') {
        const pt = pressType.toLowerCase();
        if (pt === 'on' || pt === 'commandon') {derivedValue = true;}
        else if (pt === 'off' || pt === 'commandoff') {derivedValue = false;}
        else if (pt === 'toggle' || pt === 'commandtoggle') {isToggle = true;}
      }

      let softOnly = false;
      try {
        const p = this.getDeviceProfile?.() || {};
        softOnly = !!(p.skipUiPulse || (p.snappyRelayFlow && (Number(p.buttonCount) || Number(this.buttonCount) || 0) > 1));
      } catch (_e) { /* soft */ }
      const skipCharter = softOnly;
      if (softOnly || skipCharter) {
        try {
          const { softPulsePhysicalUi } = require('../utils/HomeyButtonUiCharter');
          softPulsePhysicalUi(this, gang, {
            source: 'physical',
            snappy: true,
            pulseMs: 50,
            value: derivedValue,
            onoff: derivedValue,
            toggle: isToggle,
          });
        } catch (_e) {
          try {
            const { pulseButtonCapability } = require('../utils/ensureGangUiCapabilities');
            pulseButtonCapability(this, gang, 50);
          } catch (_e2) { /* soft */ }
        }
      } else {
        try {
          const { syncPhysicalToHomeyUi } = require('../utils/HomeyButtonUiCharter');
          const syncOpts = { source: 'physical' };
          if (typeof derivedValue === 'boolean') {
            syncOpts.value = derivedValue;
            syncOpts.onoff = derivedValue;
          }
          if (isToggle) {syncOpts.toggle = true;}
          Promise.resolve(syncPhysicalToHomeyUi(this, gang, syncOpts)).catch(() => {});
        } catch (_e) {
          try {
            const { pulseButtonCapability } = require('../utils/ensureGangUiCapabilities');
            pulseButtonCapability(this, gang);
          } catch (_e2) { /* soft */ }
        }
      }
    }

    // v9.0.53: NEW LOGIC - Dispatch to ButtonDevice.js `triggerButtonPress` if available
    // and this is not an internal fallback loop.
    if (typeof this.triggerButtonPress === 'function' && !tokens._internalTrigger) {
      // Convert physical clicks/types into universal format
      const clicks = tokens.clicks || (pressType === 'double' ? 2 : pressType === 'triple' ? 3 : 1);
      let normType = pressType;
      if (normType === 'long_press') {normType = 'long';}
      // WHY (P2235): rotate_* -> single flow card + preserve type for tokens/diagnostics
      const rotateTypes = { rotate_left: 1, rotate_right: 1, rotate_stop: 1, rotation_left: 1, rotation_right: 1 };
      const extra = { source: 'physical' };
      if (rotateTypes[normType] || tokens.rotate) {
        extra.type = normType;
        extra.rotate = true;
        if (tokens.direction != null) {extra.direction = tokens.direction;}
        normType = 'single';
      }

      // Let ButtonDevice handle the robust, multi-layer fallbacks!
      // v10.3.0 FIX (B2): await the router so lastPhysicalPress is recorded
      // before any parallel virtual path can run.
      // WHY(P2706 / Bastien flow acceleration): snappy remotes must NOT await card cascade - isolates TS0041
      // from TS0042/43 Flow storms (app-wide Homey Flow queue).
      try {
        const p = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
        const isRemote = (!this.mainsPowered || this.hasCapability?.('measure_battery') || /button_wireless|scene_switch|remote|knob/i.test(this.driver?.id || '')) && p?.mainsPowered !== true;
        if (p?.snappyRelayFlow || isRemote) {
          Promise.resolve(this.triggerButtonPress(gang, normType, clicks, extra)).catch(() => {});
          return Promise.resolve(true);
        }
      } catch (_sn) { /* soft */ }
      return this.triggerButtonPress(gang, normType, clicks, extra);
    }

    // WHY: ButtonDevice.triggerButtonPress calls us with _internalTrigger to
    // stamp dedup only - it already fires the real flow cards below. Building
    // speculative IDs here caused FLOW-GUARD spam:
    //   scene_switch_4_button_1gang_button_pressed (meter91 55e3e591)
    //   button_wireless_4_button_N_button_pressed (Nobø 9cbf9eb6)
    if (tokens?._internalTrigger) {
      return Promise.resolve(true);
    }

    const gangCount = this.gangCount || this.buttonCount || 1;
    const driverId = this._hostedAs || this.driver?.id || 'switch_1gang'; // P3331

    // v5.5.999: Record last physical event (packetninja pattern)
    const state = this._physicalButtonState?.[gang];
    if (state) {
      state.lastPhysicalEvent = {
        type: pressType,
        timestamp: Date.now(),
        tokens: { ...tokens }
      };
      state.totalPhysicalPresses++;
    }

    // Log button press for diagnostics
    if (this._buttonDiagLogger) {
      this._buttonDiagLogger.info('Physical button press detected', {
        gang,
        pressType,
        totalPresses: state?.totalPhysicalPresses || 0,
        gangCount
      });
    }

    // Build flow card ID
    // FIX: Check if this is a ButtonDevice (uses different flow card naming)
    let flowCardId;
    const isButtonDevice = this.constructor?.name?.includes('Button') ||
      this._forcedDeviceType === 'BUTTON' ||
      driverId.includes('button_wireless') ||
      driverId.includes('scene_switch');
    // WHY(P2331): on/off presses are switch physical cards - never map them to
    // `*_button_pressed` for button_wireless_switch / fingerbot (those invent IDs).
    const isOnOffPress = pressType === 'on' || pressType === 'off';
    const useRemoteButtonCards = isButtonDevice && !isOnOffPress
      && !/button_wireless_switch|fingerbot|_sensor_switch$|_purifier_switch$/.test(driverId);

    // v7.1.1: Define pressMap at function scope so fallback code can reference it
    const pressMap = { single: 'button_pressed', double: 'button_double_press', long: 'button_long_press' };

    if (useRemoteButtonCards) {
      // Button device pattern: ${driverId}_button_${gangCount}gang_button_pressed
      // WHY: never invent *_button_1gang_button_pressed (meter91 FLOW-GUARD on scene_switch_4).
      // Prefer short compose IDs when gangCount===1 or scene_switch_*.
      const suffix = pressMap[pressType] || 'button_pressed';
      if (gangCount === 1 || /scene_switch/.test(driverId)) {
        flowCardId = `${driverId}_${suffix}`;
      } else {
        flowCardId = `${driverId}_button_${gangCount}gang_${suffix}`;
      }
    } else {
      // Switch device pattern: ${driverId}_physical_${pressType}
      // WHY(P2331): also try `${driverId}_1gang_physical_*` / `_switch_1gang_physical_*` below
      if (gangCount === 1) {
        flowCardId = `${driverId}_physical_${pressType}`;
      } else {
        flowCardId = `${driverId}_physical_gang${gang}_${pressType}`;
      }
    }

    if (this._buttonDiagLogger) {
      this._buttonDiagLogger.flowTrigger(flowCardId, { gang, pressType });
    }

    // v5.12.5: Scene mode support - v9.8.0: DEFENSIVE
    // WHY(P2330): many *_switch compose files use `${driverId}_${gangCount}gang_gangN_scene`
    // WHY(P2659/Bastien 4c0d232b): never invent undeclared switch_1gang_gang1_scene /
    // switch_1gang_1gang_gang1_scene - P2381 driver-prefix fallback still probes Homey -> FLOW-GUARD spam.
    const sceneMode = typeof this.sceneMode !== 'undefined' ? this.sceneMode : 'auto';
    if ((pressType === 'on' || pressType === 'off') && (sceneMode === 'magic' || sceneMode === 'both' || sceneMode === 'auto')) {
      const sceneCandidates = gangCount === 1
        ? [`${driverId}_gang1_scene`, `${driverId}_1gang_gang1_scene`]
        : [`${driverId}_gang${gang}_scene`, `${driverId}_${gangCount}gang_gang${gang}_scene`];
      let declaredScene = null;
      try {
        const { collectDeclaredFlowIds, findDeclaredCI } = require('../flow/FlowCardHeuristics');
        declaredScene = collectDeclaredFlowIds(this.homey, this);
        for (const sceneCardId of sceneCandidates) {
          if (!declaredScene?.size || !findDeclaredCI(declaredScene, sceneCardId)) {continue;}
          this._safeTriggerFlow(sceneCardId, { action: pressType, gang, button: String(gang) }, { type: 'scene' });
        }
      } catch (_e) {
        // Soft: skip invent when declared set unavailable
      }
    }
    if (sceneMode === 'magic' && (pressType === 'on' || pressType === 'off')) {return;}

    // WHY(P2330): Homey dropdown args on scene_switch_4_button_pressed need `button`, not only `gang`
    const flowTokens = { ...tokens, gang, button: String(tokens.button || gang) };

    // v9.8.0: DEFENSIVE - Use _safeTriggerFlow helper with proper fallback logic
    this._safeTriggerFlow(flowCardId, flowTokens, { pressType, gang }).then(success => {
      // WHY(P2330/P2331): Nganged + 1gang physical IDs used by *_switch compose files
      if (!success && !useRemoteButtonCards) {
        const alts = [];
        if (gangCount > 1) {
          alts.push(`${driverId}_${gangCount}gang_physical_gang${gang}_${pressType}`);
        } else {
          alts.push(`${driverId}_1gang_physical_${pressType}`);
          alts.push(`${driverId}_switch_1gang_physical_${pressType}`);
        }
        for (const alt of alts) {
          if (alt !== flowCardId) {
            this._safeTriggerFlow(alt, flowTokens, { pressType, gang, type: 'compose-alt' });
          }
        }
      }
      // v7.1.1: Try short-pattern fallback for button devices (button_wireless flow compose uses
      // `${driverId}_button_pressed` instead of `${driverId}_button_1gang_button_pressed`)
      if (!success && useRemoteButtonCards) {
        const shortSuffix = pressMap[pressType] || 'button_pressed';
        // Try ${driverId}_${shortSuffix} (e.g. button_wireless_button_pressed)
        const shortCardId = `${driverId}_${shortSuffix}`;
        if (shortCardId !== flowCardId) {
          this._safeTriggerFlow(shortCardId, flowTokens, { pressType, gang });
        }
      }
      // Try fallback to on/off flow cards if this was a single/double/triple press AND the primary card didn't exist/failed
      if (!success && (pressType === 'single' || pressType === 'double' || pressType === 'triple')) {
        const fallbackId = gangCount === 1
          ? `${driverId}_physical_on`
          : `${driverId}_physical_gang${gang}_on`;
        this._safeTriggerFlow(fallbackId, flowTokens, { type: 'fallback', originalPressType: pressType });
      }
      // P205: always also fire app-level universal cards (cross-driver Flow recipes)
      this._triggerAppLevelButtonFlows(gang, pressType, flowTokens);
    });
  }

  /**
   * App-level Homey Flow parity - works even when driver.flow.compose.json is incomplete.
   * Cards: button_pressed | button_double_press | button_long_press
   */
  _triggerAppLevelButtonFlows(gang, pressType, tokens = {}) {
    const map = {
      single: 'button_pressed',
      on: 'button_pressed',
      off: 'button_pressed',
      double: 'button_double_press',
      triple: 'button_pressed',
      long: 'button_long_press',
      long_press: 'button_long_press',
    };
    const cardId = map[pressType] || 'button_pressed';
    const typeToken = pressType === 'long_press' ? 'long' : pressType;
    this._safeTriggerFlow(cardId, {
      button: String(gang),
      type: typeToken,
      gang,
      ...tokens,
    }, { type: 'app-level', pressType, gang });
  }

  /**
   * Check if this device requires ZCL-only mode (no Tuya DP)
   */
  isZclOnlyDevice() {
    const profile = this.getDeviceProfile();
    return profile.protocol === 'zcl_only';
  }

  /**
   * Check if this device has custom Tuya clusters (0xE000/0xE001)
   */
  hasCustomClusters() {
    const profile = this.getDeviceProfile();
    return profile.customClusters && profile.customClusters.length > 0;
  }

  /**
   * Check if this device requires per-endpoint control
   * (ZHA #2443: prevents "all gangs toggle together" bug)
   */
  requiresPerEndpointControl() {
    const profile = this.getDeviceProfile();
    return profile.perEndpointControl === true;
  }

  /**
   * Check if this device requires explicit cluster binding
   * (TS0726 BSEED 4-gang - Hartmut_Dunker forum)
   */
  requiresExplicitBinding() {
    const profile = this.getDeviceProfile();
    return profile.requiresExplicitBinding === true;
  }

  /**
   * WHY: physical 0xFD lives on genOnOff as a manufacturer command.
   * Must require lib/clusters/OnOffBoundCluster (handleFrame 0xFD).
   * lib/OnOffBoundCluster.js is stale (no 0xFD) -- do not require it.
   * Do NOT Cluster.addCluster on standard OnOff. Do NOT configureReporting onOff.
   * Do NOT write 0x8004 on TS0044 (DeviceOperatingMode already skips).
   */
  async _setupOnOffFdBoundCluster(zclNode) {
    if (this._onOffFdBoundClusterInitialized) {return;}
    this._onOffFdBoundClusterInitialized = true;
    const gangCount = this.gangCount || this.buttonCount || 1;
    const map1 = !!this.getDeviceProfile?.()?.mapAllEndpointsToButton1;
    const profileBtn = Number(this.getDeviceProfile?.()?.buttonCount) || 0;
    // WHY(P2290): SH-SC07 phantom EP2-4 still emit 0xFD - bind them, route to btn1
    // WHY(P2683): never bind past sticky buttonCount (TS0042 phantom EP3/4 -> ghost Flows)
    let bindMax = map1
      ? Math.max(gangCount, ...Object.keys(zclNode?.endpoints || {}).map(Number).filter((n) => n >= 1 && n <= 4), 1)
      : gangCount;
    if (!map1 && profileBtn > 0) {
      bindMax = Math.min(bindMax, profileBtn);
    }
    try {
      const OnOffBoundCluster = require('../clusters/OnOffBoundCluster');
      const { PRESS_MAP } = require('../utils/TuyaPressTypeMap');
      for (let ep = 1; ep <= bindMax; ep++) {
        const endpoint = zclNode?.endpoints?.[ep];
        if (!endpoint) {continue;}
        const flowGang = map1 ? 1 : ep;
        const bc = new OnOffBoundCluster({
          onSetOn: (payload) => {
            let press = 'single';
            if (payload && (payload.cmdId === 0xFD || payload.scene !== undefined)) {
              press = PRESS_MAP[payload.scene] || payload.press || 'single';
            }
            this.log(`[PHYSICAL] EP${ep}->btn${flowGang} OnOffBound 0xFD scene=${payload?.scene} -> ${press}`);
            this._triggerPhysicalFlow(flowGang, press, { path: 'tuya_fd' });
          },
          onSetOff: () => this._triggerPhysicalFlow(flowGang, 'double', { path: 'zcl_onoff' }),
          // 0xFC rotate uses onToggle handler in OnOffBoundCluster.handleFrame
          onToggle: (payload) => {
            if (payload && payload.cmdId === 0xFC) {
              const dir = payload.direction;
              const press = dir === 1 ? 'rotate_left' : dir === 2 ? 'rotate_stop' : 'rotate_right';
              this.log(`[PHYSICAL] EP${ep}->btn${flowGang} OnOffBound 0xFC -> ${press}`);
              // WHY (P2235): preserve rotate_* (maps to single flow + type token in triggerButtonPress)
              this._triggerPhysicalFlow(flowGang, press, { rotate: true, direction: dir, path: 'level_step' });
              return;
            }
            this._triggerPhysicalFlow(flowGang, 'long', { path: 'tuya_fd' });
          },
        });
        bc._device = this;
        if (!endpoint.bindings) {endpoint.bindings = {};}
        endpoint.bindings.onOff = bc;
        this.log(`[PHYSICAL] OnOffBoundCluster EP${ep}->btn${flowGang} ready (0xFD)`);
      }
    } catch (e) {
      this.log(`[PHYSICAL] OnOffBoundCluster (clusters/) not available: ${e.message}`);
    }

    // Raw cluster-6 catcher for 0xFD when BoundCluster handleFrame is not invoked.
    // WHY(P2283): append-only wrapHandleFrame - never orphan prior IO/scene_switch wrappers.
    try {
      if (!zclNode) {return;}
      const { wrapHandleFrame } = require('../utils/BidirectionalButtonState');
      const { PRESS_MAP } = require('../utils/TuyaPressTypeMap');
      const self = this;
      wrapHandleFrame(zclNode, 'physical-onoff-fd', (args, next) => {
        const epId = args[0];
        const cId = args[1];
        const f = args[2];
        try {
          // WHY(P2289): Peter #2203 - also accept manufacturerSpecific framing
          // where cmdId lives under frame.command / frame.meta (Homey SDK variants).
          if (cId === 6 || cId === 0x0006) {
            const json = typeof f?.toJSON === 'function' ? f.toJSON() : f;
            const d = Buffer.isBuffer(json?.data) ? json.data
              : Array.isArray(json?.data) ? Buffer.from(json.data)
              : Buffer.isBuffer(f) ? f : null;
            const cmd = f?.cmdId ?? f?.commandId ?? f?.command?.id ?? json?.cmdId ?? json?.commandId;

            const looksFd = cmd === 0xFD || cmd === 253 || (d && d.length && d.includes(0xFD));
            if (looksFd) {
              const scene = typeof cmd === 'number' && cmd === 0xFD && d && d.length ? d[0]
                : d && d.length > 1 ? d[d.length - 1] : 0;
              const pt = PRESS_MAP[scene] || 'single';
              // WHY(P2285): phantom EP2-4 on 1-btn SH-SC07 -> always button 1
              const map1 = !!self.getDeviceProfile?.()?.mapAllEndpointsToButton1;
              const gang = map1 ? 1 : epId >= 1 && epId <= gangCount ? epId : 1;
              const now = Date.now();
              self._sceneDedup = self._sceneDedup || {};
              const dk = `raw6_fd_${gang}_${scene}_${map1 ? epId : ''}`;
              if (now - (self._sceneDedup[dk] || 0) >= 350) {
                self._sceneDedup[dk] = now;
                self.log(`[PHYSICAL-RAW] EP${epId}->btn${gang} cluster6 0xFD scene=${scene} -> ${pt}`);
                self._triggerPhysicalFlow(gang, pt, { path: 'raw' });
              }
            }

            const looksFc = cmd === 0xFC || cmd === 252;
            if (looksFc) {
              const dir = d && d.length ? d[0] : 0;
              const pt = dir === 1 ? 'rotate_left' : dir === 2 ? 'rotate_stop' : 'rotate_right';
              const map1 = !!self.getDeviceProfile?.()?.mapAllEndpointsToButton1;
              const gang = map1 ? 1 : epId >= 1 && epId <= gangCount ? epId : 1;
              const now = Date.now();
              self._sceneDedup = self._sceneDedup || {};
              const dk = `raw6_fc_${gang}_${dir}`;
              if (now - (self._sceneDedup[dk] || 0) >= 200) {
                self._sceneDedup[dk] = now;
                self.log(`[PHYSICAL-RAW] EP${epId}->btn${gang} cluster6 0xFC dir=${dir} -> ${pt}`);
                self._triggerPhysicalFlow(gang, pt, { rotate: true, direction: dir, path: 'raw' });
              }
            }
          }
        } catch (_e) { /* keep RX */ }
        return next(...args);
      });
      this._onOffFdRawCatcherHooked = true;
      this.log('[PHYSICAL] raw cluster-6 0xFD catcher ready (chain)');
    } catch (e) {
      this.log(`[PHYSICAL] raw cluster-6 catcher failed: ${e.message}`);
    }
  }

  /**
   * Setup physical button detection for a specific gang
   * v5.5.996: Enhanced to support ZCL, Tuya DP, and Hybrid modes
   */
  async _setupGangPhysicalDetection(zclNode, gang) {
    const endpoint = zclNode?.endpoints?.[gang];
    
    // v7.1.1: Robust Cluster Find Evolution (L2 Layer)
    const onOffCluster = endpoint?.clusters?.onOff || endpoint?.clusters?.genOnOff || endpoint?.clusters?.[6] || endpoint?.clusters?.['onOff'];
    const profile = this.getDeviceProfile();

    // Z2M/ZHA: bind genOnOff on EACH endpoint after the Tuya spell, otherwise
    // newer TS000x firmware treats all relays as one group.
    // WHY(P3420 / Bastien TS0043 43% TX errors via parent router): the device keeps
    // its bindings in flash, so a sleepy CR2032 remote whose genOnOff bind already
    // succeeded once must not get one bind per gang on every app restart (each one
    // waits in the parent's queue and fails while the remote sleeps). Same one-shot
    // rule as magic_packet_sent (P3402). Mains devices still bind on every init.
    const p3420SleepyCoin = !!(profile?.skipBatteryReporting && profile?.noEf00Tx);
    const p3420BoundKey = `onoff_bound_ep${gang}`;
    const p3420AlreadyBound = p3420SleepyCoin && this.getStoreValue?.(p3420BoundKey) === true;
    if (p3420AlreadyBound) {
      this.log(`[PHYSICAL] P3420 skip repeat OnOff bind EP${gang} on sleepy CR2032 restart`);
    } else if (onOffCluster && typeof onOffCluster.bind === 'function') {
      try {
        await onOffCluster.bind();
        if (p3420SleepyCoin && typeof this.setStoreValue === 'function') {
          await this.setStoreValue(p3420BoundKey, true).catch(() => {});
        }
      } catch (err) {
        this.log(`[PHYSICAL] OnOff bind EP${gang}: ${err.message}`);
      }
    }

    // ========================================================================
    // L1 PROTOCOL QUIRKS: Groups, Scenes, MultistateInput, LevelControl
    // Ported from legacy ButtonDevice.js for ultimate multi-layer compatibility
    // ========================================================================

    // 1. Join Group 0 for Tuya Broadcast events
    // Relays must not join group 0 - a group OnOff hits every gang (ZHA #2443).
    // Scene remotes still need group 0 for Tuya broadcast presses.
    // WHY(P2682 / Bastien 8f0915fa+f37e8a91): sleepy TS0042 fails group join
    // ("Impossible de joindre...") with TX retries - wastes airtime on busy mesh.
    // WHY(P2830 Bastien 18/10 "one wall button turns on ALL relays"): single-gang relays (ZG-301Z, plugs,
    // dimmers) were NOT excluded, so every one of them joined Zigbee group 0 and a single group OnOff made
    // every relay answer at once (state-report storm -> app out of memory). Any mains on/off device is a relay.
    const isMultiGangRelay = (this.gangCount > 1 && this.hasCapability?.('onoff'))
      || isMainsRelayDevice(this);
    const isSleepyRemote = !!(
      this.hasCapability?.('measure_battery')
      || this.getEnergy?.()?.batteries?.length
      || /button_wireless|scene_switch|remote_button|smart_knob/i.test(String(this.driver?.id || ''))
    );
    const groupsCluster = endpoint?.clusters?.groups || endpoint?.clusters?.genGroups || endpoint?.clusters?.[4] || endpoint?.clusters?.['groups'];
    if (groupsCluster && !isMultiGangRelay && !isSleepyRemote) {
      try {
        if (typeof groupsCluster.addGroup === 'function') {
          await groupsCluster.addGroup({ groupId: 0, groupName: 'HomeyGroup' });
          this.log(` Endpoint ${gang} joined group 0 (addGroup)`);
        } else if (typeof groupsCluster.add === 'function') {
          await groupsCluster.add({ groupId: 0, groupName: 'HomeyGroup' });
          this.log(` Endpoint ${gang} joined group 0 (add)`);
        }
      } catch (err) {
        this.log(' Group join failed (may already be member):', err.message);
      }
    } else if (groupsCluster && isSleepyRemote) {
      this.log(`[PHYSICAL] P2682 skip group join on sleepy remote EP${gang} (mesh calm)`);
    }
    // P2830: heal relays that already joined group 0 in an earlier build (membership survives in the device).
    if (groupsCluster && isMultiGangRelay && !isSleepyRemote) {
      try { await leaveGroupZeroOnce(this, groupsCluster, gang); } catch (_e) { /* soft */ }
    }

    // 2. Scenes Cluster (Tuya Remotes TS004F/TS0044)
    const scenesCluster = endpoint?.clusters?.scenes || endpoint?.clusters?.genScenes || endpoint?.clusters?.[5] || endpoint?.clusters?.['scenes'];
    if (scenesCluster && typeof scenesCluster.on === 'function') {
      try {
        if (typeof scenesCluster.bind === 'function') {await scenesCluster.bind();}
        
        // Load manufacturer mapping or fallback to authoritative
        const PRESS_MAP = require('../utils/TuyaPressTypeMap').PRESS_MAP;
        const config = this._manufacturerConfig || {};
        const TUYA_PRESS_TYPES = config.pressTypeMapping || PRESS_MAP;

        const handleScene = (sceneId) => {
          // Anti-flood dedup
          const now = Date.now();
          const dedupKey = `raw_${gang}_${sceneId}`;
          this._sceneDedup = this._sceneDedup || {};
          if (now - (this._sceneDedup[dedupKey] || 0) < 500) {return;}
          this._sceneDedup[dedupKey] = now;
          try { this.homey?.app?.featureFlowCards?.triggerSceneRecalled?.(this, { scene: sceneId, endpoint: gang }); } catch (_e) { /* soft */ } // P3065 D12


          const pressAction = TUYA_PRESS_TYPES[sceneId] || 'single';
          this.log(` Gang ${gang} scene recall: ${sceneId} -> ${pressAction.toUpperCase()}`);
          this._triggerPhysicalFlow(gang, pressAction, { path: 'scene_recall' });
        };

        // Bulletproof payload extraction ported from legacy
        const extractSceneId = (payload) => {
          const id = payload?.sceneId ?? payload?.sceneid ?? payload?.scene ?? payload ?? 0;
          return typeof id === 'number' ? id : 0;
        };

        this._onPhysicalCluster(scenesCluster, 'command', (commandName, commandPayload) => {
          if (commandName === 'recall' || commandName === 'recallScene') {
            handleScene(extractSceneId(commandPayload?.data?.[0] ?? commandPayload));
          }
        }, `scenes-command-${gang}`);
        
        this._onPhysicalCluster(scenesCluster, 'recall', (payload) => handleScene(extractSceneId(payload)), `scenes-recall-${gang}`);
        this._onPhysicalCluster(scenesCluster, 'recallScene', (payload) => handleScene(extractSceneId(payload)), `scenes-recallScene-${gang}`);
        this._onPhysicalCluster(scenesCluster, 'attr.currentScene', (sceneId) => handleScene(sceneId), `scenes-current-${gang}`);
        
        this.log(`[PHYSICAL] Gang ${gang} scenes cluster detection setup complete`);
      } catch (e) {
        this.log(' Scenes bind failed:', e.message);
      }
    }

    // 3. MultistateInput Cluster (Some obscure Tuya buttons)
    const msCluster = endpoint?.clusters?.multistateInput || endpoint?.clusters?.genMultistateInput || endpoint?.clusters?.multiStateInput || endpoint?.clusters?.[0x0012] || endpoint?.clusters?.[18];
    if (msCluster && typeof msCluster.on === 'function') {
      this._onPhysicalCluster(msCluster, 'attr.presentValue', (value) => {
        this.log(` Gang ${gang} multistateInput value: ${value}`);
        const type = value === 1 ? 'single' : value === 2 ? 'double' : value === 3 ? 'triple' : 'long';
        this._triggerPhysicalFlow(gang, type, { path: 'multistate' });
      }, `multistate-${gang}`);
      this.log(`[PHYSICAL] Gang ${gang} multistateInput detection setup complete`);
    }

    // 4. LevelControl Cluster (Tuya Dimmers)
    const lcCluster = endpoint?.clusters?.levelControl || endpoint?.clusters?.genLevelCtrl || endpoint?.clusters?.[8] || endpoint?.clusters?.['levelControl'];
    if (lcCluster && typeof lcCluster.on === 'function') {
      this._onPhysicalCluster(lcCluster, 'step', () => this._triggerPhysicalFlow(gang, 'single', { path: 'level_step' }), `level-step-${gang}`);
      this._onPhysicalCluster(lcCluster, 'move', () => this._triggerPhysicalFlow(gang, 'long', { path: 'level_step' }), `level-move-${gang}`);
      this._onPhysicalCluster(lcCluster, 'stop', () => this._triggerPhysicalFlow(gang, 'single', { path: 'level_step' }), `level-stop-${gang}`);
      this.log(`[PHYSICAL] Gang ${gang} levelControl detection setup complete`);
    }

    // ========================================================================
    // ZCL MODE: Listen to onOff cluster attribute reports
    // ========================================================================
    if (onOffCluster && typeof onOffCluster.on === 'function') {
      this._onPhysicalCluster(onOffCluster, 'attr.onOff', (value, data) => {
        this._handleAttributeReport(gang, value, data);
      }, `onoff-attr-${gang}`);

      // Also listen for explicit commands (Stateless buttons sending toggle/on/off)
      // v9.0.52 ENRICHMENT : 9 patterns OnOff portés de stable-v5 ButtonDevice.
      // Certains firmwares Tuya utilisent commandOn/commandOff/setOn/setOff au lieu
      // de on/off/toggle. Sans ces 5 patterns supplémentaires, ces boutons ne déclenchent pas.
      try {
        // v10.3.0 FIX (B1): Route through the same resolution as
        // ButtonDevice._normalizeButtonPressType (commandOff->double,
        // commandToggle->long, off/on->single) instead of forcing 'single'.
        // Forcing 'single' raced against handleEndpointCommand's mapping and
        // made single/double nondeterministic under the 500ms debounce.
        const { resolve: resolveOnOffPressType } = require('../utils/TuyaPressTypeMap');
        const onOffCmdMap = ['toggle', 'on', 'off', 'commandOn', 'commandOff',
          'commandToggle', 'setOn', 'setOff', 'command'];
        for (const cmd of onOffCmdMap) {
          this._onPhysicalCluster(onOffCluster, cmd, () => this._triggerPhysicalFlow(gang, resolveOnOffPressType(cmd, 'onOffCmdMap'), { path: 'zcl_onoff' }), `onoff-${cmd}-${gang}`);
        }

        // v10.2.0: Tuya-specific 0xFD command handler
        // Some Tuya buttons (TS004F, TS0044, etc.) send proprietary 0xFD command
        // on the OnOff cluster with press type encoded in payload
        // v9.0.52 ENRICHMENT : match étendu (6 variantes portées de stable-v5)
        this._onPhysicalCluster(onOffCluster, 'command', (commandName, commandPayload) => {
          const isTuyaAction = commandName === '0xFD' || commandName === 'tuyaAction'
            || commandName === '253' || commandName === 'fd'
            || commandName === 'commandTuyaAction'
            || (commandName === 'unknown' && (commandPayload === 253 || commandPayload?.data?.[0] === 253));
          if (!isTuyaAction) {return;}
          let payload = commandPayload?.data?.[0] ?? commandPayload;
          if (typeof payload !== 'number') {payload = 0;}
          const PRESS_MAP = require('../utils/TuyaPressTypeMap').PRESS_MAP;
          const pressType = PRESS_MAP[payload] || 'single';
          this.log(`[PHYSICAL] Gang ${gang} Tuya 0xFD (${commandName}): payload=${payload} -> ${pressType}`);
          this._triggerPhysicalFlow(gang, pressType, { path: 'zcl_onoff' });
        }, `onoff-command-${gang}`);

        this._onPhysicalCluster(onOffCluster, 'response', (command, status) => {
          this.log(`[PHYSICAL] Gang ${gang} command response: ${command} = ${status}`);
        }, `onoff-response-${gang}`);
      } catch (e) { /* ignore if not supported */ }

      this.log(`[PHYSICAL] Gang ${gang} ZCL detection setup complete`);
    } else {
      this.log(`[PHYSICAL] No onOff cluster on EP${gang} - ZCL detection skipped`);
    }

    // ========================================================================
    // TUYA DP MODE: Listen to Tuya cluster for physical button detection
    // v5.5.996: Support Tuya DP devices (packetninja hybrid support)
    // ========================================================================
    // Bind leftover EF00 only for real Tuya-DP switches. ZCL multi-gang
    // units often expose a dead 0xEF00 that would cross-link gangs on RX.
    // WHY(P2395): cascade preferredLevels without L7 -> skip residual EF00 on
    // pure ZCL remotes (TS004x) even if interview shows a dead 0xEF00.
    if (this._skipCascadeL7Ef00) {
      if (gang === 1) {
        this._buttonDiagLogger?.info?.('Skip Tuya DP physical (cascade L7 not preferred)');
      }
    } else if ((profile.protocol === 'tuya_dp' || this._isPureTuyaDP === true)
      && !this._tuyaDpPhysicalDetectionBound) {
      this._tuyaDpPhysicalDetectionBound = true;
      this._setupTuyaDPPhysicalDetection(zclNode, gang);
    }
  }


  /**
   * v5.5.996: Setup Tuya DP physical button detection
   * For Tuya DP devices, physical buttons send DP reports
   * We detect physical vs app by checking appCommandPending flag
   */
  _setupTuyaDPPhysicalDetection(zclNode, gang) {
    const endpoint = zclNode?.endpoints?.[1]; // Tuya DP always on EP1
    if (!endpoint?.clusters) {return;}

    // Find Tuya cluster (Robust L2 Finder)
    const tuyaCluster = endpoint?.clusters?.tuya ||
      endpoint?.clusters?.manuSpecificTuya ||
      endpoint?.clusters?.[0xEF00] ||
      endpoint?.clusters?.['61184'] ||
      endpoint?.clusters?.['tuya'];

    if (!tuyaCluster || typeof tuyaCluster.on !== 'function') {
      this.log('[PHYSICAL] No Tuya cluster found - DP detection skipped');
      return;
    }

    // Only setup once (gang 1)
    if (gang !== 1) {return;}

    // Listen for DP reports
    const handleTuyaDP = (data) => {
      if (!data) {return;}
      
      // Parse DP from various formats
      let dpId, value;
      if (data.dp !== undefined) {
        dpId = data.dp;
        value = data.value ?? data.data;
      } else if (data.dpId !== undefined) {
        dpId = data.dpId;
        value = data.value ?? data.data;
      } else if (Buffer.isBuffer(data) && data.length >= 5) {
        dpId = data[2];
        const len = data.readUInt16BE(4);
        if (len === 1) {value = data[6];}
        else if (len === 4) {value = data.readInt32BE(6);}
      }

      if (dpId === undefined) {return;}

      // Map DP to gang (DP1=gang1, DP2=gang2, etc.)
      const gangFromDP = dpId;
      if (gangFromDP >= 1 && gangFromDP <= (this.gangCount || 8)) {
        // A 1-byte buffer or the string "true" is a real ON. Treating it as false
        // made the next genuine open look like "false unchanged" and dropped the tile.
        const boolValue = tuyaDpBool(value);
        if (boolValue === null) {
          return;
        }
        this._handleTuyaDPReport(gangFromDP, boolValue);
      }
    };

    // Listen to all Tuya event types
    const events = ['dp', 'datapoint', 'response', 'data', 'report'];
    for (const evt of events) {
      try {
        this._onPhysicalCluster(tuyaCluster, evt, handleTuyaDP, `tuya-dp-${evt}`);
      } catch (e) { /* ignore */ }
    }

    this.log(` Tuya DP physical detection setup for ${this.gangCount || 1} gang(s)`);
  }

  /**
   * v5.5.996: Handle Tuya DP report for physical button detection
   */
  _handleTuyaDPReport(gang, value) {
    const state = this._physicalButtonState?.[gang];
    if (!state) {return;}

    const now = Date.now();
    // WHY(P3687 / forum 140352 #2370 @Seba): dimmers can echo onOff=false ~1.16s after
    // changeOnOff(false), past a 1000ms appCommandWindow. Suppress matching-value echoes
    // within at least 3000ms while still detecting opposite-value physical presses immediately.
    const appEchoWindowMs = Math.max(this._timingProfile?.appCommandWindow || 2000, 3000);
    const isMatchingAppEcho = Boolean(
      state.lastAppEvent
      && state.lastAppEvent.value === value
      && (now - state.lastAppEvent.timestamp) <= appEchoWindowMs
    );
    const isPhysical = !state.appCommandPending && !isMatchingAppEcho;

    // Diag 56949320: lastState was seeded from a stale onoff=false, then a later
    // DP1=true was logged as "false unchanged" because the skip compared / printed
    // the old value and never updated lastState or the onoff tile.
    const previousState = state.lastState;
    if (typeof this.hasCapability === 'function' && this.hasCapability('onoff') && gang === 1) {
      const current = this.getCapabilityValue('onoff');
      if (current !== value && typeof this.safeSetCapabilityValue === 'function') {
        this.safeSetCapabilityValue('onoff', value);
      }
    }
    if (previousState === value) {
      this.log(`[PHYSICAL-DP] Gang ${gang}: ${value} unchanged - skipping (periodic DP report)`);
      return;
    }
    state.lastState = value;

    // WHY(P2681 / Bastien 8f0915fa): null->on/off after init is attribute bootstrap, not a press
    // WHY(P2714): seed before debounce so first report does not burn the press window
    if (previousState === null || previousState === undefined) {
      state.lastState = value;
      this.log(`[PHYSICAL-DP] Gang ${gang}: bootstrap seed ${value} (no flow)`);
      return;
    }

    // v9.0.47: Per-gang debounce (FIX cause racine #2)
    if (this._isDebounced(gang)) {return;}

    this.log(`[PHYSICAL-DP] Gang ${gang}: ${previousState} -> ${value} (${isPhysical ? 'PHYSICAL' : 'APP'})`);

    // Only process physical button presses
    if (!isPhysical) {return;}

    // Detect press type (same logic as ZCL)
    if (value === true) {
      // Button pressed ON - start tracking
      state.pressStartTime = now;
      state.clickCount++;
      
      if (state.clickTimeout) {
        safeClearTimeout(this, state.clickTimeout);
        state.clickTimeout = null;
      }

      state.clickTimeout = safeSetTimeout(this, () => {
        if (this._destroyed) {return;}
        this._finalizeClickDetection(gang);
      }, this._timingProfile.doubleClickWindow);

    } else if (value === false && state.pressStartTime) {
      const pressDuration = now - state.pressStartTime;
      
      if (pressDuration >= this._timingProfile.longPressThreshold) {
        this._triggerPhysicalFlow(gang, 'long_press', { path: 'ef00_dp', duration: pressDuration });
        state.clickCount = 0;
        if (state.clickTimeout) {
          safeClearTimeout(this, state.clickTimeout);
          state.clickTimeout = null;
        }
      }
      
      state.pressStartTime = null;
    }

    // v5.11.18: Only trigger on/off flow when state actually changed (fixes curtain_motor false->false spam)
    if (previousState !== value) {
      this._triggerPhysicalFlow(gang, value ? 'on' : 'off', { path: 'ef00_dp' });

      // v5.13.7: Re-apply scene mode on wake
      if (value === true && typeof this._reapplySceneModeOnWake === 'function') {
        this._reapplySceneModeOnWake().catch(() => {});
      }
    }
  }

  /**
   * Handle attribute report from device (indicates state change)
   * v5.5.999: Enhanced with state history tracking (packetninja pattern)
   * v5.8.12: CYRIL FORUM FIX - Skip triggering when state hasn't changed (prevents 10min notifications)
   * v9.0.40: TSN-level deduplication to filter duplicate button events at protocol level
   */
  _handleAttributeReport(gang, value, data) {
    const state = this._physicalButtonState?.[gang];
    if (!state) {return;}

    // v9.0.49: TSN deduplication durcie (FIX cause racine #1)
    // Le TSN est un compteur 8-bit qui RECYCLE (0->255->0). L'ancien code rejetait
    // silencieusement tout TSN déjà vu -> suppression d'événements légitimes après recyclage.
    // FIX : fenêtre temporelle 5s + nettoyage périodique du Map.
    // v10.4.0 (z2m #20024): ring des 5 DERNIERS TSN par gang - les retransmissions
    // Zigbee arrivent parfois DÉSORDONNÉES ; un seul TSN mémorisé laisse passer
    // un doublon plus ancien que le dernier vu.
    // WHY(P2721 Bastien IG 2026-09-24): snappy remotes felt ~7s dead between presses -
    // 5s TSN window + powerCfg lag ~= \u201cattendre sept secondes avant d'éteindre\u201d.
    // Contre quoi: legitimate rapid toggles dropped as TSN \u201cdoublon\u201d.
    // WHY(P2733): button_wireless_* default to 400ms even before profile resolves.
    if (data && data.transactionSequenceNumber !== undefined) {
      const tsn = data.transactionSequenceNumber;
      const nowT = Date.now();
      if (!this._lastTSNRing) {this._lastTSNRing = new Map();}
      let ring = this._lastTSNRing.get(gang);
      if (!ring) {ring = []; this._lastTSNRing.set(gang, ring);}
      let tsnWin = 5000;
      try {
        const p = this.getDeviceProfile?.() || {};
        const driverId = String(this.driver?.id || this.driverId || '');
        if (p.snappyRelayFlow || (Number(p.debounceMs) || 0) > 0 && Number(p.debounceMs) <= 80
          || /button_wireless_|scene_switch_/.test(driverId)) {
          tsnWin = 400;
        }
      } catch (_e) { /* soft */ }
      const isDup = ring.some(e => e.tsn === tsn && (nowT - e.ts) < tsnWin);
      if (isDup) {
        this.log(`[PHYSICAL] Gang ${gang}: Doublon TSN ${tsn} - skip`);
        return;
      }
      ring.push({ tsn, ts: nowT });
      // Garde les 5 plus récents + purge > 10s
      while (ring.length > 5) {ring.shift();}
      for (let i = ring.length - 1; i >= 0; i--) {
        if (nowT - ring[i].ts > 10000) {ring.splice(i, 1);}
      }
      if (this._lastTSNRing.size > 16) {
        for (const [g, r] of this._lastTSNRing.entries()) {
          if (!r.length || nowT - r[r.length - 1].ts > 10000) {this._lastTSNRing.delete(g);}
        }
      }
    }

    const now = Date.now();
    // WHY(P3687 / forum 140352 #2370 @Seba): dimmers can echo onOff=false ~1.16s after
    // changeOnOff(false), past a 1000ms appCommandWindow. Suppress matching-value echoes
    // within at least 3000ms while still detecting opposite-value physical presses immediately.
    const appEchoWindowMs = Math.max(this._timingProfile?.appCommandWindow || 2000, 3000);
    const isMatchingAppEcho = Boolean(
      state.lastAppEvent
      && state.lastAppEvent.value === value
      && (now - state.lastAppEvent.timestamp) <= appEchoWindowMs
    );
    const isPhysical = !state.appCommandPending && !isMatchingAppEcho;

    // v5.8.12: CRITICAL FIX - Skip if state hasn't changed (periodic reports with same value)
    // This prevents false physical button triggers from attribute polling/reporting
    const previousState = state.lastState;
    if (previousState === value) {
      // State unchanged - this is just a periodic report, NOT a button press
      this.log(`[PHYSICAL] Gang ${gang}: ${value} unchanged - skipping (periodic report)`);
      return;
    }

    // WHY(P2681 / Bastien diag 8f0915fa): first ZCL sample after init has lastState=null.
    // Treating null->false/true as PHYSICAL floods Homey Flows across every switch_1gang
    // that reports ("boutons marchent au hasard" / random automations).
    // WHY(P2714 / e1654535): bootstrap must NOT call _isDebounced first - that armed
    // the 80ms window and ate the next real 0xFD press (TS0043 "très lentement").
    if (previousState === null || previousState === undefined) {
      state.lastState = value;
      this.log(`[PHYSICAL] Gang ${gang}: bootstrap seed ${value} (no flow)`);
      return;
    }

    // WHY(P3318 / Bastien TS0043): on a pure TS004x scene remote the onOff attribute is state,
    // presses come as commands - a flip in a report must not fire a Flow (ghost "lights on").
    try {
      const AP = require('../buttons/attachButtonPaths');
      if (AP.isPureRemote(this) && AP.isCommandPathRemote(this)) {
        state.lastState = value;
        this.log(`[PHYSICAL] Gang ${gang}: ${previousState} -> ${value} state report on command remote (no flow)`);
        return;
      }
    } catch (_e) { /* soft */ }

    // v9.0.49: Per-gang debounce (FIX - gang arg manquant causait blocage global)
    if (this._isDebounced(gang)) {return;}

    this.log(`[PHYSICAL] Gang ${gang}: ${previousState} -> ${value} (${isPhysical ? 'PHYSICAL' : 'APP'})`);

    // Update state
    state.lastState = value;

    // v5.5.999: Record state change in history (keep last 10)
    state.stateHistory.push({
      from: previousState,
      to: value,
      timestamp: now,
      source: isPhysical ? 'physical' : 'app'
    });
    if (state.stateHistory.length > 10) {
      state.stateHistory.shift();
    }

    // Only process physical button presses
    if (!isPhysical) {return;}

    // Detect press type
    if (value === true) {
      // Button pressed ON - start tracking
      state.pressStartTime = now;
      state.clickCount++;
      
      // Clear previous click timeout
      if (state.clickTimeout) {
        safeClearTimeout(this, state.clickTimeout);
        state.clickTimeout = null;
      }

      // Set timeout to finalize click detection
      // v9.0.49: Fallback robuste avec timer Homey bindé.
      state.clickTimeout = safeSetTimeout(this, () => {
        if (this._destroyed) {return;}
        this._finalizeClickDetection(gang);
      }, this._timingProfile.doubleClickWindow);

    } else if (value === false && state.pressStartTime) {
      // Button released OFF - calculate press duration
      const pressDuration = now - state.pressStartTime;
      
      if (pressDuration >= this._timingProfile.longPressThreshold) {
        // Long press detected
        this._triggerPhysicalFlow(gang, 'long_press', { path: 'onoff_attr', duration: pressDuration });
        state.clickCount = 0; // Reset click count
        if (state.clickTimeout) {
          safeClearTimeout(this, state.clickTimeout);
          state.clickTimeout = null;
        }
      }
      
      state.pressStartTime = null;
    }

    // v5.11.18: Only trigger on/off flow when state actually changed
    if (previousState !== value) {
      this._triggerPhysicalFlow(gang, value ? 'on' : 'off', { path: 'onoff_attr' });

      // v5.13.7: Re-apply scene mode on wake
      if (value === true && typeof this._reapplySceneModeOnWake === 'function') {
        this._reapplySceneModeOnWake().catch(() => {});
      }
    }
  }

  /**
   * Finalize click detection after timeout
   */
  _finalizeClickDetection(gang) {
    const state = this._physicalButtonState?.[gang];
    if (!state) {return;}
    const clickCount = state.clickCount;

    // P2926: software double/triple only when the device never sent that type natively.
    try {
      const r = require('../buttons/ButtonEventRouter').routerFor(this);
      const t = clickCount === 2 ? 'double' : clickCount >= 3 ? 'triple' : null;
      if (r && t && !r.shouldEmulate(t)) {
        this.log(`[ROUTER] P2926 skip emulated ${t} on btn${gang} (device sends it natively)`);
        state.clickCount = 0; state.clickTimeout = null;
        return;
      }
    } catch (_r) { /* soft */ }

    if (clickCount === 1) {
      this._triggerPhysicalFlow(gang, 'single', { path: 'emulated' });
    } else if (clickCount === 2) {
      this._triggerPhysicalFlow(gang, 'double', { path: 'emulated' });
    } else if (clickCount >= 3) {
      this._triggerPhysicalFlow(gang, 'triple', { path: 'emulated', clicks: clickCount });
    }

    // Reset
    state.clickCount = 0;
    state.clickTimeout = null;
  }

  /**
   * Mark that an app command was sent (to distinguish from physical)
   * Call this before sending any command to the device
   * v5.5.999: Enhanced with lastAppEvent tracking (packetninja pattern)
   * @param {number} gang - Gang number (1-based)
   * @param {boolean} value - The value being sent (true=on, false=off)
   */
  markAppCommand(gang = 1, value = null) {
    // P115: NEVER early-return before super / _appCommandPending.
    // Missing physical state (detection disabled / race) previously caused
    // ghost physical flow triggers when Homey UI toggled onoff.
    this._appCommandPending = true;
    if (typeof super.markAppCommand === 'function') {
      super.markAppCommand(gang, value);
    }

    // WHY(P2283): virtual TX must stamp lastVirtualPress so physical echo is dropped
    try {
      const { stampVirtual } = require('../utils/BidirectionalButtonState');
      stampVirtual(this, gang);
    } catch (_e) { /* soft */ }

    if (!this._physicalButtonState) {
      this._physicalButtonState = {};
    }
    let state = this._physicalButtonState[gang];
    if (!state) {
      state = this._physicalButtonState[gang] = {
        lastState: null,
        appCommandPending: false,
        appCommandTimeout: null,
        pressStartTime: null,
        clickCount: 0,
        clickTimeout: null,
        lastClickTime: 0,
        lastPhysicalEvent: null,
        lastAppEvent: null,
        stateHistory: [],
        totalPhysicalPresses: 0,
        totalAppCommands: 0,
      };
    }

    state.appCommandPending = true;
    
    // v5.5.999: Record last app event (packetninja pattern)
    state.lastAppEvent = {
      type: value === true ? 'on' : value === false ? 'off' : 'unknown',
      timestamp: Date.now(),
      value: value
    };
    state.totalAppCommands++;
    
    if (state.appCommandTimeout) {
      safeClearTimeout(this, state.appCommandTimeout);
      state.appCommandTimeout = null;
    }
    
    state.appCommandTimeout = safeSetTimeout(this, () => {
      if (this._destroyed) {return;}
      state.appCommandPending = false;
      
      // Legacy compatibility reset
      const anyPending = Object.values(this._physicalButtonState || {}).some(s => s.appCommandPending);
      if (!anyPending) {
        this._appCommandPending = false;
      }
    }, this._timingProfile?.appCommandWindow || 2000);
  }

  /**
   * Mark app command for all gangs
   */
  markAppCommandAll() {
    const { resolveGangCount } = require('../utils/BidirectionalButtonState');
    const gangCount = resolveGangCount(this);
    for (let gang = 1; gang <= gangCount; gang++) {
      this.markAppCommand(gang);
    }
  }

  /**
   * Cleanup on device deletion
   * v8.1.0: Also clears scene recovery timer to prevent memory leaks
   */
  /**
   * WHY(P2298): Called from ManufacturerNameHelper after late zb_manufacturer_name /
   * zb_model_id write (Peter #2202-#2203). Re-bind OnOff 0xFD with SH-SC07 profile.
   */
  async _onZigbeeIdentityResolved(updates = {}) {
    const mfr = String(updates.zb_manufacturer_name || this.getSetting?.('zb_manufacturer_name') || '');
    const pid = String(updates.zb_model_id || this.getSetting?.('zb_model_id') || '');
    // WHY(P2381): cache overrides BEFORE profile lookup / re-arm so _getTimingProfile
    // never logs "undefined device profile" after late MFR-ENSURE (cfbf687f @ 9.0.779).
    this._identityOverrides = {
      zb_manufacturer_name: mfr || undefined,
      zb_model_id: pid || undefined,
    };
    // WHY(P2718): drop stale profile cache so late MFR-ENSURE gets snappy house couples
    this._deviceProfileCache = null;
    this._deviceProfileCacheKey = null;
    this._profileMatchLogged = false;
    this._profileFallbackLogged = false;
    // WHY(P2378): pass updates so profile matches before Homey settings cache refreshes
    const profile = typeof this.getDeviceProfile === 'function'
      ? this.getDeviceProfile(updates)
      : null;
    const driverId = String(this.driver?.id || '');
    // WHY(P2450 / diag a342c411+8adfe4ce): late MFR-ENSURE on smart_knob often lands
    // AFTER wake already ran with mfr=ABSENT. Must re-apply 0x8004 scene for kaflzta4
    // (and siblings) - otherwise stuck dimmer/command mode -> dead press forever.
    const isOneBtnSceneKnob = /kaflzta4|ja5osu5g/i.test(mfr)
      || (/^smart_knob$/i.test(driverId) && /^TS004F$/i.test(pid)
        && !/402vrq2i|qja6nq5z|gwkzibhs|ugi8ky6u|uri7ongn|ixla93vd|g9g2xnch|csflgqj2|pcqjmcud|uri7ber7/i.test(mfr));
    // WHY(P2316): also re-arm meter91/Nobø late identity (0xFD BoundCluster + magic)
    const needsRearm = !!(profile?.mapAllEndpointsToButton1
      || profile?.collapsePhantomEndpoints
      || isOneBtnSceneKnob
      || /mrpevh8p|5bpeda8u|b4awzgct|zgyzgdua|wkai4ga5|xffhmvhv|kfu8zapd|mh9px7cq|j61x9rxn|dziaict4|u3nv1jwk|a4xycprs|etufnltx|dzwgk7e2|famkxci2|vsxvaj9i|axpdxqgu|adndolvx|itb0omhv|x7mej5oc/i.test(mfr)
      || (/button_wireless_1/.test(driverId) && /^TS0041$/i.test(pid))
      || (/button_wireless_[23468]|scene_switch_4|remote_button_wireless/.test(driverId)
        && /^TS004[12346F]$/i.test(pid)));
    if (!needsRearm) {return;}
    this.log?.(`[PHYSICAL] P2298/P2450 identity resolved (${mfr}|${pid}) - re-arm + mode`);
    // WHY(P2681): refresh timing AFTER overrides so profile is not "undefined" / default
    try {
      this._timingProfile = this._getTimingProfile();
    } catch (_e) { /* soft */ }
    const zclNode = this.zclNode;
    if (zclNode && isOneBtnSceneKnob) {
      try {
        const DOM = require('../zigbee/DeviceOperatingMode');
        const r = await DOM.applyDesiredMode(this, zclNode);
        this.log?.(`[PHYSICAL] P2450 mode after identity: ${r.desired || r.skipped} via=${r.via || r.ok}`);
      } catch (modeErr) {
        this.log?.(`[PHYSICAL] P2450 mode apply failed: ${modeErr.message}`);
      }
      if (typeof this._universalSceneModeSwitch === 'function') {
        await this._universalSceneModeSwitch(zclNode).catch(() => {});
      }
    }
    this._cleanupPhysicalButtonDetection();
    // WHY(P2683): identity re-arm must reinstall hybrid - flag stayed true after first
    // init (often before zb_manufacturer_name) -> dead 0xFD path on vsxvaj9i/dzwgk7e2
    try {
      this._wallSceneRemoteHybridInstalled = false;
    } catch (_e) { /* soft */ }
    if (zclNode && typeof this.initPhysicalButtonDetection === 'function') {
      await this.initPhysicalButtonDetection(zclNode).catch((err) => {
        this.log?.(`[PHYSICAL] P2298 re-arm failed: ${err.message}`);
      });
    }
    if (zclNode && /button_wireless|scene_switch|remote_button/i.test(driverId)) {
      try {
        const { installWallSceneRemoteHybrid } = require('../devices/WallSceneRemoteHybridInit');
        const maxB = Number(this.buttonCount || this.gangCount || profile?.buttonCount || 2) || 2;
        await installWallSceneRemoteHybrid(this, zclNode, {
          maxButtons: maxB,
          tag: `REARM-${driverId}`,
          skipEf00Tx: true,
        });
      } catch (e) {
        this.log?.(`[PHYSICAL] P2683 hybrid re-arm soft: ${e.message}`);
      }
    }
  }

  _cleanupPhysicalButtonDetection() {
    // v10.3.0: Allow re-initialization after cleanup (pairs with the
    // _physicalButtonDetectionInitialized guard in initPhysicalButtonDetection)
    this._physicalButtonDetectionInitialized = false;
    this._onOffFdBoundClusterInitialized = false;
    this._onOffFdRawCatcherHooked = false;
    this._tuyaDpPhysicalDetectionBound = false; // P3636: listeners removed below, allow clean re-arm
    this._removePhysicalClusterListeners();

    if (!this._physicalButtonState) {return;}

    // v9.0.40: Clean up TSN tracking map
    if (this._lastTSN) {
      this._lastTSN.clear();
      this._lastTSN = null;
    }

    for (const [gang, state] of Object.entries(this._physicalButtonState)) {
      if (state.appCommandTimeout) {safeClearTimeout(this, state.appCommandTimeout);}
      if (state.clickTimeout) {safeClearTimeout(this, state.clickTimeout);}
    }

    // FIX: Clear metrics sync interval
    if (this._metricsSyncInterval) {
      try { (this.homey?.clearInterval ? this.homey.clearInterval.bind(this.homey) : globalThis.clearInterval)(this._metricsSyncInterval); } catch (_e) { void _e; }
      this._metricsSyncInterval = null;
    }

    // v8.1.0: Clear scene mode recovery timer
    if (this._sceneRecoveryTimer) {
      try { (this.homey?.clearInterval ? this.homey.clearInterval.bind(this.homey) : globalThis.clearInterval)(this._sceneRecoveryTimer); } catch (_e) { void _e; }
      this._sceneRecoveryTimer = null;
    }

    this._physicalButtonState = null;
    this.log('[PHYSICAL] Cleanup complete');
  }

  /**
   *  L1 LAYER INTERCEPTION: RAW RX/TX
   * Catches button presses at the absolute lowest Zigbee layer before Homey Native parsing.
   * Guarantees button interception even if Homey cluster definitions or L2 mappings fail.
   * Fulfills "Manage buttons at all layers and levels (ZCL, RX/TX, L1/L2/Lx) whatever the architecture"
   */
  /**
   * P2872: press type for a raw OnOff command (0=off, 1=on, 2=toggle).
   * Default 'single' (unchanged behaviour). A driver opts in with a static
   * RAW_ONOFF_PRESS_MAP, e.g. { 2: 'single', 1: 'double', 0: 'long' }.
   * button_mode = 'dimmer' (command mode, single press only) always gives 'single'.
   */
  _rawOnOffPressType(cmd) {
    try {
      const map = this.constructor && this.constructor.RAW_ONOFF_PRESS_MAP;
      if (!map || typeof map !== 'object') {return 'single';}
      const mode = String(this.getSetting?.('button_mode') || '').toLowerCase();
      if (mode === 'dimmer') {return 'single';}
      const t = map[cmd];
      return ['single', 'double', 'long'].includes(t) ? t : 'single';
    } catch (_e) {
      return 'single';
    }
  }

  onZigBeeMessage(endpointId, clusterId, frame, meta) {
    if (!frame) {return false;}
    
    // Cascade to parent
    if (super.onZigBeeMessage && super.onZigBeeMessage(endpointId, clusterId, frame, meta) === true) {
      return true;
    }

    // Capture standard button clusters (Scenes, OnOff, LevelControl, Tuya custom)
    // v10.4.0: + 0xE001 (HOBEIAN ZG-101ZL family - forum #1242, maintainer
    // analysis #907: button presses travel on 0xE001, same layout as 0xE000)
    if (clusterId === 5 || clusterId === 6 || clusterId === 8 || clusterId === 0xE000 || clusterId === 0xE001) {
      const frameData = frame.toJSON?.().data || frame.data || [];
      if (!frameData || frameData.length < 3) {return false;}

      // WHY(P3651, diag 2026-12-20 led_controller_dimmable TS0501B): ZCL Frame Control
      // bits 0-1 == 0x00 are profile-wide global commands (ReportAttributes 0x0A,
      // DefaultResponse 0x0B, ReadAttributesResponse 0x01, ConfigReportResponse 0x07).
      // Swallowing them (returning true) prevented zigbee-clusters from matching
      // DefaultResponse on levelControl/onOff, causing ~4.5s stalls & 10000ms timeouts
      // plus ghost physical_single triggers.
      if ((frameData[0] & 0x03) === 0x00) {return false;}

      const cmd = frameData[2]; // Command ID
      
      // E000: Tuya proprietary multi-press
      if (clusterId === 0xE000 && cmd === 0) {
        // v9.0.413 (P92.121): 0-based vs 1-based - frameData[3]===0 is a
        // VALID button index on 0-based firmwares (the old `|| endpointId`
        // silently mis-mapped it). resolveGang learns the base per device.
        const rawButton = frameData[3];
        const action = frameData[4]; // 0=single, 1=double, 2=long
        let button;
        if (rawButton === undefined || rawButton === 255 || rawButton === null) {
          button = endpointId > 0 && endpointId < 255 ? endpointId : 1;
        } else {
          button = resolveGang(this, rawButton, 'e000', this.gangCount || 0);
        }

        const pressType = action === 0 ? 'single' : action === 1 ? 'double' : 'long';
        
        // Global Debouncer Engine (350ms deduplication)
        const now = Date.now();
        const dedupKey = `raw_e000_${button}_${action}`;
        this._sceneDedup = this._sceneDedup || {};
        if (now - (this._sceneDedup[dedupKey] || 0) < 350) {
            this.log(` E000 Button ${button} DEBOUNCED`);
            return true;
        }
        this._sceneDedup[dedupKey] = now;

        this.log(` E000 Button ${button} ${pressType.toUpperCase()} PRESS`);
        if (typeof this._triggerPhysicalFlow === 'function') {
          this._triggerPhysicalFlow(button, pressType, { path: 'e000' });
        }
        return true;
      }

      // v10.4.0: E001 (HOBEIAN ZG-101ZL) - same cmd-0 layout as E000
      // (button @ data[3], action 0/1/2 @ data[4]). Defensive: log unknown
      // layouts so diagnostics can teach us the real variants.
      if (clusterId === 0xE001 && cmd === 0) {
        // v9.0.413 (P92.121): same 0-based fix as E000 (see above).
        const rawButton = frameData[3];
        const action = frameData[4];
        let button;
        if (rawButton === undefined || rawButton === 255 || rawButton === null) {
          button = endpointId > 0 && endpointId < 255 ? endpointId : 1;
        } else {
          button = resolveGang(this, rawButton, 'e001', this.gangCount || 0);
        }
        if (action === undefined || action > 2) {
          this.log(` E001 trame non reconnue (len=${frameData.length}): ${JSON.stringify(frameData).slice(0, 80)}`);
          return false;
        }
        const pressType = action === 0 ? 'single' : action === 1 ? 'double' : 'long';
        const nowE1 = Date.now();
        const dedupKeyE1 = `raw_e001_${button}_${action}`;
        this._sceneDedup = this._sceneDedup || {};
        if (nowE1 - (this._sceneDedup[dedupKeyE1] || 0) < 350) {
            this.log(` E001 Button ${button} DEBOUNCED`);
            return true;
        }
        this._sceneDedup[dedupKeyE1] = nowE1;
        this.log(` E001 Button ${button} ${pressType.toUpperCase()} PRESS (HOBEIAN)`);
        if (typeof this._triggerPhysicalFlow === 'function') {
          this._triggerPhysicalFlow(button, pressType, { path: 'e001' });
        }
        return true;
      }
      
      // SCENES (5): recall (0x07) or recallScene
      if (clusterId === 5 && (cmd === 7 || cmd === 0x07)) {
        const sceneId = frameData.length > 3 ? frameData[3] | (frameData[4] << 8) : 0;
        this.log(` Button ${endpointId} scene recall: ${sceneId}`);
        const manufacturerConfig = this._manufacturerConfig || {};
        const PRESS_MAP = require('../utils/TuyaPressTypeMap').PRESS_MAP;
        const TUYA_PRESS_TYPES = manufacturerConfig.pressTypeMapping || PRESS_MAP;
        
        const pressAction = TUYA_PRESS_TYPES[sceneId] || 'single';
        this.log(` Button ${endpointId} ${pressAction.toUpperCase()} PRESS`);
        
        // Global Debouncer Engine
        const now = Date.now();
        const dedupKey = `raw_${endpointId}_${sceneId}`;
        this._sceneDedup = this._sceneDedup || {};
        if (now - (this._sceneDedup[dedupKey] || 0) < 350) {
            this.log(` Scene Button ${endpointId} DEBOUNCED`);
            return true;
        }
        this._sceneDedup[dedupKey] = now;
        
        if (typeof this._triggerPhysicalFlow === 'function') {
          this._triggerPhysicalFlow(endpointId, pressAction, { path: 'raw_scene' });
        }
        return true;
      }
      
      // ONOFF (6): Tuya manufacturer 0xFD (scene remotes TS004x)
      if (clusterId === 6 && cmd === 0xFD) {
        const scene = frameData.length > 3 ? frameData[3] : frameData.length ? frameData[0] : 0;
        const PRESS_MAP = require('../utils/TuyaPressTypeMap').PRESS_MAP;
        const pressType = PRESS_MAP[scene] || 'single';
        const nowFd = Date.now();
        const dedupKeyFd = `raw_onoff_fd_${endpointId}_${scene}`;
        this._sceneDedup = this._sceneDedup || {};
        if (nowFd - (this._sceneDedup[dedupKeyFd] || 0) < 350) {
          return true;
        }
        this._sceneDedup[dedupKeyFd] = nowFd;
        this.log(` Button ${endpointId} OnOff 0xFD scene=${scene} -> ${pressType}`);
        if (typeof this._triggerPhysicalFlow === 'function') {
          this._triggerPhysicalFlow(endpointId, pressType, { path: 'raw' });
        }
        return true;
      }

      // ONOFF (6): Tuya manufacturer 0xFC rotate (TS004F knobs) - Homey-native gap
      if (clusterId === 6 && cmd === 0xFC) {
        const dir = frameData.length ? frameData[0] : 0;
        const nowFc = Date.now();
        const dedupKeyFc = `raw_onoff_fc_${endpointId}_${dir}`;
        this._sceneDedup = this._sceneDedup || {};
        if (nowFc - (this._sceneDedup[dedupKeyFc] || 0) < 200) {
          return true;
        }
        this._sceneDedup[dedupKeyFc] = nowFc;
        this.log(` Button ${endpointId} OnOff 0xFC rotate dir=${dir}`);
        if (typeof this._triggerPhysicalFlow === 'function') {
          this._triggerPhysicalFlow(endpointId, 'single', { path: 'raw' });
        }
        return true;
      }

      // ONOFF (6): toggle (0x02), on (0x01), off (0x00)
      // v10.3.0 FIX (B1): only accept cmd 0-2 when the frame carries no
      // attribute-report payload (frameData.length <= 3). Longer frames are
      // ZCL reads/reports (e.g. cmd 0x0A report attributes), not presses.
      if (clusterId === 6 && cmd <= 2 && frameData.length <= 3) {
        this.log(` Button ${endpointId} OnOff command: ${cmd} (Auto-Mode Detection)`);
        
        // Global Debouncer Engine
        const now = Date.now();
        const dedupKey = `raw_onoff_${endpointId}_${cmd}`;
        this._sceneDedup = this._sceneDedup || {};
        if (now - (this._sceneDedup[dedupKey] || 0) < 350) {
            this.log(` OnOff Button ${endpointId} DEBOUNCED`);
            return true;
        }
        this._sceneDedup[dedupKey] = now;
        
        // v9.0.86: Auto Mode-Detection. Treat as single click for scene switches stuck in Command Mode
        // WHY(P2872): a driver that declares RAW_ONOFF_PRESS_MAP gets distinct
        // press types per command (toggle/on/off); everyone else keeps 'single'.
        if (typeof this._triggerPhysicalFlow === 'function') {
          this._triggerPhysicalFlow(endpointId, this._rawOnOffPressType(cmd), { path: 'raw' });
        }
        return true;
      }

      // LEVELCONTROL (8): step, move, stop (Tuya Dimmers)
      // WHY(P3651): only remote dimmer button commands (1=move, 2=step, 3=stop,
      // 5=moveWithOnOff, 6=stepWithOnOff, 7=stopWithOnOff) are physical presses.
      if (clusterId === 8 && (cmd === 1 || cmd === 2 || cmd === 3 || cmd === 5 || cmd === 6 || cmd === 7)) {
        this.log(` Button ${endpointId} LevelControl command: ${cmd}`);
        let pressAction = 'single';
        // cmd 1=move, 5=moveWithOnOff -> Long press
        if (cmd === 1 || cmd === 5) {
          pressAction = 'long';
        }
        
        const now = Date.now();
        const dedupKey = `raw_level_${endpointId}_${cmd}`;
        this._sceneDedup = this._sceneDedup || {};
        if (now - (this._sceneDedup[dedupKey] || 0) < 500) {return true;}
        this._sceneDedup[dedupKey] = now;
        
        if (typeof this._triggerPhysicalFlow === 'function') {
          this._triggerPhysicalFlow(endpointId, pressAction, { path: 'raw' });
        }
        return true;
      }
    }
    
    return false;
  }

  /**
   * v10.2.0: CRITICAL FIX - Re-apply bindings on Device Announce
   * Physical buttons often lose connectivity or bindings when they go to deep sleep.
   * Re-binding when the device announces itself (wake up) ensures persistent reporting.
   * Previously only in ButtonDevice; now universal for all button-class devices.
   */
  async onEndDeviceAnnounce() {
    if (typeof super.onEndDeviceAnnounce === 'function') {
      await super.onEndDeviceAnnounce().catch((err) => {
        this.log(`[PHYSICAL] super announce: ${err && err.message}`);
      });
    }

    const zclNode = this.zclNode;
    if (!zclNode) {return;}

    const wakeProfile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
    // WHY(P2733 / Bastien mesh TX 40-59%): snappy remotes - listen-only on wake.
    // Contre quoi: fire-and-forget bind×EP×cluster still floods Homey Zigbee queue
    // and makes the next press wait ~7s (Bastien IG).
    const snappySleepy = !!(wakeProfile?.snappyRelayFlow || wakeProfile?.skipBatteryReporting || wakeProfile?.noEf00Tx);
    if (snappySleepy) {
      this.log('[PHYSICAL] P2733 snappy wake - re-arm 0xFD only (no mass bind)');
      // WHY(P2739): do NOT force TuyaMagicPacket on snappy wake - burns CR2032 +
      // Homey TX queue (Bastien diag WAKE-UP / mcuVersionRequest class).
      try {
        this._onOffFdBoundClusterInitialized = false;
        this._onOffFdRawCatcherHooked = false;
        void this._setupOnOffFdBoundCluster(zclNode).catch(() => {});
      } catch (_e) { /* best-effort */ }
      return;
    }

    this.log('[PHYSICAL] Device announce (wake/rejoin) - re-applying bindings...');

    try {
      this._tuyaMagicPacketSent = false;
      const { sendTuyaMagicPacket } = require('../zigbee/TuyaMagicPacket');
      sendTuyaMagicPacket(this, zclNode, 1, { force: true }).catch(() => {});
    } catch (_e) { /* best-effort */ }

    // WHY(P2282): deferred IO passive-listen may wrap handleFrame after init -
    // re-arm OnOffBound + raw 0xFD catcher on wake so presses still reach flows.
    try {
      this._onOffFdBoundClusterInitialized = false;
      this._onOffFdRawCatcherHooked = false;
      await this._setupOnOffFdBoundCluster(zclNode);
    } catch (_e) { /* best-effort */ }

    // WHY(P2312): phantom-EP 1-btn remotes (Peter mrpevh8p+TS0041) still fire 0xFD on EP2-4
    const map1Wake = !!(wakeProfile?.mapAllEndpointsToButton1 || wakeProfile?.collapsePhantomEndpoints);
    const gangWake = Math.max(Number(this.gangCount) || 1, Number(this.buttonCount) || 1);
    const epWakeKeys = Object.keys(zclNode.endpoints || {}).map(Number).filter((n) => n >= 1 && n <= 8);
    const endpoints = map1Wake
      ? Math.max(gangWake, ...epWakeKeys, 4)
      : gangWake;
    if (map1Wake) {
      this.log(`[PHYSICAL] P2312 wake bind EP1-${endpoints} (map1 / phantom collapse)`);
    }
    for (let ep = 1; ep <= endpoints; ep++) {
      const endpoint = zclNode.endpoints[ep];
      if (!endpoint) {continue;}

      const clusterIdsToBind = [5, 6, 18, 8, 0xE000, 0xE003];

      for (const cid of clusterIdsToBind) {
        try {
          if (typeof endpoint.bind === 'function') {
            endpoint.bind(cid).then(() => {
              this.log(`[PHYSICAL] Re-bound cluster 0x${cid.toString(16)} on EP${ep}`);
            }).catch(err => {
              if (!err.message?.includes('timeout')) {
                this.log(`[PHYSICAL] Cluster 0x${cid.toString(16)} bind EP${ep}: ${err.message}`);
              }
            });
          }
        } catch (e) {
          // ignore
        }
      }
    }

    // v10.2.0 + P2249/P2254: Scene Mode recovery ONLY when family supports 0x8004
    // AND profile does not skip (TS0041-44 / sacred mfrs).
    // TS0041/42/43/44 reject genOnOff attr 32772 - triple-write on wake was
    // burning sleepy radio and killing physical presses (meter91 / Peter).
    if (typeof this._switchToSceneMode === 'function') {
      let allowSceneWrite = true;
      try {
        const DOM = require('../zigbee/DeviceOperatingMode');
        const fam = DOM.classifyOperatingFamily(this);
        const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
        allowSceneWrite = !!fam.writeSceneAttr
          && !(profile?.skip8004 || profile?.writeSceneAttr === false);
        if (!allowSceneWrite) {
          this.log(`[PHYSICAL] skip scene-mode write on wake (family=${fam.family})`);
        }
      } catch (_e) { /* best-effort */ }
      if (allowSceneWrite) {
        for (let i = 0; i < 3; i++) {
          try {
            await this._switchToSceneMode(this.zclNode);
            await new Promise(r => safeSetTimeout(this, r, 1000));
          } catch (err) {
            this.log(`[PHYSICAL] Scene mode recovery attempt ${i + 1} failed: ${err.message}`);
          }
        }
      }
    }

    // P116 / P2685: on wake, re-probe battery ONLY if profile allows TX.
    // WHY(P2685 / Bastien + Z2M#8072): skipBatteryReporting remotes (TS0041 axpdxqgu /
    // mrpevh8p) - never readAttributes powerCfg on announce (burns CR2032/CR2450).
    // Prefer store restore; ZclBatteryMonitor listeners stay passive.
    try {
      if (this.hasCapability?.('measure_battery') && !this.mainsPowered) {
        const profile = typeof this.getDeviceProfile === 'function' ? this.getDeviceProfile() : null;
        let skipBattTx = !!(profile?.skipBatteryReporting || profile?.noEf00Tx);
        try {
          const { shouldSkipSleepyRemoteBatteryTx } = require('../zigbee/PowerClusterPolicy');
          // WHY(P2727): Bastien early boot gate - skip powerCfg even if profile slow
          skipBattTx = shouldSkipSleepyRemoteBatteryTx(profile, { homey: this.homey });
        } catch (_e) { /* soft */ }
        const stored = await Promise.resolve(this.getStoreValue?.('last_battery_percentage')).catch(() => null);
        if (typeof stored === 'number' && Number.isFinite(stored)
          && this.getCapabilityValue?.('measure_battery') == null) {
          // WHY(P2461): skipThrottle - UI `?` with store 100% was blocked as duplicate_value
          if (typeof this.safeSetCapabilityValue === 'function') {
            await this.safeSetCapabilityValue('measure_battery', stored, { skipThrottle: true }).catch(() => {});
          }
        }
        if (skipBattTx) {
          this.log?.('[PHYSICAL] P2685 skip announce powerCfg read (skipBatteryReporting / pile)');
        } else {
          const ep = zclNode.endpoints?.[1];
          const pc = ep?.clusters?.powerConfiguration || ep?.clusters?.genPowerCfg || ep?.clusters?.[1];
          if (pc && typeof pc.readAttributes === 'function') {
            pc.readAttributes(['batteryPercentageRemaining', 'batteryVoltage']).then((data) => {
              if (this._destroyed) {return;}
              if (this.smartBattery && typeof this.smartBattery.setBattery === 'function') {
                const rem = data?.batteryPercentageRemaining;
                if (rem != null && rem !== 255) {
                  const pct = rem <= 100 ? rem : Math.round(rem / 2);
                  this.smartBattery.setBattery(pct, { source: 'announce-zcl', estimated: false });
                } else if (data?.batteryVoltage) {
                  this.smartBattery.setBattery(
                    this.smartBattery._voltageToPercent?.(data.batteryVoltage),
                    { source: 'announce-zcl-voltage', estimated: false },
                  );
                }
              }
            }).catch(() => {});
          }
        }
        // Quirk-driven: query known battery DPs after wake
        // WHY(P2461): skip EF00 DP query for noEf00 / skipBatteryReporting profiles
        try {
          if (!skipBattTx) {
            const { resolveDeviceMfr, getBatteryDpPlan } = require('../utils/ProtocolQuirkLookup');
            const plan = getBatteryDpPlan(resolveDeviceMfr(this));
            const dps = [...plan.percentDps || [], ...plan.voltageDps || []].slice(0, 3);
            for (const dp of dps) {
              if (typeof this.requestDP === 'function') {
                this.requestDP(dp).catch(() => {});
              } else if (this.io && typeof this.io.requestDP === 'function') {
                this.io.requestDP(dp).catch(() => {});
              }
            }
          }
        } catch (_e) { /* optional */ }
      }
    } catch (e) {
      this.log('[PHYSICAL] Announce battery probe skipped:', e?.message || e);
    }
  }

  onDeleted() {
    this._cleanupPhysicalButtonDetection();
    if (super.onDeleted) {super.onDeleted();}
  }

  /**
   * v8.1.0: SDK3 onUninit() - called on app restart/update
   * Prevents interval leaks when app restarts without device deletion
   */
  onUninit() {
    this._cleanupPhysicalButtonDetection();
    if (super.onUninit) {super.onUninit();}
  }
};
};

/** P2830: mains on/off devices (relays, plugs, dimmers) - never members of Zigbee group 0. */
function isMainsRelayDevice(dev) {
  try {
    const id = String(dev?.driver?.id || '');
    if (/button_wireless|scene_switch|remote_button|smart_knob|smart_remote|sos_button/i.test(id)) { return false; }
    if (dev?.getEnergy?.()?.batteries?.length || dev?.hasCapability?.('measure_battery')) { return false; }
    return !!(dev?.hasCapability?.('onoff') || dev?.hasCapability?.('dim'));
  } catch (_e) { return false; }
}

/** P2830: one-shot removeGroup(0) per endpoint (store flag), bounded, never throws. */
async function leaveGroupZeroOnce(dev, groupsCluster, ep) {
  const key = `p2830_group0_left_ep${ep}`;
  try { if (dev.getStoreValue?.(key)) { return false; } } catch (_e) { /* soft */ }
  const fn = typeof groupsCluster.removeGroup === 'function' ? 'removeGroup' : null;
  if (!fn) { return false; }
  try {
    await groupsCluster[fn]({ groupId: 0 });
    dev.log?.(`[PHYSICAL] P2830 relay EP${ep} left group 0 (no group fan-out)`);
  } catch (e) {
    dev.log?.(`[PHYSICAL] P2830 group 0 leave EP${ep}: ${e && e.message} (not a member / unsupported)`);
  }
  try { await dev.setStoreValue?.(key, true); } catch (_e) { /* soft */ }
  return true;
}

module.exports = PhysicalButtonMixin;
module.exports.isMainsRelayDevice = isMainsRelayDevice;
module.exports.leaveGroupZeroOnce = leaveGroupZeroOnce;
