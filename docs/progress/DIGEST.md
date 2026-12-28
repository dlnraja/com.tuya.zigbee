# Digest automatique (P3048)

_Généré le 28/12/2026 15:07:59 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1769 | 9.0.1769 #3843 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.667 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.354 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-28 14:06 UTC · fail · Autonomous review failed on stable-v5 (critical tests / Full critical suite: no-log)
- 2026-12-28 14:06 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check forbidden patterns (TITAN v5): no-log)
- 2026-12-28 14:06 UTC · fail · Autonomous review failed on bastien-home (critical tests / Full critical suite: no-log)
- 2026-12-28 14:06 UTC · fail · Node 22 runtime tests failed on fix/lot-20261228-marcos-wifi-curtain-crash (test / Full suite on Node 22: no-log)
- 2026-12-28 14:06 UTC · fail · Node 22 runtime tests failed on fix/lot-20261228-marcos-wifi-curtain-crash (strict / node:test strict (P3057-3): no-log)
- 2026-12-28 14:06 UTC · fail · 🔍 Validate Homey App failed on fix/lot-20261228-marcos-wifi-curtain-crash (🔍 Validate / 🛡️ P2487–P2490 complementary failover family: no-log)
- 2026-12-28 14:06 UTC · fail · 🛡️ Unified CI/CD Orchestrator failed on fix/lot-20261228-marcos-wifi-curtain-crash (🔍 Universal Validation (SDK 3 Strict) / 🧪 P2138 + Poll Control critical tests: no-log)
- 2026-12-28 14:06 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on fix/lot-20261228-marcos-wifi-curtain-crash (syntax-check / Check TITAN v5 lifecycle patterns: no-log)
- 2026-12-28 14:06 UTC · fail · 🚦 PR Gate failed on fix/lot-20261228-marcos-wifi-curtain-crash (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)
- 2026-12-28 14:06 UTC · fail · code-quality failed on fix/lot-20261228-marcos-wifi-curtain-crash (Quality Checks / P244x flow/knob + family gates: no-log)
- 2026-12-28 14:06 UTC · fail · Autonomous review failed on fix/lot-20261228-marcos-wifi-curtain-crash (critical tests / Tests that mention the touched drivers: no-log)
- 2026-12-28 14:06 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
- 2026-12-28 14:06 UTC · fail · Autonomous review failed on master (semantic review / Exact couples, weakened tests, identity: no-log)
- 2026-12-28 14:06 UTC · fail · 🛡️ Unified CI/CD Orchestrator failed on master (🔍 Universal Validation (SDK 3 Strict) / 🛡️ Sacred couple registry audit (P151): no-log)
- 2026-12-28 14:06 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Sacred couple registry audit (P151): no-log)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 52287317224 du 2026-12-28) : **20114** / 17000 (marge -3114) ; plus gros driver climate_sensor = 1998 / 1008 (marge -990)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 843560 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : aucun
- Échecs répétés (même signature ≥ 2) : Autonomous review 6b7f6cfbf7a6 ×2, Node 22 runtime tests 45f7614c69b1 ×2, Node 22 runtime tests 57f650364735 ×2
- Watchdog : 72 workflows planifiés, 1 alerte(s)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 19 h (expected <= 18 h)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

61 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

