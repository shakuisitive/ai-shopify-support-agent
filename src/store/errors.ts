export interface ThrottleBucket {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

export type StoreErrorDetail =
  | { kind: "user_error"; errors: { message: string; field?: string[] | null; code?: string | null }[] }
  | { kind: "auth"; message: string }
  | { kind: "not_found"; what: string }
  /** The request provably never left (DNS, refused, TLS before send). */
  | { kind: "unreachable"; message: string }
  /** The request may have been received; a write may or may not have run (ADR 0005). */
  | { kind: "unclear"; message: string }
  /** Shopify refused before running the operation (THROTTLED or HTTP 429). */
  | { kind: "throttled"; bucket?: ThrottleBucket; requestedCost?: number; retryAfterMs?: number };

export class StoreError extends Error {
  readonly detail: StoreErrorDetail;
  constructor(detail: StoreErrorDetail) {
    super(`store error: ${detail.kind}`);
    this.name = "StoreError";
    this.detail = detail;
  }
}
