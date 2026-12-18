# Digest automatique (P3048)

_Généré le 18/12/2026 12:13:27 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1718 | 9.0.1718 #3793 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.635 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.319 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-18 11:11 UTC · transient · Node 22 runtime tests failed on fix/767-sleepy-tx-harden (test / Full suite on Node 22: learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · Autonomous review failed on fix/767-sleepy-tx-harden (semantic review / Exact couples, weakened tests, identity: learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/767-sleepy-tx-harden (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · Node 22 runtime tests failed on fix/767-sleepy-tx-harden (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/767-sleepy-tx-harden (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · Node 22 runtime tests failed on fix/767-sleepy-tx-harden (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · Autonomous review failed on fix/767-sleepy-tx-harden (semantic review / Exact couples, weakened tests, identity: learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · Node 22 runtime tests failed on fix/767-sleepy-tx-harden (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · Node 22 runtime tests failed on fix/767-sleepy-tx-harden (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-18 11:11 UTC · transient · Node 22 runtime tests failed on fix/767-sleepy-tx-harden (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-17 11:37 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3622-harvest-bare-pid (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): no-log)
- 2026-12-17 11:37 UTC · fail · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
- 2026-12-17 11:37 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): no-log)
- 2026-12-17 11:37 UTC · fail · Node 22 runtime tests failed on feat/autonomy-coverage-p3623 (test / Full suite on Node 22: no-log)
- 2026-12-17 11:37 UTC · fail · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on feat/autonomy-coverage-p3623 (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): no-log)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 50157443700 du 2026-12-17) : **20111** / 17000 (marge -3111) ; plus gros driver climate_sensor = 1998 / 1008 (marge -990)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 845306 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : Autonomous review ×1
- Échecs répétés (même signature ≥ 2) : Node 22 runtime tests b8b4d0a704a7 ×3, Node 22 runtime tests 351d901e2c87 ×24, Node 22 runtime tests 4b363edeecc7 ×3, Node 22 runtime tests 57f650364735 ×12, Node 22 runtime tests 5be26e541885 ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 6d2c80d14bb1 ×6, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) d424987f4dba ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×8, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 72bdff597f12 ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c453e4d7c227 ×4, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 64478740eb3e ×6, Secret scan (gitleaks) a2399599a5e6 ×2, Autonomous review 6b7f6cfbf7a6 ×13, Autonomous review 132d97f5e8f6 ×2, 🚦 PR Gate a614dec56b7b ×9, 🚦 PR Gate 260836e66bca ×2, 🔍 Validate Homey App b92caa847afb ×5, 🔍 Syntax Check & SDK3 Validation edd7f9128ffe ×12, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, 🛡️ Unified CI/CD Orchestrator 7646881c10df ×8, 🤖 Auto-Fix + Publish Pipeline b37a0cc9106c ×3
- Watchdog : 72 workflows planifiés, 10 alerte(s)
  - repeated-failure `.github/workflows/autonomous-review.yml` : 13 failures in 72 h: Autonomous review failed on fix/p3626-manifest-budget (critical tests / Full critical suite: no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 21 failures in 72 h: Node 22 runtime tests failed on feat/autonomy-coverage-p3623 (test / Full suite on Node 22: no-log)
  - repeated-failure `.github/workflows/pr-gate.yml` : 9 failures in 72 h: 🚦 PR Gate failed on fix/p3626-zg204zl-pairing-productid (🚦 Version + Sacred Couple + routing / 🧪 Critical routing tests (mocha): no-log)
  - repeated-failure `.github/workflows/node22-tests.yml` : 11 failures in 72 h: Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 8 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3622-harvest-bare-pid (self-check / Manifest budget + parasite combos (P3243 — Athom refuses any never-published driver, likely a size limit): no-log)
  - repeated-failure `.github/workflows/syntax-check.yml` : 12 failures in 72 h: 🔍 Syntax Check & SDK3 Validation failed on master (syntax-check / Check GitHub Actions policy: no-log)
  - repeated-failure `.github/workflows/unified-ci.yml` : 8 failures in 72 h: 🛡️ Unified CI/CD Orchestrator failed on master (🔍 Universal Validation (SDK 3 Strict) / 🛡️ GitHub Actions & YAML Policy Gate: no-log)
  - repeated-failure `.github/workflows/validate.yml` : 5 failures in 72 h: 🔍 Validate Homey App failed on master (🔍 Validate / 🛡️ GitHub Actions & YAML Policy Gate: no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 4 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/harvest-raw-push-p3025 (self-check / Push helper + hygiene + data gate tests: no-log)
  - repeated-failure `.github/workflows/ci-self-check.yml` : 6 failures in 72 h: CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on master (self-check / Hygiene ratchet (pins, Node 20 actions, node-version, timeouts, raw pushes): no-log)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

195 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

