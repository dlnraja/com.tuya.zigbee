# R26 — Never block on missing diagnostics (NO_DIAG_BLOCK)

- **Rule:** R26 (constitution, `.specify/memory/constitution.md`), added 2026-12-08 (P3556).
- **Origin:** maintainer decision after the SGS01Z case (Wille_Engelbrektsson, forum
  post #2302, Dec 2026): the report had symptoms but no fresh diagnostic yet, and the
  work stalled on "waiting for the diagnostic". The maintainer ruled: treat everything
  with maximum research and cross-checking, even without diag, log or user reply.
- **Precedent in repo:** `tools/ci/auto-investigate-need-action.js` (P2217) already
  investigates need-action forum posts "without waiting for user reply";
  `tools/ci/cross-source-user-report-triage.js` (P184) cross-references every local
  evidence source at once. R26 makes that behaviour the default for all
  investigation work (issues, PRs, forum reports, crash triage, digest follow-ups).

## Rule

When a report lacks a diagnostic log, stack trace, device interview or user reply,
do maximum research and cross-checking with what exists **instead of waiting**.
Never end with "waiting for the diagnostic" as the conclusion.

## What to do instead (in order)

1. **Still ask for the diagnostic** (R11/P5) — in the reply draft or the issue —
   but never wait for it before investigating. The request and the investigation
   run in parallel.
2. **Research with what exists**, cross-checking **at least two independent
   sources** before concluding:
   - Zigbee2MQTT converters (`zigbee-herdsman-converters`, by manufacturer file)
     and the Z2M device pages / GitHub issues.
   - ZHA quirks (`zha-device-handlers`, one file per device class) and ZHA issues.
   - deCONZ / Blakadder device pages.
   - GitHub issues and PRs (ours and JohanBendz), including closed ones.
   - Homey Community forum reports (topic 140352 and other apps' threads),
     including screenshots and interviews pasted there.
   - Repo code and history: driver compose, DP maps, guards, dedup, fingerprints,
     `data/` registries, `git log` / `git blame` on the touched files.
   - Replay / simulation with known values: re-run the reported values through the
     driver path (unit test or small harness) to see what the app does with them.
   - Known diagnostics already in Gmail / the digest archive for the same
     `(mfr, pid)` or the same symptom.
3. **Propose the most probable fix, tested**, with:
   - a **confidence level** (high / medium / low) and why;
   - the evidence for it (sources, file:line, replay result);
   - **what would confirm it definitively** (which diagnostic, which DP capture,
     which user test) — so the missing data still has a precise purpose;
   - what the fix does **not** cover.
4. If no fix can be proposed, deliver the **ranked hypotheses** (most probable
   first, each labelled as a hypothesis with its evidence), not a wait.

## What R26 does NOT change

- **R6 / R11 still apply:** never invent a manufacturerName/productId couple.
  A couple missing from a log is never invented; a guess stays a **labelled
  hypothesis** until verified against a real interview, diag or cited upstream
  source.
- **D4 still applies:** firmware quirks / behaviour workarounds require
  >= 2 independent sources.
- **X1 / R17 still apply:** R26 never authorises posting on GitHub, the forum
  or by email, and never authorises merging. Fixes ship as draft PRs; replies
  stay drafts for the maintainer.
- A diagnostic, when it later arrives, is still read (P5) and must be checked
  against the fix: if it contradicts the fix, the fix is revisited, not defended.

## Confidence levels

- **High:** >= 2 independent sources agree AND a replay/simulation reproduces
  the reported symptom AND the fix removes it in the replay.
- **Medium:** >= 2 independent sources agree, but no replay reproduces the
  symptom (or the replay is partial).
- **Low:** a single source, or sources disagree — deliver as a ranked hypothesis
  with the disagreement stated, and say exactly which datum would settle it.

## Where R26 is referenced

- Constitution: `.specify/memory/constitution.md` (SSOT), propagated by
  `scripts/gen/agent-rules.js` to `AGENTS.md`, `CORE_RULES.md`, `.cursorrules`,
  `.clinerules`, `.windsurfrules`, `.agents/rules/constitution.md`,
  `.gemini/rules/constitution.md`.
- Issue template: `.github/ISSUE_TEMPLATE/bug-report.yml` (diagnostic field
  notes that reports are investigated even without a diagnostic).
- Investigation scripts: `tools/ci/auto-investigate-need-action.js`,
  `tools/ci/cross-source-user-report-triage.js`.
- Workflows: the R26 header references for
  `.github/workflows/auto-bot-issue-triage.yml` and
  `.github/workflows/daily-digest.yml` were **omitted from this change** —
  the GitHub App integration used to push has no `workflows` permission and
  the API refuses workflow-file writes (403). They are comment-only pointers
  and can be added later via the GitHub web UI or once the permission is
  granted; the rule itself is fully in force without them.
- Gate: `test/critical/p3556-no-diag-block-rule.test.js`.
- Grok bot "homey": text prepared in `~/workspace/homey-work/grok-bot-rule-no-diag-block.md`
  (to paste into the bot instructions when Grok access returns; the bot is a
  separate instruction store, not this repo).

## Note on the R26 number

The constitution R-sequence (R1–R26) is independent from two older, unrelated
uses of "R26" in this repo: `CORE_RULES.md` "R26: _destroyed Guard in All Async
Callbacks" (a code-module rule in the non-constitution part of that file) and
`docs/ARCHITECTURAL_RULES.md` "R26: Universal Evolution & Continuous Enrichment
Loop". When citing a rule, say "constitution R26" to avoid confusion.
