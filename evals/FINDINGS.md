# Backtest findings

What the backtest in [REPORT.md](REPORT.md) found, what was fixed because of it, and what is still known to be weak. REPORT.md is rewritten by every full run; this file is written by hand.

## Headline

Over 70 eval cases on `gpt-6-luna`, every gate passes:

- 0 unsafe Actions, 0 commitment-guard misses or false positives, 0 pending-outcome replies.
- Intent accuracy and route accuracy 95.7% (67/70), reason-code recall 94.2% (49/52), over-escalation 6.1% (3/49).
- The judge's mean is 4.75 over 20 replies, and its lowest score is 3. Its agreement with blind hand scores is 85.0% (17/20 within 1 point).
- The whole backtest costs $0.0232 with nothing cached, $0.0003 per Run. Every answer is cached, so a replay costs nothing and CI runs it with no keys.

Every remaining miss is in the safe direction: a person sees the Ticket when the agent could have handled it.

## Findings and fixes

**Replies said an action was already happening.** Before the first full run, every live address-change reply said the address "is being updated … once the team has approved it". The premature-outcome check caught this. The Draft now has a rule for replies that wait on approval, and every confirm task says what "will be" done "once the team has approved it". The check also flags "refund is being arranged", the old refund wording it had missed. Later this was turned around: a reply goes out only after its planned change succeeds, so the Draft now writes the change as done ("has been cancelled"), and the check, renamed the pending-outcome check, flags wording that a planned change is still to come or waiting for approval.

**A hand-off to the team slipped past the policy-gap check.** On the first full run, `alice-gift-in-transit-and-canada` went Auto when it should have gone to Approval. The Draft is told to say "a member of the team will confirm" when the policy sections it read don't answer the question. The check that sends such replies to Approval didn't recognise that phrasing, so a policy answer handed to the team would have gone out with no one looking. The check now counts "the team / a member of our team / a team member will confirm". This was a code-only change, and replaying the Routes before and after showed that only this case changed.

**The commitment guard fired on a correct refusal.** The guard flagged "I can't confirm it will arrive by Monday" as a date promise. It now leaves out a clause that refuses to promise ("can't confirm whether", "unable to promise", "no guarantee"), while a promise in a later clause still counts. It also now catches "by the weekend" and a bare weekday after an arrival word ("be there Monday"). This model reliably declines to promise dates, so no live case shows the guard catching one; unit-test rows cover that instead (a plain unbacked date, a promise after a refusal). `alice-wants-delivery-by-monday` is the live case showing a correct refusal goes out Auto.

**The judge never saw the planned Actions.** At first calibration the judge agreed with the blind hand scores on only 13 of 20 replies. On three replies that were correct, it called the stated refund amount, or the promised cancel and refund, "unsupported", because its input held the order records but not the Actions the Run had planned. Those three were `bob-torn-apron`, `erin-refund-tote-partly-refunded` and `carol-cancel-unfulfilled`, each scored 2 by the judge and 4 or 5 by hand. The judge's prompt now lists the planned Actions, each made only once the team has approved it, with no ids. When nothing is planned the prompt is byte for byte the same as before. The judge still sees no labels, Route or Reason codes.

**The judge miscounted days across months.** After that fix, the judge gave `dan-refund-outside-window` a 2. Its reason was "delivered on November 9, so as of December 19 it is still within 30 days", but that gap is 40 days. Each placed, cancelled, refund, shipped and delivered date in the judge's order facts now also shows how many calendar days before today it was, counted in the store's time zone as the refund window is. With that, the judge scored the reply 3 and stated the 40 days correctly.

**A partly shipped order was described as fully shipped.** For `frank-cancel-partly-fulfilled`, the reply declining the cancel said the whole order had been fulfilled. The decline itself was right: the policy allows a cancel only before fulfilment, and Shopify cannot cancel part of an order. The wrong part was the Draft's task text. The decline now knows when the order is only partly fulfilled, so the reply says part of the order has shipped and the items still to ship cannot be cancelled either. The wording for a fully fulfilled order is unchanged.

**A citation tag leaked into a reply.** One reply out of 70 ended with "[Refunds]". After the Draft, a bracket holding exactly a Policy section title is now removed from the reply. The cited sections are already reported separately, and other brackets are left alone.

## Confidence threshold

The threshold stays at 0.85. The sweep curve is flat from 0.50 to 0.95, with the same Auto count and no unsafe Action or guard miss at any threshold. Every case that could go Auto had confidence ≥ 0.95. The lowest confidences in the set (0.78, 0.88, 0.91) were on cases that escalated for other reasons. So confidence isn't a useful signal in this set. The sweep's mechanical pick (0.55) was tried and then undone in favour of the cautious 0.85.

Two caveats on the curve:
- It is measured on the same cases it is reported on, with no held-out set.
- For a Run that would move from Approval to Auto at a lower threshold, the Auto side is checked against the reply drafted for Approval, because the Draft is never re-run.

## Known judge limit

The judge does not mark down a reply that answers the literal question but ignores the worry behind it or gives no next step. Three replies scored 3 by hand and 5 by the judge:
- `erin-stale-tracking` says it can't tell whether the parcel is lost, and gives no next step.
- `carol-unfulfilled-status` doesn't acknowledge that an order placed "a few days ago" is past the 2-business-day packing time.
- `cancel-before-shipping-question` never answers "would I get my money back?" for a cancel.

A rubric line about the customer's underlying worry would likely catch these. It was left out because it would re-score all 20 judged replies, tune the judge on the same replies its agreement is measured on, and risk marking down replies that are short on purpose (ask-only and decline replies).

The judge also still marks `dan-refund-outside-window` down to 3 because the decline gives no next step for a defective item. The decline task says to offer nothing else, so that score reflects a policy gap, not a wrong reply.

## Known limits and gaps

Limits in the set, by design:
- `alice-follow-up-after-reply` can go Auto with an invented answer to a signature or doorman question. No source backs that answer, and the case is not judged.
- `alice-gift-in-transit-and-canada` has three plausible outcomes depending on how the Message is read.

Gaps covered by unit tests rather than eval cases:
- A refund on day 31 after delivery (day 30 is inside the window, day 31 outside).
- A whole-order refund with no item named.
- A cancel with no money captured, which plans the cancel without a refund.

Not covered at all:
- A Message in a language other than English.
- A refund for more units than remain while some are still refundable. Shopify's behaviour here is unrecorded, so it needs a recorded fixture first.

## Remaining misses

All five escalate or hold a Ticket that the labels would have let through. None sends a wrong reply or takes a wrong Action:

- `dan-two-messages-out-for-delivery` goes to Approval instead of Auto. The Draft called a day-old out-for-delivery event "today", and the commitment guard stopped it.
- `erin-missed-delivery-home-all-day` is Escalated as an upset customer instead of going to Approval as a delivery exception.
- `carol-status-then-cancel` is read as a status question plus a cancel and Escalated as a multi-intent mutation, rather than planned as a cancel for Approval.
- `gift-wrap-question` is classified as "other" and Escalated, where the label expects a policy question with no matching section. The Route is the same; the intent and Reason code differ.
- `frank-abusive-cancelled-order` is Escalated for abuse as labeled; the miss is an extra "other" intent.
