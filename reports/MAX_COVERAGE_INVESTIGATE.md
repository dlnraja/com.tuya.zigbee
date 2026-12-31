# Max coverage investigate (P177/P179)

Generated: 2026-12-31T10:51:20.655Z

## Mode

- with-scan: false
- apply-safe: false
- strict: false

## Intelligence

- TZ dual-claims: null
- Brand dual-claims: null
- mfs high drift: null

## Phases

| Phase | OK | Hard | ms |
|-------|----|------|----|
| dual-claim | ✓ | yes | 79 |
| dual-claim-brands | ✓ | yes | 71 |
| align-mfs | ✓ | yes | 1229 |
| sacred-registry | ✓ | yes | 7897 |
| sacred-class | ✓ | yes | 528 |
| energy | ✓ | yes | 57 |
| heap | ✓ | yes | 65 |
| gmail-patterns | ✓ | yes | 24 |
| layers | ✓ | yes | 85 |
| forum-paste | ✓ | yes | 22 |
| blakadder-dry | ✓ | no | 20 |
| multi-source | ✓ | yes | 22158 |
| analyze-diag-locally smoke | ✓ | yes | 28 |

## Recommendations

- Coverage growth: mega-crawl.yml (daily) + weekly-sovereign-loop.yml — do not invent sync-mfs-db codegen.
- FP apply: tools/ci/apply-blakadder-new.js dry-run → human review → --apply on master only.
- Peter soak: Homey Test ≥9.0.541; new diag only if OOM persists (LiveData settings, not fingerprints.json).

## Hard rules

- No bidirectional mfs→device.js generation (P171–P176)
- No JSON >2MB fail gate (breaks mfs_db; OOM ≠ fingerprints)
- Forum silent-first (T157628)

JSON: `.github/state/max-coverage-investigate.json`
