import { describe, expect, it } from "vitest";
import { sessionLink, traceLink } from "./trace-links";

const TRACE_ID = "0193f1c2-7a4b-7c3d-9e8f-0a1b2c3d4e5f";
const TICKET_ID = "0193f1c2-0000-7000-8000-000000000001";

describe("traceLink", () => {
  it.each([
    {
      name: "builds the Laminar Cloud trace link by default",
      input: { projectId: "proj-1", traceId: TRACE_ID },
      expected: `https://www.laminar.sh/project/proj-1/traces/${TRACE_ID}`,
    },
    {
      name: "uses another frontend when given one, without a doubled slash",
      input: { projectId: "proj-1", traceId: TRACE_ID, frontendUrl: "https://laminar.example.test/" },
      expected: `https://laminar.example.test/project/proj-1/traces/${TRACE_ID}`,
    },
    {
      name: "escapes characters that would break the path",
      input: { projectId: "a/b c", traceId: "t?1" },
      expected: "https://www.laminar.sh/project/a%2Fb%20c/traces/t%3F1",
    },
    { name: "has no link without a project id", input: { projectId: undefined, traceId: TRACE_ID }, expected: null },
    { name: "has no link for a blank project id", input: { projectId: "  ", traceId: TRACE_ID }, expected: null },
    { name: "has no link without a trace id", input: { projectId: "proj-1", traceId: "" }, expected: null },
  ])("$name", ({ input, expected }) => {
    expect(traceLink(input)).toBe(expected);
  });
});

describe("sessionLink", () => {
  it.each([
    {
      name: "builds the Laminar Cloud session link for a Ticket by default",
      input: { projectId: "proj-1", sessionId: TICKET_ID },
      expected: `https://www.laminar.sh/project/proj-1/sessions/${TICKET_ID}`,
    },
    {
      name: "uses another frontend when given one",
      input: { projectId: "proj-1", sessionId: TICKET_ID, frontendUrl: "https://laminar.example.test" },
      expected: `https://laminar.example.test/project/proj-1/sessions/${TICKET_ID}`,
    },
    { name: "has no link without a project id", input: { projectId: undefined, sessionId: TICKET_ID }, expected: null },
    { name: "has no link without a session id", input: { projectId: "proj-1", sessionId: "" }, expected: null },
  ])("$name", ({ input, expected }) => {
    expect(sessionLink(input)).toBe(expected);
  });
});
