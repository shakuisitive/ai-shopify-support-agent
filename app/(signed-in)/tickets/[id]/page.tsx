import { notFound } from "next/navigation";
import { appDb } from "../../../../src/db/app-db";
import { getTicketThread, queueOfStatus } from "../../../../src/inbox/queries";
import { reasonText } from "../../../../src/inbox/reason-text";
import { requireOperator } from "../../../../src/operators/require-operator";
import { formatStoreTime } from "../../format-time";
import { queueFromParam } from "../../_workspace/queues";
import { Workspace } from "../../_workspace/workspace";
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
  const reason = ticket.status === "needs_operator" ? reasonText(ticket.statusReasonCode) : null;
  // Opened without a queue (a pasted link), the list shows the queue the Ticket is in.
  const queue = queueFromParam((await searchParams).queue, queueOfStatus(ticket.status));

  return (
    <Workspace operatorName={operator.name} queue={queue} selectedTicketId={ticket.id} now={new Date()}>
      <div className="mx-auto w-full max-w-3xl p-6">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-lg font-semibold">{ticket.subject}</h1>
          <div className="flex shrink-0 items-start gap-4">
            <div className="text-right text-sm">
              <div className="font-medium">{ticket.customerName ?? ticket.customerEmail}</div>
              <div className="text-slate-500">{ticket.customerEmail}</div>
            </div>
            {/* Keyed on the status, so a note left from Close doesn't linger once the button turns into Reopen. */}
            <StatusButton key={ticket.status} ticketId={ticket.id} status={ticket.status} />
          </div>
        </div>
        {ticket.status === "closed" ? (
          <div className="mt-4 rounded-md border border-slate-300 bg-slate-100 px-4 py-2 text-sm text-slate-700">
            Closed by {ticket.statusChangedByOperatorName ?? "the system"}, {formatStoreTime(ticket.statusChangedAt)}
          </div>
        ) : null}
        {reason ? (
          <p className="mt-4 text-sm text-slate-700" title={ticket.statusReasonCode ?? undefined}>
            {reason}
          </p>
        ) : null}
        <ol className="mt-6 space-y-4">
          {messages.map((message) => {
            const fromCustomer = message.direction === "inbound";
            return (
              <li key={message.id} className={fromCustomer ? "flex justify-start" : "flex justify-end"}>
                <div
                  className={`max-w-[80%] rounded-lg px-4 py-3 text-sm ${fromCustomer ? "bg-slate-100" : "bg-indigo-50"}`}
                >
                  <div className="flex items-baseline justify-between gap-4 text-xs text-slate-500">
                    <span>{message.fromName ?? message.fromAddress}</span>
                    <span>{formatStoreTime(message.internalDate)}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap">{message.newContent}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </Workspace>
  );
}
