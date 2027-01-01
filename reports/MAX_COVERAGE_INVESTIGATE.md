# Max coverage investigate (P177/P179)

Generated: 2027-01-01T10:51:13.518Z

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
| dual-claim | ✓ | yes | 119 |
| dual-claim-brands | ✓ | yes | 106 |
| align-mfs | ✓ | yes | 1932 |
| sacred-registry | ✓ | yes | 12684 |
| sacred-class | ✓ | yes | 766 |
| energy | ✓ | yes | 68 |
| heap | ✓ | yes | 89 |
| gmail-patterns | ✓ | yes | 29 |
| layers | ✓ | yes | 132 |
| forum-paste | ✓ | yes | 30 |
| blakadder-dry | ✓ | no | 30 |
| multi-source | ✓ | yes | 24397 |
| analyze-diag-locally smoke | ✓ | yes | 39 |

## Recommendations

- Coverage growth: mega-crawl.yml (daily) + weekly-sovereign-loop.yml — do not invent sync-mfs-db codegen.
- FP apply: tools/ci/apply-blakadder-new.js dry-run → human review → --apply on master only.
- Peter soak: Homey Test ≥9.0.541; new diag only if OOM persists (LiveData settings, not fingerprints.json).

## Hard rules

- No bidirectional mfs→device.js generation (P171–P176)
- No JSON >2MB fail gate (breaks mfs_db; OOM ≠ fingerprints)
- Forum silent-first (T157628)

JSON: `.github/state/max-coverage-investigate.json`
