# Upstream KB refresh 2026-12-21

Incremental pull since the 2026-12-06/07 pointers (Europe/Paris UTC+1). Facts only, in our own words, each with its source. Nothing removed.

## Mirrors updated (15 git repos + npm zhc-pkg)

| Mirror | Before | After | Commit date |
|---|---|---|---|
| zhc (Koenkk/zigbee-herdsman-converters) | da28bc1 | fd62d6d | 2026-12-19 |
| zhc-pkg (npm zigbee-herdsman-converters) | 26.140.0 | 26.144.0 | 2026-12-19 |
| z2m-site (Koenkk/zigbee2mqtt.io) | 1b3ecbc3d0 | 7be5ec41a1 | 2026-12-19 |
| herdsman (Koenkk/zigbee-herdsman) | 342ee26 | 3ea0469 | 2026-12-18 |
| zha (zigpy/zha-device-handlers) | 1c6d1dc | e8729f6 | 2026-12-18 |
| deconz (dresden-elektronik/deconz-rest-plugin) | 497fe78 | 23fcd76 | 2026-12-19 |
| johan (JohanBendz/com.tuya.zigbee) | 61577d8 | 67c25a6 | 2026-12-03 |
| hubitat (kkossev/Hubitat) | 1a2a0e6 | 8333167 | 2026-12-21 |
| smartthings (SmartThingsEdgeDrivers) | e08b2a4 | f285bd0 | 2026-12-18 |
| iobroker (ioBroker.zigbee) | 037116f | 0d5309d | 2026-12-15 |
| domoticz (Domoticz-Zigbee) | 15d5d94 | d7d628f | 2026-12-16 |
| domoticz-cert (z4d-certified-devices) | dcead2f | d62294e | 2026-12-19 |
| tasmota (arendst/Tasmota) | 7b19945 | 0406f5e | 2026-12-20 |
| tuya-local (make-all/tuya-local) | 576fe31 | d3d3cd8 | 2026-12-20 |
| tinytuya (jasonacox/tinytuya) | 7cd1f74 | 113611d | 2026-12-14 |
| ota (Koenkk/zigbee-OTA) | 746f6e2 | 4acfcd2 | 2026-12-20 |

Unchanged: blakadder (d96e8aa), localtuya (59c95cd), st-mariano (88f56fd), zigbee-clusters (2add8be).

## Coverage matrix (BEFORE 2026-12-06 -> AFTER 2026-12-21)

- Upstream Tuya couples: 3770 -> 3802 (+32 net; z2m 2296 -> 2314, deconz 417 -> 419, johan 1284 -> 1313, hubitat 556 -> 557, domoticz-cert 402 -> 404).
- master (v9.0.1726, payload 15498/15500 + TS0601 top-up 19999/20000): absent 578 -> 588, compacted 1874 -> 1714, wrong_class 4 -> 4, partial 352 -> 413, complete 962 -> 1083.
- stable-v5 (v5.12.638, payload 16801/15500 over): absent 629 -> 642, compacted 2397 -> 2402, wrong_class 10 -> 10, partial 156 -> 159, complete 578 -> 589.
- bastien-home (v1.0.323, payload 15496/15500): absent 567 -> 581, compacted 2377 -> 2386, wrong_class 7 -> 7, partial 166 -> 166, complete 653 -> 662.

## Parked absent couples (payload caps full; never removing existing couples)

16 newly discovered absent upstream Tuya couples from Z2M 26.144.0 (zhc @fd62d6d) are recorded in data/kb/z2m-coverage.json and parked until compaction headroom opens:
- TZE2841000000_o3x45p96 | TS0601 (TS0601_thermostat_3)
- Zbeacon | ZG-303Z (STH01)
- _TYST12_xjxt08px | TY0A01 (IFR 3000+ lock)
- _TZ3000_oknvq1nn | TS0001 (ZN231392)
- _TZ3000_rzrykyhb | TS011F (HG06338)
- _TZ3000_sbnmv2rr | TS0215A (TS0215A_remote)
- _TZ3290_au0ygnao | TS1201 (ZS06 IR blaster)
- _TZ3290_mayan6ep | TS1201 (ZS06 IR blaster)
- _TZE2841000000_smcqit2l | TS0601 (BHT-209WM-GCZB)
- _TZE284_5w50la7i | TS0601 (MG-AU03ZLPV01-NoMeter)
- _TZE284_kap2fwgs | TS0601 (MG-AU04ZLPV01-NoMeter)
- _TZE284_kgidynmc | TS0601 (MG-AU05ZLPV01-NoMeter)
- _TZE284_n4ekmbve | TS0601 (LM35E-10/17)
- _TZE284_qywu19uu | TS0601 (MG-AU06ZLPV01-NoMeter)
- _TZE28C1000000_hpyu4boh | TS0601 (TS0601_cover_8)
- _TZE28C1000000_uo8qcagc | TS0601 (TS0601_gas_sensor_4)

## Held for a future run

- `data/kb/couples.json` rebuild: upstream shift increased `manifest-budget.js` parasite count from 66718 to 67371 (> 66718 budget) without any `app.json` change; held on all three branches so `manifest-budget.js --gate` stays green.

- DP catalogue refresh (lib/zigbee/data/unknown-dp-catalog.json): rebuilt at 191,443 bytes (1409 couples, 652 profiles, 1656 names), over the 180,000-byte shipped budget (test/critical/p3018b-dp-sources.test.js). Held on all three branches, same as 2026-12-07.

## Open leads and forum check (read-only)

- TS0726 DP18-DP20: open-leads flagged zhc/src/devices/moes.ts (SR-ZS, _TZ3002_vaq2bfcu), which uses ZCL tuyaOnOff + genOnOff commandTuyaAction only (no DP18-20). Remains open.
- herdsman 342ee26 -> 3ea0469: no new manuSpecificTuya commands requiring P3016/P3011 decoder updates.
- Homey Community (read-only since 2026-12-14): topic 140352 (ZY-N1 _TZE204_r6kfl9ta CPU watchdog on high-rate DP1 and _TZ3000_mmgw5laj compactor drop already addressed on master), topic 157537 (Device Watchdog RAM/CPU spikes on settings/scan), topic 35206 (Somfy local token), topics 154077 and 101901 (no new posts since 2026-12-14).
