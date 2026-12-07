# Upstream daily 2026-12-07 (P3532)

Incremental pull since the 2026-11-24 pointers. Facts only, in our own words, each with its source. Nothing removed.

## Placed (exact couple, one driver each, both case forms, pinned in publish-sacred-keep-couples.json, sourced in data/ssot/couple-sources.json) on master, stable-v5 and bastien-home

| couple | driver | tier | source (Koenkk/zigbee-herdsman-converters @da28bc1) |
|---|---|---|---|
| `_TZE284_o82bxgpq` / TS0601 | wall_switch_4_gang_tuya | verified | `src/devices/tuya.ts` TS0601_switch_4_gang_1, commit ab14d89 (#14003); DP1-4 = gang 1-4, sibling `_TZE204_lbhh5o6z` |
| `_TZE28C1000000_z4octmnr` / TS0601 | gas_sensor | verified | `tuya.ts` TS0601_gas_sensor_2, Nova Digital SNZ-GAS, a9fbfe7 (#14036); sibling `_TZE28C1000000_chbyv06x` |
| `_TZ3000_bd5rxyna` / TS011F | plug | verified | `tuya.ts` TS011F_plug_2 (no metering), BSEED wall socket, fb522a7, [zigbee2mqtt#33861](https://github.com/Koenkk/zigbee2mqtt/issues/33861); sibling `_TZ3000_hyfvrar3` (on/off only driver, not the 3-port usb_dongle_triple that hosts `_TZ3000_o1jzcxou`) |
| `_TZ3000_qdnrzbd3` / TS0202 | sensor_motion_presence | verified | `tuya.ts` Lightpro 227A, cc22d00 (#14027): IAS occupancy + tamper + battery_low, battery with voltage; siblings `_TZ3000_msl6wxk9` / `_TZ3000_mcxw5ehu` |
| `_TZ3210_3fokyaq6` / TS0502B | light_cct_ts0502b | verified | `tuya.ts` Skydance WZS2 CCT controller, 69f796b (#13908): ZCL on/off, level, colour temperature 153-500 mired |
| `_TZE204_wo2axd51` / TS0601 | device_radiator_valve | provisional (UNCONFIRMED) | `tuya.ts` Tesla SV60_TVR, 8cf4591 (#13816): same DP ids and scaling as TRV602Z, so it joins the exact-couple trv602z profile (mode 0 off / 1-4 auto / 5 heat, DP4/DP5 /10, DP6 %, DP7 lock) |
| `_TYZB01_hww2py6b` / TS1001 | remote_dimmer | verified | `src/devices/lidl.ts` FB21-001 (same extend as FB20-002 `_TYZB01_bngwdjsr`); was only on scene_switch_1 without TS1001 (stable-v5 already had it on remote_dimmer, now pinned) |

## Decoder backports

- zhc 1ad0067 (#14022, ZM25TQ): `_TZE284_fzo2pocs` always uses the inverted position converter, `_TZE200_fzo2pocs` does not. Our `lib/covers/CoverCoupleProfiles.js` had neither inverted; the `_TZE284_` row now carries `inv:true` (applied at pairing only through `onAdded`, already paired covers keep their setting). All three branches.
- Tesla SV60_TVR on the trv602z profile (above). All three branches.

## Reviewed, nothing to change

- zhc 5176e31 (#14008, TS0207 water leak false 1 % battery): the change only bumps the definition version so Z2M re-runs configure, which reports batteryPercentageRemaining only. Our water_leak_sensor already configures reporting for batteryPercentageRemaining only and uses voltage only when no percentage exists (`lib/devices/UnifiedSensorBase.js`).
- zhc c765ddc (#14016, Lidl FB20-002 / FB21-001 battery + voltage): remote_dimmer already reads and reports batteryPercentageRemaining; voltage is not added (it would add a capability to the manifest for no new information). The FB21-001 couple itself was missing and is now placed.
- zigpy/zha-device-handlers d336b6b (#5881, TS110E stop/step): a Python await / keyword-argument bug in their custom LevelControl cluster; no equivalent code path here.
- zigpy/zha-device-handlers 14388fa (#5077, `_TZ3210_pagajpog` TS110E 2-gang dimmer): the couple is on wall_dimmer_tuya (1 gang, endpoint 1 only) and is compacted out of all three payloads; zhc lists it in TS110E_2gang_2 with `_TZ3210_3mpwqzuu` (same situation). Moving it to a 2-gang driver is a curated move that needs the owner's approval, so it is a lead.

## Parked (data/leads/daily-upstream-2026-12-07.json)

- QA premium scene switches `_TZE284_zuabtihj` (QAT42Z1PLUS), `_TZE284_vusp1r3n` (QAT42Z2PLUS), `_TZE284_bbr4v5zr` (QAT42Z3PLUS), `_TZE284_syrqjxjk` (QAT44Z6PLUS), all TS0601 (`src/devices/qa.ts` a9c7cf1, #14002): relay state on DP24+n, scene events on DP5+n (DP7+n for the 6-key), switch mode DP18+n, countdown DP30+n. No existing driver uses this DP layout.
- `_TYST12_snr3p274` (Intelbras IFR 7001) and `_TYST12_srptwvak` (NEO by Avant Stark Zigbee), both TY0A01 (`src/devices/intelbras.ts`, 2d5b27c #13990): encrypted EF00 session protocol (session key negotiation before any command). No lock driver can represent it.

## Pointers

zhc 0d29896→da28bc1 (npm 26.140.0), ZHA b17fd22→1c6d1dc, herdsman d80cda5→342ee26, deCONZ c24e81c→497fe78, tuya-local 39651f8→576fe31 (Wi-Fi only), zigbee-OTA 8bfe6fe→746f6e2, Z2M site →1b3ecbc3d0, Hubitat →1a2a0e6, ioBroker →037116f, SmartThings →e08b2a4, Tasmota →7b19945, tinytuya →7cd1f74. Unchanged: Johan, Blakadder, localtuya, zigbee-clusters.

## Held for the next run

- DP catalogue refresh (`scripts/data/harvest-*.js` + `build-unknown-dp-catalog.js` + dp-shards, as in `scripts/kb/refresh.sh`): the rebuilt `lib/zigbee/data/unknown-dp-catalog.json` comes out at 190.5 KB, over the 180 KB shipped budget (test/critical/p3017-unknown-sources.test.js), and changes the converter-token rows that test/critical/p3018-*.test.js pin. Not committed on any branch. That is why `_TZE28C1000000_z4octmnr` (gas) and `_TZE204_wo2axd51` (TRV) still read "partial" in the matrix: their upstream DPs are not in the shipped catalogue yet. The drivers' own DP maps cover them.
- `_TZE28C1000000_z4octmnr` has no `data/ssot/couple-sources.json` row: the ledger key format only takes 2-5 character prefixes (test/p3136-ssot-couple-enrich.test.js). Its source URL is kept in the publish-sacred-keep pin note.
