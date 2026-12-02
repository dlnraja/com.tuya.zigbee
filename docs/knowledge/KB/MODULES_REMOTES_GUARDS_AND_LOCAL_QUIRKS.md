# Remotes, guards, flow helpers and Wi-Fi local quirks (P3471)

Hand-written notes (2026-12-02, Paris) for 30 `lib/` modules that `DOC_COVERAGE.md` listed as undocumented.
Each entry says what the module is for, the mechanism, and where it is used. Text in our own words; upstream
projects are credited where the module header credits them. See also [INDEX](INDEX.md) and
[Code reference](CODE_REFERENCE.md).

## Escape-hatch flow cards (`lib/altcontrol/`)

- `lib/altcontrol/AltControlCore.js` (P3380, forum 21313 #296): pure, I/O-free helpers behind the "escape hatch"
  cards. It validates and normalises raw DP values, raw ZCL frame fields and user "DP -> capability" rules, so a user
  with an unsupported Tuya device can read/write any DP from a flow without waiting for a new app version. Shared by
  the runtime cards and the tests.
- `lib/altcontrol/AltControlCards.js` (P3380): registers the cards built on that core: optional Tuya cloud
  tap-to-run scene, raw DP send, raw ZCL send, raw DP trigger/condition, and the user DP map (`applyUserDpMap`) that
  turns an unknown DP into a normal capability. Additive (the existing `tuya_dp_*` cards are unchanged), inputs are
  validated, sends are rate-limited and nothing secret is logged.
- `lib/altcontrol/SocketMeteringFallback.js` (P3382, forum 21313 #291/#292): for devices of class `socket` only, the
  common Tuya plug metering DPs (18 current mA, 19 power 0.1 W, 20 voltage 0.1 V; layout known from Z2M tuya.ts and
  tuya-local smartplug) are applied when the driver has no own mapping for that DP and the value is physically
  plausible. The capability is added late (on the first real value), never at pairing.

## Scene remotes and buttons

- `lib/buttons/ZclTsnGate.js` (P3387): TS004x remotes send the Tuya 0xFD press on the onOff cluster; with no default
  response they often repeat the same frame (same ZCL transaction sequence number) up to ~1 s later, and every receive
  path then counted a second press. The gate remembers the last few TSNs per device and endpoint for a short time and
  drops a repeat before any listener sees it. Idea credited to Zigbee2MQTT (`hasAlreadyProcessedMessage`) and ZHA,
  reimplemented.
- `lib/buttons/SnappyCardPlan.js` (P3387): on the fast (fire-and-forget) button path, the preferred heuristic card and
  the declared card list could contain the same id, so one press fired the generic "button pressed" flow twice. The
  plan merges both lists and fires each card id at most once per press, keeping every card that used to fire.
- `lib/utils/PostRestartPressDedup.js` (P3384, forum 156967): some remotes send two single presses about 1 s apart,
  mostly on the first press after a restart. Inside a bounded post-restart window this adds a longer same-action
  debounce on top of the short `PressActionDedup` window; typed double/long/multi reports are never dropped.
- `lib/utils/scene-remote-classify.js` (P2235/P2237): one shared answer to "is this a sleepy scene remote or a button
  actuator?". Actuators (for example plug-style USB remotes) keep their onoff TX; sleepy remotes get no phantom onoff
  capability and no bind storms.

## Multi-gang endpoints and interview

- `lib/utils/interviewEndpoints.js`: a Homey interview always includes endpoint 242 (Green Power proxy). Counting all
  endpoint keys turned a TS0002 into a 3-gang and a TS0043 remote into a wall switch. These helpers count only real
  application endpoints and let the productId win over endpoint count.
- `lib/utils/endpointCapability.js`: strict endpoint -> capability mapping for multi-gang devices (EP1 -> `onoff`,
  EP2 -> `onoff.gang2`, ...). A report from EP2 can never land on the root `onoff`, endpoints out of range are
  dropped, and OnOff command names are matched as exact tokens (never a substring test such as "contains on").
- `lib/utils/ensureGangUiCapabilities.js` (P2397): older thin drivers declared `button.N` tiles but no
  `onoff.gangN`, so pressing "button 2" in Homey did nothing. This soft-adds the missing UI capabilities once per
  device (idempotent), never for scene remotes and never as duplicates on a parent with Homey sub-devices.

## Thermostats, valves and climate values

- `lib/thermostats/ZhtS01Map.js` (P3384, P3471): exact-couple core DP maps used by `wall_thermostat`. Moes ZHT-S01
  `_TZE284_rlytpmij|TS0601` uses DP1 on/off, DP117 room temperature /10, DP111 setpoint /10, DP39 child lock
  (Z2M moes.ts). Since P3471 the Tervix 119710 room thermostat `_TZE284_xr5yfele|TS0601` uses the same path with its
  own numbers: DP16 room temperature /10 and DP50 setpoint /10 (zigbee-herdsman-converters tuya.ts model 119710).
  Before P3471 the generic BHT map read its DP16 as the setpoint. `isZhtS01Couple` stays ZHT-S01-only (the radar
  driver class mapping depends on it); `isCoreMapCouple` / `dataPointsFor` cover both couples.
- `lib/utils/OnoffAndSetpointGuard.js` (P3384, forum 21313 #2820/#2763): registers an onoff listener whenever the
  capability exists, even if the DP map arrived late (fixes "Missing Capability Listener: onoff"), and adds
  `target_temperature` additively when a known setpoint DP is seen on a thermostat that only showed the room value.
- `lib/utils/TemperatureDivisorGuard.js` (P3384, forum 21313 #2782/#2786): Tuya often sends tenths (163 = 16.3 C).
  When a raw value is implausible as Celsius, it tries only divisors 1, 10 and 100, learns a divisor after three
  consistent samples, and never re-divides a value that is already in the plausible range.
- `lib/tuya/SiblingCrosstalkGuard.js` (P3396, diag ec7026a7): drops a climate reading that jumps far away from the
  device's own last value while matching a sibling on the same driver (three LCD sensors all showing the basement
  value). Per device, first sample and gradual changes always pass, never removes a capability.
- `lib/tuya/valvePosition.js`: Homey `valve_position` (SDK 12.2+) is 0-1 shown as %, while Tuya water valves
  (FrankEver DP101/DP102) report 0-100. Values are scaled so the tile is not left empty by a rejected/clamped write.
- `lib/tuya/applyMappedDp.js`: applies the internal and settings side effects of a resolved DP mapping and returns
  false when there is no capability to write, so callers never call `safeSetCapabilityValue(null)` (which upset the
  capability hot-swap logic).

## Device-specific profiles

- `lib/covers/slidingWindowPusher.js` (P3374): Moes ZC-LP01 `_TZ3210_5rta89nj|TS0601` and Nova EPJ-ZB
  `_TZ3210_emqmwtym|TS0601` sliding window pushers (Z2M moes.ts / tuya.ts, forum 156967 #101). The generic curtain map
  read DP102 as close time and DP104 as lux, which is wrong for this family; this profile maps their own DPs, locked on
  the exact couples.
- `lib/profiles/ZsSoil300TfProfile.js` (P3401, forum 140352 #2278/#2279): Excellux ZS-300TF / ZS-301Z soil sensor
  (`_TZE284_hdml1aav` and `_TZE2841000000_hdml1aav`, TS0601). The generic soil map misread DP102 (illuminance), DP107
  (temperature calibration) and DP111 (water warning), and unknown DPs 115/116 fell into the auto-temperature
  heuristic (0 / 0.1 C). The profile decodes the Z2M ZS-300TF layout (DP5 always tenths).

## Tuya Local (Wi-Fi) quirks (`lib/tuya-local/`, Tuya Local topic 154077)

- `lib/tuya-local/FanCourtesyQuirks.js` (P3384): two opt-in quirks for Mantra ceiling fans (protocol 3.5): switch the
  courtesy light back off (150 ms and 500 ms, late on-reports overridden for 30 s) when the user did not turn it on,
  and remember the direction while the fan is off so it is sent together with power on.
- `lib/tuya-local/FeederInitGuard.js` (P3384): a pet feeder must never dispense because the app restarted or
  reconnected. Feed DPs are not replayed by restore-on-reconnect, and feed writes are blocked in the short
  post-connect window unless the caller marks a real user action.
- `lib/tuya-local/PackedStructDP.js` (P3384): some heat pumps hide the setpoint in a packed "parameter group" DP
  (for example DP118 field 5). Generic decoder for packed big-endian int32 blocks with opt-in mapping; a write always
  starts from the last block the device sent and changes only the chosen field.
- `lib/tuya-local/SwitchDpRefresh.js` (P3384, Nedis WIFIPO120FWT): the UPDATEDPS refresh (cmd 18) must list
  measurement DPs only; naming the switch DP there broke local on/off. Switch state is read with DP_QUERY (cmd 10/16).
- `lib/tuya-local/TimerAsModeGuard.js` (P3384): a scent diffuser paired as a dehumidifier had its timer DP ("4h")
  bound as the mode. The guard rejects timer-like values as a mode binding (generic; the product id is a lead only).

## Start-up, memory and logging hygiene

- `lib/performance/BootTxGate.js` (P3389): after a Homey restart every device configures attribute reporting at the
  same time. During the first part of uptime the gate runs at most N of these calls at once in arrival order; a queued
  call waits at most a bounded time, and a slow (sleepy) call gives its slot away while it finishes. Nothing is dropped;
  after the window the original method runs directly.
- `lib/utils/json-load-note.js`: a small ring that records a call-site label and byte size of large JSON loads (never
  the payload or a home path), to explain OOM stacks that only show `JSON.parse` of a big string.
- `lib/utils/parse-trace.js`: writes fixed-token stderr breadcrumbs (id, sequence, bytes, ms, boot age, heap, rss)
  just before and after large app-owned `JSON.parse` calls, because a native V8 abort never reaches a catch block.
  It does not wrap `JSON.parse` globally and logs no payload, path or error text.
- `lib/utils/nativeTimer.js` (P3068): the one audited place in `lib/` that touches global timers. Device and app code
  must use `this.homey.setTimeout/setInterval` (cleared on destroy); code without a Homey instance (tests, module
  helpers) goes through here, resolved at call time so fake timers keep working.
- `lib/utils/mask-pii.js`: masks Homey ids, localized names and secret-looking strings in text before it is logged
  or put in a report.

## Flow remap helpers (`lib/flow-remap/`)

- `lib/flow-remap/OrphanDeviceMatcher.js`: finds likely "same physical device, new Homey device" pairs among this
  app's devices after a re-pair or driver move: IEEE address first, then the exact manufacturerName+productId couple.
  Never invents identifiers.
- `lib/flow-remap/FlowRemapPlanner.js`: pure preview/apply planner that replaces one device id with another in
  standard and advanced flow JSON, dry-run by default (idea from the Flow Converter app, credited in its constants).
