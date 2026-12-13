# Architecture SSOT (P3576)

Single entry point for the code layout of com.tuya.zigbee (Homey SDK3). Older documents stay valid
for their topic: `docs/ARCHITECTURE.md` (11-layer pipeline history), `docs/architecture/SPAGHETTI_MAP.md`
(SSOT entry points per concern), `docs/architecture/LAYERS_CAPABILITY_PROTOCOL.md`, `docs/knowledge/KB/INDEX.md`.
This file owns: layers, dependency rules, guardrails and the decomposition roadmap.

Snapshot 2026-12-13 (master 3e2abba40d, v9.0.1695): 480 driver folders, 1003 JS files in `lib/`
(~270k LOC, 88 sub-folders + 44 loose root files), 1361 test files, ~1330 tool/script files.

## 1. Layers

```mermaid
flowchart TD
  APP["app.js / api.js<br/>app lifecycle, global flow cards, settings API"]
  DRV["drivers/&lt;id&gt;/ (480)<br/>driver.compose.json + device.js thin subclasses"]
  DEV["lib/devices/<br/>Unified*Base, BaseUnifiedDevice, ButtonDevice"]
  TUYA["lib/tuya/<br/>TuyaZigbeeDevice (root device class), TuyaEF00Manager, DP parsers"]
  ZB["lib/zigbee/ + lib/clusters/ + lib/io/ + lib/protocol/<br/>ZCL/EF00 transport, fallbacks, DeviceIOFacade"]
  FLOW["lib/flow/<br/>flow card registration and runtime routing"]
  DOM["domain modules<br/>lib/battery, lib/energy, lib/buttons, lib/mixins, lib/managers"]
  UTIL["lib/utils/ + lib/helpers/ + lib/constants/<br/>pure helpers, safe timers, identity"]
  DATA["data/ssot/ + lib/data/<br/>couple-sources, fingerprints, profiles"]
  SDK["homey-zigbeedriver / zigbee-clusters (Athom)"]

  DRV --> DEV
  DRV --> TUYA
  DEV --> TUYA
  TUYA --> ZB
  TUYA --> DOM
  DEV --> DOM
  DEV --> FLOW
  APP --> FLOW
  FLOW --> UTIL
  DOM --> UTIL
  ZB --> UTIL
  ZB --> SDK
  TUYA --> SDK
  UTIL --> DATA
```

Class chain (runtime): `ZigBeeDevice` (Athom) -> `ZigBeeDeviceWithDiagnostics` -> mixins
(`VirtualButtonMixin`, `PhysicalButtonMixin`) -> `TuyaZigbeeDevice` -> one of
`UnifiedSensorBase` (56 drivers), `UnifiedSwitchBase` (28), `UnifiedPlugBase` (12),
`UnifiedCoverBase` (3), `UnifiedThermostatBase`, `UnifiedLightBase`, `BaseUnifiedDevice` (5),
`TuyaUnifiedDevice`; 74 drivers extend `TuyaZigbeeDevice` directly, 35 extend `ButtonDevice`.

## 2. Dependency rules

| Rule | Status | Enforced by |
|------|--------|-------------|
| No new `require()` cycle inside `lib/` (static graph, top-level and lazy edges) | ratchet, 18 files baseline | `test/critical/p3576-architecture-boundaries.test.js` |
| `lib/` never requires `test/` or `app.js` | hard | same test |
| Only `lib/hosted/**` may require the top-level `drivers/` tree | hard | same test |
| `lib/` -> `tools/` only for 3 frozen CI/scraper files | ratchet | same test |
| Every relative `require()` resolves | hard | `test/runtime-relative-requires.test.js` |
| No runtime `require('app.json')` | hard | `test/no-runtime-app-json-require.test.js` |
| Never move `drivers/<id>/` or rename capability / flow ids | hard | manifest + flow id tests |
| Lower layers (utils, zigbee, io) must not require `lib/devices/` or `lib/flow/` at load time | target (Wave 2) | to add after Wave 2 |

Lazy `require()` inside a function is allowed to load optional features, but it is still an
edge of the graph: a lazy back-edge is how the current cycles were born. Prefer a leaf module.

## 3. Current require() cycles (2026-12-13, all lazy, no load-time cycle)

| SCC | Files | Plan |
|-----|-------|------|
| A (12) | `io/HomeyCompensationLayer`, `io/NonNativeComplementary`, `io/ProtocolFallbackChain`, `zigbee/CapabilityCommandRouter`, `zigbee/FallbackChains`, `zigbee/Ef00OnlyInterview`, `protocol/IntelligentProtocolDetect`, `protocol/MoesZemismartActionMerge`, `clusters/RawClusterFallback`, `flow/FlowCardHeuristics`, `flow/CapabilityChangedFlowEmitter`, `utils/endpointCapability` | Wave 2: inject `HomeyCompensationLayer` / router via the device (`device._io`) instead of back-requires; move `MoesZemismartActionMerge` decode helpers to a leaf |
| B (4) | `battery/UnifiedBatteryHandler`, `battery/BatteryChemistryCurves`, `battery/MultiProtocolBatteryPercent`, `battery/zcl-percent` | Wave 2: extract `BATTERY_SPECS` + `calculateFromVoltage` into a pure `battery/BatteryCurveCore` leaf |
| C (2) | `zigbee/ZclUnsupportedGuard` <-> `zigbee/UnsupportedRegistry` | Wave 2: registry exposes an `onLink` hook, guard registers itself |
| D (2) | `utils/HomeyButtonUiCharter` <-> `utils/ensureGangUiCapabilities` | **broken in P3576** (`utils/ButtonTilePulse` leaf) |

