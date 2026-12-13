# IoT Inference Engine (P3578)

Local, deterministic "IoT intelligence" that deduces how unknown IAS zones, missing ZCL clusters,
unknown Tuya EF00 DPs and silent devices work - 100 % on Homey (SDK3), zero cloud, zero cost.
Requested in chat t1161u (engine) and t1162u (user feedback / type and range overrides).

## Files (lib/intelligence/, leaf layer)

| File | Role |
|------|------|
| constants.js | cluster ids, ZCL routes, IAS zone types, DP hypotheses, statistical DP priors |
| ClusterAutoInjector.js | runtime injection of clusters the interview missed (no cluster_unavailable NAK) |
| DpHypothesisClassifier.js | bounded DP stats + multi-signal scoring + apply decision |
| WakeupProbeScheduler.js | rate-limited probes flushed only on a wake frame |
| UserOverrides.js | override rules, precedence, validation, feedback, privacy-safe anonymizer |
| IotInferenceEngine.js | per-device orchestrator, store profile, diagnostics snapshot |
| InferenceApi.js | app API (settings page) |
| CapabilityOptionsSync.js | user min/max/step/decimals/units -> setCapabilityOptions (merged, restored) |
| index.js | attach / observeDp / applyUserOverride / onDeviceOverridesSetting |

