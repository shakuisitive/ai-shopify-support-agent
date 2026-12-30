import Link from "next/link";

/**
 * Across the top of every signed-in page while the Gmail Inbox can't be read, so an Operator
 * notices that no new mail is arriving. Links to the settings page, where Reconnect lives.
 */
export function DisconnectedBanner({ neverConnected }: { neverConnected: boolean }) {
  return (
    <div role="alert" className="flex shrink-0 items-center justify-between gap-4 bg-rose-600 px-4 py-2 text-sm text-white print:hidden">
      <p>
        {neverConnected
          ? "Gmail isn't connected yet, so no customer mail is arriving."
          : "The Inbox is disconnected from Gmail, so no new customer mail is arriving."}
      </p>
      <Link
        href="/settings/inbox"
        className="shrink-0 rounded-md bg-white px-3 py-1 font-medium text-rose-700 hover:bg-rose-50"
      >
        {neverConnected ? "Connect Gmail" : "Reconnect Gmail"}
      </Link>
    </div>
  );
}
