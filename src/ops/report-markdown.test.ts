import { describe, expect, it } from "vitest";
import type { OpsFigures } from "./figures";
import { reportMarkdown } from "./report-markdown";

const labels = {
  heading: "Tickets that arrived on Wednesday, December 30, 2026 (America/New York)",
  asOf: "So far, as of 9:05 PM",
};

/** A busy day: five Tickets, some handed off, a withdrawn plan and part of the input read from the cache. */
const fullDay: OpsFigures = {
  volume: { tickets: 5, inboundMessages: 7, runs: 6 },
  resolution: { auto_resolved: 2, approved: 1, edited: 1, operator_handled: 0, still_open: 1, no_resolution: 0 },
  whyHandedOff: [
    { code: "mutating_action", tickets: 2 },
    { code: "low_confidence", tickets: 1 },
  ],
  speed: { replied: 3, medianMs: 12 * 60_000, p90Ms: 65 * 60_000, awaitingFirstReply: 1, closedWithoutReply: 0 },
  actions: {
    byState: { succeeded: 3, failed: 0, unknown: 0, rejected: 1, superseded: 1, stale: 0, in_progress: 0 },
    approvedRuns: 2,
    editedRuns: 1,
  },
  cost: {
    totalMicros: 1240,
    perTicketMicros: 248,
    perRunMicros: 207,
    runsWithModelCalls: 6,
    withdrawnMicros: 96,
    cachedInputShare: 0.25,
    inputTokenTotal: 4000,
  },
  spendIncurredMicros: 1500,
};

const BODY = `# Tickets that arrived on Wednesday, December 30, 2026 (America/New York)

So far, as of 9:05 PM

## Volume

| Tickets in | Customer Messages | Agent Runs |
| ---: | ---: | ---: |
| 5 | 7 | 6 |

## Resolution

**40% auto-resolved** (2) · 1 still open
**40% handed off to a person** (2)

| Resolution | Tickets | Share |
| --- | ---: | ---: |
| Auto-resolved | 2 | 40% |
| Approved | 1 | 20% |
| Edited | 1 | 20% |
| Operator-handled | 0 | 0% |
| Still open | 1 | 20% |

## Why handed off

| Reason | Tickets |
| --- | ---: |
| Order change (needs approval by design) | 2 |
| Agent wasn't sure what the customer wants | 1 |

## Speed

| Median first reply | 90th percentile |
| ---: | ---: |
| 12 min | 1 h 05 min |

Over 3 Tickets with a reply · 1 awaiting first reply · 0 closed without a reply

## Actions

| Where it stands | Actions |
| --- | ---: |
| Done | 3 |
| Didn't go through | 0 |
| Not sure it happened | 0 |
| Rejected | 1 |
| Withdrawn | 1 |
| Withdrawn, out of date | 0 |
| In progress | 0 |
| Total | 5 Actions |

Replies edited: 1 of 2 approved Runs (50%)

## Cost

| Model spend on these Tickets | Per Ticket | Per Run that called the model |
| ---: | ---: | ---: |
| $0.0012 | $0.00025 | $0.00021 |

- Per Run: over 6 Runs that called the model
- Spent on withdrawn plans (waste): $0.000096
- Input read from the prompt cache: 25% of 4,000 input tokens
`;

const INCURRED = `
Model spend incurred this day: $0.0015 (every model call made this day, on any Ticket)
`;

