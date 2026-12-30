import { describe, expect, it, vi } from "vitest";
import { copyText } from "./copy-text";

const MARKDOWN = "# Tickets that arrived on Wednesday, December 30, 2026 (America/New York)\n";

describe("copyText", () => {
  it("writes the text to the clipboard and says it was copied", async () => {
    const writeText = vi.fn(async (_text: string) => {});

    expect(await copyText({ writeText }, MARKDOWN)).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(MARKDOWN);
  });

  it("says it was refused when the browser turns the write down", async () => {
    const writeText = async () => {
      throw new DOMException("Write permission denied.", "NotAllowedError");
    };

    expect(await copyText({ writeText }, MARKDOWN)).toBe("refused");
  });

  it("says it was refused when the page has no clipboard, as on plain HTTP", async () => {
    expect(await copyText(undefined, MARKDOWN)).toBe("refused");
  });
});
