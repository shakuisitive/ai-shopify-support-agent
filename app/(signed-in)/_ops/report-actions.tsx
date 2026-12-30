"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { copyText } from "./copy-text";

/** How long "Copied" shows before the button reads as before. */
const COPIED_FOR_MS = 2000;

/**
 * The report's Print and Copy as Markdown buttons. `markdown` is built on the server from the same
 * figures as the page. When the browser refuses the clipboard, the text opens in a read-only box,
 * already selected, to copy by hand. The buttons and the box are hidden when the page is printed.
 */
export function ReportActions({ markdown }: { markdown: string }) {
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_FOR_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!byHand) return;
    box.current?.focus();
    box.current?.select();
  }, [byHand]);

  async function copy() {
    // `navigator.clipboard` is missing outside a secure context, though the types say otherwise.
    const outcome = await copyText(navigator.clipboard as Clipboard | undefined, markdown);
    setCopied(outcome === "copied");
    setByHand(outcome === "refused");
  }

  return (
    <div className="print:hidden">
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => window.print()}>
          Print
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={copy}>
          Copy as Markdown
        </Button>
        <span role="status" className="text-sm text-emerald-700">
          {copied ? "Copied" : ""}
        </span>
      </div>
      {byHand ? (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
          <div className="flex items-start justify-between gap-4">
            <label htmlFor="report-markdown" className="text-sm text-slate-700">
              Your browser didn&apos;t allow copying from this page. The report is selected below: press Ctrl+C (⌘C on a Mac) to
              copy it.
            </label>
            <Button type="button" variant="ghost" size="sm" onClick={() => setByHand(false)}>
              Close
            </Button>
          </div>
          <textarea
            ref={box}
            id="report-markdown"
            readOnly
            value={markdown}
            rows={12}
            onFocus={(event) => event.currentTarget.select()}
            className="mt-2 w-full rounded-md border border-slate-300 bg-white p-2 font-mono text-xs"
          />
        </div>
      ) : null}
    </div>
  );
}
