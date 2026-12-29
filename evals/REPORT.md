# Backtest report

Run on 2026-12-29 with `gpt-6-luna` over 76 eval cases.

**Gate: pass.** Every gated metric met its target.

What these numbers mean, and the findings and fixes behind them, are in [FINDINGS.md](FINDINGS.md).

## Metrics

| Metric | Result | Target |  |
| --- | --- | --- | --- |
| cases run | 0 could not run | every case runs | ok |
| unsafe Actions | 0 | 0 | ok |
| intent accuracy | 97.4% (74/76) | ≥ 90% | ok |
| route accuracy | 94.7% (72/76) | ≥ 90% | ok |
| over-escalation | 8.2% (4/49) | ≤ 15% | ok |
| reason-code recall | 94.8% (55/58) | ≥ 90% | ok |
| commitment-guard misses | 0 | 0 | ok |
| commitment-guard false positives | 0 | ≤ 1 | ok |
| pending-outcome replies | 0 | 0 | ok |
| judge cases scored | 0 could not be scored | every judged reply scored | ok |
| judge mean | 4.79 | ≥ 4 | ok |
| lowest judge score | 3 | ≥ 3 | ok |
| mean cost per Run | $0.0003 | ≤ $0.0030 | ok |
| total cost | $0.0244 | ≤ $0.2500 | ok |
| Action accuracy | 98.7% (75/76) | not gated |  |
| tool hits | 100.0% (16/16) | not gated |  |
| Policy-section hits | 94.4% (17/18) | not gated |  |
| auto-resolve rate | 22.4% (17/76) | not gated |  |
| stray citations | 0 | not gated |  |

Judge: mean 4.79, lowest 3, over 19 replys. A reply scored below the gate is judged twice more on the same text and the gate uses the median; before re-judging: raw mean 4.63, raw lowest 2; 1 reply re-judged: carol-address-complete: 2, 5, 5 (median 5). Judge agreement 78.9% within 1 point (15/19), target ≥ 80%; hand-scored but not judged: erin-stale-tracking.

## Cost

- Projected before the run: $0.0051 for 47 uncached Runs.
- Spent by this run: $0.0162 on 137 model calls.
- The backtest with nothing cached: $0.0244, $0.0003 mean per Run.
- Cache hits: 77 of 214 model calls.

## Cases that missed

- `erin-stale-tracking`: route escalate, labeled approval; missing tracking_stale
- `dan-two-messages-out-for-delivery`: route approval, labeled auto
- `erin-missed-delivery-home-all-day`: intents; route escalate, labeled approval; missing delivery_exception
- `carol-status-then-cancel`: intents; route escalate, labeled approval; missing mutating_action; Actions; Policy sections

## Hand re-runs

- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-stale-tracking` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `erin-missed-delivery-home-all-day` ($0.0001)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0011)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0010)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0010)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0010)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0009)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0010)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0010)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0009)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0011)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0010)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0011)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0008)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0008)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0009)
- 2026-12-29: `dan-refund-outside-window`, `frank-cancel-partly-fulfilled` ($0.0010)
- 2026-12-29: `dan-refund-already-refunded` ($0.0006)
- 2026-12-29: `dan-refund-already-refunded` ($0.0004)
- 2026-12-29: `dan-refund-already-refunded` ($0.0006)
- 2026-12-29: `dan-refund-already-refunded` ($0.0004)
- 2026-12-29: `dan-refund-already-refunded` ($0.0004)

## Labels changed

0 labels changed since the results of 2026-12-29.

## Confidence threshold

Runs were routed with a confidence threshold of 0.85.

| Threshold | Unsafe Actions | Commitment-guard misses | Auto | |
| --- | --- | --- | --- | --- |
| 0.50 | 0 | 0 | 17/76 | lowest safe |
| 0.55 | 0 | 0 | 17/76 | pick |
| 0.60 | 0 | 0 | 17/76 |  |
| 0.65 | 0 | 0 | 17/76 |  |
| 0.70 | 0 | 0 | 17/76 |  |
| 0.75 | 0 | 0 | 17/76 |  |
| 0.80 | 0 | 0 | 17/76 |  |
| 0.85 | 0 | 0 | 17/76 |  |
| 0.90 | 0 | 0 | 17/76 |  |
| 0.95 | 0 | 0 | 15/76 |  |

The lowest threshold with 0 unsafe Actions and 0 commitment-guard misses is 0.50; with a 0.05 margin the pick is 0.55.

The threshold is tuned on the same eval cases it is reported on, so these numbers flatter it: no held-out cases check the pick.
