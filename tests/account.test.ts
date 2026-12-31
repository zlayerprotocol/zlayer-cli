import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findKey, listKeys, login, loginWithKey, logout, revokeKey, rotateKey, whoami } from "../src/account.js";
import { loadConfig, saveConfig, type Config } from "../src/config.js";
import type { Key } from "../src/console.js";
import { API_KEY } from "./support/key.js";
import { fakeTerminal } from "./support/terminal.js";

let folder = "";
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "zlayer-"));
  vi.stubEnv("ZLAYER_HOME", folder);
  for (const name of ["ZLAYER_API_KEY", "ZLAYER_API_URL", "ZLAYER_CONSOLE_URL"]) vi.stubEnv(name, "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true });
});

const TOKEN = `zls_${"t".repeat(43)}`, account = { id: "a1", name: "Shop", role: "admin" }, later = "2027-06-01T00:00:00Z";
const key = (over: Partial<Key> = {}): Key => ({
  id: "k1", name: "Terminal", key: "zlk_Test…2abc", status: "active", purpose: "cli", this_terminal: true, can_manage: true, month_used_nanos: "0",
  monthly_limit_nanos: "5000000000", expires_at: null, last_used_at: null, created_at: "2026-12-31T00:00:00Z", ...over,
});
const overview = { account, credit: { available_nanos: "12500000000", month_used_nanos: "0" }, key: key(), signed_in_until: later };
const device = { device_code: "d1", user_code: "BCDF-GHJK", verification_uri: "https://evil.test/cli", verification_uri_complete: "https://evil.test/cli?code=x", expires_in: 600, interval: 5 };
const waiting = { status: 400, body: { error: "authorization_pending", interval: 5 } };
const granted = { token: TOKEN, api_key: API_KEY, expires_at: later, api_base_url: "https://api.zlayer.run/v1", key: { id: "k1", name: "Terminal" }, account };
const signedIn: Config = { apiKey: API_KEY, session: { token: TOKEN, expiresAt: later, keyId: "k1", account: { id: "a1", name: "Shop" } } };

describe("signing in with a code", () => {
  it("shows the code, asks no sooner than told, and keeps the key where only its owner can read it", async () => {
    const { at, asked, slept, text } = fakeTerminal([{ body: device }, waiting, { status: 400, body: { error: "slow_down", interval: 5 } }, { body: granted }, { body: overview }]);
    await login(at, { browser: true });
    expect(text()).toContain("BCDF-GHJK");
    expect(slept).toEqual([5000, 5000, 10_000]);
    expect(asked[1]).toMatchObject({ method: "POST", path: "/api/cli/token", token: null, body: { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: "d1" } });
    expect(asked.at(-1)).toMatchObject({ path: "/api/cli/account", token: `Bearer ${TOKEN}` });
    expect(await loadConfig()).toMatchObject({ apiKey: API_KEY, session: { token: TOKEN, keyId: "k1", account: { id: "a1", name: "Shop" } } });
    expect((await stat(join(folder, "config.json"))).mode & 0o777).toBe(0o600);
    expect(text()).toContain("$12.50");
    // The key itself is never shown, and an address in the answer is never used.
    expect(text()).not.toContain(API_KEY);
    expect(text()).not.toContain("evil.test");
    expect(text()).toContain("https://space.zlayer.run/cli?code=BCDF-GHJK");
  });

  it("goes on through a lost connection, and stops when the request is refused", async () => {
    const { at, slept } = fakeTerminal([{ body: device }, new Error("offline"), { status: 502, body: "<html>" }, { status: 400, body: { error: "access_denied", error_description: "The request was denied." } }]);
    await expect(login(at, { browser: false })).rejects.toThrow("The request was denied.");
    expect(slept).toHaveLength(3);
    expect(await loadConfig()).toEqual({});
  });

  it("takes no grant that is not in the known form", async () => {
    const { at } = fakeTerminal([{ body: device }, { body: { ...granted, api_key: "sk-something-else" } }]);
    await expect(login(at, { browser: false })).rejects.toThrow(/form this version does not know/);
    expect(await loadConfig()).toEqual({});
  });

  it("asks to sign out first when the terminal is signed in", async () => {
    await saveConfig(signedIn);
    const { at, asked } = fakeTerminal();
    await expect(login(at, { browser: false })).rejects.toThrow(/signed in to Shop already/);
    expect(asked).toEqual([]);
  });
});

describe("a pasted key", () => {
  it("is kept when its checksum is right, and refused with the reason when it is not", async () => {
    await loginWithKey(fakeTerminal([], { secret: ` ${API_KEY}\n` }).at);
    expect(await loadConfig()).toEqual({ apiKey: API_KEY });
    await expect(loginWithKey(fakeTerminal([], { secret: `${API_KEY.slice(0, -1)}!` }).at)).rejects.toThrow(/not a ZeroLayer API key/);
    await expect(loginWithKey(fakeTerminal([], { secret: API_KEY.replace("TestKey", "TestKay") }).at)).rejects.toThrow(/wrong or missing/);
    await expect(whoami(fakeTerminal().at, { json: false })).resolves.toBeUndefined();
    await expect(listKeys(fakeTerminal().at, { json: false, all: false })).rejects.toThrow(/cannot manage keys/);
  });
});

