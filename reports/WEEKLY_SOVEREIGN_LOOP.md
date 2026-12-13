# Weekly Sovereign Loop

Generated: 2026-12-13T21:56:03.101Z
Version: **9.0.1699** · Branch: `master`

## Quota policy
- Cursor Automation = thin weekly brain (read report → bounded reliability fixes)
- GitHub Actions = dumps / gates / publish diag / Homey Test probe
- Forum = silent enrich only (no auto-post)
- master = Test/features · stable-v5 = reliability backports only

## Gates
- ✅ **antiBot** (exit 0)
- ✅ **bareZigbee** (exit 0)
- ✅ **doubleDivision** (exit 0)
- ✅ **voice** (exit 0)
- ❌ **dualClaim** (exit 1)
- ✅ **alignMfs** (exit 0)
- ✅ **heapJson** (exit 0)
- ✅ **maxCoverage** (exit 0)
- ✅ **batteryButton** (exit 0)
- ✅ **rulesMatrix** (exit 0)
- ✅ **userTriage** (exit 0)
- ✅ **moduleLoad** (exit 0)
- ✅ **workflowEstate** (exit 0)
- ✅ **firmwareUpdates** (exit 0)
- ✅ **wifiLocalFirst** (exit 0)

## Homey Test channel
- URL: https://homey.app/a/com.dlnraja.tuya.zigbee/test/
- HTTP: **200** OK

## Dispatches
- ❌ `mega-crawl.yml` — workflow not found
- ❌ `gmail-diagnostics.yml` — workflow not found
- ❌ `forum-poll.yml` — workflow not found
- ❌ `auto-bot-issue-triage.yml` — workflow not found
- ❌ `publish-diagnose.yml` — workflow not found
- ❌ `safe-sync-stable.yml` — workflow not found
- ❌ `self-improve.yml` — workflow not found

## Recent workflow runs
- [skipped] CI autofix (P3048, no AI) (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49169200159
- [skipped] CI autofix (P3048, no AI) (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49169086553
- [in_progress] code-quality (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973581
- [in_progress] Autonomous review (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973539
- [in_progress] Node 22 runtime tests (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973537
- [success] CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973529
- [in_progress] 🤖 Auto-Fix + Publish Pipeline (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973520
- [in_progress] 🚀 Publish Stable to Test (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973511
- [success] Doc Coverage (P3032) (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973510
- [success] Capability coherence audit (P3136) (`stable-v5`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973507

## Publish / validate related
- [in_progress] 🤖 Auto-Fix + Publish Pipeline — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973520
- [in_progress] 🚀 Publish Stable to Test — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973511
- [success] Homey App Validate (all levels) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/49168973488

## Open issues
- [#771](https://github.com/dlnraja/com.tuya.zigbee/issues/771) — about: switch, energy, request — `_TZ3000_lvhy15ix` `TS0003`
- [#767](https://github.com/dlnraja/com.tuya.zigbee/issues/767) — about: unclassified
- [#683](https://github.com/dlnraja/com.tuya.zigbee/issues/683) — about: pairing — `_TZE200_rhgsbacq` `TS0601`
- [#682](https://github.com/dlnraja/com.tuya.zigbee/issues/682) — about: unclassified
- [#632](https://github.com/dlnraja/com.tuya.zigbee/issues/632) — about: thermostat — `_TZE204_ltwbm23f` `TS0601`
- [#559](https://github.com/dlnraja/com.tuya.zigbee/issues/559) — about: unclassified
- [#557](https://github.com/dlnraja/com.tuya.zigbee/issues/557) — about: unclassified

## Open PRs
- none

## Cursor brain — do this week (max)
- **P1**: Human issues remain open — verify FP/runtime fixes silently; do not mass-close needs-maintainer.
  - [#771](https://github.com/dlnraja/com.tuya.zigbee/issues/771) — about: switch, energy, request — `_TZ3000_lvhy15ix` `TS0003` · [#767](https://github.com/dlnraja/com.tuya.zigbee/issues/767) — about: unclassified · [#683](https://github.com/dlnraja/com.tuya.zigbee/issues/683) — about: pairing — `_TZE200_rhgsbacq` `TS0601` · [#682](https://github.com/dlnraja/com.tuya.zigbee/issues/682) — about: unclassified · [#632](https://github.com/dlnraja/com.tuya.zigbee/issues/632) — about: thermostat — `_TZE204_ltwbm23f` `TS0601`
- **P0**: Local gates failing: dualClaim — fix before any publish.
- **P1**: Some workflow dispatches failed (check GH_PAT / workflow names): mega-crawl.yml, gmail-diagnostics.yml, forum-poll.yml, auto-bot-issue-triage.yml, publish-diagnose.yml, safe-sync-stable.yml, self-improve.yml

## Hard stops
- Do NOT paste unchecked AI to Homey forum
- Do NOT dump ambiguous FPs into generic_tuya
- Do NOT push feature managers to stable-v5
- Do NOT run mega crawls inside Cursor (dispatch GHA instead)
- Stop after ≤3 reliability commits or 1 PR
