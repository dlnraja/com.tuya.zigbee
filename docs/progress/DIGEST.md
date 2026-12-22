# Digest automatique (P3048)

_Généré le 22/12/2026 13:37:28 (heure de Paris) par `scripts/automation/digest.cjs`, sans IA, sans envoi : ni mail, ni post, ni commentaire._

## Versions

| Branche | App | Version | Dernier statut Athom connu | Gate P3036 |
|---|---|---|---|---|
| master | com.dlnraja.tuya.zigbee | 9.0.1734 | 9.0.1734 #3809 test | n/a |
| stable-v5 | com.dlnraja.tuya.zigbee.stable | 5.12.647 | 5.12.603 #478 test | n/a |
| bastien-home | com.dlnraja.tuya.zigbee.bastien | 1.0.332 | 1.0.295 #302 test | n/a |

## Échecs CI (72 h)

- 2026-12-22 12:35 UTC · transient · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on stable-v5 (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): learned:Process completed with exit code)
- 2026-12-22 12:35 UTC · transient · Node 22 runtime tests failed on bastien-home (test / Full suite on Node 22: socket hang up)
- 2026-12-22 12:35 UTC · transient · Node 22 runtime tests failed on master (test / Full suite on Node 22: socket hang up)
- 2026-12-22 12:35 UTC · transient · Capability coherence audit (P3136) failed on stable-v5 (audit / Ratchet (A/B/C may only go down): learned:Process completed with exit code)
- 2026-12-22 12:35 UTC · transient · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on stable-v5 (self-check / Capability coherence audit (P3136, report + ratchet A/B/C): learned:Process completed with exit code)
- 2026-12-22 12:35 UTC · fail · Node 22 runtime tests failed on stable-v5 (test / Full suite on Node 22: code-or-test)
- 2026-12-22 12:35 UTC · transient · Autonomous review failed on bastien-home (semantic review / Exact couples, weakened tests, identity: learned:Process completed with exit code)
- 2026-12-22 12:35 UTC · transient · Autonomous review failed on master (semantic review / Exact couples, weakened tests, identity: learned:Process completed with exit code)
- 2026-12-22 12:35 UTC · transient · Autonomous review failed on stable-v5 (semantic review / Exact couples, weakened tests, identity: learned:Process completed with exit code)
- 2026-12-21 12:53 UTC · transient · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-21 12:52 UTC · transient · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-21 12:52 UTC · transient · Node 22 runtime tests failed on master (strict / node:test strict (P3057-3): learned:Process completed with exit code)
- 2026-12-21 12:52 UTC · transient · Autonomous review failed on bastien-home (staged publish validate / Compose, stage, validate, guard: learned:Process completed with exit code)
- 2026-12-21 12:52 UTC · transient · Homey App Validate (all levels) failed on bastien-home (validate / Publish payload build + size/structure report: learned:Process completed with exit code)
- 2026-12-20 10:45 UTC · transient · CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) failed on fix/p3640-sound-sensor-ghost-caps (self-check / Lint ratchet (lib/ drivers/ — total may only go down, no file may get worse): learned:Process completed with exit code)

## Santé (7 jours)

- Combinaisons du paquet publié (platform-budget run 51050527361 du 2026-12-22) : **20111** / 17000 (marge -3111) ; plus gros driver climate_sensor = 1998 / 1008 (marge -990)
- Combinaisons brutes des sources (avant élagage prepare-publish, indicatif) : 845338 ; plus gros driver switch_1gang = 143994 ; 41 driver(s) au-dessus de 1008 avant élagage.
- Plafonds actifs dans auto-publish-on-push.yml : total 15500, par driver 1500, top-up 20000.
- Workflows rattrapés par une simple relance (instables) : aucun
- Échecs répétés (même signature ≥ 2) : Node 22 runtime tests 45f7614c69b1 ×2, Node 22 runtime tests 351d901e2c87 ×21, Node 22 runtime tests 57f650364735 ×11, Autonomous review 6b7f6cfbf7a6 ×13, Autonomous review 132d97f5e8f6 ×2, 🚦 PR Gate a614dec56b7b ×9, 🚦 PR Gate 260836e66bca ×2, 🔍 Validate Homey App b92caa847afb ×5, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c6d1ad4d0e56 ×8, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 72bdff597f12 ×2, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) c453e4d7c227 ×4, CI self-check (actionlint + YAML + hygiene + manifest/data/lint gates) 64478740eb3e ×6, 🔍 Syntax Check & SDK3 Validation edd7f9128ffe ×12, 🔍 Syntax Check & SDK3 Validation 4343ee8f200b ×2, 🛡️ Unified CI/CD Orchestrator 7646881c10df ×8, 🤖 Auto-Fix + Publish Pipeline b37a0cc9106c ×3
- Watchdog : 72 workflows planifiés, 0 alerte(s)

## Candidats de réponse (rien n'est publié automatiquement)

Aucun.

## Journal

27 ligne(s) sur 72 h dans `data/progress/automation-journal.jsonl`.

