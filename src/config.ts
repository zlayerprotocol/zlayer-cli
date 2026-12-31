import { readJson, writeJson } from "./files.js";

export const CONSOLE_URL = "https://space.zlayer.run", API_URL = "https://api.zlayer.run/v1";

/** What `zlayer login` keeps. */
export type Config = {
  /** A zlk_ API key. It pays for requests. */
  apiKey?: string;
  apiUrl?: string;
  /** Set when the person signed in with a code, and not when they pasted a key. */
  session?: { token: string; expiresAt: string; keyId: string; account: { id: string; name: string } };
  /** What tools on this computer present to `zlayer proxy`. It is of no use anywhere else. */
  proxySecret?: string;
};

const FILE = "config.json";
export const loadConfig = () => readJson<Config>(FILE, {});
export const saveConfig = (config: Config) => writeJson(FILE, config);

/** An https address without a slash at its end. Plain http only on this computer, for development. */
export function serviceUrl(address: string, name: string): string {
  if (!URL.canParse(address)) throw new Error(`${name} is not an address: ${JSON.stringify(address)}`);
  const url = new URL(address);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error(`${name} must be an https address.`);
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export const consoleUrl = () => serviceUrl(process.env.ZLAYER_CONSOLE_URL || CONSOLE_URL, "ZLAYER_CONSOLE_URL");
export const apiUrl = (config: Config) => serviceUrl(process.env.ZLAYER_API_URL || config.apiUrl || API_URL, "ZLAYER_API_URL");

export function apiKey(config: Config): string {
  const key = process.env.ZLAYER_API_KEY || config.apiKey;
  if (!key) throw new Error("There is no API key here yet. Run zlayer login, or set ZLAYER_API_KEY.");
  return key;
}
