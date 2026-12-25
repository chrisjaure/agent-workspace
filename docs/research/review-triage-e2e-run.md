# Review triage: end-to-end run log (CP1–CP5, good-enough build)

Pipeline: `review-signals.ts` (floor + skip facts) → packed `-U0` diff (`review-pack.ts`, 28k-token budget, omission notes) → jev-1.16 classify (`scripts/review-e2e.codemode.js`) → `review-merge.ts` guardrails (max(floor, model); confidence < 0.60 dispatches floor lanes only and flags human confirmation).

## Corpus results (2026-12-24)

| Commit | Floor | Model tier (conf) | Final decision | Lanes | Cost |
| --- | --- | --- | --- | --- | --- |
| 7468809 | tier1 | tier1 (0.86) | tier1 (model) | reviewer, comment | $0.00006 |
| 7ee86b3 | tier1 | tier1 (0.68) | tier1 (model) | reviewer, architect, comment | $0.00043 |
| c31a4ed | tier1 | tier1 (0.48) | tier1 (floor, low-conf, human confirm) | reviewer, architect, comment | $0.00041 |
| 118b625 | tier1 | tier2 (0.56) | tier1 (floor, low-conf, human confirm) | reviewer, architect, comment | $0.00032 |
| d6bc8b0 | tier1 | tier1 (0.97) | tier1 (model) | reviewer, architect, comment | $0.00021 |
| 7c001a5 | tier0 | tier0 (1.00) | tier0 (model) | none | $0.00045 |

Stability: 7468809 re-classified twice more, tier1 both times (3/3 tier1 including the CP3 run's 0.83-confidence tier1).

Notes:

- 118b625 is confidence-marginal for tier2: 0.60 in the CP3 run (accepted as tier2), 0.56 here (held at floor tier1 with human confirmation). The architect lane is on via deterministic hint in both cases, so nothing is silently under-dispatched; a human confirms the raise.
- Extractor v2 demotions changed no corpus floor: testsRemoved and breakingMarker were not carrying any corpus case. renameOnly/allNoise/ commentOnly skip facts emit and hold tier0 on synthetic diffs.
- Expected tiers remain experimenter-assigned (smoke calibration); this run proves the pipeline, not classifier accuracy.
