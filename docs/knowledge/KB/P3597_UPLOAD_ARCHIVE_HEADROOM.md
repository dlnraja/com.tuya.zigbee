# P3597 - upload archive headroom (P3356 ceiling) - 13/12/2026

## Symptom
Master Auto-Publish run 49161669275 (commit 6742016406, chain P3577-P3586/P3579) failed in the Publish step on the
P3356 gate (scripts/ci/upload-archive-ceiling.cjs): 3422 files (ceiling 3830), tar 32811008 B (ceiling 32700000), 111008 B
over. v9.0.1699 was NOT sent to Athom. The failure is deterministic (size), a re-run cannot help.

## Root cause
scripts/maintenance/lossless-shrink-payload.cjs (P2885/P3356) drops lib/ JS that nothing reaches. It is fail-safe: if the
reached code contains ONE dynamic require site that is not in REVIEWED_DYNAMIC, the whole JS pruning is skipped
("unreferenced lib JS: 66 candidates, dropped 0 ... (unreviewed dynamic require sites)"). The site that blocked it:

    lib/utils/PostRestartPressDedup.js|abs      (P3384, button post-restart debounce)
    const abs = path.join(__dirname, 'PressActionDedup.js');  if (!fs.existsSync(abs)) return null;  return require(abs);

It resolves to exactly one literal sibling (lib/utils/PressActionDedup.js), existsSync-guarded and wrapped in try/catch, and
that sibling is shipped (named in the file itself, so the name-mention pass keeps it). It is now in REVIEWED_DYNAMIC.

## Measurement (reproducible: p3597/measure-archive.sh <worktree> <tag>)
Same steps as .github/actions/homey-app-publish: homey app build -> flow dedupe -> fix-large-images -> optimize-build-images ->
sanitize-manifest -> clean -> prepare-publish -> npm ci --omit=dev -> prune-publish-payload (lossless shrink + P3360 image dedupe)
-> upload-archive-ceiling. Scratch copy under /tmp (the /workspace disk is full).

| | files | tar bytes | vs ceiling 32700000 |
|---|---|---|---|
| CI run 49161669275 (6742016406) | 3422 | 32811008 | -111008 |
| local origin/master 764c858147, before | 3421 | 32782336 | -82336 |
| local, after P3597 | 3354 | 32202240 | +497760 |
| app part (no node_modules), before / after | 2990 / 2923 | 30429696 / 29849600 | ceiling 31400000 |

Local vs CI differ by 28672 B (CI also ran at 6742016406, two commits earlier, and its minify/data pass counted 21 vs 19-20 files).

## What leaves the archive (66 files, 528586 payload B, 580096 tar B incl. headers/padding)
Only unreached lib/ JS (never lib/clusters). Proof, three independent ways:
1. the scanner's static require graph (app.js, api.js, drivers/*/{driver,device,api}.js, pair/repair, widgets, settings) does not reach them;
2. p3597/prove-dead.cjs (separate code): a SUPERSET graph where every path-like string literal that resolves to a payload file,
   every path.join/resolve(__dirname, ...literals) chain, import() and require.resolve count as an edge, rooted at EVERY non-lib JS
   file plus lib/clusters: 0 of the 66 reached, and none of their basenames appears in any live payload file (js/json/html/txt/md/svg);
3. a least-fixed-point liveness pass (p3597/lfp.cjs) gives the identical 66 (no dead cycles kept, no live file dropped);
4. the shrink's own load check (require app.js + every driver/device module before and after) found no new missing module (dropped 66, not restored).
The 16 dynamic require/loader sites in the payload were each read: 15 are literal-only (lazy() wrappers with literal paths,
require.resolve of literals, config/catalog literals, locales) and 1 is the reviewed site above. IntelligentLazyLoad.safeDynamicRequire has no caller.
Nothing is deleted from the repository; tests that require these files keep working. Only the packed archive changes.

## Kept on purpose (uncertain or not lossless)
- 129 other unreached lib files that live code still names (comments or strings): kept.
- config/ and data/ files kept by the "directory is enumerated" heuristic (about 300 KB of payload, 46 files): relaxing it is a scanner change, not proven here.
- identical firmware .bin copies (2 x 311026, 2 x 234174 B) and 53 identical pair/configure.html copies (1.2 MB): Homey needs one file per driver and the CLI tar dereferences links.
- driver images: P3360 already dedupes identical PNGs; no recompression (Homey image size rules, dimensions fixed).

## Regression test
test/critical/p3597-upload-archive-headroom.test.js (dual-runner, node --test): the site is reviewed and still a literal sibling; no
unreviewed dynamic require site is left in the shipped code (a new one would silently disable ~580 KB of pruning); the dynamic target and
lib/clusters are never dropped; baseline 32811008 minus the tar bytes the pruning drops is <= ceiling - 300000; ceilings never raised.
Before the fix 4 of 6 fail (estimate 32811008 B vs 32400000); after, 6/6.

## Other branches (same measurement, their own scripts and ceilings, both 32700000 / 31400000)
- bastien-home v1.0.306: 1908 files, 20620288 B, margin 12079712 B. OK.
- stable-v5 v5.12.624: 3421 files, 33708544 B, OVER by 1008544 B. Its shrink skips JS pruning too (3 unreviewed sites: CatalogStore, MethodCoverage,
  PostRestartPressDedup: its REVIEWED_DYNAMIC lacks the P3356 entries): 84 candidates, 640560 B. Master's full script on that payload gives 32962560 B, still
  262560 B over. The stable "Publish Stable to Test" workflow does not run the ceiling gate (published v5.12.624, CLI reports 31.82 MB / 3420 files).
  Needs its own fix (more than the dynamic-site review); not done here.

## Publish timing
P3036 spaces Athom publishes 30 minutes apart; P3597 must land on master before P3590..P3595, whose growth is about 165-190 KB of tar.


## P3598b (14/12/2026) - second dynamic site after P3585

P3585 added lib/diagnostics/ZclFrameTrace.js _debugLib(): require(require.resolve('debug', { paths: [base] })) with
base = dirname(require.resolve('zigbee-clusters')). The scanner saw a new unreviewed dynamic site and switched ALL
unreferenced-JS pruning off again (master strict runner, p3597 test: estimate 32811008 B, saved 0 B). The site is bounded:
a bare package name resolved from node_modules (the debug instance zigbee-clusters logs through), never a lib/ file, so it
cannot point at anything prunable. A literal require('debug') was NOT used: debug is not a direct dependency (only
zigbee-clusters needs it, ^4.1.1) and a hoisted copy could differ from the instance zigbee-clusters uses. Reviewed in
REVIEWED_DYNAMIC, locked by a p3597 test. Estimate after fix: 65 droppable lib files, 593408 B saved, 32217600 B vs ceiling 32700000.
