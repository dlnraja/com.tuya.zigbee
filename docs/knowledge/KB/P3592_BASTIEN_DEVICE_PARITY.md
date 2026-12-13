# P3592 - Bastien device parity (13/12/2026)

Goal (dlnraja, 13/12/2026): for every Zigbee device on Bastien's Homey not covered by P3591, the app must expose at
least every capability / feature another platform exposes. P3591 (separate worker) owns TS0004 _TZ3000_ltt60asa,
SNZB-02 _TZ3000_fllyghyj and eWeLink CK-TLSR8656-SS5-01(7014). No IEEE, key or network data in this note.

## 1. HOBEIAN ZG-301Z (x7, routers, driver switch_1gang)

Cross-research:
- Zigbee2MQTT device page https://www.zigbee2mqtt.io/devices/ZG-301Z.html : exposes switch (state), countdown
  (0..43200 s), power_on_behavior (off/previous/on), switch_type (toggle/state/momentary). Nothing else (no indicator,
  no child lock, no metering, no inching).
- zigbee-herdsman-converters src/devices/hobeian.ts (Koenkk): ZG-301Z = tuyaBase() + tuyaOnOff({switchType: true,
  onOffCountdown: true}); configure = magic packet + bind/report genOnOff.
- zigbee-herdsman-converters src/lib/tuya.ts (Koenkk): manuSpecificTuya3 (0xE001) attributes powerOnBehavior 0xD010,
  switchMode 0xD020, switchType 0xD030; tz.switch_type writes switchType (toggle 0, state 1, momentary 2);
  tz.on_off_countdown = genOnOff onWithTimedOff with ontime = countdown in SECONDS and offwaittime = countdown
  (Tuya non-standard use); fz.on_off_countdown reads onTime reports (every 60 s while running). Default
  powerOnBehavior = genOnOff 0x8002 (fixed in P3588).
- ZHA zhaquirks/tuya/__init__.py (zigpy/zha-device-handlers): TuyaZBExternalSwitchTypeCluster 0xE001,
  external_switch_type = 0xD030 (Toggle 0, State 1, Momentary 2); TuyaZBOnOffAttributeCluster power_on_state 0x8002.

Before P3592 (code already there): onoff, power_on_behavior capability (+P3588 mirror), settings switch_mode,
countdown_seconds (0..43200), clear_countdown, backlight_mode, flow actions set_countdown / set_switch_type /
set_power_on_behavior / clear_countdown. So the feature list already matched Z2M.

Bugs found and fixed (bastien-home + master; stable-v5 has no HobeianZg301zHeal, only fix C applies):
- A. switch_type never reached 0xD030 from the boot heal: forceSwitchTypeState wrote 0xD020 (switchMode) and genOnOff
  0x8004 first, then writeAttributes({switchType, switchMode}) on tuyaE001, which zigbee-clusters rejects
  (switchType is not a declared name) while ok was set to true anyway. Now: 0xD030 externalSwitchType first;
  0xD020 / 0x8004 only as fallbacks when 0xD030 is refused; setting rewritten only when it differs.
- A2. The boot heal forced 'state' at every start and overwrote the user's choice. Now preferredSwitchType():
  explicit user choice (Settings or flow card -> store p3592_switch_type_user) wins; toggle in settings kept;
  anything else (incl. a seeded/leftover momentary, the P2632 kitchen auto-off cause) -> state.
- B. Countdown sent onTime = seconds x 10 with an undeclared ctrlBits arg (10x countdown or a throw). Now
  onWithTimedOff({onOffControl: 0, onTime: s, offWaitTime: s}) as zhc tz.on_off_countdown.
- C. (all 3 branches, UnifiedSwitchBase._readE001Attributes) the switch type is READ from 0xD030 but the re-force
  wrote 0xD020; it now writes 0xD030 first with 0xD020 as fallback (same order as onSettings since P3579).

Not added (no evidence on any platform for ZG-301Z): indicator / backlight, child lock, inching, metering. The
generic backlight_mode setting stays (harmless if refused; P3579 negative cache). Unverified on the real device:
whether ZG-301Z accepts 0xD030 writes - the P3589 ZCL trace ([ZCL-WRITE] / [DIAG-ZCLW]) will show it.
Confidence: high on the code bugs (tests red before), medium on device acceptance.

## 2. TS0043 _TZ3000_vsxvaj9i (3-button remote, end device, driver button_wireless_3)

