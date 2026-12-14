import { StoreError, type StoreErrorDetail, type ThrottleBucket } from "../errors";

export interface ShopifyConfig {
  storeDomain: string;
  clientId: string;
  clientSecret: string;
  apiVersion: string;
}

export interface ShopifyClient {
  /**
   * Runs a read-only operation and returns `data`. Throws StoreError.
   * Retries inside the client, bounded: throttled, unreachable, 5xx, timeout.
   */
  read<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  /**
   * Runs a mutation and returns `data`. Throws StoreError. Never retries
   * (ADR 0005): `throttled` and `unclear` go back to the caller as-is.
   */
  write<T>(mutation: string, variables?: Record<string, unknown>): Promise<T>;
}

export interface ShopifyClientOptions {
  sleep?: (ms: number) => Promise<void>;
  /** Total attempts for a read, including the first. */
  maxReadAttempts?: number;
  requestTimeoutMs?: number;
  tokenExpiryMarginMs?: number;
}

const DEFAULT_THROTTLE_WAIT_MS = 1000;
const MAX_WAIT_MS = 30_000;

// Errors raised before any bytes of the request can have reached Shopify.
const NEVER_SENT_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** Anything not provably unsent is `unclear`: a timeout, a reset, or an unknown failure. */
function classifyTransportFailure(e: unknown): StoreErrorDetail {
  const code = (e as { cause?: { code?: unknown } } | null)?.cause?.code ?? (e as { code?: unknown } | null)?.code;
  if (typeof code === "string" && NEVER_SENT_CODES.has(code)) {
    return { kind: "unreachable", message: `request not sent (${code})` };
  }
  return { kind: "unclear", message: `request may have been received (${typeof code === "string" ? code : "no response"})` };
}

interface GraphqlBody<T> {
  data?: T | null;
  errors?: { message: string; extensions?: { code?: string } }[];
  extensions?: {
    cost?: { requestedQueryCost?: number; throttleStatus?: ThrottleBucket };
  };
}

function throttleWaitMs(d: Extract<StoreErrorDetail, { kind: "throttled" }>): number {
  if (d.retryAfterMs !== undefined) return Math.min(d.retryAfterMs, MAX_WAIT_MS);
  if (d.bucket && d.requestedCost !== undefined && d.bucket.restoreRate > 0) {
    const missing = Math.max(0, d.requestedCost - d.bucket.currentlyAvailable);
    return Math.min(Math.ceil((missing / d.bucket.restoreRate) * 1000), MAX_WAIT_MS);
  }
  return DEFAULT_THROTTLE_WAIT_MS;
}

export function createShopifyClient(
  config: ShopifyConfig,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
  options: ShopifyClientOptions = {},
): ShopifyClient {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxReadAttempts = options.maxReadAttempts ?? 3;
  const requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  const expiryMarginMs = options.tokenExpiryMarginMs ?? 5 * 60_000;

  let token: { value: string; expiresAt: number } | null = null;
  let inflight: Promise<string> | null = null;

  async function fetchToken(): Promise<string> {
    let res: Response;
    try {
      res = await transport(`https://${config.storeDomain}/admin/oauth/access_token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch {
      // The operation itself has not been sent yet, so nothing can have run.
      throw new StoreError({ kind: "unreachable", message: "token request failed" });
    }
    const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
    if (!res.ok || !body?.access_token) {
      throw new StoreError({ kind: "auth", message: `token request failed (HTTP ${res.status})` });
    }
    const ttl = (body.expires_in ?? 86_400) * 1000;
    token = { value: body.access_token, expiresAt: now() + ttl - expiryMarginMs };
    return body.access_token;
  }

  async function getToken(): Promise<string> {
    if (token && token.expiresAt > now()) return token.value;
    inflight ??= fetchToken().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  /** One send. Throws StoreError; `isWrite` decides how ambiguous outcomes are labelled. */
  async function attempt<T>(
    query: string,
    variables: Record<string, unknown>,
    isWrite: boolean,
    state: { refreshed: boolean },
  ): Promise<T> {
    const accessToken = await getToken();
    let res: Response;
    try {
      res = await transport(`https://${config.storeDomain}/admin/api/${config.apiVersion}/graphql.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (e) {
      throw new StoreError(classifyTransportFailure(e));
    }

    if (res.status === 401) {
      // A 401 means the request never ran, so one resend is safe for any call.
      if (state.refreshed) throw new StoreError({ kind: "auth", message: "token rejected" });
      state.refreshed = true;
      if (token?.value === accessToken) token = null;
      return attempt<T>(query, variables, isWrite, state);
    }
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      throw new StoreError({
        kind: "throttled",
        ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterMs: retryAfter * 1000 } : {}),
      });
    }
    if (res.status >= 500) {
      throw new StoreError({ kind: "unclear", message: `HTTP ${res.status}` });
    }

    let body: GraphqlBody<T> | null;
    try {
      body = (await res.json()) as GraphqlBody<T> | null;
    } catch {
      throw new StoreError({ kind: "unclear", message: "unparseable response body" });
    }
    if (!body || typeof body !== "object") {
      throw new StoreError({ kind: "unclear", message: "unparseable response body" });
    }

    if (body.errors?.some((e) => e.extensions?.code === "THROTTLED")) {
      const cost = body.extensions?.cost;
      throw new StoreError({
        kind: "throttled",
        ...(cost?.throttleStatus ? { bucket: cost.throttleStatus } : {}),
        ...(cost?.requestedQueryCost !== undefined ? { requestedCost: cost.requestedQueryCost } : {}),
      });
    }
    if (body.errors?.length) {
      // Partial data is never used. On a write, part of the mutation may have run.
      if (body.data && isWrite) {
        throw new StoreError({ kind: "unclear", message: "response carried both data and errors" });
      }
      throw new StoreError({ kind: "user_error", errors: body.errors.map((e) => ({ message: e.message })) });
    }
    if (!res.ok) {
      throw new StoreError({ kind: "user_error", errors: [{ message: `HTTP ${res.status}` }] });
    }
    if (!body.data) {
      if (isWrite) throw new StoreError({ kind: "unclear", message: "response carried no data" });
      throw new StoreError({ kind: "user_error", errors: [{ message: "response carried no data" }] });
    }
    return body.data;
  }

  const RETRYABLE = new Set(["throttled", "unreachable", "unclear"]);

  return {
    read<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
      return (async () => {
        const state = { refreshed: false };
        for (let n = 1; ; n++) {
          try {
            return await attempt<T>(query, variables, false, state);
          } catch (e) {
            if (!(e instanceof StoreError) || !RETRYABLE.has(e.detail.kind) || n >= maxReadAttempts) throw e;
            await sleep(e.detail.kind === "throttled" ? throttleWaitMs(e.detail) : 250 * n);
          }
        }
      })();
    },
    write<T>(mutation: string, variables: Record<string, unknown> = {}): Promise<T> {
      return attempt<T>(mutation, variables, true, { refreshed: false });
    },
  };
}
