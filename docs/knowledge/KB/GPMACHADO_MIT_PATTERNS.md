# GPMACHADO MIT patterns (P3579)

Source author: **Gabriel Pedrosa Machado (gpmachado)**, author of HomeSuite (GPL-3.0, no longer maintained).
His new apps are **MIT** (Copyright (c) 2026 Gabriel Pedrosa Machado) and may be reused with attribution:

- https://github.com/gpmachado/com.gpm.novadigital (published on the Homey App Store) - commit ae02207cc4
- https://github.com/gpmachado/com.gpm.tuya (test) - commit d668969799, docs/FINDINGS.md
- https://github.com/gpmachado/com.gpm.moes (test) - commit 8d1de872bb

Trigger: his forum PM of 2026-12-13 (topic 163450): on his pure-ZCL 3-gang wall switch our app reported a Tuya
0xEF00 cluster and sent DP14 and other datapoints alongside the ZCL power-on write; the setting did not work.

## Root causes found in our code

1. lib/clusters/TuyaE001Cluster.js (and E002, E003, TuyaOnOffExtCluster, ZosungIRControlCluster) declared
   type: ZCLDataTypes.enum8 - that is the factory function, not a data type. zigbee-clusters threw
   (toBuffer is not a function) on every write/read of 0xE001/0xD010 and 0xD030, so the E001 path always
   failed and the switch base fell back to 0x4003 + DP14 every time. Fixed with lib/zigbee/NumericEnum8.js
   (wire type 0x30 enum8, read back as a number; Tuya firmware ignores uint8 0x20 writes - FINDINGS.md).
2. BaseUnifiedDevice always attaches a TuyaEF00Manager and wall_switch_3gang_1way declares 61184 on EP1
   (shared with _TZE200_rd8cdssd TS0601), so _hasTuyaDpCluster() and HardwareDetectionShim reported
   "Tuya EF00 detected" on pure-ZCL TS0003 units. IntelligentProtocolDetect already classified them as
   zcl_only (ts000x_zcl_switch_ignore_leftover_ef00) but the switch base ignored that verdict.
3. switch_mode (toggle/state/momentary) was written to 0xE001/0xD020; the real attribute is 0xD030
   (gpmachado sniffer, FINDINGS.md; ZHA zhaquirks/tuya TuyaZBExternalSwitchTypeCluster external_switch_type 0xD030).
4. P3575 read-back of 0x8002 used Number('Remember') -> always null (enum8RelayStatus returns names).
5. stable-v5 / bastien-home called this._hasTuyaDpCluster() which did not exist there (TypeError in onSettings).

## What was adopted

| Pattern (gpmachado file) | Our implementation |
|---|---|
| One power-on path per model: 0x0006/0x8002 powerOnStateGlobal (EP1, all gangs), 0xE001/0xD010 per gang, DP14 only on TS0601 (lib/ExtendedOnOffCluster.js, lib/TuyaPowerOnStateCluster.js, FINDINGS.md) | lib/zigbee/PowerOnMethodSelector.js: probe 0x8002 -> E001 (every endpoint) -> 0x4003, stop at first accepted write whose read-back agrees, store p3579_pob_method, replay it alone. DP14 only with proven EF00 |
| enum8 type byte matters (sniffer) | NumericEnum8 |
| 0xD030 = switchMode toggle/state/momentary | switch_mode writes externalSwitchType first, legacy 0xD020 as fallback |
| childLock 0x8000 bool on genOnOff | child_lock tries genOnOff 0x8000 before DP16; DP15/DP16 only when EF00 is proven |
| connectedDevices.js (siblings by shared zclNode, EP1 owns global settings) | lib/utils/ConnectedGangRegistry.js (master): EP1 mirrors power_on_behavior to gang sub-devices (UI only, no radio) |

## Passive listening + incoherence masking (dlnraja rule t1166u)

- EF00 is proven only by a real DP frame (TuyaEF00Manager.handleDatapoint / _handlePassiveData -> markEf00Seen,
  persisted as p3579_ef00_seen). A manifest stub or the always-attached manager is not proof.
- Until proven, a zcl_only / standard-ZCL switch masks its DP channel (_hasTuyaDpCluster false). The first real
  frame unmasks it instantly. Protocol detection (IntelligentProtocolDetect, P3573, P3577, P3578) is not changed:
  only an informative ef00Ignored flag was added.
- A power-on method whose read-back contradicts the written value is added to p3579_pob_masked and tried last.

## Skipped (and why)

