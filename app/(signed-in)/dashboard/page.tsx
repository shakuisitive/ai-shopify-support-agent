import Link from "next/link";
import { loadEnv, spendCapMicros } from "../../../src/config/env";
import { appDb } from "../../../src/db/app-db";
import { queueHealth } from "../../../src/ops/queue-health";
import { QUEUE_HEALTH_LABELS } from "../../../src/ops/queue-health-text";
import { dailyReportHref } from "../../../src/ops/report-text";
import { requireOperator } from "../../../src/operators/require-operator";
import { Workspace } from "../_workspace/workspace";
import { QueueHealthStrip } from "../_ops/queue-health-strip";

/**
 * The dashboard: what is waiting right now, read live on each request (and again on every
 * auto-refresh), with a way into today's daily report. Nothing is cached or stored.
 */
export default async function DashboardPage() {
  const { operator } = await requireOperator();
  const now = new Date();
  const env = loadEnv();
  const health = await queueHealth({ db: appDb(), capMicros: spendCapMicros(env), inboxSettings: env });

  return (
    <Workspace operatorName={operator.name} queue={null} report="dashboard" now={now}>
      <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
        <h1 className="text-lg font-semibold">Dashboard</h1>
        <QueueHealthStrip health={health} now={now} />
        <Link href={dailyReportHref()} className="inline-block text-sm text-indigo-700 hover:underline">
          {QUEUE_HEALTH_LABELS.dailyReport} →
        </Link>
      </div>
    </Workspace>
  );
}
