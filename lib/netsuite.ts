import crypto from "node:crypto";

/**
 * SHARED NetSuite connector (read-only).
 * ----------------------------------------------------------------------------
 * Unlike Asana / Outlook — which are linked per-user via OAuth — NetSuite is a
 * SHARED, server-side connection. The team has a single NetSuite account with
 * data access; every signed-in teammate queries NetSuite through THAT one
 * connection using the credentials configured on the server. Teammates never
 * link their own NetSuite login.
 *
 * Auth: NetSuite Token-Based Authentication (TBA) = OAuth 1.0a with an
 * HMAC-SHA256 signature. Five values, all stored server-side as env vars and
 * never exposed to the browser:
 *   NETSUITE_ACCOUNT_ID      e.g. 1234567 or 1234567_SB1 (sandbox)
 *   NETSUITE_CONSUMER_KEY    from the Integration record
 *   NETSUITE_CONSUMER_SECRET from the Integration record
 *   NETSUITE_TOKEN_ID        from the Access Token
 *   NETSUITE_TOKEN_SECRET    from the Access Token
 *
 * Read-only: only SuiteQL SELECT statements are permitted. `assertReadOnly`
 * rejects anything else before a request is ever signed or sent, and the
 * shared NetSuite role should itself be scoped to read-only as defense in
 * depth.
 * ----------------------------------------------------------------------------
 */

export class NetSuiteError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "NetSuiteError";
  }
}

export interface NetSuiteConfig {
  accountId: string;
  consumerKey: string;
  consumerSecret: string;
  tokenId: string;
  tokenSecret: string;
}

/** Read the shared NetSuite credentials from the environment, or null if the
 *  connection isn't configured on this server. */
export function getNetSuiteConfig(): NetSuiteConfig | null {
  const accountId = process.env.NETSUITE_ACCOUNT_ID;
  const consumerKey = process.env.NETSUITE_CONSUMER_KEY;
  const consumerSecret = process.env.NETSUITE_CONSUMER_SECRET;
  const tokenId = process.env.NETSUITE_TOKEN_ID;
  const tokenSecret = process.env.NETSUITE_TOKEN_SECRET;
  if (!accountId || !consumerKey || !consumerSecret || !tokenId || !tokenSecret) {
    return null;
  }
  return { accountId, consumerKey, consumerSecret, tokenId, tokenSecret };
}

/** Whether the shared NetSuite connection is configured (safe for the UI). */
export function isNetSuiteConfigured(): boolean {
  return getNetSuiteConfig() !== null;
}

const SUITEQL_PATH = "/services/rest/query/v1/suiteql";

/**
 * Derive the SuiteTalk host from the account id. NetSuite lowercases the id and
 * turns underscores into hyphens for the host, e.g.
 *   1234567     -> 1234567.suitetalk.api.netsuite.com
 *   1234567_SB1 -> 1234567-sb1.suitetalk.api.netsuite.com
 */
function accountHost(accountId: string): string {
  return accountId.trim().toLowerCase().replace(/_/g, "-");
}

/** RFC 3986 percent-encoding (encodeURIComponent leaves !*'() unescaped). */
function pctEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!*'()]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

/**
 * Build the OAuth 1.0a Authorization header for a TBA request. Only the OAuth
 * params and the URL query params are signed — the JSON body is not part of the
 * signature base string (that only applies to form-encoded bodies).
 */
function buildAuthHeader(
  config: NetSuiteConfig,
  method: string,
  url: URL,
): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: config.consumerKey,
    oauth_nonce: crypto.randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA256",
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: config.tokenId,
    oauth_version: "1.0",
  };

  // Collect every param that must be signed: OAuth params + URL query params.
  const params: [string, string][] = Object.entries(oauthParams).map(
    ([k, v]) => [pctEncode(k), pctEncode(v)],
  );
  url.searchParams.forEach((value, key) => {
    params.push([pctEncode(key), pctEncode(value)]);
  });

  // Sort by encoded key, then encoded value, and join.
  const paramString = params
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  const baseUrl = `${url.origin}${url.pathname}`;
  const baseString = [
    method.toUpperCase(),
    pctEncode(baseUrl),
    pctEncode(paramString),
  ].join("&");

  const signingKey = `${pctEncode(config.consumerSecret)}&${pctEncode(config.tokenSecret)}`;
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(baseString)
    .digest("base64");

  // realm is the account id in UPPERCASE; it is sent in the header but is NOT
  // part of the signature base string.
  const realm = config.accountId.trim().toUpperCase();
  const headerParams: Record<string, string> = {
    ...oauthParams,
    oauth_signature: signature,
  };
  const encoded = Object.keys(headerParams)
    .sort()
    .map((k) => `${pctEncode(k)}="${pctEncode(headerParams[k])}"`)
    .join(", ");
  return `OAuth realm="${realm}", ${encoded}`;
}

