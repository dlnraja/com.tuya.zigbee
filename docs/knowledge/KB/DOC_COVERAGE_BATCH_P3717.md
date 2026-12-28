# Documentation coverage batch P3717 (stable-v5)

Hand-written notes for items that [DOC_COVERAGE](DOC_COVERAGE.md) listed as undocumented on stable-v5 on 2026-12-28. The batch follows the order asked for that day: the workflows first, then the drivers, then the first lib modules in the generated list. Each note was written from the file itself on this branch.

## Workflows

- `.github/workflows/autonomy-digest.yml` (Autonomy weekly digest, P3103): runs every Monday at 07:07 UTC and on manual dispatch. It keeps one issue in this repository, the Autonomy weekly digest, and edits it in place with the red workflows, crash triage, automatic reverts, the ledger and the kill switches. It posts nothing outside the repository.
- `.github/workflows/bot-revert-on-red.yml` (Bot revert on red, P3105): starts when a workflow run finishes. If tests or validation on master turn red right after a commit made by the bot, and the parent commit was green, it reverts that single commit with `git revert`. It never force-pushes and never touches commits made by a person. The kill switches are `config/autonomy-paused` and `config/autonomy-paused.revert`.
- `.github/workflows/secret-scan.yml` (Secret scan, P3102): runs on every push, pull request and manual dispatch. It downloads the pinned gitleaks 8.30.1 binary, checks its SHA-256, and scans only the new commits for leaked secrets. The job is blocking.

## Drivers

- `dimmer_0_10v` (0-10V Dimmer, class light): Tuya TS0601 0-10V dimmer module. Datapoints used by the device: 1 on/off, 2 brightness (0-100), 3 minimum brightness, 4 maximum brightness, 5 countdown. Capabilities: onoff, dim, button.1.
- `hybrid_heater_thermostat` (Hybrid Heater + Thermostat, class thermostat): for devices that are both a heater controller and a thermostat with energy metering, which did not fit either single-purpose driver. Capabilities include onoff, target and measured temperature, thermostat mode, power, energy, voltage and current.
- `hybrid_light_sensor` (Hybrid Light + Button Sensor, class light): for devices that act both as a dimmable light and as a wireless button or remote. Capabilities: onoff, dim, button.1, measure_battery.
- `hybrid_sensor_thermostat` (Hybrid Sensor + Thermostat, class thermostat): for devices that are both a temperature and humidity sensor and a thermostat with setpoint and mode. Capabilities: measured temperature and humidity, target temperature, thermostat mode, battery, button.1.
- `hybrid_switch_sensor` (Hybrid Switch + Sensor, class socket): for devices that are both a switch or plug and a temperature and humidity sensor. Capabilities: onoff, measured temperature and humidity, battery, button.1.
- `plug_energy_monitor_ckbl702` (ELIVCO LSPA9 / Woolley BSD29 energy-monitoring plug, class socket, P3531): exact-pair driver for the eWeLink maker with product id CK-BL702-SWP-01(7020), from GitHub #681. The source is the zigbee-herdsman-converters woolley.ts definition of the BSD29/BSD59 metering plug. It only claims that maker (four case forms) with that product id, so eWeLink is not added to the generic plug_energy_monitor driver.
- `smart_screen_switch` (Smart Screen Switch, class windowcoverings): motorised screen or blind with a small display. Datapoints: 1 control, 2 target position, 3 current position, 4 luminance, 5 temperature, 6 motion. Capabilities: windowcoverings_set, windowcoverings_state, measure_luminance, measure_temperature, alarm_motion, button.1.
- `soil_sensor_ec` (Soil EC Sensor, class sensor): soil sensor that also reports electrical conductivity. Datapoints: 1 temperature, 2 humidity (soil moisture), 3 conductivity, 4 battery.
- `temphumidsensor_zcl_th01` (Temperature & Humidity Sensor, Zbeacon TH01, class sensor): exact-pair driver for the Zbeacon TH01 in its two maker spellings. It speaks standard ZCL on endpoint 1 (temperature, humidity, battery) and shares the runtime of temphumidsensor3; extra capabilities are only added when the device reports them.
- `ultrasonic_water_meter` (Ultrasonic Water Meter, class sensor): Tuya TS0601 ultrasonic water meter. Datapoints: 1 total flow, 2 current flow, 3 battery, 17 fault bitmap, 18 valve state, 19 cleaning. Capabilities: measure_water, meter_water, alarm_battery, button.1.

