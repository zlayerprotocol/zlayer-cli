#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { listKeys, login, loginWithKey, logout, revokeKey, rotateKey, whoami } from "./account.js";
import { ask, showMasked } from "./ask.js";
import { loadConfig } from "./config.js";
import { listModels } from "./models.js";
import { FAILED, Paint, plain } from "./paint.js";
import { runTool, serve, showSettings } from "./run.js";
import { terminal } from "./terminal.js";

const version = () => (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

const help = (paint: Paint) => `
${paint.bold("zlayer")} ${paint.dim(version())}  Private inference on X Layer, from your terminal.

${paint.dim("Work")}
  run claude         Claude Code through ZeroLayer (what follows goes to Claude Code)
  run codex          Codex through ZeroLayer
  ask QUESTION       one question to a model (--model, or pipe a file into it)
  mask FILE          a text as it would leave this computer. Nothing is sent
  models WORDS       the models and their prices

${paint.dim("Account")}
  login              sign in with a short code that you approve in your browser
  login --key        use an API key that you made in the console
  whoami             the account, its credit and the key of this terminal
  logout             sign out and revoke the key of this terminal

${paint.dim("Keys")}
  keys               the live keys of the account (--all shows ended ones)
  keys rotate NAME   a new key in the place of the old one (--overlap 0, 1h, 24h or 7d)
  keys revoke NAME   end a key for good

${paint.dim("Other tools")}
  proxy              serve every tool on this computer (--port 10196)
  env TOOL           the settings for claude, codex, opencode or openai

${paint.dim("Masking")}
  Secrets, wallets, emails, phone and card numbers, IBANs and IP addresses are
  masked before a request is sent, and put back in the answer.
  --terms FILE       also hide the words in a file, one to a line
  --keep wallet,ip   leave these kinds as they are
  --no-mask          send everything as it is

${paint.dim("Everywhere")}
  --json             the answer as JSON, for scripts
  --help, --version

${paint.dim("Docs")}  https://docs.zlayer.run
`;

const options = {
  help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" }, json: { type: "boolean" },
  key: { type: "boolean" }, browser: { type: "boolean" }, all: { type: "boolean" }, yes: { type: "boolean", short: "y" }, overlap: { type: "string" },
  model: { type: "string", short: "m" }, port: { type: "string" }, mask: { type: "boolean" }, keep: { type: "string" }, terms: { type: "string" },
} as const;

/** In `zlayer run [options] TOOL ...`, everything after the name of the tool belongs to the tool. */
function splitAtTool(args: string[]): { own: string[]; rest: string[] } {
  if (args[0] !== "run") return { own: args, rest: [] };
  for (let i = 1; i < args.length; i++) {
    if (!args[i]!.startsWith("-")) return { own: args.slice(0, i + 1), rest: args.slice(i + 1) };
    if (["--model", "-m", "--keep", "--terms"].includes(args[i]!)) i++;
  }
  return { own: args, rest: [] };
}

async function main(): Promise<void> {
  const { own, rest } = splitAtTool(process.argv.slice(2)), { values, positionals } = parseArgs({ args: own, options, allowPositionals: true, allowNegative: true });
  const at = terminal(), [command, action, subject] = positionals, words = positionals.slice(1), json = values.json ?? false;
  const { mask, keep, terms, model, port, all = false } = values, masking = { mask, keep, terms };
  if (values.version) return at.say(version());
  if (values.help || !command) return void process.stdout.write(help(at.paint));
  switch (command) {
    case "login": return values.key ? loginWithKey(at) : login(at, { browser: values.browser ?? true });
    case "logout": return logout(at);
    case "whoami": return whoami(at, { json });
    case "keys":
      if (action === undefined || action === "list") return listKeys(at, { json, all });
      if (action === "rotate") return rotateKey(at, subject, { overlap: values.overlap, json });
      if (action === "revoke") return revokeKey(at, subject, { yes: values.yes ?? false });
      throw new Error(`zlayer keys has no ${JSON.stringify(action)}. It has list, rotate and revoke.`);
    case "run": process.exitCode = await runTool(at, action, rest, { ...masking, model }); return;
    case "ask": return ask(at, words, { ...masking, model });
    case "mask": return showMasked(at, action, masking);
    case "models": return listModels(at, await loadConfig(), words, { json, all });
    case "proxy": return serve(at, { ...masking, port }, new Promise(done => { process.once("SIGINT", done); process.once("SIGTERM", done); }));
    case "env": return showSettings(at, action, { model, port });
    default: throw new Error(`There is no command ${JSON.stringify(command)}. zlayer --help lists them.`);
  }
}

main().catch((error: unknown) => {
  const paint = Paint.of(process.stderr);
  process.stderr.write(`${process.stderr.isTTY ? "  " : ""}${paint.state(FAILED, plain(error instanceof Error ? error.message : "Something went wrong."))}\n`);
  process.exitCode = 1;
});
