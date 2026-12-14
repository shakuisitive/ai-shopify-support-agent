export type StoreErrorDetail =
  | { kind: "user_error"; errors: { message: string; field?: string[] | null; code?: string | null }[] }
  | { kind: "auth"; message: string }
  | { kind: "not_found"; what: string }
  // Placeholder for the network cases; ticket 04 splits this into
  // unreachable / unclear / throttled.
  | { kind: "unreachable"; message: string };

export class StoreError extends Error {
  readonly detail: StoreErrorDetail;
  constructor(detail: StoreErrorDetail) {
    super(`store error: ${detail.kind}`);
    this.name = "StoreError";
    this.detail = detail;
  }
}
