# Digest automatique (P3048)

_Généré le 16/12/2026 02:05:26 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1711 | 9.0.1711 #3786 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.635 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.319 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-16 01:03 UTC · fail · Autonomous review failed on bastien-home (semantic review / Exact couples, weakened tests, identity: no-log)
- 2026-12-16 01:03 UTC · fail · Platform Budget (P3026) failed on master (budget / Build + prepare payload (local only, no upload): no-log)
- 2026-12-16 01:03 UTC · fail · Homey App Validate (all levels) failed on master (validate / Publish payload build + size/structure report: no-log)
- 2026-12-16 01:03 UTC · fail · Gmail Diagnostics Auto-Analysis failed on master ( / : no-job)
- 2026-12-16 01:03 UTC · fail · Node 22 runtime tests failed on fix/p3607-gh778-master (strict / node:test strict (P3057-3): no-log)
- 2026-12-16 01:03 UTC · fail · Node 22 runtime tests failed on fix/p3607-gh778-master (test / Full suite on Node 22: no-log)
- 2026-12-16 01:03 UTC · fail · Autonomous review failed on fix/p3607-gh778-master (critical tests / Full critical suite: no-log)
- 2026-12-16 01:03 UTC · fail · 🚦 PR Gate failed on fix/p3607-gh778-master (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)
- 2026-12-16 01:03 UTC · fail · Node 22 runtime tests failed on fix/p3607-gh778-stable (test / Full suite on Node 22: no-log)
- 2026-12-16 01:03 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3607-gh778-stable (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): no-log)
- 2026-12-16 01:03 UTC · fail · Autonomous review failed on fix/p3607-bastien (critical tests / Full critical suite: no-log)
- 2026-12-16 01:03 UTC · fail · Node 22 runtime tests failed on fix/p3607-bastien (test / Full suite on Node 22: no-log)
- 2026-12-16 01:03 UTC · fail · Autonomous review failed on master (critical tests / Full critical suite: no-log)
- 2026-12-16 01:03 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
- 2026-12-16 01:03 UTC · fail · Node 22 runtime tests failed on bastien-home (test / Full suite on Node 22: no-log)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 49637114026 du 2026-12-15) : **20111** / 17000 (marge -3111) ; plus gros driver climate_sensor = 2000 / 1008 (marge -992)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833420 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : Autonomous review ×1
- Échecs répétés (même signature ≥ 2) : 🚦 PR Gate a614dec56b7b ×4, 🚦 PR Gate 260836e66bca ×3, Autonomous review 2a1553568063 ×2, Autonomous review 0bbdd15454c8 ×3, Autonomous review 6b7f6cfbf7a6 ×7, Autonomous review 132d97f5e8f6 ×3, Autonomous review c1e1722576a0 ×3, 🛡️ Unified CI/CD Orchestrator 40c486732acf ×2, Node 22 runtime tests 985eb7e70d8b ×4, Node 22 runtime tests 5be26e541885 ×7, Node 22 runtime tests 351d901e2c87 ×16, Node 22 runtime tests 57f650364735 ×10, Node 22 runtime tests b446e2740f9d ×9, Node 22 runtime tests b8b4d0a704a7 ×3, Node 22 runtime tests 4b363edeecc7 ×3, Homey App Validate (all levels) a3ea004b0cdf ×3, Homey App Validate (all levels) 6550a17c6241 ×2, 🔍 Validate Homey App fbcaabd6dba5 ×3, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×6, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 7cb53e213373 ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×7, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) d424987f4dba ×2, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, Platform Budget (P3026) eab905b90fc9 ×2, Secret scan (gitleaks) a2399599a5e6 ×2
- Watchdog : 70 workflows planifiés, 10 alerte(s)
  - stale `auto-enrich-closed-loop.yml` : no scheduled run for 24 h (expected <= 18 h)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 23 h (expected <= 18 h)
  - stale `forum-poll.yml` : no scheduled run for 20 h (expected <= 18 h)
  - stale `intake-triage.yml` : no scheduled run for 19 h (expected <= 18 h)
  - stale `promote-live.yml` : no scheduled run for 12 h (expected <= 8 h)
  - stale `publish-hold-bisect.yml` : no scheduled run for 12 h (expected <= 8 h)
  - stale `publish-self-heal.yml` : no scheduled run for 16 h (expected <= 14 h)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 6 failures in 72 h: Autonomous review failed on fix/p3607-gh778-master (critical tests / Full critical suite: no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 8 failures in 72 h: Node 22 runtime tests failed on fix/p3607-gh778-master (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/pr-gate.yml` : 3 failures in 72 h: 🚦 PR Gate failed on fix/p3607-gh778-master (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

71 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

