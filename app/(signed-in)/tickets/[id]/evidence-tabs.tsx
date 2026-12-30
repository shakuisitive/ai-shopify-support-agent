import { Fragment } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { statusWords } from "../../../../src/approval/card-text";
import type { CostBreakdown, TraceCell } from "../../../../src/approval/cost-breakdown";
import { orderFacts } from "../../../../src/approval/order-facts";
import type { RunCard } from "../../../../src/approval/run-card";
import type { ActionFate, FateTone } from "../../../../src/approval/run-history";
import { loadEnv } from "../../../../src/config/env";
import type { Cost } from "../../../../src/shared/cost";
import { formatStoreTime } from "../../format-time";

/**
 * The facts the agent used, beside the conversation: the Snapshot's order facts, its tracking, the
 * Policy sections the reply cited, and the checks the Run passed with the Ticket's cost per Run. Every tab is empty until the
 * Ticket has a Run. `pending` is true while a decision on the Run's plan is waiting.
 */
export function EvidenceTabs({
  card,
  pending,
  costs,
  sessionUrl,
}: {
  card: RunCard | null;
  pending: boolean;
  /** Every Run of the Ticket with its cost and trace, for the Checks tab. */
  costs: CostBreakdown;
  /** The Ticket's Laminar session, or null without a Laminar project to link to. */
  sessionUrl: string | null;
}) {
  const cited = card?.policySections.length ?? 0;
  const tabs = [
    { value: "order", label: "Order" },
    { value: "tracking", label: "Tracking" },
    { value: "policy", label: cited > 0 ? `Policy (${cited})` : "Policy" },
    { value: "checks", label: "Checks" },
  ] as const;
  return (
    <Tabs defaultValue="order" className="rounded-xl border border-slate-200">
      <TabsList aria-label="What the agent used">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {card === null ? (
        tabs.map((tab) => (
          <TabsContent key={tab.value} value={tab.value}>
            <p className="text-sm text-slate-500">No agent run yet</p>
          </TabsContent>
        ))
      ) : (
        <>
          <TabsContent value="order">
            <OrderTab card={card} pending={pending} />
          </TabsContent>
          <TabsContent value="tracking">
            <TrackingTab card={card} />
          </TabsContent>
          <TabsContent value="policy">
            <PolicyTab card={card} />
          </TabsContent>
          <TabsContent value="checks">
            <ChecksTab card={card} costs={costs} sessionUrl={sessionUrl} />
          </TabsContent>
        </>
      )}
    </Tabs>
  );
}

const sectionTitle = "mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase";

