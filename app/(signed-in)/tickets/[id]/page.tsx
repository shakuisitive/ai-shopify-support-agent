import { cn } from "cn";
import { notFound } from "next/navigation";
import { REJECT_NOTE_MAX_CHARS } from "../../../../src/approval/decision-form";
import { costBreakdown } from "../../../../src/approval/cost-breakdown";
import { resultBanner } from "../../../../src/approval/decision-words";
import { executionStage } from "../../../../src/approval/execution-stage";
import { resolutionStrip, type ResolutionStrip } from "../../../../src/approval/resolution-words";
import { inboxAddressOf, needsYouView, outcomeItem } from "../../../../src/approval/needs-you";
import { retryQueuedBanner } from "../../../../src/approval/retry-words";
import { ticketRunView } from "../../../../src/approval/ticket-run-view";
import { REJECT_REASON_TEXT } from "../../../../src/approval/words";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { getTicketThread, queueOfStatus, shownReasonCodes, type TicketThread } from "../../../../src/inbox/queries";
import { isInboxConnected } from "../../../../src/inbox/inbox-connection";
import { REJECT_REASONS } from "../../../../src/ledger/audit-entries";
import { sessionLink } from "../../../../src/ledger/trace-links";
import { requireOperator } from "../../../../src/operators/require-operator";
import { formatStoreTime } from "../../format-time";
import { currentInboxStatus } from "../../_workspace/current-inbox-status";
import { queueFromParam, routeFilterFromParam } from "../../_workspace/queues";
import { ReasonChips } from "../../_workspace/reason-chips";
import { RoutePill } from "../../_workspace/route-pill";
import { StatusText } from "../../_workspace/status-text";
import { WaitTime } from "../../_workspace/wait-time";
import { Workspace } from "../../_workspace/workspace";
import { ApprovalCard } from "./approval-card";
import { ApprovedBannerView, RejectedBannerView, RetryQueuedBannerView } from "./decision-banners";
import { DecisionBar, type RejectPill } from "./decision-bar";
import { DecisionNotice, DecisionProvider } from "./decision-context";
import { EvidenceTabs } from "./evidence-tabs";
import { MessageBubble } from "./message-bubble";
import { NeedsYouDetail } from "./needs-you";
import { StatusButton } from "./status-button";
import { webStorePolicy } from "./store-policy";

const REJECT_PILLS: RejectPill[] = REJECT_REASONS.map((value) => ({ value, label: REJECT_REASON_TEXT[value] }));

