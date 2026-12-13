# P3591 - EstimatedMetering API + Bastien generic-driver parity (13/12/2026)

## Shared module: lib/metering/EstimatedMetering.js (driver-agnostic)

Purpose: when a device's real power/voltage/current/energy readings are absent or stay at 0 while a
load is ON, show an intelligent estimate marked [EST]. Real readings always win. Written for P3591
(switch_4gang / TS0004 _TZ3000_ltt60asa) and meant to be reused by P3593 on every metering driver.

Conventions reused from the repo estimators: VirtualEnergyMeterMixin (enable_power_estimation,
virtual_voltage = 230) and EstimatedEnergyCaps (P3130). P3464 DerivedTelemetry only derives from REAL
inputs, so it is intentionally not used for estimates.

### Model
- measure_power   = sum of the loads of the channels (gangs) that are ON, in W
- measure_voltage = nominal voltage (setting virtual_voltage, default 230 V)
- measure_current = P / V, in A
- meter_power     = estimated power integrated over time, in kWh, persisted in the device store
  (key estimated_metering_kwh, written at most every 10 min and on stop)

### API
~~~js
const { attach } = require('../../lib/metering/EstimatedMetering');

// Idempotent: one estimator per device (stored on device._estimatedMetering). Does NOT start a timer.
const m = attach(device, {
  channels: [                          // optional; default = onoff + onoff.gangN / onoff.N on the device
    { id: 'gang1', capability: 'onoff' },          // load read from setting est_load_<id> (est_load_gang1)
    { id: 'gang2', capability: 'onoff.gang2' },
    { id: 'pump', isOn: (d) => d.getCapabilityValue('onoff.pump'), loadSetting: 'est_load_pump', defaultLoadW: 60 },
  ],
  defaultLoadW: 10,                    // per channel when its setting is missing (default 10 W)
  defaultVoltage: 230,
  zeroThreshold: 3,                    // consecutive zero/absent real readings while ON before estimating again
  tickMs: 60000,                       // periodic integration / refresh
  persistEveryMs: 600000,
  storeKey: 'estimated_metering_kwh',
  enableSetting: 'enable_power_estimation',  // false disables estimates
  voltageSetting: 'virtual_voltage',
  loadSettingPrefix: 'est_load_',
  poll: async (m) => { /* optional: read real clusters and call m.reportReal(...) */ },
  now: () => Date.now(),               // clock injection for tests
});

await m.start();                       // loads persisted kWh, writes the initial estimate, starts the tick timer
await m.reportReal({ power, voltage, current, energy, absent });  // real sample, any subset, units W / V / A / kWh
await m.onChannelsChanged();           // call AFTER a channel turns on/off: integrates and refreshes the estimate
await m.tick();                        // poll hook + integration + refresh + throttled persist
await m.stop();                        // clears timer, integrates, persists (call from onDeleted/onUninit)
m.snapshot();                          // { realActive, estimating, zeroStreak, kwh, enabled }
m.estimatedPowerW(); m.anyOn(); m.isEnabled();
~~~

### Rules implemented
- Hysteresis: a non-zero real activePower returns to real immediately. After real data was seen, the
  estimate only returns after zeroThreshold (3) consecutive zero/absent readings while a channel is ON.
  Before any real reading, a zero/absent reading while ON estimates directly. All channels OFF: 0 W is kept.
- Real meter_power (> 0) takes over meter_power; the estimate no longer writes it.
- Marking: provenance 'estimated' (power, voltage) / 'calculated' (current, energy) passed as meta to
  safeSetCapabilityValue; log line "[EST][EstimatedMetering] estimate active (...)"; if a capability has a
  custom title object, " [EST]" is appended while estimating and removed when real data returns.
- Never adds or removes capabilities: the driver must declare the energy capabilities.
- Disable: setting enable_power_estimation = false.
- Settings a driver should declare to expose the tuning: est_load_gang1..N (number, W, default 10),
  virtual_voltage (number, default 230), enable_power_estimation (checkbox, default true).

### Current user
lib/energy/Switch4GangOptionalMetering.js, started by drivers/switch_4gang/device.js after the P2634 heal,
only for the TS0004 switch-module family (isTs0004SwitchModule: ltt60asa / mmkbptmx / liygxtcq).
It creates the 0x0B04 / 0x0702 cluster instances on EP1 if missing, binds, configures reporting, listens to
reports, polls every 5 ticks (5 min), applies device scaling attributes (rmsCurrent mA -> A), and feeds
EstimatedMetering.reportReal(). Gang changes refresh the estimate via a safeSetCapabilityValue override.
