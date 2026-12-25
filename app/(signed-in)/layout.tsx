import Link from "next/link";
import type { ReactNode } from "react";
import { loadEnv } from "../../src/config/env";
import { devToolsRefusal } from "../../src/inbox/dev-tools";
import { requireOperator } from "../../src/operators/require-operator";
import { signOutAction } from "./actions";

export default async function SignedInLayout({ children }: { children: ReactNode }) {
  const { operator } = await requireOperator();
  const simulateAvailable = devToolsRefusal(loadEnv(), { needsLocalAdapter: true }) === null;

  return (
    <div className="flex h-screen overflow-hidden bg-white text-slate-900">
      <aside className="flex w-52 shrink-0 flex-col bg-slate-900 text-slate-300">
        <Link href="/" className="flex h-14 items-center gap-2 px-4 font-semibold text-white">
          <span className="flex size-7 items-center justify-center rounded-md bg-indigo-500 text-sm">S</span>
          Support inbox
        </Link>
        <nav aria-label="Queues" className="mt-2 space-y-0.5 px-2 text-sm">
          <Link href="/" className="block rounded-md px-2 py-1.5 hover:bg-white/10 hover:text-white">
            All tickets
          </Link>
        </nav>
        {simulateAvailable ? (
          <Link
            href="/dev/simulate"
            className="mx-2 mt-4 block rounded-md px-2 py-1.5 text-xs text-slate-400 hover:bg-white/10 hover:text-white"
          >
            Simulate an email
          </Link>
        ) : null}
        <div className="mt-auto space-y-3 border-t border-white/10 p-4 text-xs">
          <div data-slot="inbox-status" />
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-white" title={operator.name}>
              {operator.name}
            </span>
            <form action={signOutAction}>
              <button type="submit" className="shrink-0 cursor-pointer text-slate-400 hover:text-white">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </aside>
      <main className="flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}
