# Weekly Sovereign Loop

Generated: 2026-12-27T13:37:04.870Z
Version: **9.0.1762** · Branch: `master`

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
- [in_progress] Weekly Sovereign Loop (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52116181527
- [success] Autonomous Verification (P37) (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52115460227
- [in_progress] Bastien Promote Upstream (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52114549344
- [success] Bastien diag auto-reply (P3110) (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52114334189
- [success] Upstream Thread Miner (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52113785771
- [success] 🤖 Auto-Fix + Publish Pipeline (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52110788002
- [success] 🔄 Auto-Enrich Closed Loop (P69) (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52110529904
- [success] Gmail Diagnostics Auto-Analysis (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52108403505
- [success] Batch Analyze & Respond (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52106210846
- [success] Athom build history (read-only) (`master`) — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52106074905

## Publish / validate related
- [success] 🤖 Auto-Fix + Publish Pipeline — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52110788002
- [success] Homey Store Peer Probe — https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52105584285

## Open issues
- [#850](https://github.com/dlnraja/com.tuya.zigbee/issues/850) — about: `TS601`
- [#848](https://github.com/dlnraja/com.tuya.zigbee/issues/848) — about: contact, request — `TS0203`
- [#844](https://github.com/dlnraja/com.tuya.zigbee/issues/844) — about: contact, pairing
- [#840](https://github.com/dlnraja/com.tuya.zigbee/issues/840) — about: cover, energy, battery
- [#771](https://github.com/dlnraja/com.tuya.zigbee/issues/771) — about: switch, energy, request — `_TZ3000_lvhy15ix` `TS0003`
- [#683](https://github.com/dlnraja/com.tuya.zigbee/issues/683) — about: pairing — `_TZE200_rhgsbacq` `TS0601`
- [#559](https://github.com/dlnraja/com.tuya.zigbee/issues/559) — about: unclassified
- [#557](https://github.com/dlnraja/com.tuya.zigbee/issues/557) — about: unclassified

## Open PRs
- none

## Cursor brain — do this week (max)
- **P1**: Human issues remain open — verify FP/runtime fixes silently; do not mass-close needs-maintainer.
  - [#850](https://github.com/dlnraja/com.tuya.zigbee/issues/850) — about: `TS601` · [#848](https://github.com/dlnraja/com.tuya.zigbee/issues/848) — about: contact, request — `TS0203` · [#844](https://github.com/dlnraja/com.tuya.zigbee/issues/844) — about: contact, pairing · [#840](https://github.com/dlnraja/com.tuya.zigbee/issues/840) — about: cover, energy, battery · [#771](https://github.com/dlnraja/com.tuya.zigbee/issues/771) — about: switch, energy, request — `_TZ3000_lvhy15ix` `TS0003` · [#683](https://github.com/dlnraja/com.tuya.zigbee/issues/683) — about: pairing — `_TZE200_rhgsbacq` `TS0601`
- **P0**: Local gates failing: dualClaim — fix before any publish.
- **P1**: Some workflow dispatches failed (check GH_PAT / workflow names): mega-crawl.yml, gmail-diagnostics.yml, forum-poll.yml, auto-bot-issue-triage.yml, publish-diagnose.yml, safe-sync-stable.yml, self-improve.yml

## Hard stops
- Do NOT paste unchecked AI to Homey forum
- Do NOT dump ambiguous FPs into generic_tuya
- Do NOT push feature managers to stable-v5
- Do NOT run mega crawls inside Cursor (dispatch GHA instead)
- Stop after ≤3 reliability commits or 1 PR
