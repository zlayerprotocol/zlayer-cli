import type { Model } from "zlayer-sdk";
import { apiUrl, type Config } from "./config.js";
import { plain, table } from "./paint.js";
import type { Terminal } from "./terminal.js";

/** The models on offer, and finding one by what a person types. */

/** The IDs end up in the settings of other tools and in lines for a shell, so one with anything else in it is left out. */
const PLAIN_ID = /^[\w.:/@+-]+$/;

/** With a key the list holds what that key may call. Without one it holds everything. */
export async function fetchModels(at: Terminal, config: Config): Promise<Model[]> {
  const key = process.env.ZLAYER_API_KEY || config.apiKey, address = apiUrl(config);
  let response: Response;
  try {
    response = await at.fetch(`${address}/models`, { headers: { "user-agent": "zlayer", ...(key ? { authorization: `Bearer ${key}` } : {}) }, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error(`${new URL(address).host} could not be reached. Check your connection.`);
  }
  const body = await response.json().catch(() => null) as { data?: Model[]; error?: { message?: string } } | null;
  if (!response.ok || !Array.isArray(body?.data)) throw new Error(plain(body?.error?.message ?? `${new URL(address).host} answered with status ${response.status}.`));
  return body.data.filter(model => typeof model?.id === "string" && PLAIN_ID.test(model.id));
}

const short = (id: string) => id.slice(id.indexOf("/") + 1);

/** A model by its ID, or by the part of it after the maker. */
export function findModel(models: readonly Model[], wanted: string): Model {
  const want = wanted.trim().toLowerCase(), exact = models.find(({ id }) => id.toLowerCase() === want);
  if (exact) return exact;
  const same = models.filter(({ id }) => short(id).toLowerCase() === want);
  if (same.length === 1) return same[0]!;
  const near = (same.length ? same : models.filter(({ id }) => id.toLowerCase().includes(want))).slice(0, 4).map(({ id }) => id);
  throw new Error(`There is no model ${JSON.stringify(plain(wanted))}. ${near.length ? `Close to it: ${near.join(", ")}.` : "zlayer models lists them."}`);
}

const tokens = (count: number | null | undefined) => (!count ? "" : count >= 1_000_000 ? `${Math.round(count / 100_000) / 10}M` : `${Math.round(count / 1000)}K`);
const digits = (value: number) => Math.min(4, Math.max(2, (String(value).split(".")[1] ?? "").length));
/** Two digits after the point, or as many as a price has, up to four. */
const price = (value: number | undefined) => (value === undefined ? "" : "$" + value.toFixed(digits(value)));

export async function listModels(at: Terminal, config: Config, words: readonly string[], { json, all }: { json: boolean; all: boolean }): Promise<void> {
  const wanted = words.map(word => word.toLowerCase()), { paint } = at;
  const found = (await fetchModels(at, config)).filter(({ id, name = "", tags = [] }) => wanted.every(word => `${id} ${name} ${tags.join(" ")}`.toLowerCase().includes(word)));
  if (json) return at.say(JSON.stringify(found));
  if (!found.length) return at.say(`No model matches ${JSON.stringify(plain(words.join(" ")))}.`);
  found.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  const shown = all ? found : found.slice(0, 20);
  at.say(`${paint.bold(`${found.length} ${found.length === 1 ? "model" : "models"}`)}${found.length > 1 ? ", newest first" : ""}. Prices are for a million tokens.`);
  at.say();
  for (const line of table([
    ["Model", "Context", "Input", "Output", ""].map(head => paint.dim(head)),
    ...shown.map(({ id, context_length: context, pricing, tags = [] }) => [id, tokens(context), price(pricing?.input), price(pricing?.output), paint.dim(plain(tags.join(", ")))]),
  ])) at.say(line);
  if (shown.length < found.length) at.say(paint.dim(`\n${found.length - shown.length} more. Add a word to search, as in zlayer models claude, or --all.`));
}