/**
 * Reject anything that isn't a single read-only SELECT before we sign or send
 * it. This is a guard for the SHARED connection — the whole team runs through
 * one privileged token, so nothing but reads should ever leave the server.
 */
function assertReadOnly(q: string): void {
  // Strip a leading WITH ... CTE or wrapping parens, then require SELECT/WITH.
  const head = q.trim().replace(/^\(+\s*/, "");
  if (!/^\s*(select|with)\b/i.test(head)) {
    throw new NetSuiteError(
      "Only read-only SELECT queries are allowed.",
      400,
    );
  }
  // Defensively block DML/DDL and statement stacking even if a role were
  // misconfigured. SuiteQL is read-only, but never trust the endpoint alone.
  const forbidden =
    /\b(insert|update|delete|drop|alter|create|merge|truncate|grant|revoke|exec|execute|call|commit|rollback)\b/i;
  if (forbidden.test(q)) {
    throw new NetSuiteError(
      "Query contains a disallowed keyword; only read-only SELECT is permitted.",
      400,
    );
  }
  if (q.includes(";")) {
    throw new NetSuiteError(
      "Multiple statements are not allowed; remove the semicolon.",
      400,
    );
  }
}

export interface SuiteQLResult {
  /** Result rows. Keys are the selected columns (lowercased by NetSuite). */
  items: Record<string, unknown>[];
  /** Number of rows in this page. */
  count: number;
  /** Whether more rows exist beyond this page. */
  hasMore: boolean;
  /** Offset this page started at. */
  offset: number;
  /** Total rows matched across all pages, when NetSuite reports it. */
  totalResults: number;
}

export interface SuiteQLOptions {
  /** Page size (1–1000). Defaults to 100. */
  limit?: number;
  /** Row offset for paging. Defaults to 0. */
  offset?: number;
}

/**
 * Run a read-only SuiteQL query against the shared NetSuite account.
 *
 * @param q     A SuiteQL SELECT (or WITH … SELECT) statement.
 * @param opts  Paging options.
 * @throws NetSuiteError with a 503 when unconfigured, 400 for a non-read-only
 *         query, or the upstream status on a NetSuite error.
 */
export async function runSuiteQL(
  q: string,
  opts: SuiteQLOptions = {},
): Promise<SuiteQLResult> {
  const config = getNetSuiteConfig();
  if (!config) {
    throw new NetSuiteError(
      "The shared NetSuite connection is not configured on this server.",
      503,
    );
  }
  assertReadOnly(q);

  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 1000);
  const offset = Math.max(Math.trunc(opts.offset ?? 0), 0);

  const url = new URL(
    `https://${accountHost(config.accountId)}.suitetalk.api.netsuite.com${SUITEQL_PATH}`,
  );
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));

  const authHeader = buildAuthHeader(config, "POST", url);

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json",
      // Required by NetSuite for the SuiteQL REST endpoint.
      Prefer: "transient",
    },
    body: JSON.stringify({ q }),
    cache: "no-store",
  });

  if (!res.ok) {
    let detail = res.statusText;
    try {
      const err = await res.json();
      detail =
        err?.["o:errorDetails"]?.[0]?.detail ??
        err?.title ??
        err?.message ??
        detail;
    } catch {
      /* non-JSON error body; keep the status text */
    }
    throw new NetSuiteError(detail, res.status);
  }

  const json = await res.json();
  const items: Record<string, unknown>[] = json.items ?? [];
  return {
    items,
    count: typeof json.count === "number" ? json.count : items.length,
    hasMore: Boolean(json.hasMore),
    offset: typeof json.offset === "number" ? json.offset : offset,
    totalResults:
      typeof json.totalResults === "number" ? json.totalResults : items.length,
  };
}
