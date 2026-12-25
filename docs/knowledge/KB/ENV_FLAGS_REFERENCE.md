# Environment flags reference (P3696)

Reference covering the 222 `process.env.*` flags listed as undocumented in [DOC_COVERAGE](DOC_COVERAGE.md). Grouped by subsystem with actual readers under `lib/`, `scripts/`, and `tools/`. Values are never stored here; secrets remain in GitHub Actions Secrets only.

## AI & Forfait Controls (2 flags)

| Flag | Readers | Where read |
|---|---:|---|
| `AI_ENRICH` | 1 | `scripts/maintenance/sdk3-smart-linter.js` |
| `AI_SOFT_STOP_PERCENT` | 2 | `scripts/automation/token-budget.js`, `tools/ci/ai-plan-guard.js` |

## CI Gates, Limits & Safety (11 flags)

| Flag | Readers | Where read |
|---|---:|---|
| `ALLOW_BOT_ISSUE_CLOSE` | 1 | `tools/ci/auto-bot-issue-triage.js` |
| `CI_BRANCHES` | 1 | `scripts/digest/ci-health.js` |
| `CI_DAYS` | 1 | `scripts/digest/ci-health.js` |
| `CI_IGNORE` | 1 | `scripts/digest/ci-health.js` |
| `CI_PAGES` | 1 | `scripts/digest/ci-health.js` |
| `COMBO_CAP_DRIVER` | 1 | `scripts/automation/digest.cjs` |
| `COMBO_CAP_TOTAL` | 1 | `scripts/automation/digest.cjs` |
| `COMPACT_VERBOSE` | 2 | `scripts/maintenance/compact-zigbee-identifiers.cjs`, `scripts/prepare-publish.js` |
| `FORCE_MASTER_GATES` | 1 | `tools/ci/l99-dual-app-enrich-gates.js` |
| `FORCE_SCAN` | 1 | `scripts/scanners/forum-category-scan.js` |
| `MAX_LINT_FILES` | 1 | `scripts/maintenance/sdk3-smart-linter.js` |

## GitHub, Athom & Publish (56 flags)

