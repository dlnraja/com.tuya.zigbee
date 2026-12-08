# Digest automatique (P3048)

_Généré le 08/12/2026 17:37:03 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1681 | 9.0.1677 #3755 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.611 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.298 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on fix-p3537-soil-moisture-jump-validation (strict / node:test strict (P3057-3): no-log)
- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on fix-p3537-soil-moisture-jump-validation (test / Full suite on Node 22: no-log)
- 2026-12-08 16:35 UTC · fail · Autonomous review failed on fix-p3537-soil-moisture-jump-validation (critical tests / Full critical suite: no-log)
- 2026-12-08 16:35 UTC · fail · 🚦 PR Gate failed on fix-p3537-soil-moisture-jump-validation (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)
- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on fix-p3537-soil-moisture-jump-validation (test / Full suite on Node 22: no-log)
- 2026-12-08 16:35 UTC · fail · code-quality failed on fix-p3537-soil-moisture-jump-validation (Quality Checks / P3120 house-data guard (IEEE / Homey ids / room words, ratchet, counts only): no-log)
- 2026-12-08 16:35 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix-p3537-soil-moisture-jump-validation (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): no-log)
- 2026-12-08 16:35 UTC · fail · code-quality failed on master (Quality Checks / P3120 house-data guard (IEEE / Homey ids / room words, ratchet, counts only): no-log)
- 2026-12-08 16:35 UTC · fail · Autonomous review failed on master (critical tests / Full critical suite: no-log)
- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on master (test / Full suite on Node 22: no-log)
- 2026-12-08 16:35 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): no-log)
- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on fix-p3538-digest-selfcheck-stale-owner (test / Full suite on Node 22: no-log)
- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on fix-p3538-digest-selfcheck-stale-owner (test / Full suite on Node 22: no-log)
- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on fix-p3540-discovery-freeze-after-window (strict / node:test strict (P3057-3): no-log)
- 2026-12-08 16:35 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 48071986264 du 2026-12-08) : **20103** / 17000 (marge -3103) ; plus gros driver climate_sensor = 1456 / 1008 (marge -448)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833606 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : KB refresh (weekly) ×1
- Échecs répétés (même signature ≥ 2) : Node 22 runtime tests 5be26e541885 ×3, Node 22 runtime tests b8b4d0a704a7 ×3, Node 22 runtime tests 351d901e2c87 ×13, Node 22 runtime tests 57f650364735 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×4, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 510d21345cba ×8, Autonomous review 943a14060e21 ×2, Autonomous review 2a1553568063 ×2, Autonomous review 6b7f6cfbf7a6 ×7, 🚦 PR Gate a614dec56b7b ×5, code-quality 028c4e5e8331 ×5
- Watchdog : 70 workflows planifiés, 8 alerte(s)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 21 h (expected <= 18 h)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 4 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix-p3545-safe-auto-commit-cap-report (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 8 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix-p3537-soil-moisture-jump-validation (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 13 failures in 72 h: Node 22 runtime tests failed on fix-p3537-soil-moisture-jump-validation (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/pr-gate.yml` : 5 failures in 72 h: 🚦 PR Gate failed on fix-p3537-soil-moisture-jump-validation (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 7 failures in 72 h: Autonomous review failed on fix-p3537-soil-moisture-jump-validation (critical tests / Full critical suite: no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 5 failures in 72 h: Node 22 runtime tests failed on fix-p3537-soil-moisture-jump-validation (strict / node:test strict (P3057-3): no-log)
  - repeated-failure `.github/workflows/code-quality.yml` : 5 failures in 72 h: code-quality failed on fix-p3537-soil-moisture-jump-validation (Quality Checks / P3120 house-data guard (IEEE / Homey ids / room words, ratchet, counts only): no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

82 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