## 4. God files (LOC, 2026-12-13)

| File | LOC | Touched by in-flight P3572-P3575 |
|------|-----|----------------------------------|
| `lib/devices/BaseUnifiedDevice.js` | 5340 | no |
| `lib/devices/UnifiedSensorBase.js` | 5057 | no |
| `lib/tuya/TuyaEF00Manager.js` | 4130 | no |
| `lib/mixins/PhysicalButtonMixin.js` | 3332 | no |
| `lib/tuya/TuyaZigbeeDevice.js` | 2854 | P3572 |
| `lib/devices/ButtonDevice.js` | 2660 | no |
| `lib/battery/UnifiedBatteryHandler.js` | 2194 | no |
| `lib/flow/FeatureFlowCards.js` | 2193 | P3572 |
| `app.js` | 1934 | no |
| `lib/devices/TuyaUnifiedDevice.js` | 1894 | no |
| `lib/devices/UnifiedSwitchBase.js` | 1852 | P3572, P3574/P3575 |
| `lib/io/DeviceIOFacade.js` | 1831 | no |

## 5. Roadmap

Rule for every wave: extract-and-delegate only (old method stays as a one-line delegate, same name,
same return), one cohesive module per commit, a critical test per extraction, no behaviour change,
3 branches (master, stable-v5, bastien-home) only after master is green.

- **Wave 1 (P3576, done)**: this SSOT, the guardrail test, cycle D broken.
- **Wave 2 (after P3572-P3575 land)**: break cycles A/B/C (see section 3); `TuyaZigbeeDevice`:
  extract capability-write guards (`safeSetCapabilityValue` family) and identity helpers
  (`getManufacturerName` / `zb_*` store reads) into `lib/tuya/device/` modules;
  `UnifiedSwitchBase`: gang mapping + power-on behaviour (P3575 helper) into `lib/devices/switch/`;
  `UnifiedPlugBase`: `zclEnergyDivisors` table into data + `lib/energy/` (P3574 knows the risk);
  `UnifiedThermostatBase`: setpoint/mode codecs into pure modules.
- **Wave 3**: `BaseUnifiedDevice` / `UnifiedSensorBase` / `TuyaEF00Manager` per-concern split;
  helper sprawl (`clamp`, `clamp01`, `voltageToPercent`, `deviceIdOf` duplicated in 5-9 files) into
  `lib/utils/math` and `lib/battery`; battery legacy (`lib/BatteryManagerV3/V4`, `BatteryMasterEngine`,
  `BatteryCascadeEngine`, `UniversalBatteryFallback`) behind `BatteryRouter`; `lib/util` (2) folded
  into `lib/utils`; 44 loose `lib/*.js` moved behind folder barrels with re-export stubs;
  doc-only orphans reviewed (section 6).

## 6. Orphan candidates (no code reference, docs only; kept on purpose)

Referenced only by generated docs (`docs/knowledge/KB/CODE_REFERENCE.md`, `PROJECT_INDEX.md`) or
dashboards, never by `app.js`, `drivers/`, `lib/`, `test/`, `tools/`, `scripts/`, workflows or hooks:
`lib/TuyaLevelControlCluster.js`, `lib/mesh/DriverConsequenceTiering.js`,
`lib/protocol/{BindingPersistence,BitmapMultiFieldParser,DPFragmentationHardening,OccupancySensingEnhancement,ScheduleDataEncoder}.js`,
`lib/registry/CapabilityMetadata.js`, `lib/utils/{CapabilityMigrator,RejoinDetector}.js` (1831 LOC).
Not deleted: anti-purge and KB generators read them; decide per file in Wave 3.

## 7. Comparison with reference projects

- Athom `homey-zigbeedriver`: one `ZigBeeDevice` base + capability helpers
  (`registerCapability` with cluster maps). Our `TuyaZigbeeDevice` adds EF00 + compensation;
  keep it an orchestrator and push logic into composable helpers (the Athom style), not more inheritance.
- Zigbee2MQTT `zigbee-herdsman-converters`: device = data (fingerprint + fz/tz converter list),
  converters are small pure modules in `src/converters/` and `src/lib/`. Target for our DP codecs and
  per-model tables (`zclEnergyDivisors`, divisor maps): data in `data/ssot`, logic in pure modules.
- ZHA quirks: one quirk file per model overriding clusters. Our analogue is `lib/quirks/` + profiles;
  per-couple behaviour must stay keyed by exact manufacturerName + productId.
