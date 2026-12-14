# Digest automatique (P3048)

_Généré le 14/12/2026 23:22:46 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1704 | 9.0.1704 #3779 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.629 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.311 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-14 22:21 UTC · transient · Node 22 runtime tests failed on bastien-home (test / node:test strict (P3057-3): socket hang up)
- 2026-12-14 22:21 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on bastien-home (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)
- 2026-12-14 22:21 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on bastien-home (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)
- 2026-12-13 19:51 UTC · fail · 🚀 Publish Stable to Test failed on stable-v5 (Publish to Draft / Re-upload when Athom processing fails (fresh higher version): unknown)
- 2026-12-13 19:51 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): code-or-test)
- 2026-12-13 19:51 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): code-or-test)
- 2026-12-13 19:51 UTC · fail · Node 22 runtime tests failed on stable-v5 (test / node:test strict (P3057-3): code-or-test)
- 2026-12-13 19:51 UTC · fail · Secret scan (gitleaks) failed on stable-v5 (gitleaks / Scan pushed commits: unknown)
- 2026-12-13 19:51 UTC · fail · Secret scan (gitleaks) failed on bastien-home (gitleaks / Scan pushed commits: unknown)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 49372600354 du 2026-12-14) : **20103** / 17000 (marge -3103) ; plus gros driver climate_sensor = 1432 / 1008 (marge -424)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833314 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : Autonomous review ×1
- Échecs répétés (même signature ≥ 2) : Node 22 runtime tests 5be26e541885 ×9, Node 22 runtime tests 351d901e2c87 ×21, Node 22 runtime tests 57f650364735 ×13, Node 22 runtime tests 985eb7e70d8b ×4, Node 22 runtime tests b446e2740f9d ×9, Node 22 runtime tests b8b4d0a704a7 ×3, Node 22 runtime tests 4b363edeecc7 ×3, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×11, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 510d21345cba ×8, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 7cb53e213373 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) d424987f4dba ×2, Autonomous review 2a1553568063 ×3, Autonomous review 0bbdd15454c8 ×3, Autonomous review 6b7f6cfbf7a6 ×8, Autonomous review 132d97f5e8f6 ×2, Autonomous review c1e1722576a0 ×3, 🚦 PR Gate a614dec56b7b ×6, 🚦 PR Gate 260836e66bca ×3, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, 🔍 Validate Homey App fbcaabd6dba5 ×3, Homey App Validate (all levels) 5477c5450065 ×2, Homey App Validate (all levels) a3ea004b0cdf ×2, Homey App Validate (all levels) 6550a17c6241 ×2, 🛡️ Unified CI/CD Orchestrator 08bbaf3b315f ×2, 🛡️ Unified CI/CD Orchestrator 40c486732acf ×2, code-quality 028c4e5e8331 ×5, Secret scan (gitleaks) a2399599a5e6 ×2
- Watchdog : 70 workflows planifiés, 2 alerte(s)
  - stale `auto-enrich-closed-loop.yml` : no scheduled run for 19 h (expected <= 18 h)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 25 h (expected <= 18 h)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

23 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

