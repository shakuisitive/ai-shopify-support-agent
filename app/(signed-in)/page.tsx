import Link from "next/link";
import { Button } from "../../components/ui/button";
import { appDb } from "../../src/db/app-db";
import { listTickets, queueOfStatus, type TicketListRow } from "../../src/inbox/queries";
import { requireOperator } from "../../src/operators/require-operator";
import { ticketsNeedYouLabel } from "./home-text";
import { queueFromParam, routeFilterFromParam, ticketHref } from "./_workspace/queues";
import { waitText } from "./_workspace/wait-time";
import { Workspace } from "./_workspace/workspace";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ queue?: string | string[]; route?: string | string[] }> }) {
  const { operator } = await requireOperator();
  const params = await searchParams;
  const queue = queueFromParam(params.queue, "awaiting_approval");
  const now = new Date();
  const db = appDb();
  const [awaiting, handedToYou] = await Promise.all([
    listTickets({ db, queue: "awaiting_approval" }),
    listTickets({ db, queue: "needs_operator" }),
  ]);
  const longest = longestWaiting(awaiting[0], handedToYou[0]);
  const needYou = awaiting.length + handedToYou.length;

  return (
    <Workspace operatorName={operator.name} queue={queue} route={routeFilterFromParam(params.route)} now={now}>
      <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
        <div className="text-5xl font-semibold tracking-tight tabular-nums">{needYou}</div>
        <div className="mt-1 text-slate-500">{ticketsNeedYouLabel(needYou)}</div>
        <div className="mt-6 flex gap-8 text-sm">
          <div>
            <b className="text-amber-700">{awaiting.length}</b> awaiting approval
          </div>
          <div>
            <b className="text-rose-700">{handedToYou.length}</b> handed to you
          </div>
        </div>
        {longest ? (
          <Button asChild variant="indigo" className="mt-8 px-4">
            <Link href={ticketHref(longest.id, queueOfStatus(longest.status))}>
              Open the longest waiting{longest.waitingSince ? ` (${waitText(longest.waitingSince, now)})` : ""}
            </Link>
          </Button>
        ) : null}
        <p className="mt-4 text-sm text-slate-400">Or pick any Ticket on the left.</p>
      </div>
    </Workspace>
  );
}

/**
 * The longer-waiting of the two queues' first Tickets (each list is already longest-waiting first).
 * A Ticket with nothing waiting on the customer's side comes after any that is waiting.
 */
function longestWaiting(...firsts: (TicketListRow | undefined)[]): TicketListRow | null {
  const present = firsts.filter((t) => t !== undefined);
  const waitedFor = (t: TicketListRow) => t.waitingSince?.getTime() ?? Number.POSITIVE_INFINITY;
  return present.sort((a, b) => waitedFor(a) - waitedFor(b))[0] ?? null;
}
