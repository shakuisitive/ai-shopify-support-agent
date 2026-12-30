"use client";

import { createContext, use, useActionState, useState, type ReactNode } from "react";
import type { BarMode } from "../../../../src/approval/decision-bar";
import { decideRunAction, type DecisionFormState } from "./decision-actions";

interface DecisionContextValue {
  /** Submits a decision bar form. */
  action: (form: FormData) => void;
  pending: boolean;
  /** Why the last decision didn't apply, until it is dismissed or another decision is sent. */
  notice: string | null;
  dismissNotice: () => void;
  mode: BarMode;
  setMode: (mode: BarMode) => void;
  /** The reply editor's text. */
  edited: string;
  setEdited: (text: string) => void;
}

const DecisionContext = createContext<DecisionContextValue | null>(null);

const initialState: DecisionFormState = { notice: null };

const IDLE: { mode: BarMode; edited: string } = { mode: "idle", edited: "" };
type BarState = typeof IDLE & { runId: string | null };

/**
 * Shares one decision between the pinned bar, the reply box and the notice strip. It sits above
 * both of the Ticket page's layouts, so a refusal's notice stays up when the refreshed page no
 * longer shows the plan (a colleague decided first, or it was withdrawn). The bar's mode belongs to
 * the waiting Run it was opened on, and reads as idle for any other.
 */
export function DecisionProvider({ pendingRunId, children }: { pendingRunId: string | null; children: ReactNode }) {
  const [state, action, pending] = useActionState(decideRunAction, initialState);
  const [dismissed, setDismissed] = useState<DecisionFormState | null>(null);
  const [opened, setOpened] = useState<BarState>({ runId: null, ...IDLE });
  const current = opened.runId === pendingRunId ? opened : IDLE;
  const update = (patch: Partial<typeof IDLE>) =>
    setOpened((was) => ({ ...(was.runId === pendingRunId ? was : IDLE), ...patch, runId: pendingRunId }));

  const value: DecisionContextValue = {
    action,
    pending,
    notice: dismissed === state ? null : state.notice,
    dismissNotice: () => setDismissed(state),
    mode: current.mode,
    setMode: (mode) => update({ mode }),
    edited: current.edited,
    setEdited: (edited) => update({ edited }),
  };
  return <DecisionContext value={value}>{children}</DecisionContext>;
}

export function useDecision(): DecisionContextValue {
  const value = use(DecisionContext);
  if (!value) throw new Error("useDecision outside a DecisionProvider");
  return value;
}

/** Why the Operator's last decision didn't apply, under the summary strip in either layout. */
export function DecisionNotice() {
  const { notice, dismissNotice } = useDecision();
  if (!notice) return null;
  return (
    <div role="status" className="flex shrink-0 items-start gap-3 border-b border-amber-200 bg-amber-50 px-8 py-2 text-sm text-amber-900">
      <span className="min-w-0 flex-1">{notice}</span>
      <button type="button" onClick={dismissNotice} className="shrink-0 text-xs text-amber-800 underline-offset-2 hover:underline">
        Dismiss
      </button>
    </div>
  );
}
