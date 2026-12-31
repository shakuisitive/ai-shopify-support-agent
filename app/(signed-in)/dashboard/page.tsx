import { cn } from "cn";
import Link from "next/link";
import { loadEnv, saasFeeMicros, spendCapMicros } from "../../../src/config/env";
import { appDb } from "../../../src/db/app-db";
import { barDays, presetRange, todayIn, type RangePreset } from "../../../src/ops/day-range";
import { opsFigures } from "../../../src/ops/figures";
import { queueHealth } from "../../../src/ops/queue-health";
import { QUEUE_HEALTH_LABELS } from "../../../src/ops/queue-health-text";
import { EMPTY_RANGE_TEXT, parseRangePreset, rangeButtons, rangeHeading, rangeSpendPeriod } from "../../../src/ops/range-text";
import { asOfText, dailyReportHref } from "../../../src/ops/report-text";
import { resolutionChart } from "../../../src/ops/resolution-bar";
import { requireOperator } from "../../../src/operators/require-operator";
import { Workspace } from "../_workspace/workspace";
import { ActionsCard } from "../_ops/actions-card";
import { CostCard } from "../_ops/cost-card";
import { QueueHealthStrip } from "../_ops/queue-health-strip";
import { ResolutionBarChart } from "../_ops/resolution-bar-chart";
import { ResolutionCard } from "../_ops/resolution-card";
import { SaasCard } from "../_ops/saas-card";
import { SpeedCard } from "../_ops/speed-card";
import { SpendIncurredLine } from "../_ops/spend-incurred-line";
import { VolumeCard } from "../_ops/volume-card";
import { WhyHandedOffCard } from "../_ops/why-handed-off-card";

/**
 * The dashboard: what is waiting right now, then the daily report's six blocks over a range of
 * calendar days ending today, picked by the range buttons and kept in the address, with a stacked
 * bar of Resolutions per day (at most the last 90) above them. Read fresh on each request (and
 * again on every auto-refresh); nothing is cached or stored.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { operator } = await requireOperator();
  const preset = parseRangePreset((await searchParams).range);
  const now = new Date();
  const env = loadEnv();
  const timeZone = env.STORE_TIMEZONE;
  const db = appDb();
  const [health, figures] = await Promise.all([
    queueHealth({ db, capMicros: spendCapMicros(env), inboxSettings: env }),
    opsFigures({ db, cohort: presetRange(preset, now, timeZone), now, timeZone, saasFeeMicros: saasFeeMicros(env), barDays: barDays(preset, now, timeZone) }),
  ]);

  return (
    <Workspace operatorName={operator.name} queue={null} report="dashboard" now={now}>
      <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
        <h1 className="text-lg font-semibold">Dashboard</h1>
        <QueueHealthStrip health={health} now={now} />

        <header className="space-y-3 border-t border-slate-200 pt-6">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <RangeButtons active={preset} />
            <Link href={dailyReportHref()} className="text-sm text-indigo-700 hover:underline">
              {QUEUE_HEALTH_LABELS.dailyReport} →
            </Link>
          </div>
          <div>
            <h2 className="text-base font-semibold">{rangeHeading(preset, now, timeZone)}</h2>
            <p className="mt-1 text-sm text-slate-600">{asOfText({ date: todayIn(now, timeZone), now, timeZone })}</p>
          </div>
        </header>

        {figures.volume.tickets === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{EMPTY_RANGE_TEXT}</p>
        ) : (
          <>
            {figures.perDay ? <ResolutionBarChart chart={resolutionChart(figures.perDay, preset)} /> : null}
            <VolumeCard volume={figures.volume} />
            <ResolutionCard resolution={figures.resolution} />
            <WhyHandedOffCard reasons={figures.whyHandedOff} />
            <SpeedCard speed={figures.speed} />
            <ActionsCard actions={figures.actions} />
            <CostCard cost={figures.cost} />
            {figures.saas ? <SaasCard saas={figures.saas} /> : null}
          </>
        )}
        <SpendIncurredLine micros={figures.spendIncurredMicros} period={rangeSpendPeriod(preset)} />
      </div>
    </Workspace>
  );
}

/** Today, 7 days, 30 days and All time, each a link to its own address, the one shown marked. */
function RangeButtons({ active }: { active: RangePreset }) {
  return (
    <nav aria-label="Range" className="inline-flex rounded-md border border-slate-300 p-0.5 text-sm">
      {rangeButtons(active).map((button) => (
        <Link
          key={button.preset}
          href={button.href}
          aria-current={button.active ? "true" : undefined}
          className={cn(
            "rounded px-3 py-1",
            button.active ? "bg-slate-900 font-medium text-white" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
          )}
        >
          {button.label}
        </Link>
      ))}
    </nav>
  );
}
