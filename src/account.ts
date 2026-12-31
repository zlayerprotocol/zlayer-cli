import { join } from "node:path";
import { parseKey } from "zlayer-sdk";
import { apiUrl, consoleUrl, loadConfig, saveConfig, serviceUrl, type Config } from "./config.js";
import { Console, Refused, Unreachable, type Key } from "./console.js";
import { home } from "./files.js";
import { FAILED, PENDING, SETTLED, date, plain, table, usd } from "./paint.js";
import type { Terminal } from "./terminal.js";

/** Signing in with a short code, and managing the keys of an account. Every command writes through a `Terminal`. */

const signedIn = async (at: Terminal): Promise<{ config: Config; session: NonNullable<Config["session"]>; api: Console }> => {
  const config = await loadConfig();
  if (!config.session) throw new Error(config.apiKey ? "This terminal only has a pasted key, which cannot manage keys. Run zlayer login." : "This terminal is not signed in. Run zlayer login.");
  return { config, session: config.session, api: new Console(consoleUrl(), at.fetch, config.session.token) };
};
const saved = () => join(home(), "config.json").replace(process.env.HOME ? `${process.env.HOME}/` : "\0", "~/");

// ── Signing in and out ──────────────────────────────────────────

export async function login(at: Terminal, { browser }: { browser: boolean }): Promise<void> {
  const { paint } = at, before = await loadConfig();
  if (before.session && Date.parse(before.session.expiresAt) > Date.now()) {
    const { name } = before.session.account;
    throw new Error(`This terminal is signed in to ${plain(name)} already. Run zlayer logout first.`);
  }
  const api = new Console(consoleUrl(), at.fetch), request = await api.start();

  at.say();
  await at.light(share => paint.code(request.userCode, share));
  at.say();
  const opened = browser && (await at.openBrowser(request.link));
  at.say(`${paint.bold(request.userCode)}  ${opened ? "Your browser shows the same code. Approve it there." : "Open this page, compare the code and approve it:"}`);
  if (!opened) at.say(request.link);
  at.say();

  const until = Date.now() + request.expiresIn * 1000, waiting = at.wait("Waiting for your approval", until);
  let interval = request.interval, trouble = false;
  try {
    for (;;) {
      await at.sleep(interval * 1000);
      if (Date.now() > until) throw new Error("The code expired before it was approved. Run zlayer login for a new one.");
      const answer = await api.ask(request.deviceCode).catch(error => {
        // The person may be approving this very moment, so a lost connection only means asking again.
        if (!(error instanceof Unreachable)) throw error;
        if (!trouble) waiting.say("Waiting for the console to answer again");
        trouble = true;
        return null;
      });
      if (!answer) continue;
      if (trouble) waiting.say("Waiting for your approval");
      trouble = false;
      if (answer.state === "approved") {
        const { token, apiKey, apiUrl: address, expiresAt, key, account } = answer.grant;
        await saveConfig({ ...(await loadConfig()), apiKey, apiUrl: serviceUrl(address, "The address of the API"), session: { token, expiresAt, keyId: key.id, account: { id: account.id, name: account.name } } });
        break;
      }
      // Never sooner than asked for once. "slow_down" adds five seconds for good (RFC 8628).
      interval = Math.max(answer.interval, answer.state === "slow_down" ? interval + 5 : interval);
    }
  } finally {
    waiting.stop();
  }

  const { account, credit, key } = await new Console(consoleUrl(), at.fetch, (await loadConfig()).session!.token).overview();
  at.say(paint.state(SETTLED, `Signed in to ${paint.bold(plain(account.name))} as ${account.role}.`));
  at.say();
  at.rows([
    ["Key", key ? `${plain(key.name)}  ${paint.dim(plain(key.key ?? ""))}` : "none"],
    ["Limit", key?.monthly_limit_nanos ? `${usd(BigInt(key.monthly_limit_nanos))} a month` : "none of its own"],
    ["Credit", usd(BigInt(credit.available_nanos))],
    ["Kept in", `${saved()}, for your eyes only`],
  ]);
  if (process.env.ZLAYER_API_KEY) at.warn("ZLAYER_API_KEY is set in this shell and is used in place of this key.");
}

