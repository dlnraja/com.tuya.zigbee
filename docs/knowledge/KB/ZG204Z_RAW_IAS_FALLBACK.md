# HOBEIAN ZG-204Z raw IAS / ZCL / EF00 fallback (P3573)

Status: implemented, UNCONFIRMED on the field until a diag shows a "[ZG204Z] P3573 raw RX" line.

## Symptom (Diagnostics Report 2026-12-13, app 9.0.1695, Homey Pro Early 2019)
- "I can save parameters but trigger still don't work".
- Homey interview of EP1 lists only basic + tuya (no iasZone, occupancySensing, powerConfiguration).
- "[RADAR] Cluster binding initiated (0 clusters)", "ensureIasEnrolled: no iasZone cluster on any endpoint",
  protocol detected TUYA_DP (ef00_only) with an empty DP table, PAIR-METRICS firstRxMs null (12/13 TX failed),
  settings logged "no DP mapping".

## Root cause
The sensor is a sleepy IAS PIR. Its real simple descriptor is 0x0000 0x0001 0x0500 0xEF00 (deCONZ), but the
interview stored by Homey is incomplete (sensor went back to sleep during interview). zigbee-clusters only builds
cluster objects for clusters in the interview, so the P3562 iasZone / occupancySensing wiring had nothing to attach to,
the IAS zone was never enrolled (no CIE address, no enroll response) and the empty dpMap meant no setting was written.

## Sources
- Zigbee2MQTT zigbee-herdsman-converters src/devices/hobeian.ts, ZG-204Z (Koenkk): iasZoneAlarm alarm_1,
  sensitivity = ssIasZone currentZoneSensitivityLevel (0x0013) 0/1/2, keep_time = ssIasZone 0xF001 type 0x20 0/1/2
  (30/60/120 s), battery genPowerCfg; keepAliveTimeout 0 (Koenkk/zigbee2mqtt#30676).
- deCONZ devices/hobeian/hobeian_ZG-204Z_presence_sensor.json (status Gold): in clusters 0000/0001/0500/EF00,
  presence = IAS zonestatus alarm1, sensitivity = Tuya DP2, duration = Tuya DP10 (0/1/2), battery 0x0021 / 2.
- Sibling ZG-204ZL: Z2M hobeian.ts (DP1 occupancy trueFalse0, DP4 battery, DP9 sensitivity, DP10 keep time) and
  ZHA zhaquirks tuya/tuya_motion.py (DP1/DP4/DP12 mirror the native IAS/PowerCfg/Illuminance clusters).

## Implementation (lib/zigbee/Zg204zRawFallback.js, wired in drivers/presence_sensor_radar/device.js)
Only for the exact HOBEIAN_ZG204Z config. Append-only node.handleFrame wrap (wrapHandleFrame tag radar-p3573-zg204z).
- RX 0x0500: cmd 0x00 Zone Status Change Notification, 0x0A report / 0x01 read rsp of zoneStatus, 0x0013/0xF001 echoes,
  cmd 0x01 Zone Enroll Request answered with a raw Zone Enroll Response.
- RX 0x0406 occupancy, 0x0001 battery (0x0021 / 2, 0x0020 voltage until a % arrives), 0x0400 illuminance.
- RX EF00: DP1 (enum 0 = motion / bool literal), DP4 battery, DP2/DP9/DP10 echoes.
- A raw path only acts when its cluster is ABSENT from the interview (complete interviews keep P3562).
- TX on wake (any RX frame), max 3 attempts, 60 s gap: CIE address (coordinator IEEE read at runtime, never a
  placeholder) + proactive Zone Enroll Response; settings -> raw Write Attributes 0x0013 / 0xF001 plus deCONZ DP2 /
  DP10 (value and enum forms) when the tuya cluster is present or EF00 frames were seen.
- Settings (no new manifest entries): radar_sensitivity / entry_sensitivity 0-3 low, 4-6 medium, 7-9 high;
  departure_delay <=45 s -> 30 s, <=90 s -> 60 s, else 120 s. Homey-side settings (auto_unlock_occupied_on_empty)
  are logged as saved, never treated as an error.
- First 8 raw frames logged as "[ZG204Z] P3573 raw RX cluster=0x.... cmd=0x..".

## What confirms it
A new diag with "[ZG204Z] P3573 raw RX cluster=0x0500" (IAS path) or "cluster=0xef00" (Tuya path) after walking
past the sensor. Definitive cure for the interview itself: re-pair while waking the sensor (button) every few
seconds so Homey records 0x0001 and 0x0500.

Test: test/critical/p3573-zg204z-raw-ias-fallback.test.js

## HOBEIAN ZG-204ZV (forum 140352 #2392)

lib/protocol/Zg204zvRx.js filters ZCL illuminance and battery for the sleepy ZG_204ZV_MULTISENSOR profile. Unknown ZCL sentinels are ignored, and ZCL remains the fallback until DP106 (lux) or DP110 (battery) arrives. The profile keeps its climate capabilities and restores missing ones on the next report; periodic DP polling is disabled.

## HOBEIAN ZG-204ZV recovery after an app update (forum 140352 #2395)

For an already paired HOBEIAN device, lib/protocol/Zg204zvRx.js checks all device-specific identity sources and remembers the ZG-204ZV profile. If the model is unavailable, DP111 together with a corroborating climate-family datapoint recovers the profile; DP121 indicates another model and prevents this inference. Sources: Zigbee2MQTT src/devices/hobeian.ts, deCONZ hobeian_presence_temperature_humidity_lightlevel_sensor.json, and zimme's ZHA PR 4457. Initialization and late recovery restore missing capabilities and repair an existing dew point unit without re-pairing.

Test: test/critical/p3728-hobeian-zg204zv-profile-recovery.test.js
