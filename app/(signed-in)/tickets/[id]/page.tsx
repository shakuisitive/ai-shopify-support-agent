import { notFound } from "next/navigation";
import { REJECT_NOTE_MAX_CHARS } from "../../../../src/approval/decision-form";
import { approvedBanner, rejectedBanner } from "../../../../src/approval/decision-words";
import { runCard, type RunCard } from "../../../../src/approval/run-card";
import { REJECT_REASON_TEXT } from "../../../../src/approval/words";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { getTicketThread, queueOfStatus, type TicketThread } from "../../../../src/inbox/queries";
import { REJECT_REASONS } from "../../../../src/ledger/audit-entries";
import { latestRouteForTickets } from "../../../../src/ledger/runs";
import { requireOperator } from "../../../../src/operators/require-operator";
import { formatStoreTime } from "../../format-time";
import { queueFromParam } from "../../_workspace/queues";
import { ReasonChips } from "../../_workspace/reason-chips";
import { RoutePill } from "../../_workspace/route-pill";
import { StatusText } from "../../_workspace/status-text";
import { WaitTime } from "../../_workspace/wait-time";
import { Workspace } from "../../_workspace/workspace";
import { ApprovalCard } from "./approval-card";
import { ApprovedBannerView, RejectedBannerView } from "./decision-banners";
import { DecisionBar } from "./decision-bar";
import { DecisionNotice, DecisionProvider } from "./decision-context";
import { EvidenceTabs } from "./evidence-tabs";
import { MessageBubble } from "./message-bubble";
import { StatusButton } from "./status-button";
import { webStorePolicy } from "./store-policy";

const REJECT_PILLS = REJECT_REASONS.map((value) => ({ value, label: REJECT_REASON_TEXT[value] }));

/** The approval card of the Ticket's latest Run, or null before its first Run. */
async function latestRunCard(ticketId: string): Promise<RunCard | null> {
  const latest = (await latestRouteForTickets({ db: appDb(), ticketIds: [ticketId] })).get(ticketId);
  return latest ? runCard({ db: appDb(), runId: latest.runId, policy: webStorePolicy() }) : null;
}

export default async function TicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ queue?: string | string[] }>;
}) {
  const { operator } = await requireOperator();
  const thread = await getTicketThread({ db: appDb(), ticketId: (await params).id });
  if (!thread) notFound();
  const { ticket } = thread;
  const card = await latestRunCard(ticket.id);
  // A plan waits for the Operator only while the Ticket does too.
  const pendingSince = card?.decision.kind === "pending" && ticket.status === "awaiting_approval" ? card.decision.since : null;
  const pending = pendingSince ? card : null;
  const now = new Date();
  // Right after a decision the card stays, faded, under its result banner, until the Ticket moves on.
  const decided = card && !pending ? decidedView(card, ticket, operator.id, now) : null;
  const shown = pending ?? (decided ? card : null);
  const route = card?.run.route ?? ticket.route;
  const runCodes = card?.run.reasonCodes ?? ticket.reasonCodes;
  // The Ticket's own reason (rejected, reopened, ...) shows beside the Run's codes.
  const reasonCodes =
    ticket.status === "needs_operator" && ticket.statusReasonCode && !runCodes.some((code) => code === ticket.statusReasonCode)
      ? [...runCodes, ticket.statusReasonCode]
      : runCodes;
  // Opened without a queue (a pasted link), the list shows the queue the Ticket is in.
  const queue = queueFromParam((await searchParams).queue, queueOfStatus(ticket.status));

  return (
    <Workspace operatorName={operator.name} queue={queue} selectedTicketId={ticket.id} now={now}>
      {/* Above both layouts, so why a decision didn't apply stays shown when the page moves on. */}
      <DecisionProvider key={ticket.id} pendingRunId={pending?.run.id ?? null}>
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 px-8">
          <h1 className="min-w-0 truncate font-semibold" title={ticket.subject}>
            {ticket.subject}
          </h1>
          {/* The Route slot stays in the header while empty, so it doesn't jump once Runs fill it. */}
          <span data-slot="route" className="contents">
            {route ? <RoutePill route={route} /> : null}
          </span>
          <StatusText status={ticket.status} />
          <span
            className="ml-auto min-w-0 truncate text-sm text-slate-500"
            title={`${ticket.customerName ?? ticket.customerEmail} · ${ticket.customerEmail}`}
          >
            {ticket.customerName ? `${ticket.customerName} · ` : null}
            {ticket.customerEmail}
          </span>
          <StatusButton ticketId={ticket.id} status={ticket.status} />
        </header>
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 bg-slate-50 px-8 py-2 text-sm text-slate-600">
          <span>{card?.summaryLine ?? ticket.summary ?? "No agent run yet"}</span>
          <ReasonChips codes={reasonCodes} />
        </div>
        <DecisionNotice />
        {shown ? (
          <>
            {/* One scroll for the whole card: the plan and reply on top, the conversation and the tabs below. */}
            <div className="min-h-0 flex-1 overflow-y-auto scroll-pane px-8 pt-6 pb-8">
              {decided?.banner}
              <ApprovalCard card={shown} decided={decided !== null} replyMark={decided?.replyMark ?? null} />
              <div className="mt-8 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_20rem] 2xl:grid-cols-[minmax(0,1fr)_24rem]">
                <section aria-label="Conversation" className="min-w-0">
                  <Conversation thread={thread} />
                </section>
                <section aria-label="What the agent used" className="min-w-0 xl:sticky xl:top-0">
                  <EvidenceTabs card={shown} pending={pending !== null} />
                </section>
              </div>
            </div>
            {pending ? (
              <DecisionBar
                runId={pending.run.id}
                actionKinds={pending.actions.map((a) => a.kind)}
                draft={pending.reply}
                rejectReasons={REJECT_PILLS}
                noteMaxChars={REJECT_NOTE_MAX_CHARS}
                aside={
                  <>
                    Waiting <WaitTime since={ticket.waitingSince ?? pendingSince ?? now} now={now} className="font-semibold text-slate-800" />
                  </>
                }
              />
            ) : null}
          </>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto max-xl:scroll-pane xl:grid xl:grid-cols-[minmax(0,1fr)_20rem] xl:overflow-hidden 2xl:grid-cols-[minmax(0,1fr)_24rem]">
            <section aria-label="Conversation" className="min-w-0 px-8 pt-6 pb-8 xl:scroll-pane xl:overflow-y-auto">
              <Conversation thread={thread} />
            </section>
            <section aria-label="What the agent used" className="min-w-0 px-8 pb-8 xl:scroll-pane xl:overflow-y-auto xl:pt-6 xl:pr-8 xl:pl-0">
              <EvidenceTabs card={card} pending={false} />
            </section>
          </div>
        )}
      </DecisionProvider>
    </Workspace>
  );
}