/** Takes a key that was made in the console. It pays for requests and cannot manage keys. */
export async function loginWithKey(at: Terminal): Promise<void> {
  const config = await loadConfig();
  if (config.session) throw new Error("This terminal is signed in already. Run zlayer logout first.");
  const parsed = parseKey(await at.readSecret("API key: "));
  if (!parsed.ok) throw new Error(parsed.reason === "checksum" ? "A character of that key is wrong or missing. Copy it again, whole." : "That is not a ZeroLayer API key. One starts with zlk_ and has 53 characters.");
  await saveConfig({ ...config, apiKey: parsed.key });
  at.say(at.paint.state(SETTLED, `The key is kept in ${saved()}, for your eyes only.`));
}

export async function logout(at: Terminal): Promise<void> {
  const { apiKey, apiUrl: _address, session, ...rest } = await loadConfig();
  if (!session && !apiKey) return at.say("This terminal is not signed in.");
  let revoked = !session, gone = !session;
  if (session) {
    try {
      revoked = await new Console(consoleUrl(), at.fetch, session.token).signOut();
    } catch (error) {
      if (!(error instanceof Refused && error.status === 401)) throw new Error(`${error instanceof Error ? error.message : "The console did not answer."} Nothing was changed here, so you can run zlayer logout again.`);
      gone = true;
    }
  }
  await saveConfig(rest);
  at.say(at.paint.state(SETTLED, !session ? "The pasted key is forgotten here. It still works elsewhere." : revoked ? "Signed out, and the key of this terminal is revoked." : gone ? "Signed out. The key of this terminal had ended already." : "Signed out."));
  if (session && !revoked && !gone) at.warn("Your role can no longer revoke keys, so the key of this terminal still works. Ask an admin of the account to revoke it.");
}

export async function whoami(at: Terminal, { json }: { json: boolean }): Promise<void> {
  const config = await loadConfig(), { paint } = at;
  if (!config.session) {
    const key = Boolean(config.apiKey || process.env.ZLAYER_API_KEY);
    if (json) return at.say(JSON.stringify({ signed_in: false, api_key: key }));
    return at.say(paint.state(PENDING, key ? "This terminal has an API key and is not signed in. zlayer login signs it in." : "This terminal is not signed in. Run zlayer login."));
  }
  const { api } = await signedIn(at), overview = await api.overview();
  if (json) return at.say(JSON.stringify({ signed_in: true, ...overview }));
  const { account, credit, key, signed_in_until: until } = overview;
  at.say(paint.state(SETTLED, `Signed in to ${paint.bold(plain(account.name))} as ${account.role}, until ${date(until)}.`));
  at.say();
  at.rows([
    ["Credit", usd(BigInt(credit.available_nanos))],
    ["This month", usd(BigInt(credit.month_used_nanos))],
    ["Key", key ? `${plain(key.name)}  ${paint.dim(plain(key.key ?? ""))}` : "none"],
    ["Its limit", key ? spent(key) : "none"],
    ["API", apiUrl(config)],
  ]);
}

// ── Keys ────────────────────────────────────────────────────────

const spent = (key: Key) => `${usd(BigInt(key.month_used_nanos))}${key.monthly_limit_nanos ? ` of ${usd(BigInt(key.monthly_limit_nanos))}` : ", no limit"}`;
const states = { active: SETTLED, expired: PENDING, revoked: FAILED };

