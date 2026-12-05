# External catalog coverage gap (Tuya-family couples)

Generated 2026-12-05 by tools/ci/catalog-gap-report.js (P3475). Upstream heads: z2m:88590898880bc96c62bfa4c663f61c33e11b96a5 zha:1c6d1dc2af35d63e39a44d9f53d0e7c553b4d035.

Sources: Z2M 2234, ZHA 528, Blakadder 617 couples; union 2480 (from 854 zhc definitions).

| branch | covered | conflict | missing | misattr | proven candidates |
|---|---|---|---|---|---|
| master | 2307 | 5 | 166 | 2 | 5 |
| stable-v5 | 2280 | 7 | 190 | 3 | 3 |
| bastien-home | 2279 | 25 | 173 | 3 | 3 |

Cross-branch divergent couples (different driver per branch, report only): 149.

## Proven candidates (zhc definition siblings on one driver)

- master: `_TZE204_7ytb3h8u|TS0601` -> water_valve_smart (2 siblings; zhc giex.ts QT06_2)
- master: `_TZE200_7ytb3h8u|TS0601` -> water_valve_smart (2 siblings; zhc giex.ts QT06_2)
- master: `_TZE284_7ytb3h8u|TS0601` -> water_valve_smart (2 siblings; zhc giex.ts QT06_2)
- master: `_TZD200_sjq0qok6|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- master: `_TZD200_1a9lu9iy|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- stable-v5: `_TZD200_sjq0qok6|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- stable-v5: `_TZD200_1a9lu9iy|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- stable-v5: `_TZE284_stvgmdjz|TS0601` -> climate_sensor (3 siblings; zhc moes.ts SFL02-Z-1)
- bastien-home: `_TZD200_sjq0qok6|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- bastien-home: `_TZD200_1a9lu9iy|TS0225` -> presence_sensor_radar (2 siblings; zhc hobeian.ts ZG-205Z/A)
- bastien-home: `_TZE284_stvgmdjz|TS0601` -> climate_sensor (3 siblings; zhc moes.ts SFL02-Z-1)

Candidates still need a DP/handler check before they are added (per-manufacturer profiles in the driver code).

