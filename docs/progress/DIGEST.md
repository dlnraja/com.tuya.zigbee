# Digest automatique (P3048)

_Généré le 09/12/2026 19:53:54 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1686 | 9.0.1677 #3755 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.611 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.298 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-09 18:52 UTC · fail · Node 22 runtime tests failed on p3547-zg205za-exact-driver-r3 (test / Full suite on Node 22: no-log)
- 2026-12-09 18:52 UTC · fail · Node 22 runtime tests failed on p3547-zg205za-exact-driver-r4 (test / Full suite on Node 22: no-log)
- 2026-12-09 18:52 UTC · fail · Node 22 runtime tests failed on p3548-aprm04005-r4 (strict / node:test strict (P3057-3): no-log)
- 2026-12-09 18:52 UTC · fail · 🔍 Validate Homey App failed on p3547-zg205za-exact-driver-r4 (🔍 Validate / 🛡️ Spec 002 native-matrix gate (mandatory non-native + dual couples + init guard + legacy duals): no-log)
- 2026-12-09 18:52 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on p3547-zg205za-exact-driver-r4 (syntax-check / P2138 BSEED dimmer + Poll Control tests: no-log)
- 2026-12-09 18:52 UTC · fail · Autonomous review failed on p3547-zg205za-exact-driver-r4 (critical tests / Tests that mention the touched drivers: no-log)
- 2026-12-09 18:52 UTC · fail · 🚦 PR Gate failed on p3547-zg205za-exact-driver-r4 (🚦 Version + Sacred Couple + routing / 🛡️ Rules gates (shared) - anti-bot, P2138 sacred-couple matrix, P214 adaptation, Spec 002 native-matrix, flow titleFormatted: no-log)
- 2026-12-09 18:52 UTC · fail · 🛡️ Unified CI/CD Orchestrator failed on p3547-zg205za-exact-driver-r4 (🔍 Universal Validation (SDK 3 Strict) / 🏠 Homey Validate: no-log)
- 2026-12-09 18:52 UTC · fail · Homey App Validate (all levels) failed on p3547-zg205za-exact-driver-r4 (validate / homey app validate --level publish (blocking): no-log)
- 2026-12-09 18:52 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on p3547-zg205za-exact-driver-r4 (self-check / Driver signature duplicate gate (P3238 — new driver identical to an existing one is refused): no-log)
- 2026-12-09 18:52 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on p3548-aprm04005-r4 (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): no-log)
- 2026-12-09 18:51 UTC · fail · 🔍 Validate Homey App failed on p3548-aprm04005-r4 (🔍 Validate / 🔍 Validate (npx): no-log)
- 2026-12-09 18:51 UTC · fail · 🛡️ Unified CI/CD Orchestrator failed on p3548-aprm04005-r4 (🔍 Universal Validation (SDK 3 Strict) / 🏠 Homey Validate: no-log)
- 2026-12-09 18:51 UTC · fail · Homey App Validate (all levels) failed on p3548-aprm04005-r4 (validate / homey app validate --level publish (blocking): no-log)
- 2026-12-09 18:51 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on p3547-zg205za-exact-driver-r4 (self-check / Driver signature duplicate gate (P3238 — new driver identical to an existing one is refused): no-log)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 48279051620 du 2026-12-09) : **20103** / 17000 (marge -3103) ; plus gros driver climate_sensor = 1456 / 1008 (marge -448)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833914 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : KB refresh (weekly) ×1
- Échecs répétés (même signature ≥ 2) : Autonomous review 943a14060e21 ×3, Autonomous review 2a1553568063 ×3, Autonomous review 0bbdd15454c8 ×3, Autonomous review 6b7f6cfbf7a6 ×8, Autonomous review 132d97f5e8f6 ×2, Node 22 runtime tests 5be26e541885 ×7, Node 22 runtime tests 351d901e2c87 ×18, Node 22 runtime tests 57f650364735 ×12, Node 22 runtime tests 985eb7e70d8b ×3, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×4, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 510d21345cba ×8, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 7cb53e213373 ×5, 🚦 PR Gate a614dec56b7b ×6, 🚦 PR Gate 260836e66bca ×3, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, 🔍 Validate Homey App fbcaabd6dba5 ×3, Homey App Validate (all levels) 5477c5450065 ×2, Homey App Validate (all levels) a3ea004b0cdf ×2, Homey App Validate (all levels) 6550a17c6241 ×2, 🛡️ Unified CI/CD Orchestrator 08bbaf3b315f ×2, 🛡️ Unified CI/CD Orchestrator 40c486732acf ×2, code-quality 028c4e5e8331 ×5
- Watchdog : 70 workflows planifiés, 16 alerte(s)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 24 h (expected <= 18 h)
  - stale `publish-self-heal.yml` : no scheduled run for 14 h (expected <= 14 h)
  - repeated-failure `.github/workflows/node22-tests.yml` : 7 failures in 72 h: Node 22 runtime tests failed on p3548-aprm04005-r4 (strict / node:test strict (P3057-3): code-or-test)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 4 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix-p3545-safe-auto-commit-cap-report (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 3 failures in 72 h: Autonomous review failed on p3548-aprm04005-r4 (semantic review / Exact couples, weakened tests, identity: no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 8 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix-p3537-soil-moisture-jump-validation (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 18 failures in 72 h: Node 22 runtime tests failed on p3547-zg205za-exact-driver-r3 (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/pr-gate.yml` : 6 failures in 72 h: 🚦 PR Gate failed on fix-p3557-driver-mapping-memwarn-release (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 8 failures in 72 h: Autonomous review failed on p3547-zg205za-exact-driver-r4 (critical tests / Full critical suite: no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 12 failures in 72 h: Node 22 runtime tests failed on p3548-aprm04005-r4 (strict / node:test strict (P3057-3): no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

148 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