export async function listKeys(at: Terminal, { json, all }: { json: boolean; all: boolean }): Promise<void> {
  const { api } = await signedIn(at), { account, keys } = await api.keys(), { paint } = at;
  if (json) return at.say(JSON.stringify(keys));
  const shown = all ? keys : keys.filter(key => key.status === "active"), hidden = keys.length - shown.length;
  at.say(`${paint.bold(`${shown.length} ${all ? "" : "live "}${shown.length === 1 ? "key" : "keys"}`)} in ${plain(account.name)}`);
  at.say();
  for (const line of table(shown.map(key => [
    paint.state(states[key.status], plain(key.name)), paint.dim(plain(key.key ?? "")), spent(key), key.last_used_at ? date(key.last_used_at) : "never used",
    key.this_terminal ? "this terminal" : key.status === "active" ? "" : key.status,
  ]))) at.say(line);
  if (hidden) at.say(paint.dim(`${shown.length ? "\n" : ""}${hidden} ended. Show them with --all.`));
}

/** A key by its name or its ID, or by the end of its ID or of the key itself as the list shows it. */
export function findKey(keys: Key[], wanted: string): Key {
  const live = keys.filter(key => key.status !== "revoked"), ways = [(key: Key) => key.id === wanted, (key: Key) => key.name === wanted, (key: Key) => wanted.length >= 4 && Boolean(key.key?.endsWith(wanted))];
  for (const way of ways) {
    const found = live.filter(way);
    if (found.length === 1) return found[0]!;
    if (found.length > 1) throw new Error(`${found.length} keys match ${JSON.stringify(wanted)}. Use the last four characters of the key, as zlayer keys shows them.`);
  }
  throw new Error(`There is no live key ${JSON.stringify(wanted)}. zlayer keys shows their names.`);
}

const overlaps: Record<string, number> = { "0": 0, "1h": 3_600, "24h": 86_400, "7d": 604_800 };

export async function rotateKey(at: Terminal, wanted: string | undefined, { overlap = "24h", json }: { overlap?: string; json: boolean }): Promise<void> {
  const seconds = overlaps[overlap];
  if (seconds === undefined) throw new Error("--overlap takes 0, 1h, 24h or 7d.");
  if (!wanted) throw new Error("Say which key: zlayer keys rotate NAME");
  const { api, session } = await signedIn(at), key = findKey((await api.keys()).keys, wanted), fresh = await api.rotate(key.id, seconds);
  const own = key.id === session.keyId, old = seconds ? `The old one works for another ${overlap}.` : "The old one has ended.";
  if (own) {
    try {
      await saveConfig({ ...(await loadConfig()), apiKey: fresh });
    } catch (error) {
      // The console shows a key once. Better printed than lost.
      at.say(fresh);
      throw new Error(`The new key of this terminal could not be saved and stands above, once. ${error instanceof Error ? error.message : ""}`);
    }
  }
  if (json) return at.say(JSON.stringify({ id: key.id, name: key.name, overlap_seconds: seconds, saved: own, ...(own ? {} : { api_key: fresh }) }));
  at.say(at.paint.state(SETTLED, `${plain(key.name)} has a new key. ${old}`));
  if (own) return at.say("This is the key of this terminal, so it is in place already.");
  at.say("It is shown this once:");
  at.say();
  at.say(at.paint.bold(fresh));
}

export async function revokeKey(at: Terminal, wanted: string | undefined, { yes }: { yes: boolean }): Promise<void> {
  if (!wanted) throw new Error("Say which key: zlayer keys revoke NAME");
  const { api, session } = await signedIn(at), key = findKey((await api.keys()).keys, wanted), own = key.id === session.keyId;
  if (!yes) {
    if (!at.live) throw new Error("A revoked key cannot be brought back. Add --yes to revoke it without a question.");
    const answer = await at.confirm(`Revoke ${plain(key.name)} (${plain(key.key ?? "")})? Its requests fail at once, and it cannot be brought back.${own ? " This signs this terminal out." : ""} [y/N] `);
    if (!answer) return at.say("Nothing was revoked.");
  }
  await api.revoke(key.id);
  if (own) {
    const { apiKey: _key, apiUrl: _address, session: _session, ...rest } = await loadConfig();
    await saveConfig(rest);
  }
  at.say(at.paint.state(SETTLED, `${plain(key.name)} is revoked.${own ? " This terminal is signed out." : ""}`));
}
