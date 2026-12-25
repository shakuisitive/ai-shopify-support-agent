import Link from "next/link";
import { notFound } from "next/navigation";
import { appDb } from "../../../../src/db/app-db";
import { getTicketThread } from "../../../../src/inbox/queries";
import { requireOperator } from "../../../../src/operators/require-operator";
import { formatStoreTime } from "../../format-time";

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  await requireOperator();
  const thread = await getTicketThread({ db: appDb(), ticketId: (await params).id });
  if (!thread) notFound();
  const { ticket, messages } = thread;

  return (
    <div className="mx-auto max-w-3xl p-6">
      <Link href="/" className="text-sm text-slate-500 hover:text-slate-900">
        ← All tickets
      </Link>
      <div className="mt-3 flex items-start justify-between gap-4">
        <h1 className="text-lg font-semibold">{ticket.subject}</h1>
        <div className="shrink-0 text-right text-sm">
          <div className="font-medium">{ticket.customerName ?? ticket.customerEmail}</div>
          <div className="text-slate-500">{ticket.customerEmail}</div>
        </div>
      </div>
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
  );
}