describe("signing out", () => {
  it("revokes the key of the terminal and forgets both", async () => {
    await saveConfig({ ...signedIn, proxySecret: "p" });
    const { at, asked, text } = fakeTerminal([{ body: { signed_out: true, key_revoked: true } }]);
    await logout(at);
    expect(asked[0]).toMatchObject({ method: "POST", path: "/api/cli/sign-out", token: `Bearer ${TOKEN}` });
    expect(await loadConfig()).toEqual({ proxySecret: "p" });
    expect(text()).toContain("revoked");
  });

  it("keeps everything when the console cannot be reached, and lets go when the session has ended there", async () => {
    await saveConfig(signedIn);
    await expect(logout(fakeTerminal([new Error("offline")]).at)).rejects.toThrow(/Nothing was changed here/);
    expect(await loadConfig()).toEqual(signedIn);
    await logout(fakeTerminal([{ status: 401, body: { error: { code: "signed_out", message: "Signed out." } } }]).at);
    expect(await loadConfig()).toEqual({});
  });
});

describe("keys", () => {
  const other = key({ id: "k2", name: "Backend", key: "zlk_Back…9xyz", this_terminal: false, purpose: "api", monthly_limit_nanos: null });
  const list = { body: { account, keys: [key(), other, key({ id: "k3", name: "Old", key: "zlk_Oldd…7old", status: "revoked", this_terminal: false })] } };

  it("are listed without the ones that ended, and without anything that could steer the terminal", async () => {
    await saveConfig(signedIn);
    const { at, text } = fakeTerminal([{ body: { account, keys: [...list.body.keys, key({ id: "k4", name: "\u001b[2JEvil\u202e", key: "zlk_Evil…1evl" })] } }]);
    await listKeys(at, { json: false, all: false });
    expect(text()).toContain("3 live keys");
    expect(text()).toContain("Backend");
    expect(text()).not.toContain("Old");
    expect(text()).toContain("1 ended");
    expect(text()).not.toMatch(/[\u001b\u202e]/);
  });

  it("are found by name, ID or the end of the key, and never when two match", () => {
    const keys = [key(), other, key({ id: "k5", name: "Backend", key: "zlk_Seco…5two" })];
    expect(findKey(keys, "Terminal").id).toBe("k1");
    expect(findKey(keys, "k2").id).toBe("k2");
    expect(findKey(keys, "5two").id).toBe("k5");
    expect(() => findKey(keys, "Backend")).toThrow(/2 keys match/);
    expect(() => findKey(keys, "abc")).toThrow(/no live key/);
  });

  it("rotate: the key of this terminal is put in place unseen, any other is shown once", async () => {
    await saveConfig(signedIn);
    const fresh = { body: { api_key: API_KEY, overlap_seconds: 3600, key: key() } }, own = fakeTerminal([list, fresh]);
    await rotateKey(own.at, "Terminal", { overlap: "1h", json: false });
    expect(own.asked[1]).toMatchObject({ path: "/api/cli/keys/k1/rotate", body: { overlap_seconds: 3600 } });
    expect(own.text()).not.toContain(API_KEY);
    const shown = fakeTerminal([list, fresh]);
    await rotateKey(shown.at, "Backend", { overlap: "0", json: false });
    expect(shown.lines.filter(line => line.includes(API_KEY))).toHaveLength(1);
    await expect(rotateKey(fakeTerminal().at, "Backend", { overlap: "2h", json: false })).rejects.toThrow(/--overlap takes/);
  });

  it("are revoked after a question, or with --yes where nobody can be asked", async () => {
    await saveConfig(signedIn);
    await expect(revokeKey(fakeTerminal([list]).at, "Backend", { yes: false })).rejects.toThrow(/--yes/);
    const no = fakeTerminal([list], { live: true, yes: false });
    await revokeKey(no.at, "Backend", { yes: false });
    expect(no.questions[0]).toContain("cannot be brought back");
    expect(no.asked).toHaveLength(1);
    const own = fakeTerminal([list, { body: { id: "k1", revoked: true } }]);
    await revokeKey(own.at, "Terminal", { yes: true });
    expect(await loadConfig()).toEqual({});
  });

  it("answer as JSON for scripts", async () => {
    await saveConfig(signedIn);
    const { at, lines } = fakeTerminal([{ body: overview }]);
    await whoami(at, { json: true });
    expect(JSON.parse(lines[0]!)).toMatchObject({ signed_in: true, account: { id: "a1" } });
    expect(await readFile(join(folder, "config.json"), "utf8")).toContain(TOKEN);
  });
});
