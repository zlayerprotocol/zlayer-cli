import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:os";
import type { Model } from "zlayer-sdk";
import { describeCounts } from "zlayer-sdk/mask";
import { apiKey, apiUrl, loadConfig, saveConfig, type Config } from "./config.js";
import { Machine } from "./machine.js";
import { describeMasking, readMasking, type MaskFlags, type Tally } from "./masking.js";
import { fetchModels, findModel } from "./models.js";
import { FAILED, PENDING, SETTLED, plain, type Paint } from "./paint.js";
import { startProxy } from "./proxy.js";
import type { Terminal } from "./terminal.js";
import { RUNS, canRun, settingsFor, setupFor, startingModel, type RunName, type Setup, type Tool } from "./tools.js";

/** Coding tools through ZeroLayer: starting one, or serving the proxy for all of them. */

/** X Layer is chain 196. */
const PORT = 10_196;
const freshSecret = () => `zlp_${randomBytes(32).toString("base64url")}`;

/** What was sent and what stayed out of it, once a tool or the proxy has ended. */
const ending = (tally: Tally, masks: boolean) => (paint: Paint): string[] => {
  const { requests, values } = tally;
  if (!requests) return [];
  const sent = `${requests} ${requests === 1 ? "request" : "requests"} through ZeroLayer.`;
  if (!masks) return ["", paint.state(PENDING, `${sent} Masking was off.`)];
  if (!values) return ["", paint.state(SETTLED, `${sent} Nothing in ${requests === 1 ? "it" : "them"} had to be masked.`)];
  return ["", paint.tiles(values), "", sent, `${paint.bold(`${values} private ${values === 1 ? "value" : "values"}`)} stayed out of ${requests === 1 ? "it" : "them"}: ${tally.describe()}.`];
};

/** Names that Claude Code gives to its own choice of model. */
const OWN_NAMES = new Set(["default", "best", "fable", "opus", "sonnet", "haiku", "opusplan"]);

/** Takes the model out of the arguments of the tool, so that `zlayer run claude --model glm-5.4` finds it as well. */
export function modelAmong(args: readonly string[], tool: RunName, models: readonly Model[]): { model: Model | null; rest: string[] } {
  const end = args.indexOf("--"), at = args.findIndex((arg, i) => (end < 0 || i < end) && (arg === "--model" || arg.startsWith("--model=") || (tool === "codex" && arg === "-m")));
  if (at < 0) return { model: null, rest: [...args] };
  const joined = args[at]!.startsWith("--model="), wanted = joined ? args[at]!.slice(8) : args[at + 1];
  if (!wanted || (tool === "claude" && OWN_NAMES.has(wanted.toLowerCase()))) return { model: null, rest: [...args] };
  return { model: findModel(models, wanted), rest: args.filter((_, i) => i !== at && (joined || i !== at + 1)) };
}

/** Starts a tool in this terminal and answers with its exit code. */
function start({ name, command, site }: Tool, { env, without, args }: Setup, rest: readonly string[]): Promise<number> {
  const skipped = [process.env.NO_PROXY ?? process.env.no_proxy, "127.0.0.1"].filter(Boolean).join(",");
  const around: NodeJS.ProcessEnv = { ...process.env, ...env, NO_PROXY: skipped, no_proxy: skipped };
  for (const gone of without) delete around[gone];
  return new Promise((done, failed) => {
    const child = spawn(command, [...args, ...rest], { stdio: "inherit", env: around });
    // Ctrl+C reaches the tool by itself, and the tool decides what it means.
    const wait = () => {}, pass = (signal: NodeJS.Signals) => { child.kill(signal); };
    const over = () => { process.off("SIGINT", wait); process.off("SIGTERM", pass); process.off("SIGHUP", pass); };
    process.on("SIGINT", wait);
    process.on("SIGTERM", pass);
    process.on("SIGHUP", pass);
    child.once("error", (error: NodeJS.ErrnoException) => { over(); failed(error.code === "ENOENT" ? new Error(`${name} is not installed here. See ${site}`) : error); });
    child.once("exit", (code, signal) => { over(); done(code ?? 128 + (signal ? constants.signals[signal] : 1)); });
  });
}

