# Digest automatique (P3048)

_Généré le 29/12/2026 14:29:27 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1772 | 9.0.1772 #3845 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.671 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.355 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-29 13:27 UTC · fail · Node 22 runtime tests failed on fix/lot-20261228-marcos-wifi-curtain-crash (strict / node:test strict (P3057-3): no-log)
- 2026-12-29 13:27 UTC · fail · Node 22 runtime tests failed on fix/lot-20261228-marcos-wifi-curtain-crash (strict / node:test strict (P3057-3): no-log)
- 2026-12-29 13:27 UTC · fail · Autonomous review failed on master (critical tests / Full critical suite: no-log)
- 2026-12-29 13:27 UTC · fail · Node 22 runtime tests failed on master (test / Full suite on Node 22: no-log)
- 2026-12-29 13:27 UTC · fail · Autonomous review failed on master (critical tests / Full critical suite: no-log)
- 2026-12-29 13:27 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
- 2026-12-29 13:27 UTC · fail · 🚀 Publish Stable to Test failed on stable-v5 (Promote to Test / Athom final state gate (red unless Test): no-log)
- 2026-12-29 13:27 UTC · fail · Publish Zigbee Bastien failed on bastien-home (Publish Bastien house app / Athom final state gate (red unless Test): no-log)
- 2026-12-29 13:27 UTC · transient · Autonomous review failed on master (critical tests / Full critical suite: econnreset)
- 2026-12-29 13:27 UTC · transient · 🚀 Publish Stable to Test failed on stable-v5 (Promote to Test / Athom final state gate (red unless Test): econnreset)
- 2026-12-29 13:27 UTC · transient · Publish Zigbee Bastien failed on bastien-home (Publish Bastien house app / Publish Bastien draft → Test: learned:Process completed with exit code)
- 2026-12-29 13:27 UTC · transient · 🚀 Publish Stable to Test failed on stable-v5 (Publish to Draft / Publish to Draft: learned:Process completed with exit code)
- 2026-12-29 13:27 UTC · transient · Auto-Publish on Push failed on master (Validate & Auto-Publish to Homey App Store / Publish to Homey App Store: learned:Process completed with exit code)
- 2026-12-29 13:27 UTC · transient · 🚀 Publish Stable to Test failed on stable-v5 (Publish to Draft / Publish to Draft: learned:Process completed with exit code)
- 2026-12-29 13:27 UTC · transient · Publish Zigbee Bastien failed on bastien-home (Publish Bastien house app / Publish Bastien draft → Test: learned:Process completed with exit code)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 52501110168 du 2026-12-29) : **20114** / 17000 (marge -3114) ; plus gros driver climate_sensor = 1998 / 1008 (marge -990)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 843568 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : aucun
- Échecs répétés (même signature ≥ 2) : Autonomous review 6b7f6cfbf7a6 ×4, Node 22 runtime tests 57f650364735 ×5, Node 22 runtime tests 351d901e2c87 ×2
- Watchdog : 72 workflows planifiés, 3 alerte(s)
  - stale `publish-hold-bisect.yml` : no scheduled run for 9 h (expected <= 8 h)
  - repeated-failure `.github/workflows/node22-tests.yml` : 5 failures in 72 h: Node 22 runtime tests failed on fix/lot-20261228-marcos-wifi-curtain-crash (strict / node:test strict (P3057-3): no-log)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 4 failures in 72 h: Autonomous review failed on master (critical tests / Full critical suite: no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

75 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

