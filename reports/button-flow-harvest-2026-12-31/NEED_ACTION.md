# Button Flow Harvest — NEED_ACTION

Generated: 2026-12-31T10:51:17.958Z

## Exempt (not button-flow scope)

- `ir_remote` — IR remote, 0 button triggers expected
- `wifi_ir_remote` — IR remote, 0 button triggers expected

## Known false positives (runtime OK)

CI harvest tries generic patterns first; `FlowCardHeuristics` + `ButtonDevice` resolve Ngang/hashed/socket cards at runtime.

- `button_emergency_sos` (button) — 3 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `button_wireless_1` (button) — 1 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_2` (button) — 2 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_3` (button) — 3 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_4` (button) — 4 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_4_ts0041` (button) — 4 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_6` (button) — 6 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_8` (button) — 8 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_fingerbot` (socket) — 2 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `button_wireless_plug` (socket) — 3 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `button_wireless_scene` (button) — 2 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_switch` (socket) — 6 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `button_wireless_usb` (socket) — 12 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_valve` (socket) — 12 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `button_wireless_wall` (button) — 2 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `remote_button_emergency_sos` (remote) — 4 CI-only misses; hashed Ngang cards — runtime ButtonDevice/FlowCardHeuristics resolves
- `remote_button_wireless` (button) — 6 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `remote_button_wireless_fingerbot` (socket) — 3 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `remote_button_wireless_plug` (socket) — 3 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `remote_button_wireless_scene` (button) — 12 CI-only misses; hashed Ngang cards — runtime ButtonDevice/FlowCardHeuristics resolves
- `remote_button_wireless_usb` (socket) — 3 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `remote_button_wireless_valve` (socket) — 12 CI-only misses; hashed Ngang cards — runtime ButtonDevice/FlowCardHeuristics resolves
- `remote_button_wireless_wall` (button) — 1 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `scene_switch_1` (button) — 1 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `scene_switch_2` (button) — 2 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `scene_switch_3` (button) — 3 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `scene_switch_4` (button) — 4 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `scene_switch_6` (button) — 6 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `scene_switch_6ch` (remote) — 6 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `scene_switch_wall` (button) — 6 CI-only misses; Ngang cards declared — CI tries generic patterns first; runtime resolves
- `smart_knob_rotary` (button) — 3 CI-only misses; socket hybrid — runtime PhysicalButtonMixin + switch_1gang/physical_on
- `smart_knob_zg101zd` (button) — 2 CI-only misses; optional press type not declared

## Open issues

### smart_knob_zg101zd (button, 7 triggers)
- **heuristic_miss** (medium) — 1 hits
  - gang 1 long: tried smart_knob_zg101zd_long_press, SMART_KNOB_ZG101ZD_LONG_PRESS, smart_knob_zg101zd_button_long_press, SMART_KNOB_ZG101ZD_BUTTON_LONG_PRESS
