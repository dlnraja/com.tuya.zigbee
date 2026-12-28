# Documentation coverage batch P3717 (bastien-home)

Hand-written notes for items that [DOC_COVERAGE](DOC_COVERAGE.md) listed as undocumented on bastien-home on 2026-12-28. The batch follows the order asked for that day: the workflows first, then the drivers, then the first lib modules in the generated list. Each note was written from the file itself on this branch.

## Workflows

- `.github/workflows/autonomy-digest.yml` (Autonomy weekly digest, P3103): runs every Monday at 07:07 UTC and on manual dispatch. It keeps one issue in this repository, the Autonomy weekly digest, and edits it in place with the red workflows, crash triage, automatic reverts, the ledger and the kill switches. It posts nothing outside the repository.
- `.github/workflows/bastien-repo-guards.yml` (P3082): code-quality.yml only runs on master and stable-v5, so the personal-data guard never ran on bastien-home. This workflow runs only the personal-data guard and the stray-file guard on bastien-home pushes and pull requests. It is read-only and installs nothing.
- `.github/workflows/bot-revert-on-red.yml` (Bot revert on red, P3105): starts when a workflow run finishes. If tests or validation on master turn red right after a commit made by the bot, and the parent commit was green, it reverts that single commit with `git revert`. It never force-pushes and never touches commits made by a person.
- `.github/workflows/secret-scan.yml` (Secret scan, P3102): runs on every push, pull request and manual dispatch. It downloads the pinned gitleaks binary, checks its SHA-256, and scans only the new commits for leaked secrets. The job is blocking.

## Drivers

- `plug_energy_monitor_ckbl702` (ELIVCO LSPA9 / Woolley BSD29 energy-monitoring plug, class socket, P3531): exact-pair driver for the eWeLink maker with product id CK-BL702-SWP-01(7020), from GitHub #681. The source is the zigbee-herdsman-converters woolley.ts definition of the BSD29/BSD59 metering plug. It only claims that maker (four case forms) with that product id, so eWeLink is not added to the generic plug_energy_monitor driver.

## Lib modules

- `lib/battery/SmartBatteryLowAlarm.js` (P2506): Homey does not allow measure_battery and alarm_battery on the same device, so this module keeps the percentage and owns a custom boolean `tuya_battery_low` with hysteresis instead of the native alarm.
- `lib/battery/button-battery-report.js`: decides whether a battery percentage on the tile counts as a real report: only when a sample path stored both a time and last_battery_from_report. A displayed 100 with neither is not treated as fresh.
- `lib/buttons/SnappyCardPlan.js` (P3387): makes sure one flow card id fires at most once per physical press on the fire-and-forget remote path of ButtonDevice.triggerButtonPress.
- `lib/buttons/ZclTsnGate.js` (P3387): drops a retransmitted ZCL frame before it reaches any listener. TS004x scene remotes often repeat the same manufacturer press command (same transaction sequence number and payload) because no default response is sent.
- `lib/clusters/UniversalClusterBinder.js`: binds clusters and holds the enriched DP mappings; the large EnrichedDPMappings table is loaded on first use rather than at module load, to save heap.
- `lib/configs/IntelligentDeviceConfig.js`: central configuration database that detects the device type from the manufacturer name and holds per-device settings used by the intelligent layers.
- `lib/coordinator/SimpleButtonGate.js` (spec 003): one trigger per real button press across channels. It drops only the copy of a press that arrives over a different channel within a short window, or a repeated frame sequence. Double and triple clicks on the same channel and virtual presses are kept.
- `lib/covers/slidingWindowPusher.js` (P3374): Moes ZC-LP01 and Nova EPJ-ZB sliding window pushers, with the exact couples taken from Z2M, zigbee-herdsman-converters and forum 156967 #101.
- `lib/dynamic/IntelligentDriverHotSwap.js`: adapts a device in place when it looks paired to the wrong driver. Homey SDK3 has no runtime setDriver(), so a real driver change still means removing and pairing again.
- `lib/energy/PowerEstimator.js` (P3170): pure power-estimation helpers with no timers, using a linear model (standby plus rated power times dim fraction) or a lookup table that is only used for an exact couple with a recorded measured source.
- `lib/energy/PowerSelfCalibration.js` (P3067): learns a light, dimmer or plug's own power curve from the moments it does report real power, as a fixed table of ten brightness buckets plus a standby value learned while off. The idea is credited to Home Assistant powercalc and reimplemented in a smaller form.
- `lib/ewelink-local/eweLinkRepair.js` (P3072): one Repair configure handler for every eWeLink/Sonoff LAN device, including the generated wifi_sonoff drivers that extend Homey.Driver directly. Saved values are applied by reconnecting right away.
- `lib/flow-remap/FlowRemapPlanner.js`: pure preview and apply planner that replaces one device id with another in Homey flow JSON (standard and advanced). Dry-run by default.
- `lib/flow-remap/OrphanDeviceMatcher.js`: finds likely re-pair or driver-move pairs among this app's devices, matching on IEEE address first and then on exact manufacturer and product id. It never invents identifiers.
- `lib/flow/CapabilityChangedFlowEmitter.js` (P2747/P2748): fires declared flow cards that carry tokens when a capability value really changes, whichever code path painted the value, so tagged changed-cards declared on this app actually trigger.
- `lib/flow/DeadFlowAutoWire.js` (P2803): gives dead driver triggers and conditions without a listener a capability-based behaviour, using the generated map config/flow/dead-flow-autowire.json. Only unambiguous cards are listed.
- `lib/flow/FlowStormGuard.js` (P3065): shared bounded guard for generic flow card modules. It drops an identical trigger repeated within a short time, limits each card and device to a number of fires per minute, and caches autocomplete results in a small LRU.
- `lib/flow/FlowTriggerHelpers.js`: helper methods for devices to trigger flow cards, creating tokens and state.
- `lib/helpers/CalibrationLedger.js` (P3002): one calibration per reading. Older DP handlers calibrated a value before passing it to safeSetCapabilityValue, which calibrates again, so an offset could be applied twice.
- `lib/helpers/LateCapability.js` (P3064): adds an optional capability the first time the device proves it has the feature by sending a real report, never at pairing. One add attempt per capability per device instance.
- `lib/helpers/P3656Upstream.js` (P3656): week-51 upstream reliability helpers, based on zigbee-herdsman-converters moes.ts and tuya.ts handling and on ZHA and Z2M reports about humidity overflow and MCU version deduplication.
- `lib/helpers/ProbabilisticDeviceDetector.js`: scores candidate drivers for a device by collecting weighted votes from fingerprint databases, manufacturer and model matches, clusters and quirk registries, and keeps each vote bounded.
- `lib/helpers/UnknownDeviceHandler.js`: logs unknown Zigbee devices with their details, suggests drivers from clusters and endpoints, and can create a temporary generic device with basic functions.
- `lib/lighting/ColorEffectManager.js`: RGB colour effects for colour lights.
- `lib/managers/AutonomousMigrationManager.js`: when a device is on the wrong driver, adapts the current driver to behave like the correct one, because SDK3 cannot change the driver programmatically.

## KB index

Sixteen KB files on this branch were not linked from [INDEX](INDEX.md) before P3717; the links were added in the same commit.
