# P3594 - Bastien capability floor (13/12/2026)

dlnraja 13/12/2026 21:57: every capability Bastien's already-paired devices show in OTHER apps or in Homey's generic
Zigbee driver must exist in our app after re-pairing, in addition to what our app already does. Source of the floor:
read-only Developer Tools capture of Bastien's Homey, 13/12 ~21:59 (no IEEE / network data kept).

| Couple (mfr / productId) | Today on Bastien's Homey | Floor (other app / generic) | Our driver | Ours |
|---|---|---|---|---|
| _TZ3000_ltt60asa / TS0004 x3 | homey:virtualdriverzigbee (class socket) | onoff, meter_power, measure_power, measure_voltage, measure_current | switch_4gang | onoff + onoff.gang2..4, all 4 metering caps, power_on_behavior (+P3591 optional 0x0B04/0x0702 + [EST], +P3593 fleet [EST] in its own queue) |
| _TZ3000_fllyghyj / SNZB-02 x2 | generic (class socket - wrong) | measure_temperature, measure_humidity, measure_battery | climate_sensor (class sensor) | the 3 + measure_voltage, button.1 |
| eWeLink / CK-TLSR8656-SS5-01(7014) | generic (class socket - wrong) | same 3 | climate_sensor (P3591 pin) | same |
| HOBEIAN / ZG-301Z x8 | ours, switch_1gang | (already ours) onoff, power_on_behavior | switch_1gang | + switch_type / countdown / backlight settings, flow cards (P3592) |
| _TZ3000_vsxvaj9i / TS0043 | ours, button_wireless_3 | (already ours) button.1..3, measure_battery | button_wireless_3 | + single/double/long/triple per button, battery_low |
| NodOn / SIN-4-FP-21 x3 | com.nodon.app (class heater) | fil_pilote (enum), meter_power, measure_power, button.reset_meter | NEW pilot_wire_nodon (heater) | pilot_wire_mode, onoff, measure_power, meter_power, button.reset_meter, 4 flow cards |
| Somfy TaHoma io roller shutters + hub | com.somfy.tahoma | windowcoverings_*, my_position, quick_open... | none | out of scope: io-homecontrol through the TaHoma box / Somfy cloud, not Zigbee |

All six couples resolve to exactly one driver, empty-manufacturer wildcard drivers included (P3592b + P3594 tests).

## NodOn SIN-4-FP-21 - pilot_wire_nodon (best-evidence, UNCONFIRMED on device)
Sources:
- zigbee-herdsman-converters src/devices/nodon.ts (Koenkk, NodOn contributors): SIN-4-FP-21 = m.onOff({powerOnBehavior: true}),
  m.electricityMeter({cluster: "metering"}), nodonPilotWire(true); https://www.zigbee2mqtt.io/devices/SIN-4-FP-21.html
- zigbee-herdsman-converters src/lib/nodon.ts (Koenkk): custom cluster 0xFC00, manufacturerCode NodOn (0x128B = 4747),
  attribute mode 0x0000 uint8 (write), command setMode 0x00 (mode uint8); fromZigbee 0 off, 1 comfort, 2 eco,
  3 frost_protection, 4 comfort_-1, 5 comfort_-2; toZigbee = command setMode; configure = bind + reporting min 0 / max 120.
- ZHA zhaquirks/nodon/pilot_wire.py (zigpy/zha-device-handlers): NodOnPilotWireCluster 0xFC00, pilot_wire_mode 0x0000
  uint8 manufacturer-specific, NODON_MANUFACTURER_ID 4747, same enum (codes taken from zhc). Adeo SIN-4-FP-21_EQU is a
  rebrand needing NodOn's id (not added: not on Bastien's Homey).
- NodOn official Homey app on Bastien's Homey: fil_pilote (enum, value 2 = eco), meter_power, measure_power,
  button.reset_meter, class heater.
Implementation: drivers/pilot_wire_nodon (bare ZigBeeDevice, allowlisted like heiman_*), exact couple NodOn|SIN-4-FP-21 only.
- pilot_wire_mode: custom enum capability (FR "Mode fil pilote"), values in code order; set = command setMode, fallback
  write attribute 0x0000; reports + read-back at init update the capability; trigger "mode changed" (tokens mode,
  previous), condition "mode is", actions "set mode", "reset energy meter".
- onoff: genOnOff (zhc m.onOff).
- meter_power / measure_power: seMetering currentSummationDelivered / instantaneousDemand x multiplier / divisor (read
  once; divisor 1000 when unreadable), W = kW x 1000 as zhc fz.metering. Reporting configured once (store flag).
- button.reset_meter (maintenance action, getable/setable false): neither ZCL nor zhc has a reset of the summation, so
  it is an app-side offset (device counter untouched, logged).
- Mapping NodOn app fil_pilote value 2 = eco is consistent with code 2 = eco (not verified on device).
Unverified on device: setMode accepted with manufacturer code 4747, attribute reporting of 0xFC00, metering divisor.
Migration: the NodOn app keeps working; switching to our driver needs a re-pair through "Zigbee Bastien" (only if dlnraja
decides it). Their flows on the NodOn app would have to be rebuilt.

## Notes
- climate_sensor keeps measure_battery with its battery thresholds; the generic driver had no alarm_battery, so the floor
  is met without adding one (no manifest growth).
- Budget: manifest-budget appDrivers +1 (precedent P3531), measured value only.

