/**
 * Loaded before every test file. Any test that loads the Laminar SDK, directly or through code under
 * test, fails here instead of sending data out; tests pass a stand-in port.
 */
import { vi } from "vitest";

vi.mock("@lmnr-ai/lmnr", () => {
  // A literal, not a shared constant: the factory is hoisted above every other line.
  throw new Error("the Laminar SDK must not be loaded in tests; pass a stand-in port");
});