/**
 * The result banner while the Ticket is where the decision on its latest Run put it: approved and
 * executing, or rejected and needing the Operator. Null otherwise; once the Ticket moves on, the
 * page shows it as usual.
 */
function decidedView(card: RunCard, ticket: { status: string; statusReasonCode: string | null }, viewerId: string, now: Date) {
  const { decision } = card;
  if (decision.kind === "approved" && ticket.status === "executing") {
    const banner = approvedBanner(decision, {
      viewerId,
      now,
      formatTime: formatStoreTime,
      edited: card.actions.some((a) => a.editedText !== null),
      steps: card.planSteps.map((step) => step.title),
      hasOrder: card.snapshot !== null,
    });
    return { banner: <ApprovedBannerView banner={banner} />, replyMark: banner.editedBy };
  }
  if (decision.kind === "rejected" && ticket.status === "needs_operator" && ticket.statusReasonCode === "rejected") {
    return { banner: <RejectedBannerView banner={rejectedBanner(decision, { now, formatTime: formatStoreTime })} />, replyMark: null };
  }
  return null;
}

/** The Ticket's Messages oldest first, under a closed or answered note when the Ticket is done. */
function Conversation({ thread: { ticket, messages } }: { thread: TicketThread }) {
  const cutNote = `Cut at ${loadEnv().INBOX_BODY_MAX_CHARS.toLocaleString("en-US")} characters`;
  return (
    <>
      {ticket.status === "closed" ? (
        <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          Closed by {ticket.statusChangedByOperatorName ?? "the system"}, {formatStoreTime(ticket.statusChangedAt)}
        </div>
      ) : null}
      {ticket.status === "answered" ? (
        <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          <b>Answered.</b> The store&apos;s reply is the last message below.
        </div>
      ) : null}
      <h2 className="mb-3 text-xs font-semibold tracking-wide text-slate-500 uppercase">Conversation · {messages.length}</h2>
      <ol className="space-y-4">
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={{
              direction: message.direction,
              sender: message.fromName ?? message.fromAddress,
              time: formatStoreTime(message.internalDate),
              newContent: message.newContent,
              fullText: message.fullText,
              attachmentCount: message.attachmentCount,
              cutNote: message.bodyTruncated ? cutNote : null,
            }}
          />
        ))}
      </ol>
    </>
  );
}
