# Homey SDK v3 — Energy, Alarms, Alerts & Capabilities Rules (P3431)

> **Machine-readable SSOT:** `config/architecture/homey-sdk3-energy-alarms-ssot.json`
> **Official Athom Sources (verified 2026-11-29 against `homey-lib v2.52.0`):**
> - https://apps.developer.homey.app/the-basics/devices/energy
> - https://apps.developer.homey.app/the-basics/devices/capabilities
> - https://apps.developer.homey.app/the-basics/devices/best-practices/battery-status
> - https://apps.developer.homey.app/wireless/zigbee
> - https://apps.developer.homey.app/app-store/guidelines
> - https://apps.developer.homey.app/upgrade-guides/device-capabilities
> - https://apps-sdk-v3.developer.homey.app/Device.html
> - https://apps-sdk-v3.developer.homey.app/ManagerNotifications.html

## 1. Homey Energy & Batteries (Non-Negotiable)
1. **Never combine `measure_battery` and `alarm_battery`** on the same driver (duplicate UI components & Flow cards).
2. **Always declare `energy.batteries`** on battery drivers (except `homeBattery` and `electricCar`), using ONLY the 19 official Athom types: `LS14250`, `C`, `AA`, `AAA`, `AAAA`, `A23`, `A27`, `PP3`, `CR123A`, `CR2`, `CR1632`, `CR2032`, `CR2430`, `CR2450`, `CR2477`, `CR3032`, `CR14250`, `INTERNAL`, `OTHER`. Hybrid mains/battery drivers (e.g. `presence_sensor_radar`) opt in dynamically via `setEnergy({ batteries: [...] })` at runtime.
3. **Strict `energy` schema keys (`homey-lib v2.52.0`):** `approximation`, `cumulative`, `cumulativeImportedCapability`, `cumulativeExportedCapability`, `electricCar`, `evCharger`, `excludedByDefault`, `homeBattery`, `meterPowerImportedCapability`, `meterPowerExportedCapability`, `batteries`. Never add non-schema keys like `energy.mains` on new drivers.
4. **Strict `energy.approximation` (`oneOf`):** either `{ usageOn, usageOff }` OR `{ usageConstant }` (never mixed), and **never** combined with `measure_power` / `meter_power` in the same `driver.compose.json`.
5. **Dynamic estimated power:** whenever `measure_power` is estimated programmatically (e.g. `lib/energy/EstimatedEnergyCaps.js`), set `capabilitiesOptions.measure_power.approximated = true`.
6. **`Device.setEnergy()` caution:** `setEnergy()` overwrites the entire `energy` object and permanently disconnects the device from future `driver.compose.json` `energy` updates. Call ONLY on initial configuration or when actually dirty — never in periodic loops.
7. **Cumulative & bidirectional meters:**
   - `meter_power` (kWh), `meter_gas` (m³), `meter_water` (m³) must be positive and monotonically increasing (never reset daily).
   - Whole-home meters (`cumulative: true`): use `cumulativeImportedCapability` / `cumulativeExportedCapability` (Homey `>=12.3.0`).
   - Bidirectional devices (plugs, home batteries, EV chargers, solar): use `meterPowerImportedCapability` / `meterPowerExportedCapability` (Homey `>=12.4.5`).
   - Virtual/mirrored meters: set `energy.excludedByDefault: true` (Homey `>=13.6.0`) to prevent double-counting.
8. **Power sign conventions:**
   - `solarpanel` class: `+W` = generating, `-W` = consuming.
   - `socket` class set to Solar panel: `-W` = generating (Homey auto-inverts).
   - `battery` (`homeBattery: true`) & `evcharger` (`evCharger: true`): `+W` = charging, `-W` = discharging.
9. **Target power (`>=12.13.0`):** `target_power` range must include `0` (`min <= 0 <= max`); dead zones use `excludeMin <= 0 <= excludeMax`; `target_power_mode` custom `values` must include `homey` + at least one non-`homey` value (`homey_` prefix reserved); debounce with `registerMultipleCapabilityListener`.

## 2. Alarms, Alerts, Capabilities & Notifications
1. **Use official Athom `alarm_*` capabilities** (43 system capabilities in `homey-lib v2.52.0`). All `alarm_*` booleans auto-group under the tile warning indicator (`alarm_battery` shows an empty-battery icon) and flash red when `true` in the Sensor UI component.
2. **Zone Activity:** ONLY `alarm_motion`, `alarm_contact`, `alarm_vibration`, `alarm_occupancy`, `alarm_presence` trigger Zone Activity (disable via `capabilitiesOptions[cap].zoneActivity: false`).
3. **Never shadow a system capability** in `.homeycompose/capabilities/` (Homey `>=12.2.0` favors custom over system and drops system Flow cards).
4. **Sub-capabilities** (`alarm_motion.zone1`, `meter_power.charged`, etc.) do NOT auto-generate Flow cards — declare explicit Flow cards when user-facing.
5. **Device warnings vs unavailability vs notifications:**
   - `Device#setWarning(msg)` is **persistent** → always call `Device#unsetWarning()` on recovery.
   - `Device#setUnavailable(msg)` disables device control → use only when truly unreachable, and call `Device#setAvailable()` on recovery.
   - `homey.notifications.createNotification({ excerpt })` → only for meaningful user-facing state transitions, never in periodic polls.
   - Use `button` + `capabilitiesOptions[cap].maintenanceAction: true` for calibration / reset actions instead of cluttering the main tile.
6. **Boolean tile state (`>=13.5.0`):** use `capabilitiesOptions[cap].uiState: true|false` to decouple tile highlight state from `uiQuickAction`.

## 3. Zigbee IAS Zone & Sleepy End Devices (Homey `>=13.1.2`)
1. **IAS Zone auto-enrollment (`>=13.1.2`):** Homey automatically enrolls cluster `1280` with `zoneId: 0` and **no longer forwards `onZoneEnrollRequest` to apps**. Always declare cluster `1280` in `driver.compose.json` when the device uses IAS Zone, and never block init waiting for `onZoneEnrollRequest`.
2. **Sleepy End Devices (SEDs):** stay awake briefly right after pairing; send one request at a time via parent Router; configure attribute reporting for liveness.