function OrderTab({ card, pending }: { card: RunCard; pending: boolean }) {
  if (!card.snapshot) return <p className="text-sm text-slate-500">The agent read no order for this Ticket.</p>;
  const { facts, items, shipTo } = orderFacts(card.snapshot, loadEnv().STORE_TIMEZONE);
  return (
    <div className="space-y-4 text-sm">
      <p className="text-xs text-slate-500">
        {pending ? "As the agent saw it. Re-checked when you approve." : "As the agent saw it when it read the Ticket."}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        {facts.map((fact) => (
          <div key={fact.label} className="contents">
            <dt className="text-slate-500">{fact.label}</dt>
            <dd className="break-words text-slate-900">{fact.value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <h3 className={sectionTitle}>Items</h3>
        <ul className="space-y-0.5 text-slate-800">
          {items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className={sectionTitle}>Ships to</h3>
        {shipTo ? (
          <address className="text-slate-800 not-italic">
            {shipTo.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </address>
        ) : (
          <p className="text-slate-500">No shipping address on the order.</p>
        )}
      </div>
    </div>
  );
}

function TrackingTab({ card }: { card: RunCard }) {
  if (!card.snapshot) return <p className="text-sm text-slate-500">The agent read no order for this Ticket.</p>;
  if (card.snapshot.fulfillments.length === 0) {
    return <p className="text-sm text-slate-500">Not shipped yet, so there is no tracking.</p>;
  }
  return (
    <div className="space-y-5">
      {card.snapshot.fulfillments.map((fulfillment) => {
        const events = [...fulfillment.events].sort((a, b) => b.happenedAt.localeCompare(a.happenedAt));
        const status = fulfillment.displayStatus ?? fulfillment.status;
        return (
          <div key={fulfillment.id}>
            <div className="text-sm font-medium break-words text-slate-800">
              {[fulfillment.carrier, fulfillment.trackingNumber].filter(Boolean).join(" ") || "No carrier given"} ·{" "}
              {statusWords(status)}
            </div>
            {fulfillment.trackingUrl ? (
              <a href={fulfillment.trackingUrl} target="_blank" rel="noreferrer" className="text-xs text-indigo-700 underline-offset-2 hover:underline">
                Carrier&apos;s tracking page
              </a>
            ) : null}
            {events.length === 0 ? (
              <p className="mt-2 text-[13px] text-slate-500">No tracking events yet.</p>
            ) : (
              <ol className="mt-2 space-y-2 border-l border-slate-200 pl-4">
                {events.map((event, i) => (
                  <li key={i} className="relative text-[13px]">
                    <span className="absolute top-1.5 -left-[20.5px] size-2 rounded-full bg-slate-300 ring-2 ring-white" />
                    <div className="text-slate-500">{formatStoreTime(new Date(event.happenedAt))}</div>
                    <div className="break-words text-slate-800">{event.message ?? statusWords(event.status)}</div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PolicyTab({ card }: { card: RunCard }) {
  if (card.policySections.length === 0) return <p className="text-sm text-slate-500">The reply cites no Policy sections.</p>;
  return (
    <div className="space-y-2">
      {card.policySections.map((section) => (
        <div key={section.id} className="rounded-md border-l-2 border-indigo-300 bg-indigo-50/50 px-3 py-2">
          <div className="text-xs font-semibold text-indigo-900">
            {section.title ?? "Section no longer in the Store policy"}{" "}
            <span className="font-mono font-normal text-indigo-500">#{section.id}</span>
          </div>
          {section.text ? (
            <p className="mt-0.5 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-slate-700">{section.text}</p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

const asJson = (value: unknown) => JSON.stringify(value, null, 2) ?? "nothing";

function ChecksTab({ card, costs, sessionUrl }: { card: RunCard; costs: CostBreakdown; sessionUrl: string | null }) {
  return (
    <div className="space-y-4 text-sm">
      {card.checks.length === 0 ? (
        <p className="text-slate-500">The Run passed none of the checks.</p>
      ) : (
        <ul className="space-y-1.5">
          {card.checks.map((check) => (
            <li key={check.id} className="flex gap-2">
              <span aria-hidden className="text-emerald-600">
                ✓
              </span>
              <span>{check.text}</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <h3 className={sectionTitle}>What the agent read · {card.toolCalls.length}</h3>
        {card.toolCalls.length === 0 ? (
          <p className="text-slate-500">The reply used no tools.</p>
        ) : (
          <ol className="space-y-1">
            {card.toolCalls.map((call, i) => (
              <li key={i}>
                <details>
                  <summary className="cursor-pointer text-slate-800">
                    <span className="font-mono text-[13px]">{call.toolName}</span>
                  </summary>
                  <div className="mt-1 space-y-1 text-xs text-slate-500">
                    <div>Asked</div>
                    <pre className="rounded-md bg-slate-50 p-2 font-mono text-[11px] break-all whitespace-pre-wrap text-slate-700">{asJson(call.input)}</pre>
                    <div>Returned</div>
                    <pre className="rounded-md bg-slate-50 p-2 font-mono text-[11px] break-all whitespace-pre-wrap text-slate-700">{asJson(call.output)}</pre>
                  </div>
                </details>
              </li>
            ))}
          </ol>
        )}
      </div>
      <CostSection costs={costs} sessionUrl={sessionUrl} />
    </div>
  );
}

const link = "text-indigo-700 underline-offset-2 hover:underline";

/**
 * The Ticket's total cost, the link to its Laminar session, and its history: each Run oldest first
 * with its Route, cost, trace and what became of its Actions. Withdrawn Runs show only here.
 */
function CostSection({ costs, sessionUrl }: { costs: CostBreakdown; sessionUrl: string | null }) {
  return (
    <div className="border-t border-slate-100 pt-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className={sectionTitle}>
          Ticket cost · <CostText cost={costs.total} />
        </h3>
        {sessionUrl ? (
          <a href={sessionUrl} target="_blank" rel="noreferrer" className={`shrink-0 text-xs ${link}`}>
            All traces
          </a>
        ) : null}
      </div>
      <ol className="space-y-2.5 text-xs text-slate-600">
        {costs.runs.map((run) => (
          <li key={run.id}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium text-slate-800">{run.heading}</span>
              <CostText cost={run.cost} className="tabular-nums" />
            </div>
            <div className="text-slate-500">{run.when}</div>
            {run.roles.length > 0 ? (
              <div className="tabular-nums">
                {run.roles.map((role, i) => (
                  <Fragment key={role.label}>
                    {i > 0 ? " · " : null}
                    {role.label} <CostText cost={role.cost} />
                  </Fragment>
                ))}
              </div>
            ) : null}
            <div className="tabular-nums">{run.tokens} tokens</div>
            <TraceLink trace={run.trace} />
            <ActionFates fates={run.actions} />
          </li>
        ))}
      </ol>
    </div>
  );
}

const FATE_DOT: Record<FateTone, string> = {
  done: "bg-emerald-500",
  withdrawn: "bg-slate-300",
  rejected: "bg-slate-500",
  failed: "bg-rose-500",
  open: "bg-amber-400",
};

/** What became of one Run's Actions, one line each, with why on a second line when there is one. */
function ActionFates({ fates }: { fates: ActionFate[] }) {
  if (fates.length === 0) return null;
  return (
    <ul className="mt-1 space-y-1 border-l border-slate-200 pl-2">
      {fates.map((fate) => (
        <li key={fate.actionId}>
          <div className="flex items-baseline gap-1.5 text-slate-700">
            <span aria-hidden className={`inline-block size-1.5 shrink-0 translate-y-[-1px] rounded-full ${FATE_DOT[fate.tone]}`} />
            {fate.text}
          </div>
          {fate.why ? <div className="pl-3 text-slate-500">{fate.why}</div> : null}
        </li>
      ))}
    </ul>
  );
}

/** A printed cost with its exact micro-dollar amount on hover. */
function CostText({ cost, className }: { cost: Cost; className?: string }) {
  return (
    <span title={cost.title} className={className}>
      {cost.text}
    </span>
  );
}

function TraceLink({ trace }: { trace: TraceCell }) {
  if (trace.kind === "none") return <div className="text-slate-400">{trace.text}</div>;
  if (trace.kind === "link") {
    return (
      <a href={trace.url} target="_blank" rel="noreferrer" className={link}>
        {trace.text}
      </a>
    );
  }
  // Probably deleted by now: greyed, still a link in case Laminar kept it, with why.
  return (
    <div>
      <a href={trace.url} target="_blank" rel="noreferrer" title={trace.note} className="text-slate-400 underline-offset-2 hover:underline">
        {trace.text}
      </a>
      <span className="text-slate-400"> · {trace.note}</span>
    </div>
  );
}
