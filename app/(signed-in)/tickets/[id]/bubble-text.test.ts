import { describe, expect, it } from "vitest";
import { bubbleText } from "./bubble-text";

describe("a Message's text in its bubble", () => {
  it("drops a leading space, so the full email starts where the new content does", () => {
    expect(bubbleText(" Hi, my order hasn't arrived.")).toBe("Hi, my order hasn't arrived.");
  });

  it("drops leading blank lines", () => {
    expect(bubbleText("\n  \n\nHi there,\nAny news?")).toBe("Hi there,\nAny news?");
  });

  it("drops trailing blank lines and spaces", () => {
    expect(bubbleText("Thanks,\nAlice\n\n \n")).toBe("Thanks,\nAlice");
  });

  it("keeps inner indentation, line breaks and blank lines", () => {
    const text = "Hi,\n\n  - two mugs\n  - one plate\n\n> Where is my order?";

    expect(bubbleText(`\n ${text}\n\n`)).toBe(text);
  });
});
