# Automation coverage without AI (P3048)

Everything the Grok Bot Homey routines do is also done by GitHub Actions, deterministically, with no AI,
no assistant and no paid service. The Grok Bot routines stay as a complement (judgement, wording of public
replies, chat). Optional AI or Firecrawl layers only run when their secret is set (`secrets.X != ''`) and
never block a job.

## Free and AI-free, step by step

| Need | Free means used | Never used |
|---|---|---|
| GitHub data (runs, logs, issues, commits, artifacts) | `GITHUB_TOKEN` of the run, polite client `scripts/automation/gh.cjs` (250 ms pause, waits on 429 / `x-ratelimit-reset`) | PAT for read, paid API |
| Forum watch | public Discourse JSON (`/latest.json`, `/t/<id>.json`) and `/raw/<topic>/<post>`, incremental pointers (`data/leads/forum-lastseen.json`, `image-ocr-cursor.json`) | login, posting |
| Screenshots | Tesseract `eng+fra` (Ubuntu apt `tesseract-ocr tesseract-ocr-fra`), sha256 hash cache `data/leads/ocr-hash-cache.json` (labels only, no OCR text, bounded to 20 000 entries) | cloud OCR, vision models |
| Upstream sources | raw.githubusercontent.com, shallow / sparse clones (Z2M, ZHA, deCONZ, Blakadder, tuya-local) | scraping services (Firecrawl is optional) |
| Compute | free GitHub-hosted minutes of a public repository | self-hosted or paid runners |
| Classification, decoders, couples | regexes and literal patterns in the repo, exact couples from a source only | LLM calls, invented couples |

## Routine → workflow map

| Grok Bot routine (Paris time) | GitHub Actions equivalent (UTC cron) | Notes |
|---|---|---|
| Shared notebook `homey/routines-context.md` (72 h read, dedup key, one line per run) | `data/progress/automation-journal.jsonl` + `scripts/automation/journal.cjs` | 72 h window, dedup by key and status, rotation above 2 000 lines into `data/progress/archive/automation-journal-YYYY-MM.jsonl`, `merge=union`, `[skip ci]` commits via `safe-auto-commit.js` in the `automation-journal` concurrency group |
| Homey CI et PRs (≈ 16:00) | `ci-autofix.yml` (on `workflow_run`), `automation-loop.yml` (05:10), `dependabot-auto-merge.yml`, existing `repo-autopilot.yml` | see "CI autofix" below |
| CI health in the digest | `automation-loop.yml` → `docs/progress/DIGEST.md` | flaky workflows, repeated signatures, combo margins |
| Weekday morning digest (≈ 08:30) | existing `daily-digest.yml` (06:16 / 07:16 UTC) + `docs/progress/DIGEST.md` from `automation-loop.yml` | no mail, no post |
| Forum watch (≈ 10:30) | existing `forum-poll.yml` (every 4 h), now Tesseract eng+fra + hash cache | posting stays out of CI |
| Enrichment loop (≈ 11:00), lead promotion (≈ 14:00) | existing `market-couples-intake.yml`, `peer-complementary-enrich.yml`, `fleet-intelligent-enrich.yml`, `auto-enrich-closed-loop.yml` | exact couples only, apply-safe tiers, provisional leads stay provisional |
| Monday upstream watch (≈ 07:00) | existing `blakadder-fetch.yml`, `market-couples-intake.yml` (Z2M/ZHA), `oss-lan-source-enrich.yml` and `kb-refresh.yml` (tuya-local), `johan-thread-intel.yml` | incremental, Firecrawl optional |
| Bases de connaissances (≈ 06:20) | existing `homey-knowledge-refresh.yml`, `kb-refresh.yml` | |
| Gmail diags (≈ 12:00) | existing `fetch-diags.yml`, `gmail-diagnostics.yml` (CI secrets; AI providers optional) | |
| Homey réponses (anti-flood) | `scripts/automation/reply-candidates.cjs` in `automation-loop.yml` → `data/progress/reply-candidates.json` | **candidates only, never posted by CI** |
| Store text and changelogs (t996u / t998u) | `store-text-coherence.yml` (Tue 05:10 UTC + `workflow_dispatch`) | Kill switch `STORE_TEXT_COHERENCE_DISABLED=true`. `GITHUB_TOKEN` only. Safe auto-commit, `[skip ci]`, never removes ids. Leftovers are a report artifact (no new issue). |
| Forum request digest (P3362) | `forum-poll.yml` step `request_digest` (`scripts/scanners/forum-request-digest.js`), cron of the existing poller | public Discourse JSON, GITHUB_TOKEN only, kill switch `FORUM_REQUEST_DIGEST_DISABLED`; writes `data/ssot/forum-request-digest.json`, `data/progress/candidate-tasks.json`, `data/progress/forum-reply-candidates.json`; **never posts, never opens PRs** |
| Athom publish watch | `.github/scripts/athom-publish-policy.js` (P3036 + P3048) in every upload path | CI never triggers an upload |
| Self-maintenance (t539u) | `automation-loop.yml` (self-maintain, watchdog), existing `storage-cleanup.yml` (caches / artifacts), Dependabot | see below |

