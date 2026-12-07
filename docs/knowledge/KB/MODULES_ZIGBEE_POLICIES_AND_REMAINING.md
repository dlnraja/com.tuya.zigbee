# Zigbee policies, error handling and the remaining modules, driver and workflows (hand-written reference)

Written 2026-12-07 (P3533, queue item 5) to close the gaps listed in [DOC_COVERAGE](DOC_COVERAGE.md). Each entry was written after reading the file and grepping its callers on master: what it does, who uses it, and anything it must never do. "Callers" are the files that `require` it today; a module with no runtime caller is marked as such so nobody assumes it is live. See also [CODE_REFERENCE](CODE_REFERENCE.md) for the header line of every file and the other `MODULES_*` references in [INDEX](INDEX.md).

## Zigbee policies (small, rule-based decisions)

- `lib/zigbee/TimeClusterPolicy.js` — decides whether a device should get proactive Time cluster (0x000A) traffic. Sleepy battery remotes, buttons and sensors (TS0041–TS004F, TS0215, TS0201–TS0207, TS0203 …) only get answered when they ask; devices with a clock hint (thermostat, TRV, LCD, weather station, ZT08) keep proactive sync. Shared by `BaseUnifiedDevice`, `UnifiedSensorBase`, `TuyaTimeSync`, `TuyaMcuTimeService`, `TuyaZigbeeProfileOverlay`, `PowerClusterPolicy` and `PollControlPolicy`.
- `lib/zigbee/PollControlPolicy.js` — recognises the Poll Control cluster (0x0020, under any of its names) and tells callers not to bind it or answer check-in on sleepy nodes, because the check-in response times out while the end device sleeps and brings nothing (same choice as Zigbee2MQTT for TS0203 / SNZB). Used by `DeviceIOFacade` and `SleepyDeviceInit`.
- `lib/zigbee/ZclDefaultResponsePolicy.js` — lists the relays that never send a ZCL Default Response to on/off (ZBMINIR2, BASICZBR3, MINI-ZBD, and Tuya TS000x / TS011F / TS130F under load) so `CapabilityCommandRouter` sends with `waitForResponse: false` instead of hanging 10 s on "Timeout: Expected Response".
- `lib/zigbee/ZclSwitchConfigPolicy.js` — maps the Homey switch settings (backlight, power-on behaviour, switch mode, child lock, inching) to and from the Tuya ZCL values, and makes the Homey setting win when the device dumps its own power-restore state. Configuration attributes are only written on endpoint 1. Used by `UnifiedSwitchBase`.
- `lib/zigbee/OnOffTuyaAttributes.js` — writes the Tuya manufacturer attributes on the standard OnOff cluster (child lock 0x8000, backlight 0x8001, power-on 0x8002, switch mode 0x8004) by resolving the attribute *name* from its id on the cluster class actually registered, because zigbee-clusters only accepts declared names. If no declared attribute has that id, nothing is sent and the caller keeps its Tuya DP fallback. Used by `UnifiedSwitchBase`.
- `lib/zigbee/TuyaInching.js` — encodes, decodes and sends the Tuya "inching" (automatic off after N seconds) setting: cluster 0xE000, command 0xFB, three bytes `[enabled, seconds high, seconds low]`, always on endpoint 1. Used by `drivers/switch_module_whd02`; firmwares that answer "unsupported" keep working normally.

## Zigbee error handling

