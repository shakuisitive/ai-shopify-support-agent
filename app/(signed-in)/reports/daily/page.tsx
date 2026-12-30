import Form from "next/form";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { loadEnv, saasFeeMicros } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { dayRange, parseReportDate, todayIn } from "../../../../src/ops/day-range";
import { opsFigures } from "../../../../src/ops/figures";
import { reportMarkdown } from "../../../../src/ops/report-markdown";
import { asOfText, dailyReportHref, EMPTY_DAY_TEXT, reportDayLinks, reportHeading } from "../../../../src/ops/report-text";
import { requireOperator } from "../../../../src/operators/require-operator";
import { Workspace } from "../../_workspace/workspace";
import { ActionsCard } from "../../_ops/actions-card";
import { CostCard } from "../../_ops/cost-card";
import { ReportActions } from "../../_ops/report-actions";
import { ResolutionCard } from "../../_ops/resolution-card";
import { SaasCard } from "../../_ops/saas-card";
import { SpeedCard } from "../../_ops/speed-card";
import { SpendIncurredLine } from "../../_ops/spend-incurred-line";
import { VolumeCard } from "../../_ops/volume-card";
import { WhyHandedOffCard } from "../../_ops/why-handed-off-card";

const linkClass = "text-indigo-700 hover:underline";

/**
 * The daily report: every figure about the Tickets whose first customer Message arrived on one
 * calendar day in the store timezone, as of the moment the page is viewed. Read fresh on each
 * request; nothing is cached or stored.
 */
export default async function DailyReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { operator } = await requireOperator();
  const params = await searchParams;
  const now = new Date();
  const env = loadEnv();
  const timeZone = env.STORE_TIMEZONE;
  const today = todayIn(now, timeZone);
  const date = parseReportDate(params.date, now, timeZone);

  return (
    <Workspace operatorName={operator.name} queue={null} report="daily_report" now={now}>
      <div className="mx-auto w-full max-w-4xl space-y-6 p-6 print:max-w-none print:p-0">
        {date === null ? (
          <div role="alert" className="rounded-lg border border-slate-200 p-6">
            <h1 className="text-lg font-semibold">That isn&apos;t a day we can report on</h1>
            <p className="mt-1 text-sm text-slate-500">Pick a past day or today, written as year-month-day.</p>
            <Link href={dailyReportHref()} className={`mt-3 inline-block text-sm ${linkClass}`}>
              Open today&apos;s report
            </Link>
          </div>
        ) : (
          <DayReport date={date} today={today} now={now} timeZone={timeZone} saasFeeMicros={saasFeeMicros(env)} />
        )}
      </div>
    </Workspace>
  );
}

async function DayReport({
  date,
  today,
  now,
  timeZone,
  saasFeeMicros,
}: {
  date: string;
  today: string;
  now: Date;
  timeZone: string;
  /** The assumed per-resolution fee in micro-dollars; null hides the comparison. */
  saasFeeMicros: number | null;
}) {
  const figures = await opsFigures({ db: appDb(), cohort: dayRange(date, timeZone), now, timeZone, saasFeeMicros });
  const days = reportDayLinks({ date, today });
  const heading = reportHeading(date, timeZone);
  const asOf = asOfText({ date, now, timeZone });

  return (
    <>
      <header>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div>
            <h1 className="text-lg font-semibold">{heading}</h1>
            <p className="mt-1 text-sm text-slate-600">{asOf}</p>
          </div>
          <ReportActions markdown={reportMarkdown(figures, { heading, asOf })} />
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Every figure is as of when you opened this page, so a past day can change when one of its Tickets is handled later.
        </p>
        <nav aria-label="Days" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm print:hidden">
          <Link href={days.previous} className={linkClass}>
            ← Previous day
          </Link>
          {days.next ? (
            <Link href={days.next} className={linkClass}>
              Next day →
            </Link>
          ) : null}
          <Form action={dailyReportHref()} className="flex items-center gap-2">
            <label htmlFor="report-date" className="text-slate-500">
              Day
            </label>
            <input
              key={date}
              id="report-date"
              type="date"
              name="date"
              defaultValue={date}
              max={today}
              required
              className="h-8 rounded-md border border-slate-300 px-2 text-sm tabular-nums"
            />
            <Button type="submit" variant="outline" size="sm">
              Show
            </Button>
          </Form>
        </nav>
      </header>

      {figures.volume.tickets === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          {EMPTY_DAY_TEXT}
        </p>
      ) : (
        <>
          <VolumeCard volume={figures.volume} />
          <ResolutionCard resolution={figures.resolution} />
          <WhyHandedOffCard reasons={figures.whyHandedOff} />
          <SpeedCard speed={figures.speed} />
          <ActionsCard actions={figures.actions} />
          <CostCard cost={figures.cost} />
          {figures.saas ? <SaasCard saas={figures.saas} /> : null}
        </>
      )}
      <SpendIncurredLine micros={figures.spendIncurredMicros} period="this day" />
    </>
  );
}