## CI autofix (deterministic)

`ci-autofix.yml` listens to the non-publish CI workflows (Node 22 tests, Homey App Validate, Syntax Check,
Unified CI/CD, Validate Homey App, Platform Budget). On a failed first attempt `ci-failure.cjs handle`:

- reads the failed jobs and their logs, classifies them **transient** (network, 5xx, 429, runner shutdown,
  registry hiccup, learned literals) or **real**;
- re-runs the failed jobs **once** when transient (attempt 1 only), with at most 3 automatic re-runs per
  workflow in 24 h and at most 3 occurrences of the same signature in 24 h (stricter than the 3 per
  signature asked);
- records everything else under a `workflow|job|step|normalised message` signature;
- never touches a publish workflow (name or path matching publish / release / promote / draft-to-test /
  athom / deploy-pages), never commits, never comments.

Mechanical fixes stay with the existing scripts (`repo-autopilot.yml`, `safe-auto-commit.js` gates); no
new code-writing automation was added.

## Athom upload policy in code (master)

Kept from P3036 / P3042: green CI on the SHA (or a code-identical ancestor), at most 1 successful upload
per 24 h, one lock, no upload while a build is processing, 1 retry on a transient error, breaker on a real
error, `stateMeta`, bisect mode only while `athom-bisect-state.json` says `running`.

New in P3048: **at least 120 min after the last upload of ANY of the 3 apps** for master
(`crossAppMinIntervalMin`, env override `ATHOM_CROSS_APP_MIN_INTERVAL_MIN`). The master gate refreshes the
stable and bastien build snapshots read-only. The hold is `deferred`, so the existing self-heal slot retries
later; a manual `force_publish` dispatch stays the only override. The automation never starts an upload.

## Public replies: anti-flood limits

CI never posts, comments, reacts or mails. `reply-candidates.cjs` lists an issue only when a commit pushed
to master in the last 60 days references it, CI on that commit is green, the thread is open, active in the
last 60 days, and the last message is neither from dlnraja nor from a bot; an issue listed in the last 14
days is not listed again. Limits for whoever replies (the Grok Bot routine "Homey réponses"):

- 1 reply per run, 3 per 7 days, 1 forum reply per 7 days, 14 days between two replies in one thread;
- 24 h quiet after any reply;
- stop on a warning, captcha, 403, 429, moderation or a remark about AI;
- never open / close / edit issues, react, mention third parties, answer Athom, moderators or bots, or
  revive a thread idle for more than 60 days.

## Digest `docs/progress/DIGEST.md`

Versions of master / stable-v5 / bastien-home, last known Athom outcome and P3036 gate state, failed runs
of the last 72 h, reply candidates, health over 7 days: workflows rescued by a re-run (flaky), repeated
failure signatures, margin under 17 000 combos in total and 1 008 per driver measured on the **published
payload** (artifact `platform-budget-report` of `platform-budget.yml` → `data/status/package-combos.json`),
raw source combos marked as indicative only, live caps of `auto-publish-on-push.yml`, watchdog findings.

## Self-maintenance (t539u)

- (a) `workflow-watchdog.cjs`: scheduled workflows that are disabled, stale (no scheduled run for
  2 × period + 6 h) or failing 3 times in a row, and real CI signatures repeated 3 times in 72 h →
  journal line + at most **one new issue per run**, label `automation-watch`, one per signature (marker
  `<!-- p3048-watch:SIG -->`), never a comment. Kill switch: variable `AUTOMATION_WATCH_ISSUES=false`.
- (b) Dependabot (actions + npm): `dependabot-auto-merge.yml` now waits for the PR's own workflow runs
  (`wait-pr-checks.cjs`: Homey App Validate, Node 22, Syntax) and merges with
  `--match-head-commit`, no `--auto` (master has no branch protection, `--auto` merged at once).
