# Routine feed (generated 2026-12-29T19:00:01.960Z, run 52591322654, hash 32e9fcf5b105)
Public data only. Read this first; collect nothing the feed already holds. Source: https://github.com/dlnraja/com.tuya.zigbee/actions/runs/52591322654

## CI (latest run per workflow; red only)
- master: tip 022fefa841 by github-actions[bot] at 2026-12-29T15:57:22.000Z; in progress 2; red 1; fresh non-automation commit <2h: no
  - RED Secret scan (gitleaks) run 52501110229 @a4a9947cd9
  - commit c598ce4bfa github-actions[bot] 2026-12-29T13:46:15.000Z: chore(resilience): inventory + critical-first audit [skip ci]
- stable-v5: tip 8fca1119ff by github-actions[bot] at 2026-12-29T13:31:01.000Z; in progress 0; red 0; fresh non-automation commit <2h: no
- bastien-home: tip f05097700d by github-actions[bot] at 2026-12-29T13:31:25.000Z; in progress 0; red 0; fresh non-automation commit <2h: no

## Publish: master Auto-Publish runs 24h 11 (success 10, other publish runs 10), Test write-backs 24h 0, in progress 0, slot free
- 2026-12-29T14:40:20.000Z ?? Auto-Fix + Publish Pipeline master schedule by dlnraja: success (run 52543632948)
- 2026-12-29T11:58:45.000Z Publish Zigbee Bastien bastien-home workflow_dispatch by github-actions[bot]: success (run 52515713737)
- 2026-12-29T11:58:44.000Z ?? Publish Stable to Test stable-v5 workflow_dispatch by github-actions[bot]: success (run 52515709149)
- 2026-12-29T10:55:53.000Z Publish Zigbee Bastien bastien-home push by dlnraja: success (run 52505540069)
- 2026-12-29T10:44:52.000Z ?? Auto-Fix + Publish Pipeline stable-v5 push by dlnraja: success (run 52503775694)
- 2026-12-29T10:44:52.000Z ?? Publish Stable to Test stable-v5 push by dlnraja: success (run 52503775752)
- 2026-12-29T10:28:25.000Z Auto-Publish on Push master push by dlnraja: success (run 52501110041)
- 2026-12-29T10:28:25.000Z ?? Auto-Fix + Publish Pipeline master push by dlnraja: success (run 52501110125)
- 2026-12-29T09:37:38.000Z Publish Zigbee Bastien bastien-home push by dlnraja: success (run 52492798949)
- 2026-12-29T09:27:29.000Z ?? Auto-Fix + Publish Pipeline stable-v5 push by dlnraja: success (run 52491137094)

## GitHub (since 2026-12-29T13:48:30.068Z)
- open PRs 0: none
- issue #850 upd open by gorper: Bug report - [ TS601 do not report properly]
- comment on #850 by gorper 2026-12-29T15:35:50.000Z ids TS601

## Forum 140352: highest #2395, previous feed #2395, new 0; last 8 below (NEW = past the previous feed)
- #2388 Seba 2026-12-28T12:13:11.639Z
- #2389 Seba 2026-12-28T12:35:15.929Z
- #2390 Victor_Bicknese 2026-12-28T12:36:00.229Z
- #2391 Seba 2026-12-28T16:56:40.655Z ids _TZ3000_mmgw5laj TS0042
- #2392 Peter_van_Werkhoven 2026-12-28T17:38:02.715Z ids ZG-204ZV img6
- #2393 Seba 2026-12-28T22:15:56.171Z
- #2394 dlnraja 2026-12-29T07:53:07.765Z ids _TZE200_khzbklyh TS0042 TS130F TS0601 ZG-302ZM ZG-204ZV
- #2395 Peter_van_Werkhoven 2026-12-29T08:48:49.411Z img6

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
