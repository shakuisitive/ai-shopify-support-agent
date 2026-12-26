import Link from "next/link";
import { requireOperator } from "../../../../src/operators/require-operator";
import { Workspace } from "../../_workspace/workspace";

/** An unknown or malformed Ticket id: a plain page in the workspace, never an error. */
export default async function NoSuchTicket() {
  const { operator } = await requireOperator();
  return (
    <Workspace operatorName={operator.name} queue="all" now={new Date()}>
      <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
        <h1 className="text-lg font-semibold">No such Ticket</h1>
        <p className="mt-2 text-sm text-slate-500">The link may be wrong, or the Ticket data was reset.</p>
        <Link href="/" className="mt-6 text-sm font-medium text-indigo-700 hover:underline">
          Back to the Inbox
        </Link>
      </div>
    </Workspace>
  );
}