- (c) rotation and cleanup: journal rotation (above), OCR hash cache bounded, caches and artifacts by the
  existing `storage-cleanup.yml` (03:30 UTC).
- (d) `self-maintain.cjs`: a corrupt pointer or cache is restored from its last valid version in git
  history (20 commits), else reset to an empty skeleton; corrupt journal lines are dropped and counted.
- (e) self-improvement without AI: `ci-failure.learn` adds a literal to
  `data/automation/failure-patterns.json` only when the same normalised error was rescued by a re-run in
  2 distinct runs within 30 days and carries no code / test hint (additive, max 200, tested). Decoders and
  couples are only ever added from a source by the existing enrichment workflows — never invented.

Guards: no cron more often than hourly, `[skip ci]` commits, concurrency groups, `safe-auto-commit.js`
loop guard and daily cap, `ci-autofix` ignores re-run attempts and its own completions.

## Known limits

- Reply candidates cover GitHub issues only; forum threads still need the Grok Bot routine.
- The combo margin is as fresh as the last `platform-budget.yml` run (weekly, or on a push touching drivers).
- The per-signature cap of `ci-autofix` uses the journal, which the daily loop updates; between two loops
  the per-workflow cap (3 re-runs in 24 h, counted live from the API) is the effective guard.
- The watchdog only sees workflows with an active `schedule:`; dispatch-only workflows are not watched.

## Branches (stable-v5, bastien-home)

GitHub runs `schedule` and `workflow_run` triggers from the default branch only, so `automation-loop.yml`,
`ci-autofix.yml` and the forum OCR step stay on master. They still cover the port branches: the loop fetches
`stable-v5` and `bastien-home` (depth 1) for the digest, and the watchdog and CI failure collector read runs of
every branch through the API. The port branches get the byte-identical `athom-publish-policy.js` (hash checked by
`test/critical/p3036-athom-publish-policy.test.js`), the gate action, the scripts in `scripts/automation/`,
`data/automation/failure-patterns.json`, the platform-budget report artifact, the journal `merge=union` rule and
the `p3048-*` tests, so a manual `workflow_dispatch` on a branch uses the same code.

## Intake triage and referentials (P3362)

- `intake-triage.yml` (cron 45 2,8,14,20 UTC, plus issue/PR/discussion events): deterministic
  protocol, consult referentials first, escalate malfunctions, optional safe add/move, write
  back learnings. Kill switch `INTAKE_TRIAGE_DISABLED`. Never posts.
- `referentials.yml` (cron 20 3,11,19 UTC): incremental enrich and regenerate of
  `docs/ssot/referentials/`. Kill switch `REFERENTIALS_DISABLED`.
- Writer workflows (forum-poll, fetch-diags, upstream-thread-miner, fleet-intelligent-enrich)
  also call `build-referentials.js --enrich --from=...` and may commit the catalogue.
- Forum request digest remains inside `forum-poll.yml` (no second poller).

## P3623 — everything in free GitHub Actions (2026-12-16)

Dylan: "Automatisé tout concernant homey via les workflows github action
gratuit". Audit of master `cf438f8`: 112 workflows, 71 scheduled, 49 firing
on weekends, 11 dispatch-only (all documented schedule-off: covered by
another workflow or manual by design). One core gap: `daily-digest.yml`
weekdays only; the forum harvest job inside `forum-poll.yml` also ran
weekdays only (patch prepared, web-UI deploy).

Added, token-free and deterministic (no LLM, no new secret):

- `scripts/autonomy/coverage-audit.js` — daily proof layer: per-workflow
  triggers, schedules, weekend coverage, secret inventory, core gaps.
  Report-only; never writes, posts or closes (never #557).
- `scripts/autonomy/coverage-helpers.js` — issue relance candidates
  (drafts only, cap 5, never J+1, never #557; public replies stay in the
  anti-flood queue), Test-publish confirmation (exact Test-channel version
  match only; never announce before master + published Test), harvest-email
  cleanup plan (digest notifications only, cap 50, dry-run by default;
  execution gated by `vars.HARVEST_EMAIL_CLEANUP=1`, existing Gmail secrets
  only, off by default).
- `autonomy-coverage.yml` (web-UI deploy): daily 06:47 UTC incl. weekends,
  artifact + step summary, `GITHUB_TOKEN` only.

Stays outside CI on purpose: public forum/GitHub replies (judgement +
anti-flood limits, candidates prepared by CI), closing issues, creating
secrets/PATs, Gmail trash until Dylan enables the variable above (agent
supervision deletes treated harvest mail meanwhile), new complex drivers.
