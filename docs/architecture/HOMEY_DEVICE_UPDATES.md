# Homey Device Updates (P2357 / P2359)

Homey announced **Device Updates** (Aug 2026): Matter / Z-Wave / Zigbee firmware
can be installed from Homey without the manufacturer app.

Source: https://homey.app/en-fr/news/introducing-device-updates/  
SDK: https://apps.developer.homey.app/wireless/zigbee/zigbee-firmware-updates

## Requirements (Athom)

- Homey Pro / mini / Self-Hosted / Cloud with **firmware ≥ 13.2.0**
- Homey Mobile App **≥ 9.10.0**
- Zigbee images provided by the **Homey app** (`firmwareUpdates` + `assets/firmware/`)

## Where users look

1. Homey → **More (…) → Settings → Device Updates**
2. Or device → **Maintenance** → Check Device Updates

## Architecture (fused)

| Piece | Role |
|-------|------|
| `config/architecture/homey-device-updates.json` | SSOT: sources, safety, expected drivers, wake texts |
| `lib/ota/HomeyDeviceUpdates.js` | Runtime + CI helper (platform gate, UX strings) |
| `drivers/*/driver.compose.json` → `firmwareUpdates` | Couples (mfr+pid) + image metadata |
| `drivers/*/driver.firmware.compose.json` | `wakeInstruction` (sleepy) + optional updates |
| `drivers/*/assets/firmware/*` | OEM Zigbee OTA images (Koenkk index, SHA-verified) |
| `tools/ci/build-firmware-updates.js` | Refresh catalog (`--apply`); dry-run detect |
| `tools/ci/firmware-updates-gate.js` | CI: path / sha / header / class-tight / wake / coverage |
| `tools/ci/verify-homey-device-updates.js` | Full verify: gate + source dry-run + helper smoke |
| `TuyaZigbeeDevice._checkOtaRoutine` | Maintenance UX → Device Updates wording |
| Flow `ota_check_updates` | Same wording via notification |

## Sources & detection

1. **Primary:** Koenkk `zigbee-OTA` index (SHA512)
2. **Intersect:** `mfs_db` fingerprints (our catalog only)
3. **Route:** misattribution registry + exclusive compose claim (refuse generic/universal)
4. **Lock:** class-tight productIds only (never dump whole driver pid list)
5. **Verify:** OTA magic `0x0BEEF11E`, header ↔ manifest, sha256, size

## Safety (never brick)

- Class-tight productIds only (no plug image on TS0041 / TS130F)
- Skip generic / universal / bulb routes without registry lock
- Gate refuses wrong placement, sha mismatch, missing wakeInstruction on sleepy OTA drivers
- MCU EF00 devices (e.g. Moes curtain `_TZE204_5slehgeo`) improve via app DP — stack OTA only when OEM ZCL image exists

## CI commands

```bash
npm run check:firmware      # gate + coverage
npm run firmware:verify     # gate + dry-run source detect + helper
npm run firmware:build      # dry-run catalog refresh
npm run firmware:apply      # write bins + compose (review first)
```

## Dual-app

**BOTH** — reliability / Homey native OTA. Backport catalog + messaging + helper to `stable-v5` when shipping.

## P3719 - Weekly audit and confirmed targets

The weekly .github/workflows/self-improve.yml runs node tools/ci/build-firmware-updates.js
without --apply. It only writes the ignored audit report
.github/state/firmware-updates-report.json; it does not add firmware binaries or change OTA manifests.

| Driver | Manufacturer | OTA productId |
|--------|--------------|---------------|
| wall_dimmer_tuya | _TZ3210_ngqk6jia (existing driver spelling preserved) | TS110E |
| smartplug | _TZ3000_dksbtrzs | TS011F |
| switch_1gang | _TZ3000_x3ewpzyr | TS0001 |
| usb_dongle_triple | _TZ3000_cjrngdr3 | TS011F |

The generator enforces the same targets, including during a manual --apply.

water_leak_sensor retains its existing image with wakeInstruction on master because
test/critical/p2932-ota-sync.test.js requires at least nine shipped firmware images.
This image was marked "Not tested on device" in Koenkk/zigbee-OTA#1326 and corresponds to a soil sensor.

Regression test: test/critical/p3719-ota-dryrun-and-tight-targets.test.js.

## P3722 - Homey OS 13.5+ / homey-lib 3.2.0 / homey CLI 4.10.0 OTA hardening

- Aligned `tools/ci/firmware-updates-gate.js` with `homey-lib@3.2.0` rules: exact case-sensitive `manufacturerName`, `headerVersion === 0x0100`, `headerLength` and `totalImageSize === fileSize`, no subdirectories in `file.name`, no duplicate `(manufacturerCode, imageType, fileVersion)`, `additionalProperties: false`, optional `min/maxFileVersion` and `min/maxHardwareVersion` bounds, automatic `wakeInstruction` enforcement on all battery OTA drivers, and orphan binaries promoted to CI errors.
- Removed orphan binary `drivers/plug_smart/assets/firmware/1715138033-tk_common_link_lp_OTA_1.0.13.bin` (master).
- Expanded verified OEM OTA coverage (Z2M + Koenkk `zigbee-OTA`, SHA512-verified):
  - `thermostatic_radiator_valve`: added `_TZE200_cwnjrr72` and `_TZE200_ywdxldoj` (reusing shipped `si32` TRV v87 binary, 0 extra package bytes).
  - `device_radiator_valve`: added `_TZE200_cpmgn2cf` (Moes HY368/HY369RT, `si32` TRV v87).
  - `switch_2gang`: added `_TZ3000_aaifmpuq` (`TS0002`, v74 gateway compatibility) and `_TZ3000_hopb2kjm` (`TS0002`, v130 random relay toggle fix).
- Added 4-language (`en`, `fr`, `nl`, `de`) `changelog` and battery `wakeInstruction` strings across all OTA drivers.
- Upgraded `lib/ota/HomeyDeviceUpdates.js` (`getWakeInstruction`, wake tip in `userGuidance`) and `lib/ota/OTAUpdateManager.js` (hardware version bounds, `getDriver().manifest` lookup, non-EP1 OTA cluster scan, wake tip in `performUpdate`).
- Regression test: `test/critical/p3722-homey-ota-sdk3-hardening.test.js`.

## P3722b - P3356 upload archive headroom on master

- Removed the untested soil-sensor image (`Koenkk/zigbee-OTA#1326`) from `water_leak_sensor` (`-232 KB`) and kept `build-firmware-updates.js` guarded against re-attaching `_tze284_2se8efxh`.
- Removed duplicate-copy binaries from `device_radiator_valve` and `switch_2gang` v74 on `master` only (`-550 KB`), keeping 9 verified OEM images (`thermostatic_radiator_valve` expanded to 3 TRVs + `switch_2gang` v130 random-relay fix) so the upload tar stays well under the P3356 `32,700,000 B` ceiling without raising `config/upload-archive-ceiling.json`.
