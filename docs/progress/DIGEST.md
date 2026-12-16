# Digest automatique (P3048)

_Généré le 16/12/2026 16:57:42 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1712 | 9.0.1712 #3787 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.635 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.319 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-16 15:56 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Hygiene ratchet (pins, Node 20 actions, node-version, timeouts, raw pushes): no-log)
- 2026-12-16 15:56 UTC · fail · 🛡️ Unified CI/CD Orchestrator failed on master (🔍 Universal Validation (SDK 3 Strict) / 🛡️ GitHub Actions & YAML Policy Gate: no-log)
- 2026-12-16 15:56 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check GitHub Actions policy: no-log)
- 2026-12-16 15:56 UTC · fail · 🔍 Validate Homey App failed on master (🔍 Validate / 🛡️ GitHub Actions & YAML Policy Gate: no-log)
- 2026-12-16 15:56 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
- 2026-12-16 15:56 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check GitHub Actions policy: no-log)
- 2026-12-16 15:56 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Hygiene ratchet (pins, Node 20 actions, node-version, timeouts, raw pushes): no-log)
- 2026-12-16 15:55 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check GitHub Actions policy: no-log)
- 2026-12-16 15:55 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Hygiene ratchet (pins, Node 20 actions, node-version, timeouts, raw pushes): no-log)
- 2026-12-16 15:55 UTC · fail · 🛡️ Unified CI/CD Orchestrator failed on master (🔍 Universal Validation (SDK 3 Strict) / 🛡️ GitHub Actions & YAML Policy Gate: no-log)
- 2026-12-16 15:55 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
- 2026-12-16 15:55 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check GitHub Actions policy: no-log)
- 2026-12-16 15:55 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Hygiene ratchet (pins, Node 20 actions, node-version, timeouts, raw pushes): no-log)
- 2026-12-16 15:55 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Hygiene ratchet (pins, Node 20 actions, node-version, timeouts, raw pushes): no-log)
- 2026-12-16 15:55 UTC · fail · 🛡️ Unified CI/CD Orchestrator failed on master (🔍 Universal Validation (SDK 3 Strict) / 🛡️ GitHub Actions & YAML Policy Gate: no-log)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 49819656336 du 2026-12-16) : **20111** / 17000 (marge -3111) ; plus gros driver climate_sensor = 2000 / 1008 (marge -992)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833420 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : Autonomous review ×1
- Échecs répétés (même signature ≥ 2) : 🚦 PR Gate a614dec56b7b ×5, 🚦 PR Gate 260836e66bca ×3, Autonomous review 2a1553568063 ×2, Autonomous review 0bbdd15454c8 ×3, Autonomous review 6b7f6cfbf7a6 ×7, Autonomous review 132d97f5e8f6 ×4, Autonomous review c1e1722576a0 ×3, 🛡️ Unified CI/CD Orchestrator 40c486732acf ×2, 🛡️ Unified CI/CD Orchestrator 7646881c10df ×8, Node 22 runtime tests 985eb7e70d8b ×4, Node 22 runtime tests 5be26e541885 ×7, Node 22 runtime tests 351d901e2c87 ×19, Node 22 runtime tests 57f650364735 ×14, Node 22 runtime tests b446e2740f9d ×9, Node 22 runtime tests b8b4d0a704a7 ×3, Node 22 runtime tests 4b363edeecc7 ×3, Homey App Validate (all levels) a3ea004b0cdf ×3, Homey App Validate (all levels) 6550a17c6241 ×2, 🔍 Validate Homey App fbcaabd6dba5 ×3, 🔍 Validate Homey App b92caa847afb ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×6, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 7cb53e213373 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×7, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) d424987f4dba ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c453e4d7c227 ×4, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 64478740eb3e ×6, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, 🔍 Syntax Check & SDK3 Validation edd7f9128ffe ×12, Platform Budget (P3026) eab905b90fc9 ×2, Secret scan (gitleaks) a2399599a5e6 ×2
- Watchdog : 71 workflows planifiés, 11 alerte(s)
  - stale `promote-live.yml` : no scheduled run for 9 h (expected <= 8 h)
  - stale `publish-hold-bisect.yml` : no scheduled run for 9 h (expected <= 8 h)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 6 failures in 72 h: Autonomous review failed on fix/p3607-gh778-master (critical tests / Full critical suite: no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 11 failures in 72 h: Node 22 runtime tests failed on fix/zg106z-illuminance-3011-p3620 (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/pr-gate.yml` : 4 failures in 72 h: 🚦 PR Gate failed on fix/zg106z-illuminance-3011-p3620 (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 6 failures in 72 h: Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
  - repeated-failure `.github/workflows/syntax-check.yml` : 12 failures in 72 h: 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check GitHub Actions policy: no-log)
  - repeated-failure `.github/workflows/unified-ci.yml` : 8 failures in 72 h: 🛡️ Unified CI/CD Orchestrator failed on master (🔍 Universal Validation (SDK 3 Strict) / 🛡️ GitHub Actions & YAML Policy Gate: no-log)
  - repeated-failure `.github/workflows/validate.yml` : 5 failures in 72 h: 🔍 Validate Homey App failed on master (🔍 Validate / 🛡️ GitHub Actions & YAML Policy Gate: no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 4 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/harvest-raw-push-p3025 (self-check / Push helper + hygiene + data gate tests: no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

138 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

