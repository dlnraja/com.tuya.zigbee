# Digest automatique (P3048)

_Généré le 29/11/2026 15:10:24 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1643 | 9.0.1639 #3718 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.579 | 5.12.549 #425 waiting_for_files | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.264 | 1.0.168 #176 test | n/a |

## Échecs CI (72 h)

- 2026-11-29 14:08 UTC · fail · Autonomous review failed on bastien-home (critical tests / Full critical suite: no-log)
- 2026-11-29 14:08 UTC · fail · Autonomous review failed on master (critical tests / Full critical suite: no-log)
- 2026-11-29 14:08 UTC · fail · Node 22 runtime tests failed on master (test / Full suite on Node 22: no-log)
- 2026-11-29 14:08 UTC · fail · 🤖 Auto-Fix + Publish Pipeline failed on stable-v5 (auto-fix / 🛡️ P2495 publish path (soft-expect + sacred-keep + couple): no-log)
- 2026-11-29 14:08 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on stable-v5 (self-check / Report ratchet (about headers, no pasted third-party text, report shape â€” may only shrink): no-log)
- 2026-11-29 14:08 UTC · fail · Node 22 runtime tests failed on stable-v5 (test / Full suite on Node 22: no-log)
- 2026-11-29 14:08 UTC · fail · code-quality failed on stable-v5 (Quality Checks / Anti-bot + P2138 sacred-couple matrix + P244x flow/knob: no-log)
- 2026-11-29 14:08 UTC · fail · Autonomous review failed on stable-v5 (critical tests / Full critical suite: no-log)
- 2026-11-29 14:08 UTC · fail · 🔍 Syntax Check & SDK3 Validation failed on stable-v5 (syntax-check / P2138 BSEED dimmer + Poll Control tests: no-log)
- 2026-11-29 14:08 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on bastien-home (self-check / Report ratchet (about headers, no pasted third-party text, report shape â€” may only shrink): no-log)
- 2026-11-29 14:08 UTC · fail · Autonomous review failed on bastien-home (critical tests / Full critical suite: no-log)
- 2026-11-29 14:08 UTC · fail · Node 22 runtime tests failed on bastien-home (test / Full suite on Node 22: no-log)
- 2026-11-29 14:08 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
- 2026-11-29 14:08 UTC · fail · Autonomous review failed on master (critical tests / Full critical suite: no-log)
- 2026-11-29 14:08 UTC · fail · Node 22 runtime tests failed on stable-v5 (test / Full suite on Node 22: no-log)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 46216285635 du 2026-11-29) : **20094** / 17000 (marge -3094) ; plus gros driver climate_sensor = 1472 / 1008 (marge -464)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 836021 ; plus gros driver switch_1gang = 143582 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : aucun
- Échecs répétés (même signature ≥ 2) : Autonomous review 943a14060e21 ×2, Autonomous review 2a1553568063 ×7, Autonomous review 6b7f6cfbf7a6 ×14, Node 22 runtime tests 5be26e541885 ×3, Node 22 runtime tests 351d901e2c87 ×17, Node 22 runtime tests 57f650364735 ×5, Node 22 runtime tests b446e2740f9d ×2, Node 22 runtime tests 4b363edeecc7 ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 928c57b58b89 ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) e5b3caf7e01a ×4, Homey App Validate (all levels) a3ea004b0cdf ×2, Publish Zigbee Bastien 350159bda9fd ×3, 🤖 Auto-Fix + Publish Pipeline 3eafa3e251a8 ×8, 🤖 Auto-Fix + Publish Pipeline b37a0cc9106c ×5, 🔍 Syntax Check & SDK3 Validation 511597415813 ×2, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×11, 🔍 Syntax Check & SDK3 Validation 29c30aad5645 ×3, code-quality da39fc6f3aa8 ×2, code-quality d1ec9f0993a2 ×8, code-quality 7c75a5a143eb ×4, 🛡️ Unified CI/CD Orchestrator 6da7f9ded5b7 ×4
- Watchdog : 69 workflows planifiés, 10 alerte(s)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 7 failures in 72 h: Autonomous review failed on master (critical tests / Full critical suite: code-or-test)
  - repeated-failure `.github/workflows/node22-tests.yml` : 17 failures in 72 h: Node 22 runtime tests failed on master (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/syntax-check.yml` : 11 failures in 72 h: 🔍 Syntax Check & SDK3 Validation failed on stable-v5 (syntax-check / P2138 BSEED dimmer + Poll Control tests: no-log)
  - repeated-failure `.github/workflows/code-quality.yml` : 8 failures in 72 h: code-quality failed on stable-v5 (Quality Checks / Anti-bot + P2138 sacred-couple matrix + P244x flow/knob: no-log)
  - repeated-failure `.github/workflows/unified-ci.yml` : 4 failures in 72 h: 🛡️ Unified CI/CD Orchestrator failed on master (🔍 Universal Validation (SDK 3 Strict) / 🔍 Fingerprint Collision Check: no-log)
  - repeated-failure `.github/workflows/syntax-check.yml` : 3 failures in 72 h: 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check TITAN v5 lifecycle patterns: no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 5 failures in 72 h: Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 14 failures in 72 h: Autonomous review failed on bastien-home (critical tests / Full critical suite: no-log)
  - repeated-failure `.github/workflows/code-quality.yml` : 4 failures in 72 h: code-quality failed on master (Quality Checks / P244x flow/knob + family gates: no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 4 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on stable-v5 (self-check / Report ratchet (about headers, no pasted third-party text, report shape â€” may only shrink): no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

142 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