| Flag | Readers | Where read |
|---|---:|---|
| `AUTO_COMMIT_MAX_PER_DAY` | 1 | `scripts/ci/safe-auto-commit.js` |
| `BASTIEN_PROMOTE_MAX` | 1 | `tools/ci/bastien-promote-upstream.js` |
| `BASTIEN_REF` | 1 | `tools/ci/bastien-promote-upstream.js` |
| `GH_PATH` | 1 | `tools/ci/token-sanity-check.js` |
| `GITHUB_ACTIONS` | 5 | `scripts/ci/disk-inode-guard.js`, `scripts/ci/platform-budget-gate.js`, `scripts/ci/publish-size-gate.cjs` (+2) |
| `GITHUB_ACTOR` | 1 | `scripts/ci/safe-auto-commit.js` |
| `GITHUB_API_URL` | 1 | `scripts/automation/gh.cjs` |
| `GITHUB_BASE_REF` | 1 | `scripts/ci/autonomous-review.cjs` |
| `GITHUB_ENV` | 2 | `scripts/ci/homey-token-refresh.js`, `scripts/prepare-publish.js` |
| `GITHUB_EVENT_NAME` | 5 | `scripts/ci/routine-feed.js`, `scripts/ci/safe-auto-commit.js`, `scripts/digest/digest-event.js` (+2) |
| `GITHUB_EVENT_PATH` | 3 | `scripts/digest/digest-event.js`, `scripts/digest/triage.js`, `scripts/scanners/intake-triage.js` |
| `GITHUB_JOB` | 1 | `tools/ci/local-workflow-learn.js` |
| `GITHUB_OUTPUT` | 14 | `scripts/automation/scheduler.js`, `scripts/automation/wait-pr-checks.cjs`, `scripts/autonomy/autofix-gate.js` (+11) |
| `GITHUB_REF_NAME` | 7 | `scripts/ci/autonomous-review.cjs`, `scripts/ci/standing-rules-gate.js`, `scripts/kb/z2m-coverage.js` (+4) |
| `GITHUB_REPOSITORY` | 15 | `scripts/automation/gh.cjs`, `scripts/autonomy/bot-revert.js`, `scripts/ci/platform-budget-gate.js` (+12) |
| `GITHUB_RUN_ATTEMPT` | 1 | `scripts/ci/routine-feed.js` |
| `GITHUB_RUN_ID` | 12 | `scripts/automation/journal.cjs`, `scripts/ci/repo-autopilot.js`, `scripts/ci/routine-feed.js` (+9) |
| `GITHUB_SERVER_URL` | 1 | `scripts/ci/safe-auto-commit.js` |
| `GITHUB_SHA` | 4 | `scripts/ci/manifest-budget.js`, `scripts/ci/routine-feed.js`, `scripts/prepare-publish.js` (+1) |
| `GITHUB_WORKFLOW` | 2 | `scripts/progress/ledger-cli.js`, `tools/ci/local-workflow-learn.js` |
| `GITHUB_WORKFLOW_REF` | 1 | `tools/ci/local-workflow-learn.js` |
| `HOMEY_API_RETRIES` | 1 | `scripts/automation/dashboard-monitor.js` |
| `HOMEY_APP_DIAG_DIR` | 1 | `tools/ci/inbox-diag-uuid-harvest.js` |
| `HOMEY_APP_ID` | 1 | `scripts/ci/version-health-check.js` |
| `HOMEY_ARCHIVE_MAX_MB` | 1 | `scripts/direct-api-publish.js` |
| `HOMEY_BRANCHES` | 1 | `scripts/digest/homey-digest.js` |
| `HOMEY_BUILD_DIR` | 2 | `scripts/maintenance/optimize-build-images.cjs`, `scripts/maintenance/optimize-build-svgs.cjs` |
| `HOMEY_BUILD_FAILURE_POLL_RETRIES` | 1 | `scripts/direct-api-publish.js` |
| `HOMEY_BUILD_POLL_INTERVAL_MS` | 1 | `scripts/direct-api-publish.js` |
| `HOMEY_BUILD_POLL_TIMEOUT_MS` | 1 | `scripts/direct-api-publish.js` |
| `HOMEY_CHECK_FINAL_PUBLISH_DIR` | 1 | `scripts/ci/publish-size-gate.cjs` |
| `HOMEY_DIAG_PUPPETEER` | 1 | `scripts/ci/scan-homey-crashes-for-uuid.js` |
| `HOMEY_DIAG_REQUIRE` | 1 | `scripts/ci/fetch-homey-app-diag-by-uuid.js` |
| `HOMEY_DIAG_UUID` | 3 | `scripts/ci/fetch-homey-app-diag-by-uuid.js`, `scripts/ci/gmail-search-diag-uuid.js`, `scripts/ci/scan-homey-crashes-for-uuid.js` |
| `HOMEY_IMAGE_OPTIMIZER_STRICT` | 1 | `scripts/maintenance/optimize-build-images.cjs` |
| `HOMEY_IMAGE_OPTIMIZE_CONCURRENCY` | 1 | `scripts/maintenance/optimize-build-images.cjs` |
| `HOMEY_INCLUDE_MFS_DB` | 3 | `lib/dynamic/AutonomousEnricher.js`, `scripts/maintenance/prune-publish-payload.cjs`, `scripts/prepare-publish.js` |
| `HOMEY_MFS_DB_PATH` | 1 | `scripts/maintenance/compact-zigbee-identifiers.cjs` |
| `HOMEY_P3200_PUBLISH_GATE` | 1 | `scripts/prepare-publish.js` |
| `HOMEY_PUBLISH_APPJSON` | 2 | `scripts/ci/publish-size-gate.cjs`, `scripts/prepare-publish.js` |
| `HOMEY_PUBLISH_BASELINE_PATH` | 1 | `scripts/maintenance/compact-zigbee-identifiers.cjs` |
| `HOMEY_PUBLISH_DIR` | 1 | `scripts/ci/platform-budget-gate.js` |
| `HOMEY_PUBLISH_PATH` | 1 | `scripts/direct-api-publish.js` |
| `HOMEY_REPO` | 2 | `scripts/digest/ci-health.js`, `scripts/digest/homey-digest.js` |
| `HOMEY_SOURCE_ESTIMATE_MAX_MB` | 1 | `scripts/automation/performance-check.js` |
| `HOMEY_UPLOAD_MAX_ATTEMPTS` | 1 | `scripts/direct-api-publish.js` |
| `HOMEY_ZIGBEE_MAX_CASE_FORMS` | 3 | `scripts/kb/z2m-coverage.js`, `scripts/maintenance/compact-zigbee-identifiers.cjs`, `scripts/prepare-publish.js` |
| `HOMEY_ZIGBEE_MAX_DRIVER_COMBOS` | 3 | `scripts/maintenance/compact-zigbee-identifiers.cjs`, `scripts/maintenance/publish-baseline-gate.cjs`, `scripts/prepare-publish.js` |
| `HOMEY_ZIGBEE_PID_REDUCE_OVER` | 1 | `scripts/maintenance/compact-zigbee-identifiers.cjs` |
| `HOMEY_ZIGBEE_PRUNE_SYNTHETIC` | 1 | `scripts/maintenance/compact-zigbee-identifiers.cjs` |
| `PUBLISH_DIAGNOSTIC_CATALOGUE` | 2 | `scripts/automation/changelog-publish-gate.js`, `scripts/prepare-publish.js` |
| `PUBLISH_DIAGNOSTIC_MIN_DRIVERS` | 1 | `scripts/prepare-publish.js` |
| `PUBLISH_SOURCE_DIR` | 1 | `scripts/direct-api-publish.js` |
| `SOAK_H` | 1 | `scripts/ci/standing-rules-gate.js` |
| `STABLE_ROOT` | 3 | `tools/ci/bastien-promote-upstream.js`, `tools/ci/dashboard-both-apps.js`, `tools/ci/dual-app-benefit-recent.js` |
| `TRACKING_ISSUE` | 1 | `scripts/leads/strict-apply.js` |

