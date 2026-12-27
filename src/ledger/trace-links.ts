/**
 * Links into Laminar's web app. Laminar does not document these paths; both formats were checked by
 * hand against Laminar Cloud, where each opens its trace or session view. They live only here so a
 * change on Laminar's side is one edit.
 */

/** Laminar Cloud's web app, used when no other frontend is given. */
export const DEFAULT_LAMINAR_FRONTEND_URL = "https://www.laminar.sh";

function projectLink(input: { projectId: string | undefined; frontendUrl?: string }, path: string[]): string | null {
  const projectId = input.projectId?.trim();
  if (!projectId || path.some((part) => part.length === 0)) return null;
  const base = (input.frontendUrl ?? DEFAULT_LAMINAR_FRONTEND_URL).replace(/\/+$/, "");
  return [base, "project", projectId, ...path].map((part, i) => (i === 0 ? part : encodeURIComponent(part))).join("/");
}

/** The link to one trace, or null without a project id to build it from. */
export function traceLink(input: { projectId: string | undefined; traceId: string; frontendUrl?: string }): string | null {
  return projectLink(input, ["traces", input.traceId]);
}

/** The link to a session's view (a Ticket's traces, as the session id is the Ticket id), or null without a project id. */
export function sessionLink(input: { projectId: string | undefined; sessionId: string; frontendUrl?: string }): string | null {
  return projectLink(input, ["sessions", input.sessionId]);
}
