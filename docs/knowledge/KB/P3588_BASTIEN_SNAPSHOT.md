# P3588 - Bastien Homey snapshot 13/12/2026 21:15 (Paris), read-only developer tools

Source: tools.developer.homey.app on the Homey Pro (Early 2023, firmware 13.6.0), app "Zigbee Bastien" (bastien-home).
No IEEE, key or diag code in this note (privacy rule).

## 1. HOBEIAN ZG-301Z (7x, switch_1gang): power_on_behavior / button.* = null
- button.1, button.toggle, button.identify are maintenanceAction capabilities (getable:false, setable:false) in
  drivers/switch_1gang/driver.compose.json: they never hold a value and are not value tiles. Null is their normal state.
- power_on_behavior: boot (P3579/P3575) wrote the power-on setting to the device but the capability was only painted by
  onSettings (user change) or the 0xE001 seed; ZG-301Z has no 0xE001, so it stayed null. Fix P3588: the capability mirrors the
  accepted mode after the boot/rejoin push (read-back value when verified, configured value otherwise; nothing accepted = untouched).
- Evidence (2 independent sources): Z2M zigbee-herdsman-converters src/lib/tuya.ts tuyaOnOff() default powerOnBehavior=true ->
  genOnOff moesStartUpOnOff 0x8002 (ZG-301Z definition = tuyaOnOff({switchType, onOffCountdown}), docs page ZG-301Z lists
  power_on_behavior); ZHA zhaquirks/tuya/__init__.py TuyaZBOnOffAttributeCluster power_on_state 0x8002 (Off/On/LastState).

## 2. Generic driver (homey:virtualdriverzigbee) devices
- _TZ3000_ltt60asa + TS0004 -> switch_4gang; _TZ3000_fllyghyj + TS0201/SNZB-02 -> climate_sensor: already in app.json of master,
  stable-v5 and bastien-home, one driver each (guard test p3588). Sources: Z2M TS0004_switch_module fingerprint, Z2M WSD500A,
  Blakadder Tuya_WSD500A. Homey cannot move a paired device between drivers: remove + re-pair through "Zigbee Bastien".

## 3. TS0043 _TZ3000_vsxvaj9i (battery 14%, no route, 39% TX error) and Unknown Node 18
- Battery end device: no routing-table entry is normal (reached through its parent router). Low CR2032 voltage + sleeping radio
  = failed unicasts. The app is already listen-only on wake for this profile (P2733/P2739, ButtonDevice.onEndDeviceAnnounce).
  Earlier Bastien tools showed 40-59% TX error before that fix; 39% now is consistent with low battery, not an app bug.
- Unknown Node 18 (no manufacturer/model, TX 0): the old interview of the same 3-button model (config/architecture/bastien-house-ssot.json,
  OFFLINE_OR_BROKEN_INTERVIEW). A ghost/never-interviewed node: remove it in Homey, then re-pair with wake taps if the button is still in use.
