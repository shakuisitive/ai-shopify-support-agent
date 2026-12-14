import { StoreError } from "../errors";

export interface ShopifyConfig {
  storeDomain: string;
  clientId: string;
  clientSecret: string;
  apiVersion: string;
}

export interface ShopifyClient {
  /** Runs a GraphQL operation and returns `data`. Throws StoreError. */
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
}

const EXPIRY_MARGIN_MS = 5 * 60_000;

export function createShopifyClient(
  config: ShopifyConfig,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
): ShopifyClient {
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
      });
    } catch {
      throw new StoreError({ kind: "unreachable", message: "token request failed" });
    }
    const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
    if (!res.ok || !body?.access_token) {
      throw new StoreError({ kind: "auth", message: `token request failed (HTTP ${res.status})` });
    }
    const ttl = (body.expires_in ?? 86_400) * 1000;
    token = { value: body.access_token, expiresAt: now() + ttl - EXPIRY_MARGIN_MS };
    return body.access_token;
  }

  async function getToken(): Promise<string> {
    if (token && token.expiresAt > now()) return token.value;
    inflight ??= fetchToken().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
      const accessToken = await getToken();
      let res: Response;
      try {
        res = await transport(`https://${config.storeDomain}/admin/api/${config.apiVersion}/graphql.json`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
          body: JSON.stringify({ query, variables }),
        });
      } catch {
        throw new StoreError({ kind: "unreachable", message: "request failed" });
      }
      if (res.status === 401) throw new StoreError({ kind: "auth", message: "token rejected" });
      const body = (await res.json().catch(() => null)) as {
        data?: T;
        errors?: { message: string }[];
      } | null;
      if (!res.ok || !body || body.errors?.length || !body.data) {
        throw new StoreError({
          kind: "user_error",
          errors: (body?.errors ?? [{ message: `HTTP ${res.status}` }]).map((e) => ({ message: e.message })),
        });
      }
      return body.data;
    },
  };
}