## Diagnostics, Email & Forum (24 flags)

| Flag | Readers | Where read |
|---|---:|---|
| `DIAG_MAX_UUIDS` | 1 | `scripts/ci/diag-investigate-orchestrator.js` |
| `DIAG_REPORT_DIR` | 1 | `scripts/digest/homey-digest.js` |
| `DIAG_SKIP_FETCH` | 1 | `scripts/ci/diag-investigate-orchestrator.js` |
| `DIAG_TRACE` | 1 | `lib/utils/parse-trace.js` |
| `DISCOURSE_USER_API_CLIENT_ID` | 1 | `scripts/scanners/forum-harvest-leads.js` |
| `DISCOURSE_USER_API_KEY` | 1 | `scripts/scanners/forum-harvest-leads.js` |
| `FORUM_BACKOFF_HOURS` | 1 | `scripts/digest/forum-watch.js` |
| `FORUM_BASE` | 1 | `scripts/digest/forum-watch.js` |
| `FORUM_BOOTSTRAP` | 1 | `scripts/digest/forum-watch.js` |
| `FORUM_MAX_NEW` | 1 | `scripts/digest/forum-watch.js` |
| `FORUM_MAX_POSTS` | 1 | `tools/ci/forum-fetch-146735.js` |
| `FORUM_MAX_REQUESTS` | 1 | `scripts/digest/forum-watch.js` |
| `FORUM_NOTIFY` | 1 | `scripts/digest/forum-watch.js` |
| `FORUM_PM_DISPATCH_DIAG` | 1 | `tools/ci/forum-dispatch-diag-if-new.js` |
| `FORUM_PM_MAX_THREADS` | 1 | `tools/ci/forum-pm-read-only.js` |
| `FORUM_USERNAME` | 1 | `tools/ci/forum-pm-read-only.js` |
| `FORUM_USE_PUPPETEER` | 1 | `tools/ci/forum-fetch-140352.js` |
| `GMAIL_APP_PASSWORD_TEST` | 1 | `tools/ci/test-imap.js` |
| `GMAIL_CREDS` | 1 | `tools/shadow-mode/runner.js` |
| `OCR_FORCE` | 1 | `tools/ci/ocr-intelligent-cron.js` |
| `OCR_FROM` | 2 | `tools/ci/ocr-delegate-preview.js`, `tools/ci/ocr-intelligent-cron.js` |
| `OCR_INSTALL` | 1 | `tools/ci/ocr-intelligent-cron.js` |
| `OCR_STRICT` | 1 | `tools/ci/ocr-intelligent-cron.js` |
| `OCR_TO` | 2 | `tools/ci/ocr-delegate-preview.js`, `tools/ci/ocr-intelligent-cron.js` |

