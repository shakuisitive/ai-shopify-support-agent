import { notFound } from "next/navigation";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { getTicketThread, queueOfStatus } from "../../../../src/inbox/queries";
import { requireOperator } from "../../../../src/operators/require-operator";
import { formatStoreTime } from "../../format-time";
import { queueFromParam } from "../../_workspace/queues";
import { ReasonChips } from "../../_workspace/reason-chips";
import { RoutePill } from "../../_workspace/route-pill";
import { StatusText } from "../../_workspace/status-text";
import { Workspace } from "../../_workspace/workspace";
import { EvidenceTabs } from "./evidence-tabs";
import { MessageBubble } from "./message-bubble";
import { StatusButton } from "./status-button";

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
  const { ticket, messages } = thread;
  // The Ticket's own reason (rejected, reopened, ...) shows beside the Run's codes, once there are Runs.
  const reasonCodes =
    ticket.status === "needs_operator" && ticket.statusReasonCode
      ? [...ticket.reasonCodes, ticket.statusReasonCode]
      : ticket.reasonCodes;
  // Opened without a queue (a pasted link), the list shows the queue the Ticket is in.
  const queue = queueFromParam((await searchParams).queue, queueOfStatus(ticket.status));
  const cutNote = `Cut at ${loadEnv().INBOX_BODY_MAX_CHARS.toLocaleString("en-US")} characters`;

  return (
    <Workspace operatorName={operator.name} queue={queue} selectedTicketId={ticket.id} now={new Date()}>
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 px-8">
        <h1 className="min-w-0 truncate font-semibold" title={ticket.subject}>
          {ticket.subject}
        </h1>
        {/* The Route slot stays in the header while empty, so it doesn't jump once Runs fill it. */}
        <span data-slot="route" className="contents">
          {ticket.route ? <RoutePill route={ticket.route} /> : null}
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
        <span>{ticket.summary ?? "No agent run yet"}</span>
        <ReasonChips codes={reasonCodes} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto max-xl:scroll-pane xl:grid xl:grid-cols-[minmax(0,1fr)_20rem] xl:overflow-hidden 2xl:grid-cols-[minmax(0,1fr)_24rem]">
        <section aria-label="Conversation" className="min-w-0 px-8 pt-6 pb-8 xl:scroll-pane xl:overflow-y-auto">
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
          <h2 className="mb-3 text-xs font-semibold tracking-wide text-slate-500 uppercase">
            Conversation · {messages.length}
          </h2>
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
        </section>
        <section aria-label="What the agent used" className="min-w-0 px-8 pb-8 xl:scroll-pane xl:overflow-y-auto xl:pt-6 xl:pr-8 xl:pl-0">
          <EvidenceTabs />
        </section>
      </div>
    </Workspace>
  );
}
