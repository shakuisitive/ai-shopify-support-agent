"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SimulateEmailError } from "../../../../src/inbox/dev-tools";
import { simulateEmailAction, type SimulateFormState } from "./actions";

const initialState: SimulateFormState = { error: null };

const ERROR_TEXT: Record<SimulateEmailError, string> = {
  dev_tools_off: "Dev tools are off.",
  production: "Dev tools never run in production.",
  not_local_adapter: "The Simulate form needs INBOX_ADAPTER=local.",
  inbox_not_local: "A Gmail Inbox is connected, so fake mail can't be added.",
  invalid_from: "From must be an email address.",
  empty_subject: "Add a subject.",
  empty_body: "Add a body.",
  unknown_ticket: "That Ticket no longer exists.",
};

const fieldClass = "block space-y-1.5";
const labelClass = "text-sm font-medium";

export function SimulateForm({ tickets }: { tickets: { id: string; label: string }[] }) {
  const [state, action, pending] = useActionState(simulateEmailAction, initialState);

  return (
    <>
      {state.error ? (
        <div role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {ERROR_TEXT[state.error]}
        </div>
      ) : null}
      <form action={action} className="mt-5 space-y-4">
        <label className={fieldClass}>
          <span className={labelClass}>From</span>
          <Input name="fromAddress" type="email" defaultValue="alice@demo-store.test" required />
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>Display name</span>
          <Input name="fromName" defaultValue="Alice Morgan" />
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>Thread</span>
          <select
            name="replyToTicketId"
            defaultValue=""
            className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
          >
            <option value="">New thread</option>
            {tickets.map((t) => (
              <option key={t.id} value={t.id}>
                Reply to {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>Subject</span>
          <Input name="subject" defaultValue="Where is my order?" required />
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>Body</span>
          <textarea
            name="body"
            rows={6}
            required
            defaultValue="Hi, I ordered last week and it hasn't arrived yet. Can you check?"
            className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm"
          />
        </label>
        <Button type="submit" disabled={pending}>
          Send to the test inbox
        </Button>
      </form>
    </>
  );
}
