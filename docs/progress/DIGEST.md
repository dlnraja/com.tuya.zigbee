# Digest automatique (P3048)

_Généré le 02/12/2026 00:46:16 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1661 | 9.0.1656 #3735 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.595 | 5.12.593 #468 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.279 | 1.0.277 #285 test | n/a |

## Échecs CI (72 h)

- 2026-12-01 23:44 UTC · fail · Intake triage failed on master (Intake triage / Upload evidence artifacts: unknown)
- 2026-12-01 23:44 UTC · fail · Node 22 runtime tests failed on stable-v5 (test / node:test strict (P3057-3): code-or-test)
- 2026-12-01 23:44 UTC · fail · Node 22 runtime tests failed on bastien-home (test / node:test strict (P3057-3): code-or-test)
- 2026-12-01 23:44 UTC · fail · Node 22 runtime tests failed on bastien-home (test / node:test strict (P3057-3): no-log)
- 2026-12-01 23:44 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Validate app.json size: unknown)
- 2026-12-01 23:44 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): code-or-test)
- 2026-12-01 23:44 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): code-or-test)
- 2026-11-30 16:49 UTC · transient · Node 22 runtime tests failed on bastien-home (test / Full suite on Node 22: socket hang up)
- 2026-11-30 16:49 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Homey heap JSON size gate (P148/P157): unknown)
- 2026-11-30 16:49 UTC · fail · Autonomous review failed on master (semantic review / Exact couples, weakened tests, identity: unknown)
- 2026-11-30 16:49 UTC · fail · Autonomous review failed on bastien-home (semantic review / Exact couples, weakened tests, identity: unknown)
- 2026-11-30 16:49 UTC · fail · Autonomous review failed on stable-v5 (semantic review / Exact couples, weakened tests, identity: unknown)
- 2026-11-30 16:49 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check forbidden patterns (TITAN v5): unknown)
- 2026-11-30 16:49 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check forbidden patterns (TITAN v5): unknown)
- 2026-11-30 16:49 UTC · transient · Node 22 runtime tests failed on bastien-home (test / node:test strict (P3057-3): socket hang up)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 46752382967 du 2026-12-01) : **20103** / 17000 (marge -3103) ; plus gros driver climate_sensor = 1456 / 1008 (marge -448)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 833630 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : aucun
- Échecs répétés (même signature ≥ 2) : Node 22 runtime tests 351d901e2c87 ×17, Node 22 runtime tests 57f650364735 ×5, Node 22 runtime tests b446e2740f9d ×2, Node 22 runtime tests b8b4d0a704a7 ×3, Node 22 runtime tests 4b363edeecc7 ×3, Autonomous review 2a1553568063 ×7, Autonomous review 6b7f6cfbf7a6 ×14, Autonomous review 943a14060e21 ×3, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 928c57b58b89 ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) e5b3caf7e01a ×4, 🤖 Auto-Fix + Publish Pipeline 3eafa3e251a8 ×8, 🤖 Auto-Fix + Publish Pipeline b37a0cc9106c ×5, 🔍 Syntax Check & SDK3 Validation 511597415813 ×2, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×11, 🔍 Syntax Check & SDK3 Validation 29c30aad5645 ×3, 🔍 Syntax Check & SDK3 Validation f49e29c67f65 ×2, code-quality da39fc6f3aa8 ×2, code-quality d1ec9f0993a2 ×8, code-quality 7c75a5a143eb ×4, 🛡️ Unified CI/CD Orchestrator 6da7f9ded5b7 ×4, Homey App Validate (all levels) a3ea004b0cdf ×2
- Watchdog : 70 workflows planifiés, 16 alerte(s)
  - stale `auto-enrich-closed-loop.yml` : no scheduled run for 22 h (expected <= 18 h)
  - stale `auto-fix-and-publish.yml` : no scheduled run for 22 h (expected <= 18 h)
  - stale `diag-autoreply-bastien.yml` : no scheduled run for 29 h (expected <= 18 h)
  - stale `fetch-diags.yml` : no scheduled run for 21 h (expected <= 18 h)
  - stale `forum-poll.yml` : no scheduled run for 19 h (expected <= 18 h)
  - stale `intake-triage.yml` : no scheduled run for 19 h (expected <= 18 h)
  - stale `publish-self-heal.yml` : no scheduled run for 17 h (expected <= 14 h)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 3 failures in 72 h: Autonomous review failed on master (critical tests / Full critical suite: code-or-test)
  - repeated-failure `.github/workflows/node22-tests.yml` : 3 failures in 72 h: Node 22 runtime tests failed on stable-v5 (test / node:test strict (P3057-3): code-or-test)
  - repeated-failure `.github/workflows/syntax-check.yml` : 4 failures in 72 h: 🔍 Syntax Check & SDK3 Validation failed on stable-v5 (syntax-check / P2138 BSEED dimmer + Poll Control tests: no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

101 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