describe("reportMarkdown", () => {
  it("writes a full day as headings and short tables, in the page's words", () => {
    expect(reportMarkdown(fullDay, labels)).toBe(BODY + INCURRED);
  });

  it("adds the comparison against a fee per auto-resolved Ticket when a fee is set", () => {
    const figures: OpsFigures = {
      ...fullDay,
      saas: { feeMicros: 990_000, autoResolved: 2, saasMicros: 1_980_000, ourMicros: 1240 },
    };

    expect(reportMarkdown(figures, labels)).toBe(
      `${BODY}
## Against a fee per auto-resolved Ticket

| At the assumed fee | Model spend on all these Tickets, handed-off ones included |
| ---: | ---: |
| $1.98 | $0.0012 |

- At the assumed fee: 2 auto-resolved Tickets × $0.9900 (assumed fee, set in config)
- Our side: model spend only; hosting not included

The model cost 1,596 times less.
${INCURRED}`,
    );
  });

  it("says so instead of $0 against $0 when a fee is set but nothing was auto-resolved", () => {
    const figures: OpsFigures = {
      ...fullDay,
      saas: { feeMicros: 990_000, autoResolved: 0, saasMicros: 0, ourMicros: 1240 },
    };

    expect(reportMarkdown(figures, labels)).toBe(
      `${BODY}
## Against a fee per auto-resolved Ticket

No Ticket was auto-resolved, so a fee per auto-resolved Ticket would have charged nothing to compare against.

$0.9900 per auto-resolved Ticket (assumed fee, set in config)
${INCURRED}`,
    );
  });

  it("writes a day with no Tickets as the heading, one line and the spend incurred that day", () => {
    const empty: OpsFigures = {
      volume: { tickets: 0, inboundMessages: 0, runs: 0 },
      resolution: { auto_resolved: 0, approved: 0, edited: 0, operator_handled: 0, still_open: 0, no_resolution: 0 },
      whyHandedOff: [],
      speed: { replied: 0, medianMs: null, p90Ms: null, awaitingFirstReply: 0, closedWithoutReply: 0 },
      actions: {
        byState: { succeeded: 0, failed: 0, unknown: 0, rejected: 0, superseded: 0, stale: 0, in_progress: 0 },
        approvedRuns: 0,
        editedRuns: 0,
      },
      cost: {
        totalMicros: 0,
        perTicketMicros: null,
        perRunMicros: null,
        runsWithModelCalls: 0,
        withdrawnMicros: 0,
        cachedInputShare: 0,
        inputTokenTotal: 0,
      },
      spendIncurredMicros: 0,
      saas: { feeMicros: 990_000, autoResolved: 0, saasMicros: 0, ourMicros: 0 },
    };

    expect(reportMarkdown(empty, { heading: labels.heading, asOf: "As of Dec 31, 9:05 AM" })).toBe(
      `# Tickets that arrived on Wednesday, December 30, 2026 (America/New York)

As of Dec 31, 9:05 AM

No Tickets arrived on this day.

Model spend incurred this day: $0 (every model call made this day, on any Ticket)
`,
    );
  });

  it("shows No Resolution only when a Ticket has it, says when nobody was handed off and gives no times without a reply", () => {
    const figures: OpsFigures = {
      ...fullDay,
      volume: { tickets: 2, inboundMessages: 2, runs: 1 },
      resolution: { auto_resolved: 0, approved: 0, edited: 0, operator_handled: 0, still_open: 1, no_resolution: 1 },
      whyHandedOff: [],
      speed: { replied: 0, medianMs: null, p90Ms: null, awaitingFirstReply: 1, closedWithoutReply: 1 },
      actions: { ...fullDay.actions, approvedRuns: 0, editedRuns: 0 },
      cost: { ...fullDay.cost, perRunMicros: null, runsWithModelCalls: 0, inputTokenTotal: 0, cachedInputShare: 0 },
    };

    const markdown = reportMarkdown(figures, labels);

    expect(markdown).toContain("| Still open | 1 | 50% |\n| No Resolution | 1 | 50% |\n");
    expect(markdown).toContain("## Why handed off\n\nNo Ticket was handed off to a person.\n");
    expect(markdown).toContain("| — | — |\n\nNo Ticket has a reply yet · 1 awaiting first reply · 1 closed without a reply\n");
    expect(markdown).toContain("Replies edited: no approved Runs\n");
    expect(markdown).toContain("| $0.0012 | $0.00025 | — |\n\n- Per Run: no Run called the model\n");
    expect(markdown).toContain("- Input read from the prompt cache: — (no input tokens)\n");
  });
});
