# Digest automatique (P3048)

_Généré le 11/12/2026 22:55:21 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1692 | 9.0.1677 #3755 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.616 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.300 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-master (strict / node:test strict (P3057-3): no-log)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-stable (test / node:test strict (P3057-3): no-log)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-stable (test / node:test strict (P3057-3): no-log)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-bastien (test / Full suite on Node 22: no-log)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-bastien (test / Full suite on Node 22: no-log)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on stable-v5 (test / node:test strict (P3057-3): no-log)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-bastien (test / Full suite on Node 22: no-log)
- 2026-12-11 21:53 UTC · transient · Node 22 runtime tests failed on bastien-home (test / Full suite on Node 22: socket hang up)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3562-zg204z-settings-zcl-master (test / Full suite on Node 22: unknown)
- 2026-12-11 21:53 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3562-zg204z-settings-zcl-master (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): code-or-test)
- 2026-12-11 21:53 UTC · fail · Node 22 runtime tests failed on fix/p3562-zg204z-settings-zcl-stable (test / Full suite on Node 22: code-or-test)
- 2026-12-11 21:53 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3562-zg204z-settings-zcl-stable (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): code-or-test)
- 2026-12-11 21:53 UTC · transient · Node 22 runtime tests failed on fix/p3562-zg204z-settings-zcl-bastien (test / Full suite on Node 22: socket hang up)
- 2026-12-11 21:53 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3562-zg204z-settings-zcl-bastien (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)
- 2026-12-11 21:53 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3562-zg204z-settings-zcl-master (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): code-or-test)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 48772014130 du 2026-12-11) : **20103** / 17000 (marge -3103) ; plus gros driver climate_sensor = 1440 / 1008 (marge -432)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833298 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : KB refresh (weekly) ×1
- Échecs répétés (même signature ≥ 2) : Autonomous review 943a14060e21 ×3, Autonomous review 2a1553568063 ×4, Autonomous review 0bbdd15454c8 ×3, Autonomous review 6b7f6cfbf7a6 ×8, Autonomous review 132d97f5e8f6 ×2, Autonomous review c1e1722576a0 ×3, Node 22 runtime tests b8b4d0a704a7 ×3, Node 22 runtime tests 5be26e541885 ×7, Node 22 runtime tests 351d901e2c87 ×21, Node 22 runtime tests 57f650364735 ×13, Node 22 runtime tests 985eb7e70d8b ×4, Node 22 runtime tests b446e2740f9d ×9, Node 22 runtime tests 4b363edeecc7 ×3, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×9, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 510d21345cba ×8, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 7cb53e213373 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) d424987f4dba ×2, 🚦 PR Gate a614dec56b7b ×6, 🚦 PR Gate 260836e66bca ×3, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, 🔍 Validate Homey App fbcaabd6dba5 ×3, Homey App Validate (all levels) 5477c5450065 ×2, Homey App Validate (all levels) a3ea004b0cdf ×2, Homey App Validate (all levels) 6550a17c6241 ×2, 🛡️ Unified CI/CD Orchestrator 08bbaf3b315f ×2, 🛡️ Unified CI/CD Orchestrator 40c486732acf ×2, code-quality 028c4e5e8331 ×5
- Watchdog : 70 workflows planifiés, 15 alerte(s)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 23 h (expected <= 18 h)
  - stale `promote-live.yml` : no scheduled run for 11 h (expected <= 8 h)
  - stale `publish-hold-bisect.yml` : no scheduled run for 11 h (expected <= 8 h)
  - repeated-failure `.github/workflows/node22-tests.yml` : 4 failures in 72 h: Node 22 runtime tests failed on fix/p3562-zg204z-settings-zcl-master (test / Full suite on Node 22: unknown)
  - repeated-failure `.github/workflows/node22-tests.yml` : 5 failures in 72 h: Node 22 runtime tests failed on p3548-aprm04005-r4 (strict / node:test strict (P3057-3): code-or-test)
  - repeated-failure `.github/workflows/node22-tests.yml` : 8 failures in 72 h: Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-bastien (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 8 failures in 72 h: Node 22 runtime tests failed on fix/p3561-flowguard-and-pins-master (strict / node:test strict (P3057-3): no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 5 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on p3548-aprm04005-r4 (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 5 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on p3547-zg205za-exact-driver-r4 (self-check / Driver signature duplicate gate (P3238 — new driver identical to an existing one is refused): no-log)
  - repeated-failure `.github/workflows/validate.yml` : 3 failures in 72 h: 🔍 Validate Homey App failed on p3547-zg205za-exact-driver-r4 (🔍 Validate / 🛡️ Spec 002 native-matrix gate (mandatory non-native + dual couples + init guard + legacy duals): no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

127 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

