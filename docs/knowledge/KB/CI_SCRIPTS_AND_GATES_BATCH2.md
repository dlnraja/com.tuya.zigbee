# CI scripts and gates — batch 2 (P3691)

Hand-written reference covering the next 32 scripts listed as undocumented in [DOC_COVERAGE](DOC_COVERAGE.md) (Queue item 5, continuing from [CI scripts and gates — batch 1](CI_SCRIPTS_AND_GATES_BATCH1.md)). Every summary below comes directly from the file's own source in this repository.

## `scripts/ci/` (1 file)

| Script | Role | Mode | Summary |
|---|---|---|---|
| `scripts/ci/bot-batch.js` | Utility | Write | P3255d helper that batches `[skip ci]` bot data commits on `master` so automated config/data updates land as at most one silent commit per day (103 lines). |

## `tools/ci/` (31 files)

| Script | Role | Mode | Summary |
|---|---|---|---|
| `tools/ci/add-defaults-shell.js` | One-shot | Write | P72.2 fixer adding `defaults.run.shell: bash` to workflows missing it to prevent PowerShell failures on Windows runners (46 lines). |
| `tools/ci/aggregate-error-fixer.js` | Utility | Write | P58.6 standalone fixer for `AggregateError` and process error patterns across `tools/ci/`, `scripts/`, `lib/`, and GitHub Actions workflows (360 lines). |
| `tools/ci/ai-quota-report.js` | Report | Read-only | P92.79 weekly visibility report comparing AI usage in `.github/state/ai*` against daily caps enforced by the billing guard (62 lines). |
| `tools/ci/align-driver-images.js` | Utility | Write | P2315 helper regenerating small/large/xlarge PNGs from each driver's own `icon.svg` and pointing compose image paths to `{{driverAssetsPath}}/images` (208 lines). |
| `tools/ci/analyze-dashboard.js` | Report | Read-only | Analyzes `dashboard-monitor-report.json` and `version-intelligence-report.json` from the CI diagnostics artifact directory when present locally (83 lines). |
| `tools/ci/analyze-emails.js` | Report | Read-only | Analyzes `.github/state/emails-aggregate.json` produced by the Gmail diagnostics workflow, skipping cleanly when absent locally (193 lines). |
| `tools/ci/analyze-p72-crashes.js` | Report | Read-only | P72 crash analyzer aggregating errors from `diagnostics-report.json` and filtering issues fixable server-side (128 lines). |
| `tools/ci/analyze-real-collisions.js` | Audit | Write | P53 v2 collision analyzer separating true case-sensitive `mfr+pid` overlaps across drivers from case-only false positives (113 lines). |
| `tools/ci/analyze-recent-failures.js` | Report | Read-only | Prints up to 20 recent failed builds from `versionHistory` in the CI artifact `dashboard-monitor-report.json` (48 lines). |
| `tools/ci/analyze-tuya-local.js` | Audit | Read-only | Counts parallel `fetchAll(` calls and pagination loops in `scripts/scanners/tuya-local-scanner.js` (12 lines). |
| `tools/ci/apply-blakadder-new-fps-r68.js` | One-shot | Write | P68 batch script adding Blakadder-sourced fingerprints cross-referenced against `mfs_db` and existing drivers (167 lines). |
| `tools/ci/apply-canonical-gaps-final.js` | One-shot | Write | Applies canonical fingerprint pairs missing from `driver.compose.json` using driver hints from the cross-reference report (143 lines). |
| `tools/ci/apply-class-scale-sacred-fixes.js` | One-shot | Write | P168 conservative sacred-couple and energy-honesty fixer backed by Z2M/ZHA or battery-vs-mains evidence; supports dry-run (174 lines). |
| `tools/ci/apply-curtain-couples.js` | One-shot | Write | P2363/P2363b script harvesting verified cover motor `mfr+TS0601` pairs from Z2M herdsman into `curtain_motor` and removing wrong-class bleed (267 lines). |
| `tools/ci/apply-forum-146735-silent.js` | One-shot | Write | Silent local-only enrichment from topic 146735 scan artifacts; never posts to the forum and enforces generic wording (484 lines). |
| `tools/ci/apply-learnmode-priority.js` | One-shot | Write | P2498 helper applying class-aware `learnmode` instructions from `pairing-discovery-ssot.json` to priority Zigbee drivers; supports `--dry-run` (47 lines). |
| `tools/ci/apply-p101-sacred-lot2.js` | One-shot | Write | P101 lot 2 script rehoming `mfr+pid` couples out of `generic_tuya` using GH #439, Z2M herdsman cache, and P98 sibling evidence (136 lines). |
| `tools/ci/apply-p117-sacred-rehomes.js` | One-shot | Write | P117 sacred-couple rehoming script from forum/Gmail/GitHub triage (e.g., rain fingerprints and multi-PID `2imwyigp` separation) (125 lines). |
| `tools/ci/apply-p122-multi-source-fixes.js` | One-shot | Write | P122 multi-source data fixer moving `fzo2pocs` TS0601 to curtain, dropping colliding `ZBMINI*` IDs from `curtain_motor`, and cleaning phantom compose entries (130 lines). |
| `tools/ci/apply-p2234-z2m-web-sacred.js` | One-shot | Write | P2234 script fixing catalog misattributes and adding missing sacred couples verified against Z2M/ZHA research (310 lines). |
| `tools/ci/apply-p2236-forum-integral-fix.js` | One-shot | Write | P2236 silent shadow fixer processing forum verification `NEED_ACTION` rows using exact `mfr+pid` couples only; never posts to the forum (314 lines). |
| `tools/ci/apply-p98-sacred-lot1.js` | One-shot | Write | P98 lot 1 script rehoming `mfr+pid` couples from generic or wrong-class drivers based on GH #439, forum, and Z2M/Blakadder evidence (161 lines). |
| `tools/ci/apply-safe-timers.js` | One-shot | Write | Codemod adding `lib/utils/safe-timers` imports to six core runtime modules (`UnifiedSensorBase`, `TuyaZigbeeDevice`, `ButtonDevice`, `sensor_presence_radar`, `DeviceIdentificationDatabase`, `SmartFeatureEmulationMixin`) (39 lines). |
| `tools/ci/apply-tb25-zemismart-couples.js` | One-shot | Write | Applies verified TB25/Zemismart/NovaDigital couples grounded in forum post #2173, Z2M converters, and Blakadder (110 lines). |
| `tools/ci/assert-compose-drivers-exist.js` | Gate | Read-only | P2483 gate asserting every driver ID declared in `app.json` / compose has a corresponding `drivers/<id>/` directory on disk (36 lines). |
| `tools/ci/audit-forum.js` | Audit | Read-only | Audits seven forum scraper scripts under `tools/ci/` for Puppeteer usage, `User-Agent` mode, concurrency settings, and delays/timeouts (26 lines). |
| `tools/ci/audit-gh-writes.js` | Audit | Read-only | Scans repository scripts for GitHub API write calls (`issues.createComment`, `create`, `update`, `addLabels`, `lock`, etc.) (72 lines). |
| `tools/ci/audit-homey-caps.js` | Audit | Write | Audits driver capabilities against `homey-zigbeedriver/lib/system/capabilities/` plus a curated list of standard Homey SDK3 capabilities (232 lines). |
| `tools/ci/audit-p72-flow-cards-v2.js` | Audit | Read-only | P72 v2 tighter cross-reference comparing static literal flow card IDs in `driver.js` against `flow.compose.json` declarations, skipping template literals (103 lines). |
| `tools/ci/audit-p72-flow-cards.js` | Audit | Read-only | P72 cross-reference checking flow card IDs referenced in `driver.js` against `driver.flow.compose.json` / `.homeycompose/flow/*.json` to catch missing ID crashes (129 lines). |
| `tools/ci/audit-p72-require-paths.js` | Audit | Read-only | P72 scanner flagging buggy 3-level-up `require('../../../lib/...')` paths inside `drivers/` (where `lib/` sits 2 levels up) (48 lines). |

See also [INDEX](INDEX.md), [CI scripts and gates — batch 1](CI_SCRIPTS_AND_GATES_BATCH1.md), and [DOC_COVERAGE](DOC_COVERAGE.md).
