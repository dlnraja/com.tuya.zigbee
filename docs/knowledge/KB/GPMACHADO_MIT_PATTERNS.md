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