## Lib modules

- `lib/IntelligentDeviceLearner.js`: autonomous capability discovery and device profile learning, with an active learning phase during the first minutes after pairing.
- `lib/altcontrol/AltControlCards.js` (P3380, forum 21313 #296): runtime side of the universal escape-hatch flow cards: an opt-in Tuya cloud tap-to-run scene, raw DP or raw ZCL sends with a raw DP trigger and condition, and a user mapping from an unknown DP to a normal capability. Inputs are validated and sends are rate-limited; the existing tuya_dp cards are untouched.
- `lib/altcontrol/AltControlCore.js` (P3380): pure, deterministic helpers shared by AltControlCards and its tests, so a user with an unsupported Tuya device can read or write any DP from a flow without waiting for a new app version.
- `lib/altcontrol/SocketMeteringFallback.js` (P3382, forum 21313 #291/#292): for plugs that report metering DPs their driver does not map. It uses the standard Tuya plug DPs 18 (current, mA), 19 (power, 0.1 W) and 20 (voltage, 0.1 V), only on socket-class devices, only when the driver has no mapping for that DP and the value is plausible. The capability is added late through LateCapability.
- `lib/battery/SmartBatteryLowAlarm.js` (P2506): Homey does not allow measure_battery and alarm_battery on the same device, so this module keeps the percentage and owns a custom boolean `tuya_battery_low` with hysteresis instead of the native alarm.
- `lib/buttons/SnappyCardPlan.js` (P3387): makes sure one flow card id fires at most once per physical press on the fire-and-forget remote path of ButtonDevice.triggerButtonPress.
- `lib/buttons/ZclTsnGate.js` (P3387): drops a retransmitted ZCL frame before it reaches any listener. TS004x scene remotes often repeat the same manufacturer press command (same transaction sequence number and payload) because no default response is sent.
- `lib/cache/NetworkCache.js`: HTTP/HTTPS request cache that uses ETags and Last-Modified for conditional requests and falls back to the stale cached answer when the network fails.
- `lib/clusters/UniversalClusterBinder.js`: binds clusters and holds the enriched DP mappings; the large EnrichedDPMappings table is loaded on first use rather than at module load, to save heap.
- `lib/configs/IntelligentDeviceConfig.js`: central configuration database that detects the device type from the manufacturer name and holds per-device settings used by the intelligent layers.
- `lib/covers/CoverMotionTracker.js` (P3030): per-cover moving state and one movement-finished event per move with a success flag. Homey's windowcoverings_state is a command, not a status, so flows otherwise cannot tell whether a cover is moving or has finished.
- `lib/covers/NoPositionCover.js` (P3371, forum 146735): open/stop/close-only covers that receive position targets, for motors that expose windowcoverings_set but have no position DP.
- `lib/covers/slidingWindowPusher.js` (P3374): Moes ZC-LP01 and Nova EPJ-ZB sliding window pushers, with the exact couples taken from Z2M, zigbee-herdsman-converters and forum 156967 #101.
- `lib/dynamic/DynamicEnergyManager.js`: real-time energy monitoring that detects and configures energy capabilities from the data a device reports.
- `lib/dynamic/IntelligentDriverHotSwap.js`: adapts a device in place when it looks paired to the wrong driver. Homey SDK3 has no runtime setDriver(), so a real driver change still means removing and pairing again.
- `lib/dynamic/VirtualTelemetryCompensationEngine.js`: software compensation for missing or noisy telemetry and anti-spam adaptation of reported values.
- `lib/energy/IntelligentEnergyAdapter.js` (P2672): one energy decision per device (metered, approximate, battery or sleepy) from clusters, driver class and couple hints, then sets the Homey energy object and removes phantom energy capabilities.

## KB files

The KB files `GPMACHADO_MIT_PATTERNS.md`, `P3588_BASTIEN_SNAPSHOT.md` and `P3595_TS011F_POWER_POLL.md` existed on this branch but were not linked from [INDEX](INDEX.md); P3717 added those links.
