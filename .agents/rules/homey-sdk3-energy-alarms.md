---
description: P3431 — Official Homey SDK v3 rules for Energy, Batteries, Alarms, Alerts, Capabilities & IAS Zone v13.1.2
---

# Homey SDK v3 Energy, Alarms & Alerts (ALWAYS — P3431)

Follow `config/architecture/homey-sdk3-energy-alarms-ssot.json` and `docs/rules/HOMEY_SDK3_ENERGY_ALARMS.md` (sourced from `apps.developer.homey.app`, `apps-sdk-v3.developer.homey.app`, and `athombv/node-homey-lib v2.52.0`):

- **Batteries:** NEVER combine `measure_battery` + `alarm_battery` on the same driver. Always declare `energy.batteries` using the 19 valid Athom battery types (except `homeBattery`/`electricCar`; hybrid mains/battery drivers opt in dynamically via `setEnergy`).
- **Energy schema & approximation:** Use only the 11 official `homey-lib v2.52.0` `energy` keys (never add `energy.mains` on new drivers). `energy.approximation` is strictly `oneOf` `{ usageOn, usageOff }` or `{ usageConstant }` and NEVER coexists with `measure_power`/`meter_power` in compose. Dynamic estimated `measure_power` MUST set `capabilitiesOptions.measure_power.approximated = true`.
- **`Device.setEnergy()`:** Overwrites all `energy` properties and disables future manifest updates — call only on init or dirty transitions, never in polling loops.
- **Meters & signs:** `meter_power`/`meter_gas`/`meter_water` are monotonic positive (never daily reset). Use `cumulativeImportedCapability`/`cumulativeExportedCapability` (whole-home, `>=12.3.0`), `meterPowerImportedCapability`/`meterPowerExportedCapability` (bidirectional device, `>=12.4.5`), `excludedByDefault: true` (virtual/mirrored, `>=13.6.0`), `target_power`/`target_power_mode` (`>=12.13.0`, range & exclude range include `0`).
- **Alarms & Alerts:** Use the 43 official `alarm_*` capabilities; only `alarm_motion`, `alarm_contact`, `alarm_vibration`, `alarm_occupancy`, `alarm_presence` trigger Zone Activity. Never shadow system capabilities in `.homeycompose/capabilities/` (`>=12.2.0` drops system Flow cards). `setWarning()` is persistent (always pair with `unsetWarning()`); never spam Timeline notifications in polls.
- **Zigbee IAS Zone (`>=13.1.2`):** Homey handles cluster `1280` enrollment automatically (`zoneId: 0`) and no longer forwards `onZoneEnrollRequest` to apps.