- Fingerprints: every NovaDigital / gpm.tuya switch fingerprint was already in our drivers
  (wall_switch_1/2/3/4gang_1way, wall_switch_4_gang_tuya, wall_switch_6_gang_tuya); none added, none invented.
- One Homey device per gang (his architecture): not migrated - would break existing pairings and flows; P3570
  rename action covers naming.
- Manifest changes (0xE001 on EP2/EP3 of wall_switch_3gang_1way): not done; global 0x8002 is tried first and
  covers all gangs.
- Power-cut detection via 0xE000 inchingTime, TimeServer bound cluster, crosslink isolation: documented here
  for a later patch.

## Sniffer capture vs Homey log (P3585, method by Gabriel Pedrosa Machado)

Source: Gabriel's forum PM of 2026-12-13 (topic 163450, message 4) and his MIT apps (see links above).
Credit: the method below is his; the Zigbee2MQTT page is the reference for the Wireshark setup.

Method (his words, condensed):

1. Sniffer: a CC2531 USB stick re-flashed with the ZBOSS sniffer firmware (DSR), captured in Wireshark.
2. Wireshark keys: add the well-known default Trust Center key and the Touchlink key, then the network key taken
   from the Transport Key frame seen while the device pairs.
   Reference: https://www.zigbee2mqtt.io/advanced/zigbee/04_sniff_zigbee_traffic.html (Koenkk / Zigbee2MQTT docs).
3. Capture the device under its ORIGINAL vendor hub (Tuya hub, Sonoff iHost), not under Homey: that shows, in
   order, which clusters, attributes and DPs the vendor app reads and writes.
4. Run the Homey app with `homey app run --remote` and ZCL_DEBUG on, pair the same device, and compare the two
   sequences (cluster, attribute, status, order). A write the vendor hub sends that we never send (or send in
   another order) is the lead; a write the device rejects shows as a non-SUCCESS status.

What P3585 added so that the Homey side of this comparison also works from a user diagnostic:

| Need | Where |
|---|---|
| Raw frame dump like his ZCL_DEBUG | lib/diagnostics/ZclFrameTrace.js: OFF by default; app setting `zcl_debug_trace` = true or env ZCL_DEBUG=1; calls zigbee-clusters debug(true) only then |
| Clear line when a device rejects a write (zigbee-clusters resolves instead of throwing) | lib/zigbee/ZclUnsupportedGuard.js wrapWrite: `[ZCL-WRITE] Device REJECTED write to '<attr>' on ep<N> <cluster>: <STATUS>` (like his writeAttributesVerbose) |
| Recent ZCL writes in a user diag | lib/diagnostics/DeviceDiagSnapshot.js: ring of 12, second log line `[DIAG-ZCLW]` with ep/cluster/attribute=status@age and the chosen power-on method (store key p3579_pob_method). No values, no IEEE, no keys, no device name |

Why the diag ring matters: dlnraja no longer has his own Homey (the box was sold and now lives in a friend's
house), so he cannot sniff or run `--remote` himself. A user diagnostic carrying the last ZCL writes can be
compared with a sniffer capture made by someone who owns the device (Gabriel's method), or with Zigbee2MQTT /
ZHA behaviour for the same fingerprint, without any hardware on our side.

Limits: the ring records writes sent through zigbee-clusters writeAttributes (the guard layer); raw 0xEF00 DP
frames keep their own `raw=` field in the main `[DIAG-DEV]` line. A sniffer sees the radio, the ring only what
the app asked for.

## ZCL trace toggle and bounds (P3589)

- Where: app Settings page > Developer Settings > "ZCL frame trace" (setting key `zcl_debug_trace`). Live: no restart, the app listens to the settings 'set' event.
- Default: ON only in the Bastien app (manifest id ends with `.bastien`, branch `bastien-home`) so his Homey can be debugged remotely; OFF in the main app (`master`) and the Stable app (`stable-v5`), still toggleable. The effective default is written to the setting at start so the page shows the real state. A deliberate OFF survives restarts.
- Bounds (a default-on trace must not hurt a Homey): only the `zigbee-clusters` debug namespace; rate limited sink (100 lines per 10 s, 400 chars per line, one "dropped N" summary per window, a storm of 2000 dropped lines switches it off); IEEE / MAC / 128-bit keys / IPv4 replaced before logging; auto-off after 72 h (`zcl_debug_trace_until`), toggle off and on to re-arm; no sink = no trace. Developer env `ZCL_DEBUG=1` has no auto-off.
- Not touched: IAS / ZCL / DP detection, the P3011 memorisation, the [DIAG-ZCLW] ring.