export async function runTool(at: Terminal, name: string | undefined, args: readonly string[], flags: MaskFlags & { model?: string }): Promise<number> {
  if (name === "opencode") throw new Error("OpenCode reads its settings from a file. zlayer env opencode prints them, and zlayer proxy serves it.");
  if (!name || !canRun(name)) throw new Error("zlayer run starts claude or codex. For another tool, use zlayer env and zlayer proxy.");
  const tool = RUNS[name], config = await loadConfig(), key = apiKey(config), masking = await readMasking(flags), models = await fetchModels(at, config);
  const among = modelAmong(args, name, models), named = flags.model ? findModel(models, flags.model) : among.model, model = named ?? startingModel(models, name);
  const secret = freshSecret(), proxy = await startProxy({ port: 0, secret, apiKey: key, apiUrl: apiUrl(config), machine: new Machine({}, masking), fetch: at.fetch });
  try {
    at.aside(paint => [
      paint.state(SETTLED, `${tool.name} through ZeroLayer, with ${paint.bold(model.id)}`),
      paint.dim(`  Masked on this computer: ${describeMasking(masking)}`), "",
    ]);
    const setup = setupFor(name, { url: proxy.url, secret, model, named: Boolean(named), models });
    // Settings that the person hands to Claude Code count alone: it reads one such option.
    if (among.rest.some(arg => /^--settings(=|$)/.test(arg))) setup.args = [];
    return await start(tool, setup, among.rest);
  } finally {
    await proxy.close();
    at.aside(ending(proxy.tally, masking.mask));
  }
}

function portFrom(text: string | undefined): number {
  if (text === undefined) return PORT;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("--port takes a number from 1 to 65535.");
  return port;
}

/** The secret of `zlayer proxy`. It stays the same, so that the settings of a tool do too. */
async function proxySecret(config: Config): Promise<string> {
  if (config.proxySecret) return config.proxySecret;
  const secret = freshSecret();
  await saveConfig({ ...(await loadConfig()), proxySecret: secret });
  return secret;
}

export async function serve(at: Terminal, { port, ...flags }: MaskFlags & { port?: string }, stopped: Promise<unknown>): Promise<void> {
  const config = await loadConfig(), key = apiKey(config), masking = await readMasking(flags), { paint } = at;
  const proxy = await startProxy({
    port: portFrom(port), secret: await proxySecret(config), apiKey: key, apiUrl: apiUrl(config), machine: new Machine({}, masking), fetch: at.fetch,
    passed: ({ path, model, status, masked }) => at.say([
      paint.dim(new Date().toTimeString().slice(0, 8)), paint.state(status < 400 ? SETTLED : status < 500 ? PENDING : FAILED, String(status)), path, plain(model ?? ""), describeCounts(masked) && paint.dim(`masked ${describeCounts(masked)}`),
    ].filter(Boolean).join("   ")),
  });
  at.say(paint.state(SETTLED, `The proxy listens at ${paint.bold(proxy.url)}`));
  at.say();
  at.rows([["Masked", describeMasking(masking)], ["Settings", "zlayer env claude, codex, opencode or openai, in another terminal"], ["Stop", "Ctrl+C"]]);
  at.say();
  await stopped;
  await proxy.close();
  at.aside(ending(proxy.tally, masking.mask));
}

export async function showSettings(at: Terminal, tool: string | undefined, { model, port }: { model?: string; port?: string }): Promise<void> {
  if (!tool || !["claude", "codex", "opencode", "openai"].includes(tool)) throw new Error("zlayer env takes claude, codex, opencode or openai. The last one is for everything that reads OPENAI_BASE_URL.");
  const config = await loadConfig(), url = `http://127.0.0.1:${portFrom(port)}`, models = await fetchModels(at, config);
  const chosen = model ? findModel(models, model) : startingModel(models, tool === "codex" ? "codex" : "claude");
  at.write(`${settingsFor(tool, { url, secret: await proxySecret(config), model: chosen, named: Boolean(model), models }).join("\n")}\n`);
  at.aside(paint => ["", paint.dim("These settings work while zlayer proxy runs.")]);
}