- `lib/zigbee/ZclErrorKind.js` — one classifier for every failed Zigbee operation, whatever shape the error has (zigbee-clusters 2.6 `Error('UNSUPPORTED_ATTRIBUTE')`, 3.x `ZCLError`, timeouts, numeric status codes, local "not a valid attribute" errors, unknown incoming commands). It returns a kind: unsupported, read_only, write_only, invalid, denied, timeout, transient, local_unsupported, unknown_incoming or unknown. Only the first three are treated as permanent. Used by `ZclUnsupportedGuard`, `UnsupportedRegistry`, `RoutedBoundCluster` and `RejectionTriage`.
- `lib/zigbee/ZclUnsupportedGuard.js` — installed once from `app.js`. It wraps `readAttributes`, `writeAttributes`, `configureReporting` and cluster commands so that an operation a device answered "unsupported by design" is remembered per node, endpoint and cluster; the next identical call is answered locally with the same error shape (no radio traffic, no 10 s wait), so existing catch/fallback code behaves as before. Timeouts and transient errors are never cached, and entries expire (12 h in memory, 7 days persisted) so a firmware update gets probed again. It also hands incoming frames nobody implements to the unknown-frame handling instead of letting them throw.
- `lib/zigbee/RejectionTriage.js` — used by the process-level unhandled-rejection handler in `app.js`. Expected Zigbee outcomes (unsupported, read-only, timeout, transient radio errors, unknown incoming frames) produce one quiet log line per kind and message per minute; anything else keeps the error-level log.
- `lib/zigbee/ZigbeeErrorCodes.js` — table of network/stack error codes (0x80–0xCA, the list published by ZiGate) with category, severity, whether retrying can help and a readable message. Read by `ZigbeeCommandManager` and lazily by `SDK3CompatBridge`.
- `lib/zigbee/ZigbeeCommandManager.js` — queue with retry on resource-shortage codes, a concurrency cap, a per-second rate limit and command statistics. Only reached through `lib/LowLevelBridge.js` (lazy require) and the `lib/zigbee/index.js` barrel; drivers do not call it directly.

## Receive paths, gestures and listeners

- `lib/zigbee/MultiEndpointCommandListener.js` — listens for on/off, level, scenes and multistate commands on every endpoint, under all the aliases the SDK can use (`onOff`, `genOnOff`, `6` …) and the direct event names (`commandOn`, `recallScene` …). Needed for multi-gang switches and remotes that report gangs on endpoints 2–6. Used by `BaseUnifiedDevice` and `LowLevelBridge`.
- `lib/zigbee/SmartGestureEngine.js` — buffers button events coming from ZCL and Tuya DP paths for 500 ms, drops duplicates with the same sequence number and turns the result into single, double, triple or hold. Created per device by `lib/UniversalZigbeeDevice.js`.
- `lib/zigbee/Ts020cRx.js` — receive-only path for the TS020C PIR next to the IAS Zone path: occupancy from Tuya DP 1 (0 = occupied), battery from DP 4, illuminance from attribute 0xE001 on cluster 0xE002. Locked to product id TS020C so other `pir_sensor_2` couples (where DP 1 has the opposite polarity) are never touched, and it never writes to the sleepy device. Used by `drivers/pir_sensor_2`.
- `lib/zigbee/GreenPowerCluster.js` — custom definition of the Green Power cluster (0x0021) and its GPD command ids, since zigbee-clusters has none. Registered by `lib/zigbee/registerClusters.js` so energy-harvesting switches can be heard; registration failure is caught and does not affect other clusters.
- `lib/zigbee/MeshTxHealthAdvisor.js` — read-only: when a sleepy battery device has more than 30 % TX errors over at least 10 attempts, it logs advice (closer mains router, re-pair in the final place) at most once every 6 hours. It never sends anything. Used by `lib/devices/ButtonDevice.js`.

## Identity helpers

