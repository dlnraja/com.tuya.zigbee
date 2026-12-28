# External catalog coverage gap (Tuya-family couples)

Generated 2026-12-28 by tools/ci/catalog-gap-report.js (P3475). Upstream heads: z2m:57528d83a0232e0e3e8c536d4f392cdd7b76daac zha:e8729f67bce19422e890f5df0a19ecb65f721892.

Sources: Z2M 2260, ZHA 530, Blakadder 617 couples; union 2505 (from 866 zhc definitions).

| branch | covered | conflict | missing | misattr | proven candidates |
|---|---|---|---|---|---|
| master | 2327 | 5 | 171 | 2 | 3 |
| stable-v5 | 2293 | 7 | 202 | 3 | 7 |
| bastien-home | 2292 | 25 | 185 | 3 | 6 |

Cross-branch divergent couples (different driver per branch, report only): 137.

## Proven candidates (zhc definition siblings on one driver)

- master: `_TZ3000_rzrykyhb|TS011F` -> socket_power_strip (6 siblings; zhc lidl.ts HG06338)
- master: `_TZ3000_9dtcgbqs|TS0207` -> zigbee_repeater (13 siblings; zhc tuya.ts TS0207_repeater)
- master: `_TZ3000_iwtpbrvn|TS0011` -> switch_1gang (4 siblings; zhc tuya.ts TS0011_switch_module)
- stable-v5: `_TZD200_sjq0qok6|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- stable-v5: `_TZD200_1a9lu9iy|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- stable-v5: `_TZ3000_rzrykyhb|TS011F` -> socket_power_strip (6 siblings; zhc lidl.ts HG06338)
- stable-v5: `_TZ3000_9dtcgbqs|TS0207` -> zigbee_repeater (13 siblings; zhc tuya.ts TS0207_repeater)
- stable-v5: `_TZ3000_iwtpbrvn|TS0011` -> switch_1gang (4 siblings; zhc tuya.ts TS0011_switch_module)
- stable-v5: `_TZ3290_mayan6ep|TS1201` -> ir_blaster (5 siblings; zhc tuya.ts ZS06)
- stable-v5: `_TZ3290_au0ygnao|TS1201` -> ir_blaster (5 siblings; zhc tuya.ts ZS06)
- bastien-home: `_TZD200_sjq0qok6|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- bastien-home: `_TZD200_1a9lu9iy|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- bastien-home: `_TZ3000_9dtcgbqs|TS0207` -> zigbee_repeater (13 siblings; zhc tuya.ts TS0207_repeater)
- bastien-home: `_TZ3000_iwtpbrvn|TS0011` -> switch_1gang (4 siblings; zhc tuya.ts TS0011_switch_module)
- bastien-home: `_TZ3290_mayan6ep|TS1201` -> ir_blaster (5 siblings; zhc tuya.ts ZS06)
- bastien-home: `_TZ3290_au0ygnao|TS1201` -> ir_blaster (5 siblings; zhc tuya.ts ZS06)

Candidates still need a DP/handler check before they are added (per-manufacturer profiles in the driver code).

