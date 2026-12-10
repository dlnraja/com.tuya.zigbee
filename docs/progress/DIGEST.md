# Digest automatique (P3048)

_Généré le 10/12/2026 21:48:15 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1691 | 9.0.1677 #3755 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.616 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.300 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-10 20:46 UTC · fail · Platform Budget (P3026) failed on master (budget / Build + prepare payload (local only, no upload): no-log)
- 2026-12-10 20:46 UTC · fail · Auto-Publish on Push failed on master (Validate & Auto-Publish to Homey App Store / Publish to Homey App Store: no-log)
- 2026-12-10 20:46 UTC · transient · Node 22 runtime tests failed on p3548-aprm04005-r6 (test / Full suite on Node 22: socket hang up)
- 2026-12-10 20:46 UTC · fail · Autonomous review failed on fix/stable-p3556-p3557-ceiling-trial (critical tests / Tests that mention the touched drivers: unknown)
- 2026-12-10 20:46 UTC · fail · Autonomous review failed on fix/bastien-p3556-p3557-port (critical tests / Tests that mention the touched drivers: unknown)
- 2026-12-10 20:46 UTC · fail · Node 22 runtime tests failed on feat/bastien-upstream-source (test / Full suite on Node 22: code-or-test)
- 2026-12-10 20:46 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on feat/bastien-upstream-source (self-check / Report ratchet (about headers, no pasted third-party text, report shape — may only shrink): code-or-test)
- 2026-12-10 20:46 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on feat/bastien-upstream-source (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)
- 2026-12-10 20:46 UTC · fail · Node 22 runtime tests failed on feat/bastien-upstream-source (test / Full suite on Node 22: code-or-test)
- 2026-12-10 20:46 UTC · fail · Autonomous review failed on feat/bastien-upstream-source (critical tests / Tests that mention the touched drivers: code-or-test)
- 2026-12-10 20:46 UTC · fail · Autonomous review failed on feat/bastien-upstream-source (critical tests / Full critical suite: code-or-test)
- 2026-12-10 20:46 UTC · fail · Node 22 runtime tests failed on feat/bastien-upstream-source (test / Full suite on Node 22: code-or-test)
- 2026-12-10 20:46 UTC · fail · Node 22 runtime tests failed on feat/bastien-upstream-source (test / Full suite on Node 22: code-or-test)
- 2026-12-10 20:46 UTC · fail · Node 22 runtime tests failed on bastien-home (test / Full suite on Node 22: code-or-test)
- 2026-12-10 20:45 UTC · fail · Node 22 runtime tests failed on chore/bastien-source-weekly-guard (test / Full suite on Node 22: code-or-test)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 48559905594 du 2026-12-10) : **20103** / 17000 (marge -3103) ; plus gros driver climate_sensor = 1472 / 1008 (marge -464)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833298 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : KB refresh (weekly) ×1
- Échecs répétés (même signature ≥ 2) : Autonomous review 943a14060e21 ×3, Autonomous review 2a1553568063 ×4, Autonomous review 0bbdd15454c8 ×3, Autonomous review 6b7f6cfbf7a6 ×8, Autonomous review 132d97f5e8f6 ×2, Autonomous review c1e1722576a0 ×3, Node 22 runtime tests 5be26e541885 ×7, Node 22 runtime tests 351d901e2c87 ×18, Node 22 runtime tests 57f650364735 ×12, Node 22 runtime tests 985eb7e70d8b ×3, Node 22 runtime tests b446e2740f9d ×8, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 510d21345cba ×8, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 7cb53e213373 ×5, 🚦 PR Gate a614dec56b7b ×6, 🚦 PR Gate 260836e66bca ×3, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, 🔍 Validate Homey App fbcaabd6dba5 ×3, Homey App Validate (all levels) 5477c5450065 ×2, Homey App Validate (all levels) a3ea004b0cdf ×2, Homey App Validate (all levels) 6550a17c6241 ×2, 🛡️ Unified CI/CD Orchestrator 08bbaf3b315f ×2, 🛡️ Unified CI/CD Orchestrator 40c486732acf ×2, code-quality 028c4e5e8331 ×5
- Watchdog : 70 workflows planifiés, 20 alerte(s)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 24 h (expected <= 18 h)
  - stale `gmail-diagnostics.yml` : no scheduled run for 19 h (expected <= 18 h)
  - stale `promote-live.yml` : no scheduled run for 16 h (expected <= 8 h)
  - repeated-failure `.github/workflows/node22-tests.yml` : 7 failures in 72 h: Node 22 runtime tests failed on p3548-aprm04005-r4 (strict / node:test strict (P3057-3): code-or-test)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 5 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on feat/bastien-upstream-source (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 3 failures in 72 h: Autonomous review failed on feat/bastien-upstream-source (critical tests / Full critical suite: code-or-test)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 3 failures in 72 h: Autonomous review failed on p3548-aprm04005-r4 (semantic review / Exact couples, weakened tests, identity: no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 8 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix-p3537-soil-moisture-jump-validation (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 18 failures in 72 h: Node 22 runtime tests failed on p3547-zg205za-exact-driver-r3 (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/pr-gate.yml` : 6 failures in 72 h: 🚦 PR Gate failed on fix-p3557-driver-mapping-memwarn-release (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

167 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