export default async function TicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ queue?: string | string[]; route?: string | string[] }>;
}) {
  const { operator } = await requireOperator();
  const thread = await getTicketThread({ db: appDb(), ticketId: (await params).id });
  if (!thread) notFound();
  const { ticket } = thread;
  const now = new Date();
  const env = loadEnv();
  const runView = await ticketRunView({
    db: appDb(),
    ticketId: ticket.id,
    policy: webStorePolicy(),
    now,
    traceRetentionDays: env.TRACE_RETENTION_DAYS,
  });
  const { card } = runView;
  // A plan waits for the Operator only while the Ticket does too.
  const pendingSince = card?.decision.kind === "pending" && ticket.status === "awaiting_approval" ? card.decision.since : null;
  const pending = pendingSince ? card : null;
  // Right after a decision the card stays, faded, under its result banner, until the Ticket moves on.
  // A retried reply waiting to go out has its own banner in place of the plan's approval.
  const { SHOPIFY_STORE_DOMAIN: storeDomain, REPLY_DEFERRAL_HOURS: replyDeferralHours } = env;
  // One stage for the header and the green banner, so they always agree; each auto-refresh reads it again.
  const stage = executionStage(ticket.status, runView.actions);
  const retried = retryQueuedBanner(
    { ticket, actions: runView.actions, retries: runView.retries },
    { now, formatTime: formatStoreTime, replyDeferralHours, stage },
  );
  const decided =
    card && !pending && !retried
      ? resultBanner(card, ticket, { viewerId: operator.id, now, formatTime: formatStoreTime, replyDeferralHours, stage })
      : null;
  const itemWords = { settlements: runView.settlements, storeDomain, formatTime: formatStoreTime };
  // Why the Ticket came back to the Operator; a rejected plan shows as its banner instead.
  const inbox = await currentInboxStatus();
  const needsYou = needsYouView({
    ticket,
    run: card ? { route: card.run.route, reasonCodes: card.run.reasonCodes, reply: card.run.reply } : null,
    actions: runView.actions,
    ...itemWords,
    inboxAddress: inboxAddressOf(inbox, env.LOCAL_INBOX_ADDRESS),
    // The executor's own test, so a local Inbox switched off counts as disconnected here too.
    inboxConnected: await isInboxConnected(appDb(), env.INBOX_ADAPTER),
    now,
  });
  // A plan that ran (or was withdrawn) stays readable, faded, under the Needs-you detail.
  const ranPlan = needsYou && needsYou.kind !== "escalated" && card && card.planSteps.length > 0 ? card : null;
  const shown = pending ?? (decided || retried ? card : ranPlan);
  const route = card?.run.route ?? ticket.route;
  const reasonCodes = shownReasonCodes({ ...ticket, runCodes: card?.run.reasonCodes ?? ticket.reasonCodes });
  const resolution = resolutionStrip(runView.resolution, runView.resolvedBy);
  const costs = costBreakdown(runView.costs, {
    formatTime: formatStoreTime,
    retentionDays: env.TRACE_RETENTION_DAYS,
    history: runView.history,
  });
  const sessionUrl = sessionLink({ projectId: env.LMNR_PROJECT_ID, sessionId: ticket.id });
  // Opened without a queue (a pasted link), the list shows the queue the Ticket is in.
  const listParams = await searchParams;
  const queue = queueFromParam(listParams.queue, queueOfStatus(ticket.status));

  return (
    <Workspace operatorName={operator.name} queue={queue} route={routeFilterFromParam(listParams.route)} selectedTicketId={ticket.id} now={now}>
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
          <StatusText status={ticket.status} stage={stage} />
          {/* The sender shrinks first, down to a few letters and an ellipsis, so the title keeps its width and truncates only when it alone does not fit. */}
          <span
            className="ml-auto min-w-12 shrink-[1000] truncate text-sm text-slate-500"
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
        {shown || needsYou ? (
          <>
            {/* One scroll for the whole card: the plan and reply on top, the conversation and the tabs below. */}
            <div className="min-h-0 flex-1 overflow-y-auto scroll-pane px-8 pt-6 pb-8">
              {retried ? <RetryQueuedBannerView banner={retried} /> : null}
              {decided?.kind === "approved" ? <ApprovedBannerView banner={decided.banner} /> : null}
              {decided?.kind === "rejected" ? <RejectedBannerView banner={decided.banner} /> : null}
              {needsYou ? <NeedsYouDetail view={needsYou} now={now} /> : null}
              {shown ? (
                <ApprovalCard
                  card={shown}
                  unsettled={pending ? pending.unsettled.map((action) => outcomeItem(action, itemWords)) : []}
                  decided={!pending}
                  replyMark={decided?.kind === "approved" ? decided.banner.editedBy : null}
                />
              ) : null}
              <div className={cn("grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_20rem] 2xl:grid-cols-[minmax(0,1fr)_24rem]", shown && "mt-8")}>
                <section aria-label="Conversation" className="min-w-0">
                  <Conversation thread={thread} resolution={resolution} />
                </section>
                <section aria-label="What the agent used" className="min-w-0 xl:sticky xl:top-0">
                  <EvidenceTabs card={shown ?? card} pending={pending !== null} costs={costs} sessionUrl={sessionUrl} />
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
              <Conversation thread={thread} resolution={resolution} />
            </section>
            <section aria-label="What the agent used" className="min-w-0 px-8 pb-8 xl:scroll-pane xl:overflow-y-auto xl:pt-6 xl:pr-8 xl:pl-0">
              <EvidenceTabs card={card} pending={false} costs={costs} sessionUrl={sessionUrl} />
            </section>
          </div>
        )}
      </DecisionProvider>
    </Workspace>
  );
}

/** The Ticket's Messages oldest first, under a closed note or the answered strip with the Resolution when the Ticket is done. */
function Conversation({ thread: { ticket, messages }, resolution }: { thread: TicketThread; resolution: ResolutionStrip | null }) {
  const cutNote = `Cut at ${loadEnv().INBOX_BODY_MAX_CHARS.toLocaleString("en-US")} characters`;
  return (
    <>
      {ticket.status === "closed" ? (
        <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          Closed by {ticket.statusChangedByOperatorName ?? "the system"}, {formatStoreTime(ticket.statusChangedAt)}
          {resolution ? (
            <div className="mt-1">
              <b>{resolution.label}.</b> {resolution.how}
            </div>
          ) : null}
        </div>
      ) : null}
      {ticket.status === "answered" ? (
        <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          <b>{resolution?.label ?? "Answered"}.</b> {resolution ? `${resolution.how} ` : null}The store&apos;s reply is the last
          message below.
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
