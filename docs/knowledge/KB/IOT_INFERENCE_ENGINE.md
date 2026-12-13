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

## Tests

test/critical/p3578-iot-inference-engine.test.js (dual runner, 30 tests).
