# CI scripts and gates — batch 1 (P3678b)

Hand-written reference covering the first 32 scripts listed as undocumented in [DOC_COVERAGE](DOC_COVERAGE.md) (Queue item 5). Every summary below comes directly from the file's own source in this repository.

## `scripts/ci/` (22 files)

| Script | Role | Mode | Summary |
|---|---|---|---|
| `scripts/ci/antigravity-controls.js` | Gate | Read-only | Semantic driver check covering asymmetric button configs, bidirectional sync consistency, fallback robustness, and battery management compliance (101 lines). |
| `scripts/ci/autonomy-heartbeat.js` | Utility | Read-only | P3097 check that verifies each core automation succeeded within its expected hour window and re-dispatches stale ones once (55 lines). |
| `scripts/ci/bot-silence.js` | Utility | Read-only | P3255 shim re-exporting `scripts/lib/bot-silence` so sparse checkouts share one canonical module (4 lines). |
| `scripts/ci/ci-control-center.js` | Gate | Read-only | Orchestrator for pre-flight checks before push/publish (`node scripts/ci/ci-control-center.js [--fix] [--strict]`), starting with syntax and driver structure validation (244 lines). |
| `scripts/ci/compose-parity-gate.cjs` | Gate | Temp write | P3079 gate verifying that rebuilding `app.json` from compose sources via the Homey CLI composer in a temp directory matches the committed `app.json` (125 lines). |
| `scripts/ci/compose-rebuild.cjs` | Utility | Temp write / flag | P3079 helper that rebuilds `app.json` from compose sources the way Homey CLI does without mutating the repository tree (91 lines). |
| `scripts/ci/disk-inode-guard.js` | Utility | Read-only | P3096 disk and inode usage guard added after stale worktrees and `/tmp` exhausted inodes on the dev box (31 lines). |
| `scripts/ci/family-flow-capability-report.js` | Utility | Read-only | P3374 report-only comparison of capability IDs and flow-card IDs/arguments across equivalent drivers (80 lines). |
| `scripts/ci/fetch-gh-reports.js` | Utility | Read-only | Prints recent failed GitHub Actions runs in JSON format for quick local triage (41 lines). |
| `scripts/ci/guard-external-replies.js` | Gate | Read-only | Guard called before auto-reply steps to prevent bots from posting on external repositories (71 lines). |
| `scripts/ci/homey-app-diag-index.js` | Utility | Write | P3088 helper that ensures `.github/state/homey-app-diag` indexing exists alongside `fetch-homey-app-diag-by-uuid.js` (64 lines). |
| `scripts/ci/homey-cli-pin.cjs` | Gate | Read-only | Verifies `node_modules/homey` is present and matches the version pinned in `package-lock.json`, exiting 1 otherwise (24 lines). |
| `scripts/ci/json-ledger-merge.js` | Utility | Write | P3199 JSON ledger merge helper written so concurrent auto-enrich closed-loop runs do not lose findings on rebase conflicts (43 lines). |
| `scripts/ci/publish-dir-guard.cjs` | Utility | Read-only | Checks that the directory passed to `homey app publish --path` is already the filtered staging payload (76 lines). |
| `scripts/ci/publish-payload-identity.cjs` | Utility | Write | P3025b helper verifying that the payload uploaded to Athom matches the exact tree validated by `homey app validate --level publish` (141 lines). |
| `scripts/ci/publish-stage-filter.cjs` | Utility | Read-only | Predicate deciding whether a given path under `.homeybuild` is copied into the Athom staging directory (17 lines). |
| `scripts/ci/purge-sensitive-history.js` | Gate | Write / flag | Uses `git-filter-repo` to remove sensitive paths from git history when invoked explicitly (141 lines). |
| `scripts/ci/reserved-setting-prefix-gate.cjs` | Gate | Read-only | CLI wrapper around `reserved-setting-prefix.cjs` that prints hits and exits non-zero if any reserved setting prefix is found (16 lines). |
| `scripts/ci/reserved-setting-prefix.cjs` | Utility | Read-only | Scanner matching `homey-lib` `App.RESERVED_SETTING_PREFIXES` (such as `homey:`, `zw_`) across a repository root (84 lines). |
| `scripts/ci/smart-energy-fixer.js` | Utility | Read-only | Placeholder stub file (shebang and `'use strict';` only, 3 lines). |
| `scripts/ci/standing-rules-gate.js` | Gate | Read-only | P3102 deterministic git/file gate enforcing standing rules (such as push spacing) with no network calls (89 lines). |
| `scripts/ci/stray-file-gate.cjs` | Gate | Read-only | P3081 guard rejecting tracked files that resemble pasted web pages or scratch notes (42 lines). |

## `tools/ci/` (10 files)

| Script | Role | Mode | Summary |
|---|---|---|---|
| `tools/ci/_add-missing-zg204-mfrs.js` | One-shot | Write | P64.8 script that added missing HOBEIAN ZG-204Z family manufacturer IDs to `mfs_db`, `sacredCouples`, and fingerprints (281 lines). |
| `tools/ci/_add-volt.js` | One-shot | Write | Adds `measure_voltage` to `sensorCapabilities` in `device.js` for `dimmer_wall_1gang`, `sensor_motion_presence`, `pir_sensor_2`, and `sensor_contact_zigbee` (30 lines). |
| `tools/ci/_apply-adjudication.js` | One-shot | Write | Applies `.github/state/adjudication-final.json` moves to `data/mfs_db.json` using P3112 `pairingCaseVariants` (canonical + lowercase only) (45 lines). |
| `tools/ci/_curtain-couple-audit.js` | Audit | Write | Audits curtain driver manufacturer/productId couples across repository JSON data (331 lines). |
| `tools/ci/_fix-stale-mfr-top-level.js` | One-shot | Write | P64.4 script correcting stale top-level `mfs_db` entries that pointed to wrong drivers (71 lines). |
| `tools/ci/_fix-zg204-mixed-case.js` | One-shot | Write | P64.8 script cleaning remaining stale top-level and lowercase fingerprint entries for the ZG-204Z family (188 lines). |
| `tools/ci/_fix-zg204-zv-zx-sacred.js` | One-shot | Write | P64.8 script fixing `sacredCouples` entries for ZG-204ZV and ZG-204ZX (52 lines). |
| `tools/ci/_migrate-bare-batch-p102.js` | One-shot | Write | Idempotent P102 Phase 3 migrator retargeting safe bare `ZigBeeDevice` drivers to `TuyaZigbeeDevice` (73 lines). |
| `tools/ci/_migrate-mixin-bare-p102.js` | One-shot | Write | P102 helper rewriting bare `ZigBeeDevice` imports to `TuyaZigbeeDevice` for `button_wireless_usb`, `dimmer_wall_switch`, and `switch_usb_dongle` (21 lines). |
| `tools/ci/_z2m-gap-audit.js` | Audit | Write | P64.13 cross-reference audit comparing repository drivers against Zigbee2MQTT exposes (180 lines). |

See also [INDEX](INDEX.md) and [DOC_COVERAGE](DOC_COVERAGE.md).
