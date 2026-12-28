"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { decisionBar } from "../../../../src/approval/decision-bar";
import type { RejectReason } from "../../../../src/ledger/audit-entries";
import type { ActionKind } from "../../../../src/store/actions";
import { useKeyCommand } from "../../_workspace/use-key-command";
import { useDecision } from "./decision-context";

/** One reason the reject row offers, with its words. */
export type RejectPill = { value: RejectReason; label: string };

/**
 * The pinned decision bar for a waiting plan. Approve keeps one place and width in every mode, and
 * the button beside it toggles the reply editor on every click; Approve with edits stays disabled
 * until the reply really changed, so no click lands on an approve button that wasn't there. Reject
 * turns the bar into a compact row with the reasons as pills and a one-line note.
 */
export function DecisionBar({
  runId,
  actionKinds,
  draft,
  rejectReasons,
  noteMaxChars,
  aside,
}: {
  runId: string;
  actionKinds: readonly ActionKind[];
  /** The reply as drafted, or null for a Run without a reply. */
  draft: string | null;
  rejectReasons: readonly RejectPill[];
  noteMaxChars: number;
  /** Shown on the bar's right: how long the customer has waited. */
  aside: ReactNode;
}) {
  const { action, pending, mode, setMode, edited, setEdited } = useDecision();
  const bar = decisionBar({ mode, actionKinds, draft, edited });
  const openEditor = () => {
    setEdited(draft ?? "");
    setMode("editing");
  };

  // A presses the approve button itself, so a key goes through the same form, server action and
  // guard as a click. `sent` stops a second quick press before the form reports it is pending.
  const approveButton = useRef<HTMLButtonElement>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (!pending) sent.current = false;
  }, [pending]);
  useKeyCommand(
    { card: { mode, approveDisabled: bar.approve.disabled, hasReply: draft !== null, busy: pending } },
    (command) => {
      if (command === "approve") {
        if (sent.current) return;
        sent.current = true;
        approveButton.current?.click();
      } else if (command === "edit") openEditor();
      else if (command === "reject") setMode("rejecting");
    },
  );

  if (mode === "rejecting") {
    return <RejectRow runId={runId} reasons={rejectReasons} noteMaxChars={noteMaxChars} onBack={() => setMode("idle")} />;
  }
  return (
    <form action={action} className={BAR}>
      <input type="hidden" name="runId" value={runId} />
      <input type="hidden" name="decision" value={bar.approve.decision} />
      {bar.approve.decision === "approve_edited" ? <input type="hidden" name="text" value={edited} /> : null}
      <Button ref={approveButton} type="submit" variant="indigo" size="lg" className="w-44" disabled={pending || bar.approve.disabled}>
        {bar.approve.label}
      </Button>
      {/* Always rendered, so Reject never moves; hidden for a Run without a reply. */}
      <Button
        type="button"
        variant="outline"
        size="lg"
        className={cn("w-32", bar.toggle === null && "invisible")}
        disabled={pending || bar.toggle === null}
        onClick={() => {
          if (mode === "editing") return setMode("idle");
          openEditor();
        }}
      >
        {bar.toggle ?? "Edit reply"}
      </Button>
      <Button type="button" variant="destructive" size="lg" className="w-24" disabled={pending} onClick={() => setMode("rejecting")}>
        Reject
      </Button>
      <span className="ml-auto text-sm text-slate-500">{aside}</span>
    </form>
  );
}

const BAR = "flex min-h-16 shrink-0 items-center gap-3 border-t border-slate-200 bg-white px-8 py-3 shadow-[0_-4px_12px_rgba(15,23,42,0.06)]";

function RejectRow({
  runId,
  reasons,
  noteMaxChars,
  onBack,
}: {
  runId: string;
  reasons: readonly RejectPill[];
  noteMaxChars: number;
  onBack: () => void;
}) {
  const { action, pending } = useDecision();
  const [reason, setReason] = useState<RejectReason | null>(null);
  return (
    <form action={action} className={cn(BAR, "flex-col items-stretch gap-2")} aria-label="Reject the plan">
      <input type="hidden" name="runId" value={runId} />
      <input type="hidden" name="decision" value="reject" />
      <fieldset className="flex flex-wrap items-center gap-2">
        <legend className="float-left mr-2 text-sm">
          <span className="font-semibold text-slate-900">Reject</span> <span className="text-slate-500">(nothing is sent or changed)</span>
        </legend>
        {reasons.map((r) => (
          <label
            key={r.value}
            className={cn(
              "cursor-pointer rounded-full border px-3 py-1 text-xs has-focus-visible:ring-2 has-focus-visible:ring-indigo-300",
              reason === r.value ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
            )}
          >
            <input type="radio" name="reason" value={r.value} className="sr-only" required onChange={() => setReason(r.value)} />
            {r.label}
          </label>
        ))}
      </fieldset>
      <div className="flex items-center gap-3">
        <Input name="note" maxLength={noteMaxChars} placeholder="Note for the audit trail (optional)" className="h-9 flex-1" aria-label="Note" />
        <Button type="submit" variant="destructive" size="lg" className="w-24" disabled={pending || reason === null}>
          Reject
        </Button>
        <Button type="button" variant="outline" size="lg" className="w-24" disabled={pending} onClick={onBack}>
          Back
        </Button>
      </div>
    </form>
  );
}
