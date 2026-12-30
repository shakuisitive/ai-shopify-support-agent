/**
 * Names only the error's class, for log lines: a message can quote a query value, a request, a key or
 * a customer's words.
 */
export function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (typeof error === "object" && error !== null) return error.constructor?.name ?? "object";
  return typeof error;
}
