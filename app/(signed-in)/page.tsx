import Link from "next/link";
import { appDb } from "../../src/db/app-db";
import { listTickets } from "../../src/inbox/queries";
import { requireOperator } from "../../src/operators/require-operator";
import { formatStoreTime } from "./format-time";

export default async function HomePage() {
  await requireOperator();
  const tickets = await listTickets({ db: appDb() });

  return (
    <div className="mx-auto max-w-3xl p-6">
      <h1 className="text-lg font-semibold">All tickets</h1>
      {tickets.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">No Tickets yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-slate-200 rounded-md border border-slate-200">
          {tickets.map((ticket) => (
            <li key={ticket.id}>
              <Link href={`/tickets/${ticket.id}`} className="block px-4 py-3 hover:bg-slate-50">
                <div className="flex items-baseline justify-between gap-4 text-sm">
                  <span className="truncate font-medium">{ticket.customerName ?? ticket.customerEmail}</span>
                  <span className="shrink-0 text-xs text-slate-500">{formatStoreTime(ticket.lastMessageAt)}</span>
                </div>
                <p className="truncate text-sm text-slate-600">{ticket.subject}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
