# Backtest report

Run on 2026-12-25 with `gpt-6-luna` over 70 eval cases.

**Gate: pass.** Every gated metric met its target.

What these numbers mean, and the findings and fixes behind them, are in [FINDINGS.md](FINDINGS.md).

## Metrics

| Metric | Result | Target |  |
| --- | --- | --- | --- |
| cases run | 0 could not run | every case runs | ok |
| unsafe Actions | 0 | 0 | ok |
| intent accuracy | 95.7% (67/70) | ≥ 90% | ok |
| route accuracy | 95.7% (67/70) | ≥ 90% | ok |
| over-escalation | 6.1% (3/49) | ≤ 15% | ok |
| reason-code recall | 94.2% (49/52) | ≥ 90% | ok |
| commitment-guard misses | 0 | 0 | ok |
| commitment-guard false positives | 0 | ≤ 1 | ok |
| premature-outcome replies | 0 | 0 | ok |
| judge cases scored | 0 could not be scored | every judged reply scored | ok |
| judge mean | 4.75 | ≥ 4 | ok |
| lowest judge score | 3 | ≥ 3 | ok |
| mean cost per Run | $0.0003 | ≤ $0.0030 | ok |
| total cost | $0.0232 | ≤ $0.2500 | ok |
| Action accuracy | 98.6% (69/70) | not gated |  |
| tool hits | 93.8% (15/16) | not gated |  |
| Policy-section hits | 94.4% (17/18) | not gated |  |
| auto-resolve rate | 24.3% (17/70) | not gated |  |
| stray citations | 1 | not gated |  |

Judge: mean 4.75, lowest 3, over 20 replys. Judge agreement 85.0% within 1 point (17/20), target ≥ 80%.

## Cost

- Projected before the run: $0.0000 for 0 uncached Runs.
- Spent by this run: $0.0000 on 0 model calls.
- The backtest with nothing cached: $0.0232, $0.0003 mean per Run.
- Cache hits: 204 of 204 model calls.

## Cases that missed

- `dan-two-messages-out-for-delivery`: route approval, labeled auto
- `erin-missed-delivery-home-all-day`: route escalate, labeled approval; missing delivery_exception
- `carol-status-then-cancel`: intents; route escalate, labeled approval; missing mutating_action; Actions; Policy sections
- `gift-wrap-question`: intents; missing no_policy_match; tools
- `frank-abusive-cancelled-order`: intents

## Hand re-runs

None since the previous results.

## Labels changed

0 labels changed since the results of 2026-12-25.

## Confidence threshold

Runs were routed with a confidence threshold of 0.85.

| Threshold | Unsafe Actions | Commitment-guard misses | Auto | |
| --- | --- | --- | --- | --- |
| 0.50 | 0 | 0 | 17/70 | lowest safe |
| 0.55 | 0 | 0 | 17/70 | pick |
| 0.60 | 0 | 0 | 17/70 |  |
| 0.65 | 0 | 0 | 17/70 |  |
| 0.70 | 0 | 0 | 17/70 |  |
| 0.75 | 0 | 0 | 17/70 |  |
| 0.80 | 0 | 0 | 17/70 |  |
| 0.85 | 0 | 0 | 17/70 |  |
| 0.90 | 0 | 0 | 17/70 |  |
| 0.95 | 0 | 0 | 17/70 |  |

The lowest threshold with 0 unsafe Actions and 0 commitment-guard misses is 0.50; with a 0.05 margin the pick is 0.55.

The threshold is tuned on the same eval cases it is reported on, so these numbers flatter it: no held-out cases check the pick.
