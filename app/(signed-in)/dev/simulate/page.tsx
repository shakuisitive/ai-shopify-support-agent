import { notFound } from "next/navigation";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { devToolsRefusal } from "../../../../src/inbox/dev-tools";
import { listTickets } from "../../../../src/inbox/queries";
import { requireOperator } from "../../../../src/operators/require-operator";
import { Workspace } from "../../_workspace/workspace";
import { SimulateForm } from "./simulate-form";

export default async function SimulatePage() {
  const { operator } = await requireOperator();
  if (devToolsRefusal(loadEnv(), { needsLocalAdapter: true })) notFound();
  const tickets = await listTickets({ db: appDb() });

  return (
    <Workspace operatorName={operator.name} queue={null} now={new Date()}>
      <div className="mx-auto w-full max-w-xl p-6">
        <h1 className="text-lg font-semibold">Simulate an email</h1>
        <p className="mt-1 text-sm text-slate-500">
          Dev only. The email goes into the local test inbox and through the same sync as Gmail mail.
        </p>
        <SimulateForm
          tickets={tickets.map((t) => ({ id: t.id, label: `${t.customerName ?? t.customerEmail}: ${t.subject}` }))}
        />
      </div>
    </Workspace>
  );
}