- Zigbee2MQTT https://www.zigbee2mqtt.io/devices/TS0043.html + zhc src/devices/tuya.ts (Koenkk): exposes battery
  and action 1..3 x single/double/hold; fromZigbee tuya.fz.on_off_action + fz.battery; no toZigbee, no
  operation_mode (only TS004F has 0x8004 operation_mode); battery reporting deliberately NOT configured
  (Koenkk/zigbee2mqtt #8072, #6313).
- ZHA zhaquirks/tuya/ts0043.py (zigpy): TuyaSmartRemote0043TI / TO / TOPlusA: short, long, double press per button
  1..3, TuyaNoBindPowerConfigurationCluster (battery, no bind).
Our app (unchanged): button.1..3, measure_battery, triggers pressed/double/long (+triple, release, multi) per
button, battery_low trigger with thresholds. Parity met; locked by the P3592 test. No 0x8004 write (P2629 rule).
Field: battery 14 % on the 13/12 snapshot - replace the CR2032. Confidence: high (two sources agree).

## 3. NodOn SIN-4-FP-21 (x3, pilot-wire heating modules, official NodOn app com.nodon.app)

- Zigbee2MQTT https://www.zigbee2mqtt.io/devices/SIN-4-FP-21.html + zhc src/devices/nodon.ts / src/lib/nodon.ts
  (Koenkk, NodOn contributors): onOff with power_on_behavior, electricityMeter (metering: power, energy),
  pilot_wire_mode on manufacturer cluster 0xFC00 (manufacturer code NodOn 0x128B = 4747), attribute 0x0000 uint8,
  command 0x00 setMode; modes off 0, comfort 1, eco 2, frost_protection 3, comfort_-1 4, comfort_-2 5; reporting
  0..120 s.
- ZHA zhaquirks/nodon/pilot_wire.py (zigpy): NodOnPilotWireCluster 0xFC00, pilot_wire_mode 0x0000 same enum,
  manufacturer id 4747; Adeo SIN-4-FP-21_EQU reuses NodOn's id.
Decision: KB only. The repo has no ZCL 0xFC00 pilot-wire driver (radiator_controller is a TS0601 EF00 pattern), the
devices work on the official NodOn app, and moving them is not recommended. No couple added anywhere (test guard:
no driver lists SIN-4-FP-21). If ever needed: modelID SIN-4-FP-21 with manufacturerName NodOn as read on Bastien's
Homey, cluster 0xFC00 mfr 4747, onOff + standard startUpOnOff (ZCL 0x4003) + metering 0x0702.

## Tests
test/critical/p3592-bastien-device-parity.test.js (dual-runner): ZG-301Z switch type order and fallbacks, user
choice kept, countdown seconds, 0xE001 re-force order, Z2M expose parity; TS0043 parity; NodOn no-couple guard.

## 4. Wildcard ambiguity at pairing (P3592b, from the P3591 finding)
A driver with an EMPTY manufacturerName is a wildcard for every productId it lists (P3038 / #576). On bastien-home
(radar_sensor_2, radar_sensor_ceiling, remote_button_wireless, wall_remote_4_gang) and stable-v5 (radar_sensor_ceiling,
remote_button_wireless, wall_remote_4_gang), TS0004 and TS0043 were listed, so pairing TS0004 _TZ3000_ltt60asa could
propose two radar drivers, and TS0043 _TZ3000_vsxvaj9i two extra remote drivers. Same idea as P2905 (only class-correct
pid wildcards): TS0004 is the Tuya 4-gang switch module (Z2M TS0004_switch_module; no radar on Z2M / ZHA uses it) and is
removed from the radar wildcards; TS0043 is removed from the remote wildcards because its 89 (86 on stable) exact
couples live on button_wireless_3 and wall_remote_4_gang is a 4-gang driver. Real radar pids (TS0225, TS0601, ZP-301Z,
CK-BL702-MWS-01...) stay. master was already clean (placeholder manufacturer lists). Coverage note: a TS0043 with a
manufacturerName known by no driver no longer pairs through the remote wildcards on bastien-home / stable-v5 (same as
master). Left as is (P2905 policy, test-locked): TS0201 on the sensor_lcdtemphumidsensor wildcard - only matters if a
fllyghyj unit reports TS0201 instead of SNZB-02. Test: P3592b block in the parity test (compose AND app.json).
