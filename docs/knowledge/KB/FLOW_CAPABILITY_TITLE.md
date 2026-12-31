# Flow: per-device capability customisation (P3570 / P3572)

Idea source: Device Capabilities app by Arie J. Godschalk (github.com/Qluster-IT/nl.qluster-it.DeviceCapabilities, forum topic 43287).
That repo is GPL-3.0; this app is MIT, so everything here is a clean-room re-implementation on the public Homey SDK options: no code copied.

## Cards

| Card | Kind | What it does | Code |
|---|---|---|---|
| `capability_title_set` (P3570) | action | Rename [[capability]] of [[device]] to [[new_title]]; empty = original | `lib/flow/CapabilityTitleCards.js` |
| `capability_option_set` (P3572) | action | Set [[option]] (decimals 0-4, units, Insights on/off, Flow tag on/off) of [[capability]]; empty = original | `lib/flow/CapabilityOptionCards.js` |
| `capability_historical_value` (P2687, tokens P3572) | action | Value X minutes ago + tokens min, max, avg, samples, changes, seconds_since_change over those X minutes | `lib/flow/FeatureFlowCards.js`, `lib/flow/HistoryStats.js` |

Already present before (not duplicated): `app_started` trigger, `app_running` condition, `capability_value_changed_generic` (old/new value tokens),
`capability_value_delta/is/set` (P3065), `capability_value_sustained` / `capability_alarm_sustained` (P3490, the "has been for X min" idea),
`zone_capability_set`, `device_set_setting`, `device_silent_for`, Insights heal `lib/utils/HomeyCapabilityUx.js` (P2500/P2553), tile state `lib/ui/TileStateGuard.js` (P3130).

## setCapabilityOptions: merge or replace? (P3572 research)

- SDK reference (apps-sdk-v3.developer.homey.app/Device.html, Athom): `setCapabilityOptions(capabilityId, options)` sets the options of a capability; Athom warns that this call is costly and should be used sparingly. Nothing about merge/replace.
- Capabilities guide (apps.developer.homey.app/the-basics/devices/capabilities, Athom): `title`, `preventInsights`, `preventTag` apply to all capabilities; units/decimals to numbers.
- Athom's own Home Assistant app (github.com/athombv/io.home-assistant, `lib/HomeAssistant/HaUnitConverter.mts`): reads the whole options object, changes one key, writes the whole object back (read-modify-write); `lib/HomeAssistantDevice.mts` copies options by hand before remove/add (options are lost by a re-add).
- Forum topic 49400 (Robert Klep, 2021): `getCapabilityOptions` returns the options set in app.json (`capabilitiesOptions`) or programmatically, else `{}`.
- com.mova-dreame.mower (github.com/andiwirz, `drivers/mower/device.js`): restarts the device and rebuilds its Flow cards whenever capability options are set, so it compares with the persisted options first.
- Conclusion: no source proves whether a dropped key is cleared. So every write here is read-modify-write (`{...current, key}`), only when something differs, and every reset is VERIFIED by reading back: drop the key -> if still there (merge) write `null` -> if refused, title: a neutral id-based label (`defaultLabel`, e.g. "On/off 2"), booleans: the SDK default `false`. A stored original value is always restored directly. Tests model replace, merge and merge-refusing-null devices.

## Safety

- No capability id, device class or value changes: Apple Home / Siri mapping is untouched. Units are a label, the value is not converted.
- Limits: title 40 chars, units 12 chars, 32 customised capabilities per device, control characters stripped.
- Overrides live in the device store (`p3570_cap_titles`, `p3572_cap_opts`) and are re-applied in TuyaZigbeeDevice init only when the store has entries (zero cost otherwise), so a capability recycle (P2555/P3361) or a hot swap keeps them.
- `capability_option_set` decimals and units take precedence over the per-DP display rules of `lib/intelligence/CapabilityOptionsSync.js` (P3578). Writes from these two controls are serialised per device. Resetting the Flow option restores the active rule, or the original value when no rule applies; removing a rule keeps any active Flow choice. Delayed unit recycling also preserves Flow choices.
- `HomeyCapabilityUx` no longer forces Insights back on (or off) for a capability where the user chose Insights with `capability_option_set`.
- `capability_historical_value` no longer calls `homey.insights.getLogEntries` (not an SDK3 API; device logs need `homey:manager:api`); the in-memory ring was already the real source. With no history it now returns the current value instead of an empty string.

## Not taken from Device Capabilities (on purpose)

| Pattern | Reason |
|---|---|
| Control/listen to devices of other apps (`homey:manager:api`, homey-api) | Too broad a permission for a driver app, Athom review risk; our generic cards cover our own devices |
| 938 pre-declared custom capabilities (virtual devices with text/number/boolean/button fields) | Would break the P3243 manifest budget; virtual devices are out of scope for a Zigbee app |
| Remove + re-add a capability to refresh options | Loses Insights/Flow tokens for a moment; setCapabilityOptions alone works |
| Device warning set/clear actions | The app already uses setWarning for its own hints (8 places); a user warning would be overwritten both ways |
| HomeyScript, BetterLogic, Chronograph, flow search/export | Other apps' permissions / not device related |
| Changing enum values or min/max at runtime | Not capability options in SDK3 (forum topic 49400) |

Tests: `test/critical/p3570-capability-title-cards.test.js`, `test/critical/p3572-capability-options-history.test.js`, `test/critical/p3572-capability-options-sync.test.js`.
SSOT: `data/ssot/` only holds device couples / curated facts / thread digests; app-level Flow cards have no SSOT registry, this page is their reference.
