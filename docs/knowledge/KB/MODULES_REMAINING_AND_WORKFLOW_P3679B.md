# Remaining lib modules & harvest workflow (P3679b)

Hand-written reference closing the last 10 undocumented `lib/` modules and the last undocumented workflow listed in [DOC_COVERAGE](DOC_COVERAGE.md). Every summary below comes directly from the file's own source in this repository.

## `lib/` modules (10 files)

| Module | Role | Summary |
|---|---|---|
| `lib/adapters/ExternalDeviceAdapter.js` | Adapter | Unified enrichment adapter combining Zigbee2MQTT (`Z2MConverterAdapter`), ZHA (`ZHAQuirkAdapter`), and deCONZ (`ZclToHomeyMap`) definitions to parse, cross-reference, and generate Homey-compatible configurations (449 lines). |
| `lib/cache/FingerprintCache.js` | Cache | Caches combined `manufacturerName` + `productId` fingerprint lookups from `data/fingerprints.json`, auto-invalidates on disk changes, supports batch lookups, and tracks hit/miss ratios (for diagnostics/performance). |
| `lib/drivers/PublishedHostClassMap.js` | Runtime map | P3360 helper mapping exact published couples on a host driver to held device classes via `onMapDeviceClass`, loading JS strictly from `lib/hosted/<id>/` shims (`co_sensor_dcr_co`, `fan_light_tuya_5_levels`, `motion_sensor_excellux_zg104plv`, `vibration_sensor_excellux_zg103v`). |
| `lib/helpers/MeterSilenceWatchdog.js` | Watchdog | P3213 optional post-init watchdog (`DEFAULT_DELAY_MS = 3 min`) for silent metering devices (`measure_power`, `meter_power`, `measure_voltage`, `measure_current`); sends one non-blocking Tuya `dataQuery` (0x03) or ZCL `haElectricalMeasurement`/`seMetering` read + reporting attempt. |
| `lib/helpers/P3656Upstream.js` | Helper | P3656 week-51 upstream reliability helpers covering `BHT-002`/`ME81H.16` (`_TZE284_ye5jkfsb`), `_TZ3210_ncw88jfq`/`TS0201` `0xFFE4`, humidity overflow handling (ZHA #3097 / Z2M #33609), and MCU version persistence deduplication. |
| `lib/utils/AdaptiveResourceManager.js` | Resource guard | P3650 adaptive CPU/memory/event-loop manager with Homey Pro mini profile (`<= 1.5 GiB` RAM, `<= 2` CPUs, or `HOMEY_MINI=1`); handles `cpuwarn`, tracks lag and pressure levels (`normal`, `elevated`, `high`, `critical`), scales polling/throttling, and triggers registered cache pruners. |
| `lib/utils/heapGate.js` | Utility | Reads heap usage via `safeMemoryUsage` (V8 fallback when `process.memoryUsage()` throws `ENOENT` on constrained Homey builds) and exports `heapUsedMB`, `heapAllows`, `heapGate`, and `safeJsonParse` (36 lines). |
| `lib/zigbee/Zg204zClusterInject.js` | Cluster patch | P3577 runtime cluster injection for HOBEIAN ZG-204Z (`presence_sensor_radar` EP1) so IAS Zone / occupancy server-to-client frames are handled instead of failing with `cluster_unavailable`, without widening manifest pairing requirements (156 lines). |
| `lib/zigbee/ZoneStatusRx.js` | Decoder / RX | P3397 IAS Zone `zoneStatus` `map16` Bitmap decoder and parallel RX helper (`zoneStatusBits`, `zoneStatusMotion`, `writeCieAddress`, `attachMotionRx`, `findIasZone`), using the valid `iasCIEAddress` attribute and never writing placeholder IEEEs (179 lines). |
| `lib/zigbee/sleepyBattery.js` | Policy | P3634 / #767 single canonical sleepy-battery verdict (`powerSignals`, `isSleepyBattery`, `isNoAnswerError`) resolving explicit mains vs battery signals consistently across all TX gates (96 lines). |

## `.github/workflows/` (1 file)

| Workflow | Role | Summary |
|---|---|---|
| `.github/workflows/harvest-leads-autointegrate.yml` | Automation | P3619 workflow triggered after Forum Poll, weekdays 08:17 UTC, or `workflow_dispatch`; cross-checks harvested leads against Zigbee2MQTT, ZHA, deCONZ, and Blakadder, opening gated PRs only for unambiguous couples and parking ambiguous leads with evidence (token-free main path). |
