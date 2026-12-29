# Routine feed (generated 2026-12-29T13:48:30.068Z, run 52534052783, hash f1c3b91befd8)
Public data only. Read this first; collect nothing the feed already holds. Source: https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52534052783

## CI (latest run per workflow; red only)
- master: tip c598ce4bfa by github-actions[bot] at 2026-12-29T13:46:15.000Z; in progress 3; red 1; fresh non-automation commit <2h: YES
  - RED Secret scan (gitleaks) run 52501110229 @a4a9947cd9
  - commit c598ce4bfa github-actions[bot] 2026-12-29T13:46:15.000Z: chore(resilience): inventory + critical-first audit [skip ci]
  - commit a4a9947cd9 dlnraja 2026-12-29T10:09:07.000Z: fix(radar): use managed timers for ZG-204ZV recovery
  - commit b6d83d69a6 dlnraja 2026-12-29T10:08:40.000Z: fix(radar): P3728 recover HOBEIAN ZG-204ZV profile for paired devices (forum #2395)
  - commit 915c10da16 github-actions[bot] 2026-12-29T10:01:02.000Z: chore(sources): registry ingestion cursors + proposals [skip ci]
- stable-v5: tip 8fca1119ff by github-actions[bot] at 2026-12-29T13:31:01.000Z; in progress 0; red 0; fresh non-automation commit <2h: no
  - commit d29efd9434 dlnraja 2026-12-29T10:33:33.000Z: fix(radar): P3728 recover HOBEIAN ZG-204ZV profile for paired devices (forum #2395)
  - commit c72a60b996 dlnraja 2026-12-29T08:37:38.000Z: fix(water_leak_sensor): P3726 stabilize battery readings across ZCL and voltage paths
  - commit 45efbbb285 dlnraja 2026-12-29T08:18:17.000Z: docs(kb): P3725a document lib modules and gates on stable-v5 [skip ci]
- bastien-home: tip f05097700d by github-actions[bot] at 2026-12-29T13:31:25.000Z; in progress 0; red 0; fresh non-automation commit <2h: no
  - commit 539f454e51 dlnraja 2026-12-29T10:33:35.000Z: fix(radar): P3728 recover HOBEIAN ZG-204ZV profile for paired devices (forum #2395)
  - commit 95df1bdba5 dlnraja 2026-12-29T09:37:52.000Z: test(ci): P3727 widen P2359 Device Updates spawn budget, bound spawns with readable errors
  - commit 581a0de6c8 dlnraja 2026-12-29T08:40:32.000Z: fix(water_leak_sensor): P3726 stabilize battery readings across ZCL and voltage paths
  - commit bf31ebb683 dlnraja 2026-12-29T08:20:25.000Z: docs(kb): P3725b document lib modules and gates on bastien-home [skip ci]

## Publish: master Auto-Publish runs 24h 15 (success 14, other publish runs 14), Test write-backs 24h 0, in progress 0, slot free
- 2026-12-29T11:58:45.000Z Publish Zigbee Bastien bastien-home workflow_dispatch by github-actions[bot]: success (run 52515713737)
- 2026-12-29T11:58:44.000Z ?? Publish Stable to Test stable-v5 workflow_dispatch by github-actions[bot]: success (run 52515709149)
- 2026-12-29T10:55:53.000Z Publish Zigbee Bastien bastien-home push by dlnraja: success (run 52505540069)
- 2026-12-29T10:44:52.000Z ?? Auto-Fix + Publish Pipeline stable-v5 push by dlnraja: success (run 52503775694)
- 2026-12-29T10:44:52.000Z ?? Publish Stable to Test stable-v5 push by dlnraja: success (run 52503775752)
- 2026-12-29T10:28:25.000Z Auto-Publish on Push master push by dlnraja: success (run 52501110041)
- 2026-12-29T10:28:25.000Z ?? Auto-Fix + Publish Pipeline master push by dlnraja: success (run 52501110125)
- 2026-12-29T09:37:38.000Z Publish Zigbee Bastien bastien-home push by dlnraja: success (run 52492798949)
- 2026-12-29T09:27:29.000Z ?? Auto-Fix + Publish Pipeline stable-v5 push by dlnraja: success (run 52491137094)
- 2026-12-29T09:27:29.000Z ?? Publish Stable to Test stable-v5 push by dlnraja: success (run 52491137161)

## GitHub (since 2026-12-28T23:27:37.200Z)
- open PRs 0: none
- issue #860 upd closed by github-actions[bot]: Autonomy weekly digest
- comment on #860 by dlnraja (owner) 2026-12-29T01:38:29.000Z

## Forum 140352: highest #2395, previous feed #2393, new 2; last 8 below (NEW = past the previous feed)
- #2388 Seba 2026-12-28T12:13:11.639Z
- #2389 Seba 2026-12-28T12:35:15.929Z
- #2390 Victor_Bicknese 2026-12-28T12:36:00.229Z
- #2391 Seba 2026-12-28T16:56:40.655Z ids _TZ3000_mmgw5laj TS0042
- #2392 Peter_van_Werkhoven 2026-12-28T17:38:02.715Z ids ZG-204ZV img6
- #2393 Seba 2026-12-28T22:15:56.171Z
- #2394 NEW dlnraja 2026-12-29T07:53:07.765Z ids _TZE200_khzbklyh TS0042 TS130F TS0601 ZG-302ZM ZG-204ZV
- #2395 NEW Peter_van_Werkhoven 2026-12-29T08:48:49.411Z img6

## Athom builds
- com.dlnraja.tuya.zigbee.bastien: latest n/a; failed in list 0
- com.dlnraja.tuya.zigbee: latest n/a; failed in list 0
- com.dlnraja.tuya.zigbee.stable: latest n/a; failed in list 0

## Automation watchdog
- file written 2026-12-29T13:29:13.032Z; findings 3
- stale publish-hold-bisect.yml: no scheduled run for 9 h (expected <= 8 h)
- repeated-failure node22-tests.yml: 5 failures in 72 h: Node 22 runtime tests failed on [longsecret] (strict / node:test strict (P3057-3): no-log)
- repeated-failure autonomous-review.yml: 4 failures in 72 h: Autonomous review failed on master (critical tests / Full critical suite: no-log)
- personal-data guard (autonomy-watchdog run 52530600193 at 2026-12-29T13:27:19.000Z): stable-v5=success, bastien-home=success, master=success