Requires: only ./*, zigbee-clusters (Cluster.getCluster) and ../utils/BidirectionalButtonState
(handleFrame chain). No require from drivers/, no new cycle (P3576 guardrail).

## Integration points

- lib/tuya/TuyaZigbeeDevice.js constructor (P2935 onNodeInit wrap): attach() after the native init of
  EVERY Zigbee device (all Unified*Base, BaseUnifiedDevice, TuyaUnifiedDevice). Zero TX at attach.
  The coordinator IEEE getter is passed in (IEEEAddressManager), never logged.
- Same constructor: onSettings wrap parses the optional text setting iot_dp_overrides.
- lib/utils/UnknownDPLogger.js logUnknownDP(): every unmapped DP reaches observeDp().
- TuyaEF00Manager._applyDPValue, TuyaUnifiedDevice._handleDP, UnifiedSensorBase._handleDP: a user
  override for that DP wins over the driver mapping (no rule = path unchanged).
- api.js + .homeycompose/app.json: GET /iot-inference, POST /iot-inference/overrides,
  POST /iot-inference/feedback, GET /iot-inference/export. settings/index.html: "IoT inference" section.

## Pillar 1 - missing cluster injection

zigbee-clusters Endpoint.handleZCLFrame() throws cluster_unavailable for a server->client frame
whose cluster has no instance, and Endpoint.handleFrame() answers a Default Response with an error.
The interview only instantiates descriptor.inputClusters. The tap (wrapHandleFrame chain, tag
iot-inference-p3578) runs before zigbee-clusters: for a watched cluster (0x0001 0x0006 0x0008 0x0102
0x0201 0x0300 0x0400 0x0402 0x0405 0x0406 0x0500 0x0702 0x0B04 0xEF00) missing on an existing endpoint,
it creates new ClusterClass(endpoint) once (as the Endpoint constructor does), adds no-op handlers for
server->client commands, and wires attr.* events to capabilities the driver ALREADY declares
(measure_battery, onoff, dim, measure_temperature, measure_humidity, measure_luminance, alarm_motion,
target_temperature). Metering / electrical / windowCovering / colorControl are recommendation-only
(divisor and inversion are device specific). IAS: zoneStatus -> alarm by zoneType, then tamper /
battery; Zone Enroll Request answered; CIE write + Zone Enroll Response queued for the next wake.
Never Cluster.addCluster(), never binds. P3573 Zg204zRawFallback keeps ownership of ZG-204Z writes.
Injections persist in store and are restored at init.

Cross-checks: Zigbee2MQTT herdsman dispatches by cluster id without an interview gate;
ZHA quirks v2 add missing clusters with .adds(); deCONZ DDF items bind by cluster id; P3573.

## Pillar 2 - unknown DP classifier

weight = prior(1 + 2 x DP_PRIORS) x band (out of range = eliminated, typical x3, atypical x0.3)
x context (cap declared and empty x8, declared but fed by a confirmed source x1, absent x0.1)
x shape (energy counter monotonic over >= 5 samples x3, one decrease x0.05; voltage CV < 5 % x3).
posterior = weight / sum; confidence = posterior x min(1, n/3).
Apply only when: n >= 3, capability declared and unpopulated, summed capability confidence >= 0.80
(read-only caps) or >= 0.90 (controllable caps), and the chosen scale holds >= 75 % of that
capability's mass. Below: structured hypothesis log line (top 3 + confidence).
A contradicting value revokes an inferred mapping and blacklists it for the device.
Priors are statistical conventions (Z2M tuya.ts, ZHA tuya quirks, deCONZ DDF), never device identities.

## Pillar 3 - profile and diagnostics

Store iot_inference_profile_v1 = { v, clusters (<=16), dps (<=16), rejected (<=32) }.
getDiagnosticsSnapshot(): clusters, DP stats + top hypotheses, applied mappings, overrides, probes;
passed through the anonymizer (no IEEE, keys, emails, uuids).
Kill switch: device setting/store iot_inference_off, app setting iot_inference_disabled, env HOMEY_IOT_INFERENCE=0.

## Pillar 4 - wake-up probes

ias_enroll, read_zoneStatus, read_occupancy, read_battery, tuya_dataQuery (only after real EF00 frames,
never on IAS-only sensors). <= 2 per wake, >= 30 s between flushes, per-key backoff 10 min x 2^n
(cap 24 h), <= 4 attempts, queue <= 8.

## User overrides and feedback (t1162u)

Rule: { dp, capability, datatype (raw/bool/value/string/enum/bitmap), divisor, multiplier, offset,
min, max, invert, map, disabled }. Precedence: device setting > device store > app devices[id] >
app models["mfr|pid"] > models["*|pid"] > driver profile > inference. Invalid rules are rejected
with a reason. Out-of-range values under a rule are dropped. Feedback: confirm (user_confirmed, never
auto-revoked), reject (blacklist), correct (becomes a device rule). App settings keys:
iot_inference_overrides_v1, iot_inference_feedback_v1 (<= 200 entries). Export bundle is anonymized.
No manifest setting was added to the 479 drivers (app.json budget 3,229,468 bytes); a driver may
declare a text setting iot_dp_overrides (default "") and it is parsed automatically.

## Cross-research (t1163u) - sources and what was taken

| Source (URL, author) | Mechanism | Used in P3578 |
|---|---|---|
| https://apps.developer.homey.app/the-basics/devices/capabilities and https://apps-sdk-v3.developer.homey.app/Device.html (Athom) | capability options min/max/step/decimals/units/title are per device; Device#setCapabilityOptions / getCapabilityOptions change them at runtime; driver settings (min/max/type) are static manifest data | CapabilityOptionsSync: user min/max/step/decimals/units also update the capability slider/tile; merged, diff-only writes; originals restored |
| https://community.homey.app/t/is-it-possible-to-set-the-custom-capability-max-value-dynamically-from-the-driver/74102 and https://community.homey.app/t/getcapabilityoptions-how-does-it-work/49400 (Homey developers forum, incl. Fredric_Georgsson) | runtime max of a capability via setCapabilityOptions; getCapabilityOptions read-back | read-back before write, re-apply at init |
| Device Capabilities app, Arie J. Godschalk (github.com/Qluster-IT/nl.qluster-it.DeviceCapabilities, forum topic 43287), already reused clean-room by P3572 | per-device capability options edited by the user, compare-then-write, keep other options | same merge semantics; no code copied (GPL vs MIT) |
| https://github.com/w35l3y/EdgeDrivers/tree/main/personal-tuya-devices (w35l3y, SmartThings Edge "Personal Tuya Devices - Generic EF00", community.smartthings.com/t/255270) | user enters DP number + data type + rate/divisor + range in device settings for unknown EF00 devices | override rule schema { dp, capability, datatype, divisor, multiplier, offset, min, max } editable per device or per model |
| https://github.com/Koenkk/zigbee-herdsman-converters src/lib/generateDefinition.ts + src/lib/modernExtend.ts (Koen Kanters / Koenkk) | unsupported device -> definition generated from its ZCL input clusters (cluster -> feature extend) | ZCL_ROUTES cluster -> capability for injected clusters (temperature, humidity, illuminance, occupancy, battery, onOff, level, thermostat) |
| https://github.com/zigpy/zha-device-handlers zhaquirks/tuya/builder (TuyaQuirkBuilder, PR #3417 by prairiesnpr) | declarative .tuya_dp(dp_id, attribute, converter) + .adds(cluster) for missing clusters | DP rule = dp + converter (divisor/multiplier/map); cluster injection idea (.adds) |
| https://github.com/kkossev/Hubitat Tuya Multi Sensor 4 In 1 (Krassimir Kossev) | device profiles + "setPar" preference writes + users report results that update profiles | feedback confirm/reject/correct + anonymized export bundle for GitHub/forum |
| deCONZ DDF (dresden-elektronik, github.com/dresden-elektronik/deconz-rest-plugin devices/*.json) | items bound by cluster id / Tuya DP with parse/write expressions | same per-DP parse expression model (divisor/offset/map) |

## Tests

test/critical/p3578-iot-inference-engine.test.js (dual runner).


## v2 - P3581 Local IoT AI / self-learning inference (t1168u)

New modules (lib/intelligence/, still a leaf layer; extra require only of the shipped data file
../zigbee/data/unknown-dp-catalog.json):

| File | Role |
|------|------|
| CatalogSimilarityMatcher.js | weighted-Jaccard + type/range match of the observed DP signature against the 603 catalogue profiles (1304 couples); sibling vote per DP (cap, scale, p) |
| BayesianEvidenceFuser.js | naive-Bayes log-odds fusion: classifier posterior x catalogue LR x physics LR x model-level user LR, softmax-calibrated, reasons[] + evidenceSources[] |
| IncoherenceGuard.js | 60 s passive window after a real attach, sentinel/NaN/out-of-physics quarantine (2 bad -> masked, 3 good -> auto-unmask), ZCL vs EF00 cross-source check (non-ZCL source masked), phantom-EF00 (raw EF00 on a node without EF00 in its interview -> threshold 0.90), sticky user mask/unmask |

Decision (engine observeDp): user rule > learned (masked if quarantined, revoked if contradicting,
user_confirmed never revoked) > fused hypothesis. Apply when the capability is declared and empty,
n >= 3 (n >= 2 when siblings or a model-level user prior agree), fused capability mass x
min(1, n/minN) >= 0.80 read-only / 0.90 controllable or phantom, chosen scale >= 75 % of its
capability, candidate within physics, and outside the passive window.
Model-level priors: confirm / reject feedback is stored in app setting iot_inference_model_priors_v1
keyed "manufacturerName|productId" (<= 200 models, <= 32 DPs, <= 8 entries) and used as LR x20 / x0.02
for every device of the same model. Matching is never keyed on manufacturerName alone.
New API: POST /iot-inference/quarantine { deviceId, channel, action mask|unmask|auto }. Feedback accepts
provision:true (user-initiated addCapability, measure_/meter_/alarm_ only). Export is now an anonymized
"iot-community-profile" v2 (snapshots, model priors, feedback; no IEEE / MAC / IP / key / email / ids).
Settings page: quarantined channels, sibling profiles, passive flag, mask/unmask buttons, provision box.
Existing IAS / ZCL / DP detection paths are untouched: the guard only gates the inference writes.

### v2 research matrix

| Source (URL, author) | Mechanism | Adopted / rejected |
|---|---|---|
| https://github.com/make-all/tuya-local custom_components/tuya_local/helpers/device_config.py (Jason Rumney / make-all) | match_quality() = % of device DPs explained by a config; _typematch() rejects type mismatch; util/best_match.py ranks configs | ADOPTED as weighted Jaccard + type/range compatibility; REJECTED product-id short-cut (we never trust ids alone) |
| https://github.com/rospogrigio/localtuya (rospogrigio) + wiki HOWTO get a DPs dump; https://xzetsubou.github.io/hass-localtuya/auto_configure/ (xZetsubou fork) | DP dump then user maps entities; fork auto-configures from cloud templates | ADOPTED user mapping per DP (override rules); REJECTED cloud auto-import (100 % local) |
| https://github.com/Koenkk/zigbee-herdsman-converters src/lib/generateDefinition.ts (Koen Kanters) | cluster list -> ExtendGenerator (msTemperatureMeasurement -> m.temperature ...) for unsupported devices | ADOPTED cluster -> capability routes for injected clusters (P3578) |
| https://github.com/Koenkk/zigbee-herdsman-converters src/lib/tuya.ts + commit 4717a6c (Koenkk) | unknown DP logged ("NOT RECOGNIZED DP"), never guessed | ADOPTED below-threshold hypotheses are logged, not written |
| https://github.com/zigpy/zha-device-handlers zhaquirks/tuya/builder (TuyaQuirkBuilder, PR #3417 prairiesnpr) | declarative tuya_dp(dp, attribute, converter), adds(cluster) | ADOPTED rule = dp + converter; REJECTED code generation |
| https://github.com/zigpy/zha/pull/1103 and https://github.com/home-assistant/core/pull/42282 (zigpy / HA contributors) | send IAS Zone Enroll Response even when the CIE write fails; pro-active enroll response | ADOPTED in P3578 enroll probe (CIE write failure does not stop the enroll response) |
| https://dresden-elektronik.github.io/deconz-dev-doc/modules/ddf/ + DDF cheat sheet wiki (dresden-elektronik) | per item read/parse/write functions with defaults and fallbacks | ADOPTED per-DP parse model (divisor/offset/map); REJECTED JS eval expressions |
| https://github.com/w35l3y/EdgeDrivers personal-tuya-devices (w35l3y) README "configure for similarity" | pick the closest predefined profile, then per-DP settings (type, rate, range) without re-pair | ADOPTED sibling profile matching + per-device/model rules without re-pair |
| https://github.com/kkossev/Hubitat (Krassimir Kossev) Tuya Multi Sensor 4 In 1 / T-H-I LCD drivers | device profiles, implausible-value filtering, user reports refine profiles | ADOPTED passive window + out-of-physics quarantine + feedback -> model priors |
| https://apps-sdk-v3.developer.homey.app/Device.html (Athom) | addCapability / removeCapability are "expensive"; setCapabilityOptions per device | ADOPTED provisioning only on explicit user confirm, read-only caps only; never removeCapability |
| Naive Bayes / log-odds evidence fusion (standard method, e.g. Pearl, Probabilistic Reasoning in Intelligent Systems, 1988) | independent channels add log-likelihood ratios | ADOPTED with capped LRs (0.02..20) |

### v2 tests
test/critical/p3581-iot-ai-v2.test.js (18 dual-runner tests) + p3578 (32). Two p3578 fixtures were
adapted: the raw-EF00 replay passes passiveMs 0, and the energy-plug fixture uses physically coherent
fed values (P = V x I) because the fuser now checks it.
