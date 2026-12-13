# P3595 - TS011F _TZ3210_w0qqde0g: W stuck at 0, A late (GH#559, 13/12/2026)

Report: dlnraja/com.tuya.zigbee#559, comment 7680134862 (Lalla80111, 13/12/2026 20:51 UTC) on Test 9.0.1697: voltage correct, kWh
counting (32.68), W "0 (updated 2 hours ago)", A shown but several minutes late; W only moved ~13 min after the load was removed;
the user asks for a refresh of a few seconds. Interview: EP1 clusters 0x0003/4/5/6, 0x0702 metering, 0x0B04 electricalMeasurement,
0xE000, 0xE001, 0x0000; appVersion 83; reporting SUCCESS: activePower / rmsCurrent / rmsVoltage min 5 s, max 900 s, minChange 1;
currentSummationDelivered min 60 s, max 300 s. No divisor / multiplier / powerFactor attribute is exposed by 0x0B04 or 0x0702.
Driver: plug_energy_monitor (all 3 apps). No IEEE / MAC / report code in this note.

## Root cause (evidence, confidence)
1. The plug does not push activePower / rmsCurrent on change. Reporting is configured (interview) but the observed lag (W moved 13 min
   after load off, A minutes late) matches the 900 s max-interval heartbeat, not the 5 s min interval. Confidence: high.
2. When W is read or reported it can still be 0 under load: V and A are right, W = 0, the kWh counter rises (~350 W average in the
   12/12 diag, P3567). Same firmware symptom documented upstream (Koenkk/zigbee2mqtt#13222: "Current and voltage is being reported
   but power usage is 0W despite 0.13A at 240V", plug_1 family). Confidence: medium-high (cannot be proven without a raw read).
3. The 120 s legacy poll of UnifiedPlugBase (_startEnergyPoll) was fixed, not user-settable, and its only trace was 3 muted warnings;
   it also wrote W through no V x A fallback. Confidence: medium that it was running (user still saw minutes of lag).
Fix = (a) active, settable poll (default 60 s, down to 10 s, 0 = off) + extra poll ~2 s after an on/off change,
(b) calculated W = V x A (x PF only if 0x0510 is reported) when activePower is 0 or stale and the current is fresh and the plug ON.

## Cross-research (>= 2 independent sources)
- zigbee-herdsman-converters src/devices/tuya.ts (Koenkk and contributors): Haozee HT-SP-ZB-01 = whitelabel of TS011F_plug_1 with
  _TZ3210_w0qqde0g. Reporting-based: bind genOnOff / haElectricalMeasurement / seMetering, reporting activePower change 10,
  rmsVoltage change 5, rmsCurrent change 50, seMetering divisor 100, acCurrentDivisor 1000, multiplier / divisor attributes read one by
  one with fall-back. Z2M does NOT poll this exact couple (appVersion 83 is not in the plug_3 polling list 64/65/67-69/100/160/192).
  https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/devices/tuya.ts
- Same file + src/lib/tuya.ts: fz.TS011F_electrical_measurement delays a 0 value (2 x minimumReportInterval + 1 s) because 0 can be an
  invalid measurement (Koenkk/zigbee2mqtt#16709 comment 1509599046), forces power 0 when state is OFF and when current is 0
  (discussion 19680 comment 7868445). This is the rule "current 0 => 0 W" used here.
- src/lib/tuya.ts tuya.modernExtend.electricityMeasurementPoll: reads rmsVoltage + rmsCurrent + activePower (+ currentSummDelivered),
  option measurement_poll_interval, default 60 s (used by TS011F_plug_3, firmware 1.0.5+ where Tuya disabled reporting). Mirrors the
  poll added here. Caveat: Koenkk/zigbee2mqtt#24851 (Soukyuu) - values below 60 s did not take effect in Z2M; here the floor is 10 s.
- deCONZ DDF devices/tuya/_TZ3000_TS011F_smart_plug.json (PR #8549 by mattreim, merged 2026-03-25, reviewed by Smanar, status Gold)
  lists _TZ3210_w0qqde0g: 0x0B04 voltage / current / power are raw units (V, mA, W: Item.val = Attr.val), 0x0702 x10; report min 1 /
  max 300 and a 360 s read refresh.interval on every measurement item = deCONZ also polls this couple.
  https://github.com/dresden-elektronik/deconz-rest-plugin/pull/8549
- SUPLA forum thread "Pomiary gniazdka TZ3210_w0qqde0g | TS011F" (mpat, vajera = Z2S gateway author): same couple, seMetering
  divisor / multiplier unreadable (order 100), V and A fine; vajera: "some Tuya plugs do not respect reporting settings - the
  solution is the refresh (s) parameter". https://forum.supla.org/viewtopic.php?t=19094
- ZHA zhaquirks/tuya/__init__.py (zigpy): TuyaZBMeteringCluster DIVISOR 100, TuyaZBElectricalMeasurement AC_CURRENT_DIVISOR 1000 (same
  divisors as zclEnergyDivisors here); ts011f_plug.py has no extra poll for this family.
- Hubitat kkossev Tuya Zigbee Metering Plug: plain-volt divisor for ZCL TS011F (cited in P3574, not re-verified in this pass).

## What was changed
- lib/energy/PowerFromCurrent.js (new, pure): W = V x A x PF tracker. Conditions: plug not OFF, current fresh (<= 2 x poll interval,
  min 30 s, 120 s when polling is off) and >= 0.02 A, voltage known (50..300 V, < 1 h). PF only from attribute 0x0510.
- lib/energy/MeasurementPoll.js (new): one chained homey timer per device (handle kept on device._p3595Timer for the P3065 owned-timer
  sweep; stop() on onUninit / onDeleted), setting measurement_poll_interval, order V, A, W, kick() 2 s after on/off, x5 slower while
  OFF (>= 5 min), x2 back-off per failure after 2 failures (cap 10 min), metering read at most every 5 min, 20 s read timeout.
- lib/energy/ZclScaleAuthority.js: priority real non-zero W > calculated > energy-derived average (P3567) > [EST]. Calculated W marked
  [CALC][P3595] in logs, store telemetry_measure_power_origin = calculated, tuya_energy_source label = calculated (measured again on a
  real W). Current ~0 => 0 W; OFF => 0 W; real V and A reports stamp the store key p3593_real_power_seen (data contract with P3593,
  no import) and tell an installed estimator (duck-typed __p3593Fleet) that this is a proven meter.
- drivers/plug_energy_monitor/device.js: _startEnergyPoll override (setting declared or exact couple), onoff hook, onSettings, cleanup.
- lib/devices/UnifiedPlugBase.js: kick after an app on/off command.
- Settings (master + bastien-home only): measurement_poll_interval (default 60, 0..3600), calc_power_from_current (default on).
  stable-v5 has 40 B of manifest budget left (config/ci/manifest-budget.json 2648768 vs 2648728): no new settings there, the exact
  couples get the default 60 s poll and the calculation without UI.

## Interplay with P3591 / P3593 (estimated metering)
Simulated with the real P3593 module (EstimatedMeteringFleet, p3593 worktree): V 230 + A 0.5 + five 0 W reports -> 115 W, estimate not
started; real V + A 0 + five 0 W -> 0 W, no [EST]; no V / A at all -> [EST] 40 W as before. No hard dependency in either direction.

## Not verified on a device
Whether the activePower attribute reads non-zero when polled (then the poll alone fixes W), or reads 0 (then V x A does). Confirm with
the P3589 ZCL trace and the logs [POLL][P3595] / [CALC][P3595].
