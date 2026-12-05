# Sustained Flow triggers (P3490)

Two app-level trigger cards, one for every driver, event driven (no polling):

| Card id | Fires when | Arguments | Tokens |
|---|---|---|---|
| `capability_alarm_sustained` | an alarm / on-off value stayed `true` for N minutes | device, capability, minutes (0.5-1440), mode (`once` / `repeat`), interval (1-1440 min) | capability, seconds, count |
| `capability_value_sustained` | a numeric value stayed above / below a limit for N minutes | device, capability, direction, threshold, minutes, mode, interval | capability, value, seconds, count |

Mode `once` fires one time per episode (the value must clear before it can fire again). Mode `repeat` fires after
the first delay, then every `interval` minutes (never below 1 min) while the condition is still true.

Implementation: `lib/flow/SustainedValueCards.js`, fed by `FeatureFlowCards.triggerCapabilityChanged()`.
A timer exists only for a (device, capability, Flow arguments) that a Flow uses and whose condition is true; it is cleared
when the value leaves the condition, when the Flow is removed or edited, when the device is deleted
(`onDeviceListChanged`) and on app unload (`destroy`). The live value is re-read when a timer is due. Limits: 256 timers
app-wide, 16 per device, 1440 repeats per episode. After an app restart an already-true state is armed again by a
delayed seed (counting restarts from the restart).

Test: `test/critical/p3490-sustained-flow-cards.test.js`.

## How other projects do it
- Device Capabilities (Homey app, topic 43287; answers by Arie_J_Godschalk and SunBeech): its sustained-value cards have a mode that fires once per episode and a mode that keeps firing at the chosen interval while the condition holds; posts #1695 (explanation), #2271 (SunBeech) and #2272 (Arie_J_Godschalk, 29/09/2026): https://community.homey.app/t/app-pro-device-capabilities-enhance-the-capabilities-of-devices/43287/2272
- Homey built-in sustained-value cards (Homey Pro v12.5.2+, 2025): numeric greater-than / less-than for a number of seconds or minutes, fires once, no repeat mode: https://homey.app/en-ie/news/new-in-flow-sustained-values-and-multi-select/ ; limits discussed at https://community.homey.app/t/question-about-the-new-sustained-values-in-flows-feature/140847
- Home Assistant: triggers react at the moment of a change and not continuously (https://www.home-assistant.io/docs/automation/trigger/); the state trigger has a `for` duration whose timer restarts when the state changes (https://www.home-assistant.io/triggers/state/).
- Hubitat Rule Machine: the sticky "and stays" trigger option, Wait for Expression with a duration, Repeat While Expression; Hubitat staff advise a repeat of 1 to 5 minutes rather than seconds: https://docs2.hubitat.com/apps/rule-machine/rule-5-1 , https://community.hubitat.com/t/rule-machine-repeat-action/122524