- `lib/utils/ZbIdentityAlias.js` — installed from `app.js`. Homey stores the product id as the system setting `zb_product_id`; many call sites read `zb_model_id`, which does not exist on real devices and returned an empty string. The alias fills an empty `zb_model_id` / `zb_modelId` read with `zb_product_id`. It is read-only (Homey system settings cannot be written by apps), the real value always wins and it never throws.
- `lib/protocol/HobeianDpRadarModels.js` — recognises HOBEIAN-branded mmWave radars (brands hobeian / heobian / aoyan / hysyiot plus an exact model list taken from the radar driver's configs) that speak Tuya DP without the TS0601 / `_TZE` identity. Used by `IntelligentProtocolDetect` and `TuyaEF00Manager` so the DP path stays first-class for them, and by `drivers/presence_sensor_radar`. It keys on brand plus model, never on brand alone.
- `lib/zigbee/BastienIeeeIdentity.js` — static map, taken only from already interviewed devices in the house test setup, that names the couple and driver of nodes Developer Tools shows as "Unknown Node". It never invents a couple: a node without a confirmed couple is marked as needing an interview. Only referenced by tests (checklists for that setup); no runtime caller.

## Values and telemetry

- `lib/tuya/SignedTemperature.js` — `signed16Tenths()`: keeps the low 16 bits of a Tuya value DP, sign-extends and divides by 10, so sensors that put garbage in the high 16 bits still show temperatures below 0 °C. Used by `drivers/climate_sensor` and `drivers/climate_sensor_zt08`.
- `lib/telemetry/DerivedTelemetry.js` — computed values from real measurements only: dew point (Magnus formula, Alduchov & Eskridge coefficients) on `measure_temperature.dew_point` when the same device reported both temperature and humidity, and presence duration on `measure_presence_duration` for one exact radar couple. Values are stamped as calculated, estimated inputs are never used, and the app setting `derived_estimates` (on by default) turns it off. Called from `lib/utils/DeviceTelemetryEstimator.js`.

## Wi-Fi (local Tuya) helpers

- `lib/utils/transientNetRetry.js` — retries cloud HTTPS calls that fail on a transient socket error (socket hang up, ECONNRESET, ETIMEDOUT …), at most twice with a short backoff, and only for GET/HEAD so a device command is never sent twice. Used by `TuyaCloudAPI`, `TuyaSharingClient` and `TuyaSmartLifeAuth`.
- `lib/wifi/CloudHealthState.js` — process-wide flag that the Tuya cloud is rate-limiting us, with a cooldown (15 min default, 1 min minimum). Cloud callers check it before calling again, and local-first code prefers the LAN path meanwhile. Used by `TuyaCloudAPI`, `TuyaSmartLifeAuth`, `TuyaLocalDevice`, `LocalWiFiTuyaBridge` and `DeviceIOFacade`.
- `lib/wifi/LocalCredentialPersist.js` — keeps a copy of device id, local key and IP in the device store, so LAN control still works after a Homey update or reboot wipes the settings or the cloud session. Used by `lib/tuya-local/TuyaLocalDevice.js`. The key stays in the device store on the Homey and is never logged.

## Compatibility layers, debugging and helper bags

- `lib/zigbee/MatterCompatibilityLayer.js` — mapping tables from Zigbee clusters and device types to Matter clusters and device types, with attribute conversions. It does not bridge anything by itself; `SDK3CompatBridge` and the HomeKit/Matter sync test read it as a lookup.
- `lib/zigbee/ZigbeeProtocolPatchManager.js` — per-brand workarounds applied once at init depending on the manufacturer name prefix (Xiaomi/Aqara keepalive read every 55 min and a longer unavailable timeout, Tuya, Danfoss, Legrand, Schneider, Sonoff, IKEA, then generic). Throttle map is bounded. Used by `BaseUnifiedDevice` and `drivers/generic_diy`.
- `lib/zigbee/ZigpyIntegration.js` — notes taken from zigpy concepts: detects manufacturer clusters, OTA support and which quirk family a device looks like. Only reached through `LowLevelBridge` (lazy) and the `lib/zigbee/index.js` barrel.
- `lib/zigbee/ZigbeeDebug.js` — developer helper that walks every endpoint and cluster, tries attribute reads and logs a full report. Only exported through the `lib/zigbee/index.js` barrel; no driver calls it.
- `lib/zigbee/ZigbeeHelper.js` — static conversions for standard ZCL values (battery half-percent, centi-degrees, humidity, power, voltage, current, energy, illuminance log scale, kelvin/mireds) plus debounce and throttle. Used by `BaseUnifiedDevice`, `UnifiedButtonEngine`, `Ts004xDedicatedComplement`, `WallSceneRemoteHybridInit` and `LumiVibrationOverlay`.
- `lib/zigbee/ZigbeeHelpers.js` — device-level helpers: IEEE address of the device and of the coordinator (through `IEEEAddressManager`), cluster name/id normalisation, attribute reporting setup with a legacy fallback, cluster listener setup and a ZCL header parser. Used by the same button and base classes as above and by `ButtonE000RawInterceptor` and `SmartKnobRotationMixin`. Not to be confused with `ZigbeeHelper.js` (value conversions).
- `lib/validation/ConfigSchemaValidator.js` — light schema checks for `driver.compose.json`, driver settings and flow files and the app manifest. Instantiated in `app.js`; it reports problems and never changes files.
- `lib/ux/RealTimeCommunicationMonitor.js` — event emitter that keeps a bounded feed of TX/RX messages with per-device statistics, ZCL versus Tuya DP split and error rate. Exported by `lib/ux/index.js`; no runtime caller today.
- `lib/ux/SettingsUITooltips.js` — label, tooltip and validation text for common device settings. Exported by `lib/ux/index.js`; no runtime caller today.

## Covers

- `lib/covers/CoverAdaptiveDp.js` — `BatteryDpLock`: for covers where the upstream definition lists two DPs for the same battery value (for example DP 13 and DP 103 on two exact ZM25RX couples), both are read and the choice is locked only after real frames confirm one candidate (2 valid 0–100 frames while the other never reported). The lock is logged, stored by the device and can be reset. Only the battery value goes through it; the window covering capabilities stay standard. Used by `CoverCoupleProfiles` and `UnifiedCoverBase`.

## Obsolete

- `lib/zigbee/obsolete/safe-io.js` — old retry wrapper with exponential backoff for "Timeout: Expected Response". Replaced by the guard and router above; nothing requires it.
- `lib/zigbee/obsolete/wait-ready.js` — old loop waiting for `zclNode.endpoints[1]` before the first command. Replaced by the init pacing in the base classes; nothing requires it.

## Driver

- `ir_blaster_zs06` — dedicated driver for the ZS06 IR blaster (TS1201) for two exact couples only (`_TZ3290_8xzb2ghn` and `_TZ3290_uc8lwbi2` with TS1201), so these manufacturer names no longer overlap other IR blaster or button product ids. The device code is the same as `ir_blaster` (it re-exports it); capabilities include power, volume, channel, a few buttons and a "learn IR code" maintenance action. Source: Zigbee2MQTT device page ZS06.

## Workflows

- `autonomous-review.yml` — automated review on every pull request and push: exact couples (no manufacturer name without its product id), compaction, tests, the staged app and the app identity. It is a check, not an approval.
- `bastien-backport-nightly.yml` — every night (22:40 UTC) cherry-picks master fix/feat/perf commits that touch shared `lib/` or drivers present on bastien-home, runs the gates and pushes only when green. GITHUB_TOKEN only, no AI, never force-pushes, opens no issue or PR.
- `bot-data-fold.yml` — once a day (03:17 UTC) squashes the bot data commits parked on the `bot/data` branch into one quiet `[skip ci]` master commit, keeping human edits.
- `crash-watch.yml` — daily (05:40 UTC) reads the sanitised diagnostics reports and the Gmail-diag ledger, flags OOM / SIGABRT / CPU-limit signatures per app version and writes a ledger, candidate tasks and a job summary. Posts nothing; can be switched off with `vars.CRASH_WATCH_DISABLED` or `config/ci/crash-watch.json`.
- `routine-feed.yml` — on weekdays at 06:25, 12:25 and 14:25 Paris time (14:25 at weekends) collects public CI, publish, issue/PR and forum facts plus Athom build states into `docs/progress/routine-feed.json` and `.md`, committed with `[skip ci]` only when the content changed. Public facts only, leak-scanned before commit.
- `upstream-thread-miner.yml` — every 6 hours reads upstream issues and PRs (zigpy, Zigbee2MQTT, deCONZ and others) with a cursor per repository and writes privacy-redacted digests under `docs/knowledge/upstream`, couple links and candidate tasks. No AI, fails closed.