## Runtime, Paths & Debug (129 flags)

| Flag | Readers | Where read |
|---|---:|---|
| `APPDATA` | 5 | `scripts/automation/dashboard-monitor.js`, `scripts/ci/fetch-homey-app-diag-by-uuid.js`, `scripts/ci/homey-token-refresh.js` (+2) |
| `AUDIT_VERBOSE` | 1 | `scripts/ci/capability-coherence-audit.js` |
| `AUTOMATION_GH_PAUSE_MS` | 1 | `scripts/automation/gh.cjs` |
| `AUTOMATION_JOURNAL` | 1 | `scripts/automation/journal.cjs` |
| `AUTONOMY_FEATURE` | 1 | `scripts/ci/autonomy-learn.js` |
| `AUTOPILOT_DRY` | 1 | `scripts/ci/repo-autopilot.js` |
| `AUTOREPLY_MAX_PER_DAY` | 1 | `scripts/diag/auto-reply-bastien.js` |
| `AUTOREPLY_SEND` | 1 | `scripts/diag/auto-reply-bastien.js` |
| `AUTOREPLY_SINCE_DAYS` | 1 | `scripts/diag/auto-reply-bastien.js` |
| `BOOTBUDGET_HOST_HEAP` | 1 | `lib/performance/BootBudget.js` |
| `BOOTBUDGET_LIVE_RSS` | 1 | `lib/performance/BootBudget.js` |
| `BOT_BATCH` | 1 | `scripts/ci/bot-batch.js` |
| `BOT_MODE` | 1 | `scripts/lib/bot-silence.js` |
| `COMMITS_24H` | 1 | `scripts/ci/autonomy-learn.js` |
| `COMPENSATE_MAX_MS` | 1 | `tools/ci/compensate-incomplete-reports.js` |
| `COMPENSATE_SKIP_INVESTIGATE` | 1 | `tools/ci/compensate-incomplete-reports.js` |
| `COMPENSATE_SOFT_EXIT` | 1 | `tools/ci/compensate-incomplete-reports.js` |
| `CRAWL4AI_BASE_URL` | 1 | `lib/scraper/FreeScrapeStack.js` |
| `DAY_CAP` | 1 | `scripts/perf/p3065-lifecycle-leak-harness.js` |
| `DEADMAN_DRY_RUN` | 1 | `scripts/ci/grok-off-deadman.js` |
| `DEDUPE_DRIVER_IMAGES` | 1 | `scripts/maintenance/dedupe-packaged-driver-images.cjs` |
| `DEV_INV_DEBUG` | 1 | `tools/ci/device-investigator.js` |
| `DIGEST_DRY_RUN` | 1 | `scripts/digest/lib.js` |
| `DIGEST_EVENT_DEDUPE_MIN` | 1 | `scripts/digest/digest-event.js` |
| `DIGEST_FORCE` | 1 | `scripts/digest/lib.js` |
| `DIGEST_IGNORE_ACTORS` | 1 | `scripts/digest/digest-event.js` |
| `DIGEST_JOB` | 1 | `scripts/digest/leads.js` |
| `DIGEST_LEADS_OUT` | 1 | `scripts/digest/leads.js` |
| `DIGEST_LINK_MAX` | 1 | `scripts/digest/leads.js` |
| `DIGEST_MIN_RATE_REMAINING` | 1 | `scripts/digest/lib.js` |
| `DIGEST_OCR_LANGS` | 1 | `scripts/digest/leads.js` |
| `DIGEST_OCR_MAX` | 1 | `scripts/digest/leads.js` |
| `DIGEST_STATE_FILE` | 1 | `scripts/digest/lib.js` |
| `DIGEST_USE_GH_CLI` | 1 | `scripts/digest/lib.js` |
| `DISK_GUARD_FAIL` | 1 | `scripts/ci/disk-inode-guard.js` |
| `DISK_GUARD_PATH` | 1 | `scripts/ci/disk-inode-guard.js` |
| `DISK_GUARD_SOFT` | 1 | `scripts/ci/disk-inode-guard.js` |
| `DISK_GUARD_WARN` | 1 | `scripts/ci/disk-inode-guard.js` |
| `DOMOTICZ_TIME_BUDGET_S` | 1 | `scripts/scanners/domoticz-scanner.js` |
| `EXPECTED_APP_VERSION` | 1 | `scripts/automation/dashboard-monitor.js` |
| `EXPECTED_BUILD_STATE` | 1 | `scripts/automation/dashboard-monitor.js` |
| `GITMINE_BRANCHES` | 1 | `scripts/digest/git-mine.js` |
| `GITMINE_MAX_PAGES` | 1 | `scripts/digest/git-mine.js` |
| `GITMINE_REPO` | 1 | `scripts/digest/git-mine.js` |
| `GIT_BIN` | 1 | `tools/ci/check-collision-safety.js` |
| `GOOGLE_CSE_CX` | 1 | `scripts/research/cross-research.js` |
| `GOOGLE_CSE_KEY` | 1 | `scripts/research/cross-research.js` |
| `GUARD_ROOT` | 1 | `tools/ci/automation-couple-guard.js` |
| `HEAD_SHA` | 1 | `scripts/automation/wait-pr-checks.cjs` |
| `INBOX_DIAG_FETCH` | 1 | `tools/ci/inbox-diag-uuid-harvest.js` |
| `INFER_ENRICH_APPLY_MAX` | 1 | `tools/ci/infer-enrich-from-incomplete.js` |
| `INSPIRATION_EXTRA_REPOS` | 1 | `scripts/digest/inspiration-scan.js` |
| `INSPIRATION_MAX_ITEMS` | 1 | `scripts/digest/inspiration-scan.js` |
| `INSPIRATION_MAX_LOOKUPS` | 1 | `scripts/digest/inspiration-scan.js` |
| `INSPIRATION_OWNER` | 1 | `scripts/digest/inspiration-scan.js` |
| `INSPIRATION_PER_REPO` | 1 | `scripts/digest/inspiration-scan.js` |
| `INSPIRATION_REPOS` | 1 | `scripts/digest/inspiration-scan.js` |
| `INTEL_LOG_JSON` | 1 | `tools/ci/intelligent-logger.js` |
| `INTEL_LOG_LEVEL` | 1 | `tools/ci/intelligent-logger.js` |
| `JOB_CONCLUSION` | 1 | `tools/ci/local-workflow-learn.js` |
| `JOHAN_COMMENT_MAX` | 1 | `tools/ci/johan-dump.js` |
| `JOHAN_ISSUE_MAX_PAGES` | 1 | `tools/ci/johan-dump.js` |
| `JOHAN_PR_MAX_PAGES` | 1 | `tools/ci/johan-dump.js` |
| `KB_FORCE` | 1 | `scripts/kb/kb-import.js` |
| `KB_MAX_BYTES` | 1 | `scripts/kb/build-compact.js` |
| `KB_OUT` | 1 | `scripts/kb/build-compact.js` |
| `KB_OUT_DIR` | 1 | `scripts/kb/build-homey-kb.js` |
| `KB_STORE_DIR` | 1 | `scripts/kb/build-homey-kb.js` |
| `LEDGER_BY` | 1 | `scripts/progress/ledger-cli.js` |
| `LOGCOUNT` | 1 | `scripts/perf/p3065-lifecycle-leak-harness.js` |
| `LOG_LEVEL` | 2 | `lib/tuya-engine/utils/logger.js`, `tools/ci/intelligent-logger.js` |
| `LOOKUP_CODE_SEARCH_MAX` | 1 | `scripts/digest/lookup.js` |
| `LOSSLESS_SHRINK` | 1 | `scripts/maintenance/lossless-shrink-payload.cjs` |
| `MASTER_ROOT` | 1 | `tools/ci/dual-app-benefit-recent.js` |
| `MEMORY_BUDGET_MB` | 1 | `scripts/ci/memory-budget.js` |
| `P2571_MAX_POSTS` | 1 | `tools/ci/p2571-t26439-deep-harvest.js` |
| `P3201_BRANCH` | 1 | `scripts/prepare-publish.js` |
| `P3362_UPLOAD_DIR` | 1 | `scripts/ci/apple-home-coherence.cjs` |
| `PARSE_TRACE` | 1 | `lib/utils/parse-trace.js` |
| `PEER_COMPOSE_APPLY` | 1 | `tools/ci/p2832-peer-complementary-cron.js` |
| `PEER_COMPOSE_ENRICH_DISABLED` | 1 | `tools/ci/p2832-peer-complementary-cron.js` |
| `PEER_COMPOSE_SKIP_MEGA` | 1 | `tools/ci/p2832-peer-complementary-cron.js` |
| `PEER_COMPOSE_SKIP_PRUNE` | 1 | `tools/ci/p2832-peer-complementary-cron.js` |
| `PII_MASKING` | 1 | `lib/utils/mask-pii.js` |
| `PLATFORM_BUDGET_MODE` | 1 | `scripts/ci/platform-budget-gate.js` |
| `PREFLIGHT_MAX_APPJSON_MB` | 1 | `scripts/ci/payload-preflight.cjs` |
| `PREFLIGHT_MAX_PATH` | 1 | `scripts/ci/payload-preflight.cjs` |
| `PRE_COMMIT_WARN_PRINT` | 1 | `scripts/PRE_COMMIT_CHECKS.js` |
| `PUSH_RETRY_ATTEMPTS` | 1 | `scripts/ci/push-with-retry.js` |
| `PUSH_RETRY_BRANCH` | 1 | `scripts/ci/bot-batch.js` |
| `QUIRKS_DB` | 1 | `scripts/digest/quirks.js` |
| `QUIRKS_DISCOURSE_MAX` | 1 | `scripts/digest/quirks-scan.js` |
| `QUIRKS_FORUMS` | 1 | `scripts/digest/quirks-scan.js` |
| `QUIRKS_GH_MAX` | 1 | `scripts/digest/quirks-scan.js` |
| `QUIRKS_LEADS_DIR` | 1 | `scripts/digest/quirks-scan.js` |
| `QUIRKS_RECHECK_DAYS` | 1 | `scripts/digest/quirks-scan.js` |
| `QUIRKS_TRACKERS` | 1 | `scripts/digest/quirks-scan.js` |
| `RULES_BRANCH` | 1 | `scripts/ci/standing-rules-gate.js` |
| `RULES_RANGE` | 1 | `scripts/ci/standing-rules-gate.js` |
| `SETTLE` | 1 | `scripts/perf/p3065-lifecycle-leak-harness.js` |
| `SIM_TRIM` | 1 | `tools/perf/p3023-memory-sim.js` |
| `STRIP_ROOT` | 1 | `tools/ci/strip-curated-couple-removals.js` |
| `SWEEP_OFFLINE` | 1 | `scripts/progress/advance-sweep.js` |
| `TARGET_APP_ID` | 3 | `scripts/automation/dashboard-monitor.js`, `scripts/ci/fetch-homey-app-diag-by-uuid.js`, `scripts/ci/scan-homey-crashes-for-uuid.js` |
| `TEST_GATE_BASE` | 1 | `tools/ci/test-pairing-gate.js` |
| `TEST_GATE_MODE` | 1 | `tools/ci/test-pairing-gate.js` |
| `TRIAGE_DRY` | 1 | `scripts/digest/triage.js` |
| `TUYA_AUTO_RENAME_PROFILE` | 1 | `lib/sensors/IntelligentDPAutoDiscovery.js` |
| `TUYA_DIAG_VERBOSE` | 1 | `lib/diagnostics/DiagnosticLogger.js` |
| `TUYA_DP_LEARNING_MINUTES` | 1 | `lib/sensors/IntelligentDPAutoDiscovery.js` |
| `TUYA_EF00_VERBOSE` | 1 | `lib/tuya/TuyaEF00Manager.js` |
| `TUYA_FP_HEURISTIC` | 5 | `lib/DeviceFingerprintDB.js`, `lib/helpers/ProbabilisticDeviceDetector.js`, `lib/tuya/DeviceFingerprintDB.js` (+2) |
| `TUYA_FP_VERBOSE` | 1 | `lib/utils/fingerprint-matcher.js` |
| `UNBOUND_CATCH_GATE` | 1 | `tools/ci/fix-unbound-catch-this-error.js` |
| `USERPROFILE` | 5 | `scripts/ci/fetch-homey-app-diag-by-uuid.js`, `tools/ci/inspect-opencode-db.js`, `tools/ci/local-agenttrace.js` (+2) |
| `VERBOSE` | 3 | `scripts/maintenance/master-self-heal.js`, `scripts/validation/comprehensive-recursive-validator.js`, `scripts/validation/validate-driver-mesh.js` |
| `VERSION_HEALTH_WINDOW` | 1 | `scripts/ci/version-health-check.js` |
| `VERSION_REPORT_MD_MAX_ROWS` | 1 | `scripts/automation/version-intelligence-report.js` |
| `WATCHDOG_DEBUG` | 1 | `scripts/automation/flow-card-watchdog.js` |
| `WORKFLOW_CONCLUSION` | 1 | `tools/ci/local-workflow-learn.js` |
| `WORKFLOW_DURATION_MS` | 1 | `tools/ci/local-workflow-learn.js` |
| `WORKFLOW_OK` | 1 | `tools/ci/local-workflow-learn.js` |
| `XR_NET_CAP` | 1 | `scripts/research/cross-research.js` |
| `XR_OCR_CAP` | 1 | `scripts/research/cross-research.js` |
| `XR_REF` | 1 | `scripts/research/cross-research.js` |
| `ZHA_CONCURRENCY` | 1 | `scripts/sync/crawl-zha.js` |
| `ZHA_DEADLINE_MS` | 1 | `scripts/sync/crawl-zha.js` |
| `ZHA_FILE_TIMEOUT_MS` | 1 | `scripts/sync/crawl-zha.js` |
| `ZHC_PKG_DIR` | 1 | `scripts/kb/coverage-sources.js` |
