# CI scripts and gates - complete reference (P3696)

Hand-checked reference completing [CI_SCRIPTS_AND_GATES_BATCH1](CI_SCRIPTS_AND_GATES_BATCH1.md) and closing all remaining entries listed in [DOC_COVERAGE](DOC_COVERAGE.md). Covers 269 scripts under `scripts/ci/`, `scripts/gates/`, and `tools/ci/` (no runtime code changed; no house/user data).

## `scripts/ci/` (1 files)

| Script | Role | Mode | Lines | Summary |
|---|---|---|---:|---|
| `scripts/ci/bot-batch.js` | Utility | Write | 103 | P3255d - batch bot data commits (t824u: at most one silent bot commit per day on master). |

## `tools/ci/` (268 files)

| Script | Role | Mode | Lines | Summary |
|---|---|---|---:|---|
| `tools/ci/add-defaults-shell.js` | Utility | Write | 46 | P72.2 - Add `defaults.run.shell: bash` to workflows that are missing it. |
| `tools/ci/aggregate-error-fixer.js` | Gate | Write | 360 | aggregate-error-fixer.js (P58.6) |
| `tools/ci/ai-quota-report.js` | Audit | Read-only | 62 | ai-quota-report.js (P92.79) |
| `tools/ci/align-driver-images.js` | Enricher/Maintenance | Write | 208 | P2315 - Align driver images + compose paths |
| `tools/ci/analyze-dashboard.js` | Audit | Read-only | 83 | analyze-dashboard.js - analyze the build dashboard data |
| `tools/ci/analyze-emails.js` | Audit | Write | 193 | analyze-emails.js - Deep analysis of 10,742 emails |
| `tools/ci/analyze-p72-crashes.js` | Audit | Read-only | 128 | P72 - Crash analysis on diagnostics-report.json |
| `tools/ci/analyze-real-collisions.js` | Audit | Write | 113 | analyze-real-collisions.js - P53 v2 |
| `tools/ci/analyze-recent-failures.js` | Audit | Read-only | 48 | analyze-recent-failures.js - look at recent failed builds |
| `tools/ci/analyze-tuya-local.js` | Audit | Read-only | 12 | analyze-tuya-local.js - check how many parallel fetchAll calls |
| `tools/ci/apply-blakadder-new-fps-r68.js` | Enricher/Maintenance | Write | 167 | P68: Apply 12 brand-new Blakadder fingerprints (R68 batch) |
| `tools/ci/apply-canonical-gaps-final.js` | Enricher/Maintenance | Write | 143 | apply-canonical-gaps-final.js |
| `tools/ci/apply-class-scale-sacred-fixes.js` | Enricher/Maintenance | Write | 174 | P168 - Apply class-scale sacred-couple / energy honesty fixes. |
| `tools/ci/apply-curtain-couples.js` | Enricher/Maintenance | Write | 267 | apply-curtain-couples.js (P2363 / P2363b verdict 2026-09-01) |
| `tools/ci/apply-forum-146735-silent.js` | Enricher/Maintenance | Write | 484 | apply-forum-146735-silent.js |
| `tools/ci/apply-learnmode-priority.js` | Enricher/Maintenance | Write | 47 | P2498 - apply class-aware learnmode to priority Zigbee drivers missing it. |
| `tools/ci/apply-p101-sacred-lot2.js` | Enricher/Maintenance | Write | 136 | P101 Lot2 - sacred-couple rehomes (mfr+pid) still stuck in generic_tuya. |
| `tools/ci/apply-p117-sacred-rehomes.js` | Enricher/Maintenance | Write | 125 | P117 - Sacred-couple rehomes from forum/Gmail/GitHub triage. |
| `tools/ci/apply-p122-multi-source-fixes.js` | Enricher/Maintenance | Write | 130 | P122 - Multi-source sacred/data fixes from forum/GH/diag sweep. |
| `tools/ci/apply-p2234-z2m-web-sacred.js` | Enricher/Maintenance | Write | 310 | P2234 - Sacred couples from external Z2M/ZHA web research (2026-07/08). |
| `tools/ci/apply-p2236-forum-integral-fix.js` | Enricher/Maintenance | Write | 314 | P2236 - Integral forum silent fixes (SHADOW). |
| `tools/ci/apply-p98-sacred-lot1.js` | Enricher/Maintenance | Write | 161 | P98 Lot1 - sacred-couple rehomes (mfr+pid) from generic/wrong-class drivers. |
| `tools/ci/apply-safe-timers.js` | Enricher/Maintenance | Write | 39 | apply-safe-timers.js |
| `tools/ci/apply-tb25-zemismart-couples.js` | Enricher/Maintenance | Write | 110 | apply-tb25-zemismart-couples.js |
| `tools/ci/assert-compose-drivers-exist.js` | Gate | Read-only | 36 | P2483 - Assert every app.json / compose driver id has drivers/<id>/ on disk. |
| `tools/ci/audit-forum.js` | Audit | Read-only | 26 | audit-forum.js - audit forum scraper |
| `tools/ci/audit-gh-writes.js` | Audit | Read-only | 72 | audit-gh-writes.js - find all scripts that POST/PUT to GitHub |
| `tools/ci/audit-homey-caps.js` | Audit | Write | 232 | Audit our drivers against the OFFICIAL Homey SDK3 capability list |
| `tools/ci/audit-p72-flow-cards-v2.js` | Audit | Read-only | 103 | P72 v2 - Tighter flow card cross-ref: |
| `tools/ci/audit-p72-flow-cards.js` | Audit | Read-only | 129 | P72 - Cross-ref every flow card ID used in driver.js against |
| `tools/ci/audit-p72-require-paths.js` | Audit | Read-only | 48 | P72 - Audit for require-path issues like the sensor_presence_radar bug. |
| `tools/ci/audit-p72-unsafe-methods.js` | Audit | Read-only | 73 | P72 - Audit for unsafe method calls in driver.js files. |
| `tools/ci/audit-rate-limits.js` | Audit | Read-only | 91 | audit-rate-limits.js - P54 Source of truth audit |
| `tools/ci/audit-regressions.js` | Audit | Write | 148 | audit-regressions.js - P57 Comprehensive Regressions & Degradations Audit |
| `tools/ci/audit-sacred-couple-dps.js` | Audit | Write | 279 | audit-sacred-couple-dps.js (P2212) |
| `tools/ci/automation-couple-guard.js` | Gate | Read-only | 181 | Automation couple guard - stops bots (auto-fix-all, master->stable/bastien sync, |
| `tools/ci/bare-zigbee-device-gate.js` | Gate | Read-only | 145 | bare-zigbee-device-gate.js |
| `tools/ci/battery-button-intelligence-gate.js` | Gate | Write | 308 | battery-button-intelligence-gate.js - P180 |
| `tools/ci/blakadder-couple-audit.js` | Audit | Write | 282 | P2819 - Blakadder full couple-aware audit vs our drivers |
| `tools/ci/blakadder-cross-ref.js` | Utility | Write | 294 | blakadder-cross-ref.js - P53 |
| `tools/ci/brute-force-token-scan.js` | Audit | Read-only | 69 | brute-force-token-scan.js |
| `tools/ci/build-fingerprint-shards.js` | Enricher/Maintenance | Write | 117 | build-fingerprint-shards.js (P2678) |
| `tools/ci/build-gmail-unique-fps.js` | Enricher/Maintenance | Write | 128 | build-gmail-unique-fps.js |
| `tools/ci/build-knowledge-graph.js` | Enricher/Maintenance | Write | 425 | build-knowledge-graph.js - P56 Knowledge Graph Builder |
| `tools/ci/build-z2m-cache.js` | Enricher/Maintenance | Write | 304 | tools/ci/build-z2m-cache.js v1.0.0 |
| `tools/ci/bump-actions-v4-to-v5-v2.js` | Enricher/Maintenance | Write | 111 | bump-actions-v4-to-v5-v2.js |
| `tools/ci/bump-actions-v4-to-v5.js` | Enricher/Maintenance | Write | 25 | Bulk-bump actions/checkout and actions/setup-node from v4 to v5 |
| `tools/ci/catalog-gap-comment.js` | Utility | Read-only | 60 | P3475 - Create or edit ONE marker comment on the tracking issue (#557) with the proven |
| `tools/ci/categorize-collisions.js` | Utility | Write | 125 | categorize-collisions.js - P53 v2 |
| `tools/ci/check-cron.js` | Gate | Read-only | 16 | check-cron.js - show current cron schedules of conflicting files |
| `tools/ci/check-empty-productid.js` | Gate | Read-only | 52 | check-empty-productid.js (P2309) |
| `tools/ci/check-import.js` | Gate | Read-only | 14 | check-import.js - Show what UnifiedSensorBase imports from battery |
| `tools/ci/check-johan-count.js` | Gate | Read-only | 30 | check-johan-count.js |
| `tools/ci/check-rate-limit.js` | Gate | Read-only | 18 | check-rate-limit.js |
| `tools/ci/check-stats.js` | Gate | Read-only | 7 | Gate script (check stats) under tools/ci. |
| `tools/ci/check-targets.js` | Gate | Read-only | 21 | check-targets.js |
| `tools/ci/classify-dual-app-change.js` | Utility | Read-only | 50 | classify-dual-app-change.js |
| `tools/ci/cleanup-ghost-workflows.js` | Utility | Read-only | 60 | tools/ci/cleanup-ghost-workflows.js - identify + delete ghost workflows |
| `tools/ci/compare-mfs-db.js` | Audit | Write | 76 | compare-mfs-db.js - compare mfs_db.json between master and stable |
| `tools/ci/compensate-incomplete-reports.js` | Audit | Write | 307 | compensate-incomplete-reports.js (P2418 / P2419 hang-proof) |
| `tools/ci/compose-mfsdb-class-guard.js` | Gate | Write | 131 | compose-mfsdb-class-guard.js (P92.68) |
| `tools/ci/contributor-repo-dump.js` | Utility | Write | 147 | contributor-repo-dump.js - READ-ONLY intel from sibling Homey Zigbee repos. |
| `tools/ci/couple-absent-search.js` | Utility | Write | 278 | couple-absent-search.js (P2365) |
| `tools/ci/coverage-dp-cluster-flow.js` | Utility | Write | 239 | coverage-dp-cluster-flow.js (P2247) |
| `tools/ci/cross-project-better-reimpl.js` | Utility | Write | 110 | P116 - Cross-project better reimplementation gate |
| `tools/ci/cross-ref-gmail-fps-v2.js` | Utility | Write | 174 | V2: Correct cross-ref - FPs = manufacturerName in zigbee section of driver.compose.json |
| `tools/ci/cross-ref-gmail-fps.js` | Utility | Write | 120 | Cross-ref Gmail FPs with our mfs_db + app.json + drivers |
| `tools/ci/cross-ref-mfs.js` | Utility | Read-only | 510 | cross-ref-mfs.js - v9.0.265 (P64.7) |
| `tools/ci/daily-knowledge-sync.js` | Enricher/Maintenance | Write | 149 | daily-knowledge-sync.js - P56 Daily Knowledge Graph Sync |
| `tools/ci/dashboard-state-summary.js` | Audit | Read-only | 49 | P76.8 / P2240: Dashboard state summary (single app + dual-app report) |
| `tools/ci/debug-events.js` | Utility | Read-only | 33 | Debug: print event types distribution |
| `tools/ci/debug-variants.js` | Utility | Read-only | 42 | Check Z2M cache for case variants of our 96 mfrs |
| `tools/ci/debug-water-valve.js` | Utility | Read-only | 30 | debug-water-valve.js |
| `tools/ci/dedup-duplicate-mfrs.js` | Enricher/Maintenance | Write | 166 | dedup-duplicate-mfrs.js (P58.11) |
| `tools/ci/device-io-facade-smoke.js` | Utility | Read-only | 166 | P102 DeviceIOFacade smoke - full API + compensation + fusion hooks. |
| `tools/ci/diag-forum-p94-routing.js` | Audit | Read-only | 91 | tools/ci/diag-forum-p94-routing.js |
| `tools/ci/diag-recursive-inbox-automate.js` | Audit | Write | 211 | diag-recursive-inbox-automate.js (P2233) |
| `tools/ci/diff-collision-baseline.js` | Audit | Read-only | 13 | Audit script (diff collision baseline) under tools/ci. |
| `tools/ci/download-gh.js` | Utility | Write | 62 | Utility script (download gh) under tools/ci. |
| `tools/ci/dp-registry.js` | Utility | Write | 258 | tools/ci/dp-registry.js v1.0.0 |
| `tools/ci/driver-class-fleet-enrich.js` | Enricher/Maintenance | Write | 212 | driver-class-fleet-enrich.js (P2372) |
| `tools/ci/dual-app-benefit-recent.js` | Utility | Write | 219 | P2543 - Dual-app intelligent benefit (BOTH). |
| `tools/ci/email-guard.js` | Gate | Write | 57 | P2957: no third-party personal email addresses in tracked files (forum users, store authors, |
| `tools/ci/enhance-locales.js` | Utility | Write | 220 | P31.5 - Locale Enhancement Script |
| `tools/ci/enrich-driver-settings-intelligent.js` | Enricher/Maintenance | Write | 231 | Intelligent driver settings enrichment (L99 / forum-driven) |
| `tools/ci/enrich-mfs-p2295-multi-identity.js` | Enricher/Maintenance | Write | 593 | enrich-mfs-p2295-multi-identity.js |
| `tools/ci/enrich-orig-wrappers.js` | Enricher/Maintenance | Read-only | 28 | P77.3: Add orig() wrapper to button drivers that lack it |
| `tools/ci/ensure-physical-flow-cards.js` | Utility | Write | 148 | ensure-physical-flow-cards.js (P205) |
| `tools/ci/extract-crash-details.js` | Utility | Write | 42 | extract-crash-details.js - extract full stack traces from crashes |
| `tools/ci/extract-forum-couples-once.js` | Utility | Write | 66 | Utility script (extract forum couples once) under tools/ci. |
| `tools/ci/extract-gmail-fps.js` | Utility | Write | 55 | Extract unique FPs from Gmail diagnostics + categorize |
| `tools/ci/final-emails-analysis.js` | Utility | Write | 190 | final-emails-analysis.js - comprehensive analysis of all 10,742 emails |
| `tools/ci/final-p9-state.js` | Utility | Read-only | 37 | final-p9-state.js |
| `tools/ci/find-global-timers.js` | Audit | Read-only | 41 | P76.3 v2: Find drivers using GLOBAL setTimeout/setInterval (not this.homey, not safe variant) |
| `tools/ci/find-missing-mfrs.js` | Audit | Read-only | 25 | P76.8: Find drivers missing manufacturerNames |
| `tools/ci/find-raw-capability-value-v2.js` | Audit | Read-only | 44 | P76.2 v2: Find ACTUAL raw setCapabilityValue (not super, not this.setCapabilityValue) |
| `tools/ci/find-raw-capability-value.js` | Audit | Read-only | 27 | P76.2: Find drivers using raw setCapabilityValue (not safe variant) |
| `tools/ci/find-raw-timers.js` | Audit | Read-only | 42 | P76.3: Find drivers using raw setTimeout/setInterval (not safe variant) |
| `tools/ci/find-syntax-errors.js` | Audit | Read-only | 43 | P72 - Find syntax errors in all drivers/ files. |
| `tools/ci/fix-double-prefix-flow-ids.js` | Enricher/Maintenance | Write | 183 | fix-double-prefix-flow-ids.js - v9.0.263 (P64.1) |
| `tools/ci/fix-double-slash-assets.js` | Enricher/Maintenance | Write | 67 | P2311: Homey compose expands `/{{driverAssetsPath}}/...` to `//drivers/...` |
| `tools/ci/fix-flow-card-dups-r68v2.js` | Enricher/Maintenance | Write | 91 | R68 v2: Fix flow card ID collisions across drivers (R65 had a bug) |
| `tools/ci/fix-unbound-catch-this-error.js` | Enricher/Maintenance | Write | 80 | P117 - Fix unbound .catch(this.error) crash vector (Gmail unbound_destroyed). |
| `tools/ci/fix-yaml-separators-v2.js` | Enricher/Maintenance | Write | 78 | fix-yaml-separators-v2.js - P53 (updated P55.1 for stable) |
| `tools/ci/fix-yaml-separators.js` | Enricher/Maintenance | Write | 65 | fix-yaml-separators.js - P53 |
| `tools/ci/flow-coherence-audit.js` | Audit | Read-only | 54 | tools/ci/flow-coherence-audit.js |
| `tools/ci/flow-titleformatted-args-gate.js` | Gate | Read-only | 47 | P2749f - Flow titleFormatted must include every arg for every locale. |
| `tools/ci/forum-deep-investigate.js` | Gate | Write | 203 | forum-deep-investigate.js |
| `tools/ci/forum-fetch-140352.js` | Enricher/Maintenance | Write | 351 | forum-fetch-140352.js - P53 v2 |
| `tools/ci/forum-fetch-146735.js` | Enricher/Maintenance | Write | 384 | forum-fetch-146735.js |
| `tools/ci/forum-fetch-post.js` | Enricher/Maintenance | Read-only | 36 | Quick tool to fetch a forum post by number |
| `tools/ci/forum-fetch-posts.js` | Enricher/Maintenance | Read-only | 73 | Get post IDs for specific post numbers from topic stream |
| `tools/ci/forum-full-analyze.js` | Audit | Write | 113 | forum-full-analyze.js - Classifies every post of the full forum topic: |
| `tools/ci/forum-full-retry.js` | Utility | Write | 82 | forum-full-retry.js - retries the missing post IDs with longer delays |
| `tools/ci/forum-full-scrape.js` | Enricher/Maintenance | Write | 106 | forum-full-scrape.js - Fetches EVERY post of the forum topic via the |
| `tools/ci/forum-threads-scan.js` | Audit | Read-only | 88 | One-off: fetch recent posts from Tuya/Zigbee forum threads, extract |
| `tools/ci/fp-count.js` | Utility | Read-only | 13 | Count FPs in fingerprints.json |
| `tools/ci/free-scrape-budget.js` | Enricher/Maintenance | Write | 145 | free-scrape-budget.js (P2372) |
| `tools/ci/generate-catch-all-snapshot.js` | Enricher/Maintenance | Write | 13 | tools/ci/generate-catch-all-snapshot.js |
| `tools/ci/get-job-failures.js` | Utility | Read-only | 22 | Get jobs + their conclusions for a given run |
| `tools/ci/gh-run-info.js` | Utility | Read-only | 20 | Get run info via API |
| `tools/ci/github-security-elementary-gate.js` | Gate | Read-only | 174 | P2383 - harden GitHub elementary security gate (P2206+) |
| `tools/ci/harden-mfs-db.js` | Utility | Write | 63 | harden-mfs-db.js (P2368) |
| `tools/ci/harvest-all-sources.js` | Enricher/Maintenance | Write | 155 | harvest-all-sources.js (P2365) |
| `tools/ci/image-full-audit.js` | Audit | Write | 129 | image-full-audit.js (P92.90) |
| `tools/ci/import-grok-bot-prompts.js` | Utility | Write | 81 | Utility script (import grok bot prompts) under tools/ci. |
| `tools/ci/inspect-all.js` | Audit | Read-only | 47 | inspect-all.js |
| `tools/ci/inspect-opencode-db.js` | Audit | Read-only | 43 | inspect-opencode-db.js |
| `tools/ci/intelligent-cache-bridge.js` | Utility | Read-only | 81 | intelligent-cache-bridge.js - stats / invalidate across CI cache dirs (SSOT). |
| `tools/ci/intelligent-github-respond.js` | Utility | Write | 271 | intelligent-github-respond.js - Ship 0 |
| `tools/ci/inventory-features-bugs.js` | Utility | Write | 171 | inventory-features-bugs.js (P2225) |
| `tools/ci/lint-bare-zigbee-device.js` | Utility | Write | 45 | Alias / baseline helper for bare-zigbee-device-gate.js |
| `tools/ci/list-runs.js` | Utility | Read-only | 10 | List runs via API to avoid gh wrapper issues |
| `tools/ci/market-driver-infer.js` | Utility | Read-only | 464 | market-driver-infer.js (P2231 / P2232) |
| `tools/ci/module-load-health.js` | Utility | Write | 309 | module-load-health.js - P187 |
| `tools/ci/non-diag-ids.js` | Audit | Read-only | 30 | P3221: shared lookup for UUIDs that look like Homey diag codes but are not (e.g. a forum post id). |
| `tools/ci/normalize-homey-changelog.js` | Utility | Write | 55 | P2964 - Normalize .homeychangelog.json to the shape Athom documents: |
| `tools/ci/ocr-delegate-preview.js` | Gate | Read-only | 19 | WHY(P2582): forfait-safe OCR delegate preview (no LLM). Windows uses ocr.cmd. |
| `tools/ci/ocr-delegate-rules.js` | Gate | Read-only | 22 | WHY(P2582): resolve Homey-tuned OCR rules for critical runtime paths. |
| `tools/ci/ocr-intelligent-cron.js` | Utility | Write | 159 | P2592 - Intelligent Alibaba Open Code Review (forfait / free) |
| `tools/ci/p2138-sacred-couple-matrix-gate.js` | Gate | Read-only | 222 | P2138 / sacred-couple matrix gate (HomeSuite + PresentSky lessons) |
| `tools/ci/p216-zcl-battery-half-percent-gate.js` | Gate | Read-only | 55 | P216 - refuse blind ZCL battery /2 on hot paths (100% -> 50%). |
| `tools/ci/p217-fork-harvest-gate.js` | Gate | Read-only | 119 | P217 fork / alternative-app harvest gate |
| `tools/ci/p2182-lock-tb25-wall-pids.js` | Utility | Write | 183 | Lock TB25 ZCL wall-switch sacred couples onto subdevice drivers |
| `tools/ci/p2270-apply-min-discoveries.js` | Enricher/Maintenance | Write | 133 | P2270 - Apply-min discoveries (tier A/B) |
| `tools/ci/p2270-regenerate-discoveries-md.js` | Enricher/Maintenance | Write | 138 | Regenerate discussion-harvest DISCOVERIES.md + fix JSON count. |
| `tools/ci/p2284-handleframe-chain-gate.js` | Gate | Read-only | 22 | P2284 gate - handleFrame chain must not blind-overwrite. |
| `tools/ci/p2415-pir-multicap-enrich.js` | Enricher/Maintenance | Write | 189 | P2415 - PIR / multi-cap presence enrich (verified couples only) |
| `tools/ci/p2448-rotary-knob-gate.js` | Gate | Read-only | 268 | P2448 - Rotary knob command-mode gate |
| `tools/ci/p2449-declared-flow-wire-gate.js` | Gate | Read-only | 189 | P2449 - Declared flow cards must be wirable (fleet) - optimized |
| `tools/ci/p244x-knob-flow-gate.js` | Gate | Read-only | 37 | P244x - single entry: P2448 + P2449 gates then critical tests (one npm hop). |
| `tools/ci/p2495-publish-path-gate.js` | Gate | Read-only | 213 | P2495 - Publish path + CI/CD Contre quoi gate |
| `tools/ci/p2500-capability-ux-gate.js` | Gate | Read-only | 114 | P2500 - Homey Capability UX Contre quoi gate |
| `tools/ci/p2520-complementary-variant-enrich-gate.js` | Gate | Read-only | 90 | P2520 - Complementary variant enrich gate |
| `tools/ci/p2525-t146735-local-first-gate.js` | Gate | Read-only | 35 | P2525 gate - T146735 local-first SSOT + wiring present. |
| `tools/ci/p2529-deep-functional-enrich-gate.js` | Gate | Read-only | 81 | p2529-deep-functional-enrich-gate.js |
| `tools/ci/p2530b-kq1l5eu5-wall-curtain-fix.js` | Enricher/Maintenance | Write | 84 | P2530b - strip forbidden kq1l5eu5 from curtain_motor; complete on wall_curtain_switch |
| `tools/ci/p2530d-wall-dimmer-firmware-mfr-sync.js` | Enricher/Maintenance | Write | 26 | Prefer exact form already present (unionStrings is case-insensitive) |
| `tools/ci/p2531-complementary-coverage-mega.js` | Utility | Write | 224 | P2531 - Complementary coverage mega enrich |
| `tools/ci/p2531-repair-complementary-shrink.js` | Utility | Write | 61 | P2531 repair - restore shrunk drivers from HEAD, then APPEND OEM overlays |
| `tools/ci/p2553-history-fleet-enable.js` | Utility | Write | 140 | P2553 - Intelligent History fleet enable (compose complementary) |
| `tools/ci/p2562-local-workflow-learn-gate.js` | Gate | Read-only | 65 | P2562 - Gate: EVERY workflow forces local learn + forfait (no cloud AI). |
| `tools/ci/p2570-johan-complementary-enrich.js` | Enricher/Maintenance | Write | 307 | P2570 - Johan Bendz complementary enrich (handover completion) |
| `tools/ci/p2571-t26439-complementary-enrich.js` | Enricher/Maintenance | Write | 148 | P2571 - T26439 (Johan thread) -> OUR app complementary enrich (silent). |
| `tools/ci/p2571-t26439-deep-harvest.js` | Enricher/Maintenance | Write | 168 | P2571 - Deep harvest Homey T26439 (Johan thread) -> OUR app only (silent). |
| `tools/ci/p2585-z2m-complementary-apply.js` | Enricher/Maintenance | Write | 190 | P2585b - Context-aware Z2M->Homey complementary couple apply (dry by default). |
| `tools/ci/p2585-z2m-herdsman-couple-diff.js` | Audit | Write | 188 | P2585 - Diff Z2M herdsman tuya fingerprints (mfr+pid) vs Homey drivers. |
| `tools/ci/p2585-z2m-surgical-enrich.js` | Enricher/Maintenance | Write | 183 | P2585c - Surgical complementary apply from Z2M herdsman research (verified couples only). |
| `tools/ci/p2610-bastien-external-multi-enrich.js` | Enricher/Maintenance | Write | 370 | P2610 - Bastien house external multi-source enrich (outbound-first) |
| `tools/ci/p2628-same-page-button-flow-ux.js` | Utility | Write | 248 | P2628 - Intelligent same-page Flow UX for X-gang remotes/walls |
| `tools/ci/p2629-vsxvaj9i-interview-lock.js` | Utility | Write | 266 | P2629 - Apply Bastien live interview `_TZ3000_vsxvaj9i`+`TS0043` |
| `tools/ci/p2630-axpdxqgu-interview-lock.js` | Utility | Write | 426 | P2630 - Apply Bastien live interview `_TZ3000_axpdxqgu`+`TS0041` |
| `tools/ci/p2631-bastien-mesh-complete.js` | Utility | Write | 315 | P2631 - Bastien live mesh completion from Homey Zigbee nodes table |
| `tools/ci/p2660-local-first-doctrine-gate.js` | Gate | Read-only | 67 | P2660 - Local-first doctrine gate (all apps) |
| `tools/ci/p2670-bastien-deep-enrich.js` | Enricher/Maintenance | Write | 279 | P2670 - Bastien deep complementary enrich (max variants + caps + settings) |
| `tools/ci/p2671-hobeian-fleet-enrich.js` | Enricher/Maintenance | Write | 275 | P2671 - HOBEIAN fleet recognition: case forms + missing Z2M pids + mfs |
| `tools/ci/p2675-curated-fingerprint-sacred-enrich.js` | Enricher/Maintenance | Write | 223 | P2675 - Curated fingerprints sacred-keep complementary enrich |
| `tools/ci/p2746-fleet-button-flow-enrich.js` | Enricher/Maintenance | Write | 146 | P2746 - Fleet enrich button/remote Homey Flows (Bastien) |
| `tools/ci/p2759-johan-l99-apply.js` | Enricher/Maintenance | Write | 63 | Audit water leak family (Johan #1041) |
| `tools/ci/p2800-agent-config-hidden-text-gate.js` | Gate | Read-only | 103 | P2800 - agent-config hidden-text gate (free, no AI). |
| `tools/ci/p2815-soil-couple-ssot-gate.js` | Gate | Read-only | 98 | P2815 - soil_sensor must be couple-driven (mfr+pid), not cartesian invent. |
| `tools/ci/p2819-apply-blakadder-severe.js` | Enricher/Maintenance | Write | 209 | P2819 - Surgical Blakadder severe wrong-class couple moves (dry-run default) |
| `tools/ci/p2820-apply-z2m-zha-severe.js` | Enricher/Maintenance | Write | 204 | P2820 - Surgical high-confidence Z2M/ZHA wrong-class moves (dry-run default) |
| `tools/ci/p2820-z2m-zha-quirks-couple-audit.js` | Audit | Write | 532 | P2820 - Z2M + ZHA quirks + protocol_quirk_table couple-aware audit (same depth as P2819 Blakadder) |
| `tools/ci/p2830-peer-apps-compose-complementary.js` | Utility | Write | 475 | P2830 - Peer Homey apps compose -> OUR drivers (intelligent rewrite, C1). |
| `tools/ci/p2832-peer-complementary-cron.js` | Utility | Write | 154 | P2832 - Peer complementary enrich cron orchestrator (free / autonomous) |
| `tools/ci/p2835-zemismart-official-complementary.js` | Utility | Write | 204 | P2835 - Official Zemismart Homey app + ZHA quirks -> OUR drivers (UNION). |
| `tools/ci/p2836-forum-zigbee-tag-harvest.js` | Enricher/Maintenance | Write | 156 | P2836 - Homey forum #zigbee tag silent harvest |
| `tools/ci/p2842-flow-publish-self-heal.js` | Utility | Write | 337 | P2842 - Free deterministic self-heal (forfait / AI_ALLOW_PAID=false / no paid AI) |
| `tools/ci/patch-missing-flow-listeners.js` | Enricher/Maintenance | Write | 247 | P131 - Patch missing registerRunListener for actuator flow cards. |
| `tools/ci/permisive-variant-matcher.js` | Utility | Read-only | 203 | P24.5 - Permissive Variant Detection |
| `tools/ci/post-issue-439-reply.js` | Utility | Read-only | 48 | post-issue-439-reply.js - P53 |
| `tools/ci/post-issue-506-reply.js` | Utility | Write | 40 | post-issue-506-reply.js |
| `tools/ci/post-issue-511-reply.js` | Utility | Write | 50 | Post a detailed reply to issue 511 |
| `tools/ci/preload-homey-stub.js` | Utility | Read-only | 17 | Preloader for lib-smoke-test: redirects require('homey') to the SDK stub |
| `tools/ci/process-emails-final.js` | Utility | Write | 193 | process-emails-final.js - final processing: missing FPs, crash patterns, generate report |
| `tools/ci/process-emails.js` | Utility | Write | 97 | process-emails.js - aggregate + analyze ALL email data from GHA gmail-diagnostics runs |
| `tools/ci/process-fresh-gmail.js` | Utility | Write | 138 | process-fresh-gmail.js - process the 551 fresh Gmail emails |
| `tools/ci/prune-phantom-capabilities.js` | Utility | Write | 196 | prune-phantom-capabilities.js - P181 |
| `tools/ci/read-issue-511.js` | Utility | Read-only | 13 | Read and display issue 511 with all comments |
| `tools/ci/read-issue.js` | Utility | Read-only | 22 | Read and display an issue + its comments |
| `tools/ci/refine-p2234-sacred-couple-aware.js` | Utility | Write | 347 | P2234b - Refine prior sacred-couple research (mfr unique device). |
| `tools/ci/render-enrichment-index.js` | Enricher/Maintenance | Write | 226 | render-enrichment-index.js |
| `tools/ci/retry-crawlers.js` | Utility | Write | 86 | retry-crawlers.js - P53 |
| `tools/ci/rules-enforcement-matrix.js` | Utility | Write | 191 | rules-enforcement-matrix.js - P183 |
| `tools/ci/run-critical-tests-track-adaptive.js` | Utility | Read-only | 52 | P2611 - run critical tests adaptively per dual-app track. |
| `tools/ci/run-node-test.js` | Utility | Read-only | 13 | Utility script (run node test) under tools/ci. |
| `tools/ci/runtime-safety-gate.js` | Gate | Read-only | 68 | R21 static runtime-safety check (heuristic, per file). Runs on files changed vs a base ref |
| `tools/ci/sacred-couple-dry-gate.js` | Gate | Write | 108 | sacred-couple-dry-gate.js |
| `tools/ci/save-gmail-body.js` | Utility | Write | 18 | Utility script (save gmail body) under tools/ci. |
| `tools/ci/scaffold-p2621-wifi-dedicated.js` | Utility | Write | 116 | P2621 - one-shot scaffold helper (MASTER_ONLY dedicated wifi drivers). |
| `tools/ci/search-climate-trigger.js` | Utility | Read-only | 36 | search-climate-trigger.js |
| `tools/ci/search-tokens.js` | Utility | Read-only | 86 | search-tokens.js - thoroughly search for GH tokens |
| `tools/ci/smart-features-brand-scrub-gate.js` | Gate | Read-only | 83 | Brand-scrub gate for user-facing Homey flow titles/hints. |
| `tools/ci/smart-investigate.js` | Gate | Write | 248 | smart-investigate.js - P56 Smart Autonomous Investigator |
| `tools/ci/smart-update-orchestrator.js` | Enricher/Maintenance | Read-only | 152 | Smart Update Orchestrator (P58.3) |
| `tools/ci/stagger-cron.js` | Utility | Write | 23 | stagger-cron.js - Stagger cron schedules to avoid simultaneous runs |
| `tools/ci/strip-changelog-backticks.js` | Utility | Write | 19 | Supprime les backticks du changelog (le script d'extraction du pipeline |
| `tools/ci/strip-curated-couple-removals.js` | Utility | Write | 84 | P3395 - enforce config/architecture/curated-couple-removals.json DURING enrichment. |
| `tools/ci/strip-phantom-battery-mains.js` | Utility | Write | 95 | P115 - Strip phantom measure_battery from mains+power drivers. |
| `tools/ci/strip-registry-forbidden-compose.js` | Utility | Write | 121 | strip-registry-forbidden-compose.js (P2523) |
| `tools/ci/study-z2m-ts0041.js` | Utility | Read-only | 31 | Find lines mentioning TS0041 |
| `tools/ci/sync-appjson-flow-dedupe.js` | Enricher/Maintenance | Write | 100 | sync-appjson-flow-dedupe.js (P2376) |
| `tools/ci/sync-compose-to-mfs-db.js` | Enricher/Maintenance | Write | 295 | sync-compose-to-mfs-db.js (P2368) |
| `tools/ci/sync-dp-couple-knowledge.js` | Enricher/Maintenance | Write | 218 | sync-dp-couple-knowledge.js (P2247) |
| `tools/ci/sync-enrichment-profiles.js` | Enricher/Maintenance | Read-only | 24 | sync-enrichment-profiles.js |
| `tools/ci/sync-registry-couples-to-compose.js` | Enricher/Maintenance | Write | 78 | Sync user-misattribution-registry sacred couples into canonical driver compose. |
| `tools/ci/sync-root-package-version.js` | Enricher/Maintenance | Write | 131 | P2454 - Root-only package version sync + package-lock integrity. |
| `tools/ci/sync-valve-ef00-clusters.js` | Enricher/Maintenance | Write | 19 | Enricher/Maintenance script (sync valve ef00 clusters) under tools/ci. |
| `tools/ci/sync-wifi-pair-configure.js` | Enricher/Maintenance | Write | 67 | P2471: sync drivers/wifi_generic/pair/configure.html to all wifi_* pair UIs. |
| `tools/ci/test-aggregate-error-fixer.js` | Gate | Read-only | 219 | Test aggregate-error-fixer (P58.6) |
| `tools/ci/test-button-visual.js` | Utility | Read-only | 116 | test-button-visual.js - P54 test suite for ButtonVisual |
| `tools/ci/test-class-extends-guard.js` | Gate | Read-only | 121 | Test suite for lib/utils/ClassExtendsGuard.js |
| `tools/ci/test-crash-prevention.js` | Utility | Read-only | 215 | Test suite for lib/utils/CrashPrevention.js - v9.0.260 (P63) |
| `tools/ci/test-dedup-duplicate-mfrs.js` | Enricher/Maintenance | Read-only | 85 | Test dedup-duplicate-mfrs.js (P58.11) |
| `tools/ci/test-flow-card-coverage.js` | Utility | Read-only | 174 | test-flow-card-coverage.js - P75.32: Test flow card and mixin modules |
| `tools/ci/test-imap.js` | Utility | Read-only | 59 | test-imap.js - test Gmail IMAP with App Password directly |
| `tools/ci/test-knowledge-graph.js` | Utility | Read-only | 94 | test-knowledge-graph.js - Test suite for P56 knowledge graph |
| `tools/ci/test-manufacturer-name-accessor.js` | Utility | Read-only | 141 | Test suite for ManufacturerNameAccessor - v9.0.249 (P59) |
| `tools/ci/test-mfs-db-fixes-p61.js` | Enricher/Maintenance | Read-only | 163 | Test suite for P61 mfs_db fixes (forum post #2090-#2110) |
| `tools/ci/test-mixin-coverage.js` | Utility | Read-only | 240 | test-mixin-coverage.js - P75.32: Test critical mixins not yet covered |
| `tools/ci/test-oauth.js` | Utility | Read-only | 83 | test-oauth.js - test OAuth refresh and Gmail API directly |
| `tools/ci/test-orchestrator.js` | Utility | Read-only | 117 | Test smart-update-orchestrator + token-sanity-check (P58.3) |
| `tools/ci/test-p62-publish-fixes.js` | Enricher/Maintenance | Read-only | 198 | Test suite for P62 publish fixes - v9.0.253 (2026-07-15) |
| `tools/ci/test-p64-10-soil-sensor.js` | Utility | Read-only | 169 | tools/ci/test-p64-10-soil-sensor.js |
| `tools/ci/test-p64-11-infrastructure.js` | Utility | Read-only | 166 | tools/ci/test-p64-11-infrastructure.js |
| `tools/ci/test-p64-12-zg204-driver.js` | Utility | Read-only | 150 | tools/ci/test-p64-12-zg204-driver.js |
| `tools/ci/test-p64-13-z2m-cross-ref.js` | Utility | Read-only | 125 | tools/ci/test-p64-13-z2m-cross-ref.js |
| `tools/ci/test-p68-blakadder-integration.js` | Utility | Read-only | 95 | P68: Test for R68 Blakadder integration |
| `tools/ci/test-p75-32-coverage.js` | Utility | Read-only | 58 | test-p75-32-coverage.js - P75.32: Master test runner for new coverage tests |
| `tools/ci/test-pairing-gate.js` | Gate | Read-only | 94 | P2940 - test pairing gate. Lists lib/ and drivers/ JS files added or changed against a base ref |
| `tools/ci/test-r68-flow-card-unique.js` | Utility | Read-only | 56 | R68 v2 test: Verify no cross-driver flow card ID collisions remain |
| `tools/ci/test-regex.js` | Utility | Read-only | 12 | Utility script (test regex) under tools/ci. |
| `tools/ci/test-regression-audit.js` | Audit | Read-only | 138 | test-regression-audit.js - P75.32: Test that known regressions don't reappear |
| `tools/ci/test-sdk3-compat.js` | Utility | Read-only | 24 | Utility script (test sdk3 compat) under tools/ci. |
| `tools/ci/test-sleepy-device-init.js` | Utility | Read-only | 283 | Test suite for SleepyDeviceInit - v9.0.251 (P60) |
| `tools/ci/test-smart-fetch.js` | Enricher/Maintenance | Write | 160 | Test suite for smart-fetch.js (P55) |
| `tools/ci/test-svg-optimizer.js` | Utility | Read-only | 120 | Test SVG optimizer (P58) |
| `tools/ci/test-tuya-local-isolated.js` | Utility | Read-only | 40 | test-tuya-local-isolated.js - Test if the parallel fetchAll works in GHA-like conditions |
| `tools/ci/three-way-promote.js` | Utility | Write | 195 | P3019d: three-way promote decision (merge-base / target / Bastien) for cross-branch promotes. |
| `tools/ci/token-sanity-check.js` | Gate | Read-only | 103 | Token Sanity Check (P58.3) |
| `tools/ci/translate-settings-blocks.js` | Utility | Write | 127 | translate-settings-blocks.js (v9.0.374) |
| `tools/ci/triage-failed-runs.js` | Utility | Write | 64 | Triage all failed GHA runs in last 7 days |
| `tools/ci/update-changelog-p76.js` | Enricher/Maintenance | Write | 10 | Update stable changelog with P76 entry |
| `tools/ci/update-scene-recall-langs.js` | Enricher/Maintenance | Write | 117 | P31.5.2 - Update existing scene_recall triggers to add nl/de translations |
| `tools/ci/verify-workflow-fix.js` | Enricher/Maintenance | Read-only | 5 | Enricher/Maintenance script (verify workflow fix) under tools/ci. |
| `tools/ci/workflow-estate-gate.js` | Gate | Write | 188 | workflow-estate-gate.js (P193) |
| `tools/ci/workflow-smoke-p2226.js` | Utility | Write | 92 | workflow-smoke-p2226.js - parse + dry-run key workflows / scripts (P2226) |
