/** The console's side of signing in and of managing keys: /api/cli at space.zlayer.run. */

/** The console said no. `code` is stable, and the message is written for a person. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter: number | null = null) { super(message); }
}
/** No answer that could be used: the network, a timeout or something between here and the console. */
export class Unreachable extends Error {}

export type Account = { id: string; name: string; role: string };
export type Key = {
  id: string; name: string; key: string | null; status: "active" | "expired" | "revoked"; purpose: string; this_terminal: boolean; can_manage: boolean;
  month_used_nanos: string; monthly_limit_nanos: string | null; expires_at: string | null; last_used_at: string | null; created_at: string;
};
export type Overview = { account: Account; credit: { available_nanos: string; month_used_nanos: string }; key: Key | null; signed_in_until: string };
export type Request = { deviceCode: string; userCode: string; page: string; link: string; expiresIn: number; interval: number };
export type Grant = { token: string; apiKey: string; expiresAt: string; apiUrl: string; key: { id: string; name: string }; account: Account };
export type Answer = { state: "waiting" | "slow_down"; interval: number } | { state: "approved"; grant: Grant };

const CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/, TOKEN = /^zls_[A-Za-z0-9_-]{43}$/;
export const KEY = /^zlk_[0-9A-Za-z]{49}$/;
const MAX_ANSWER = 2_000_000;

export class Console {
  constructor(private readonly base: string, private readonly fetcher: typeof fetch, private readonly token?: string) {}

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<Record<string, unknown>> {
    let response: Response, text: string;
    try {
      response = await this.fetcher(`${this.base}/api/cli/${path}`, {
        method, redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      text = await response.text();
    } catch {
      throw new Unreachable(`${new URL(this.base).host} could not be reached. Check your connection.`);
    }
    let answer: unknown = null;
    try { if (text.length < MAX_ANSWER) answer = JSON.parse(text); } catch { /* Told apart below. */ }
    const known = answer !== null && typeof answer === "object" && !Array.isArray(answer);
    if (response.ok && known) return answer as Record<string, unknown>;
    // An error of the console is JSON with a code. Anything else comes from something in between.
    const { error, error_description: described, interval } = (known ? answer : {}) as { error?: unknown; error_description?: unknown; interval?: unknown };
    const { code, message } = typeof error === "string" ? { code: error, message: described } : ((error ?? {}) as { code?: unknown; message?: unknown });
    if (typeof code !== "string" || response.status >= 500) throw new Unreachable(`${new URL(this.base).host} answered with ${response.status}. Try again in a moment.`);
    throw new Refused(response.status, code, typeof message === "string" ? message : code, Number(interval ?? response.headers.get("retry-after")) || null);
  }

  // ── Signing in ────────────────────────────────────────────────

  async start(): Promise<Request> {
    const answer = await this.call("POST", "device", {}), { device_code: deviceCode, user_code: userCode, expires_in: expiresIn, interval } = answer;
    if (typeof deviceCode !== "string" || typeof userCode !== "string" || !CODE.test(userCode)) throw unexpected();
    // The addresses are put together here, so an answer can never send a browser to another site.
    const page = `${this.base}/cli`;
    return { deviceCode, userCode, page, link: `${page}?code=${userCode}`, expiresIn: between(expiresIn, 60, 1800, 600), interval: between(interval, 1, 60, 5) };
  }

  /** One question while the person decides. Refusals that end the sign-in are thrown. */
  async ask(deviceCode: string): Promise<Answer> {
    try {
      const answer = await this.call("POST", "token", { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode });
      const { token, api_key: apiKey, api_base_url: apiUrl, expires_at: expiresAt, key, account } = answer as unknown as { token: string; api_key: string; api_base_url: string; expires_at: string; key: Grant["key"]; account: Account };
      if (!TOKEN.test(token) || !KEY.test(apiKey) || Number.isNaN(Date.parse(expiresAt)) || !key || !account) throw unexpected();
      return { state: "approved", grant: { token, apiKey, apiUrl, expiresAt, key, account } };
    } catch (error) {
      if (error instanceof Refused && (error.code === "authorization_pending" || error.code === "slow_down")) return { state: error.code === "slow_down" ? "slow_down" : "waiting", interval: between(error.retryAfter, 1, 60, 5) };
      throw error;
    }
  }

  // ── Signed in ─────────────────────────────────────────────────

  overview = async () => (await this.call("GET", "account")) as unknown as Overview;
  keys = async () => (await this.call("GET", "keys")) as unknown as { account: Account; keys: Key[] };
  rotate = async (id: string, overlapSeconds: number) => {
    const { api_key: apiKey } = await this.call("POST", `keys/${encodeURIComponent(id)}/rotate`, { overlap_seconds: overlapSeconds });
    if (typeof apiKey !== "string" || !KEY.test(apiKey)) throw unexpected();
    return apiKey;
  };
  revoke = async (id: string) => void (await this.call("POST", `keys/${encodeURIComponent(id)}/revoke`, {}));
  signOut = async () => (await this.call("POST", "sign-out", {})).key_revoked === true;
}

const unexpected = () => new Error("The console answered in a form this version does not know. Update zlayer and try again.");
const between = (value: unknown, least: number, most: number, otherwise: number) => (typeof value === "number" && Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : otherwise);
