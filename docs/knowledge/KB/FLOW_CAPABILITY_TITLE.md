# Flow: rename a capability (P3570)

Card: action `capability_title_set` - "Rename [[capability]] of [[device]] to [[new_title]]" (en/fr/nl/de).

- Works on every capability of every device of the app, including sub-capabilities (onoff.gang2, measure_power.l1) and custom ones (tuya_dp_raw ...).
- Uses only the Homey SDK capability option `title` (Device#setCapabilityOptions), merged with the current options (units, decimals, uiState, preventInsights stay).
- Empty name = restore the title the capability had before the first rename (or the system default).
- Idempotent (no write when already right), 40 chars max, control chars stripped, 32 overrides per device.
- Overrides are kept in the device store `p3570_cap_titles` and re-applied at init by TuyaZigbeeDevice (only when the store has entries), so a capability remove/add recycle (P2555/P3361) or a hot swap does not lose them.
- The capability id, device class, values, listeners, Insights and Apple Home / Siri mapping do not change.

Idea: Device Capabilities app by Arie J. Godschalk (github.com/Qluster-IT/nl.qluster-it.DeviceCapabilities, forum topic 43287, action `virtualdevice_update_capability_name`). That repo is GPL-3.0; this app is MIT, so this is a clean-room re-implementation: no code copied.

Not taken from Device Capabilities (on purpose):
- Cross-app device control through the Web API (`homey:manager:api` permission): too broad a permission for a driver app; our P3065 generic cards (capability_value_set/is/delta, zone_capability_set) already cover our own devices.
- Pre-declared pools of hundreds of custom capabilities (its app.json declares 938): would break the P3243 manifest budget.
- Removing and re-adding a capability to refresh options: loses Insights history and Flow tokens for a moment; setCapabilityOptions alone is enough on SDK3.
- HomeyScript / BetterLogic / Chronograph integrations: other apps' permissions, not relevant to a Zigbee driver app.

Files: lib/flow/CapabilityTitleCards.js, .homeycompose/flow/actions/capability_title_set.json, app.json, lib/flow/FeatureFlowCards.js, lib/tuya/TuyaZigbeeDevice.js, test/critical/p3570-capability-title-cards.test.js.
