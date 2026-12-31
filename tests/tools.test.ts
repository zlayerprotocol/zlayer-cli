import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Model } from "zlayer-sdk";
import { ask, showMasked } from "../src/ask.js";
import { loadConfig, saveConfig } from "../src/config.js";
import { findModel, listModels } from "../src/models.js";
import { modelAmong, runTool, showSettings } from "../src/run.js";
import { setupFor, startingModel } from "../src/tools.js";
import { API_KEY } from "./support/key.js";
import { fakeTerminal } from "./support/terminal.js";

let folder = "";
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "zlayer-"));
  vi.stubEnv("ZLAYER_HOME", folder);
  for (const name of ["ZLAYER_API_KEY", "ZLAYER_API_URL", "ZLAYER_CONSOLE_URL"]) vi.stubEnv(name, "");
  await saveConfig({ apiKey: API_KEY });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true });
});

const model = (id: string, over: Partial<Model> = {}): Model => ({ id, object: "model", created: 1, owned_by: id.split("/")[0]!, name: id, context_length: 1_000_000, max_output_tokens: 128_000, capabilities: ["tools"], pricing: { currency: "USD", unit: "per_million_tokens", input: 2, output: 10 }, ...over });
const models = [
  model("z-ai/glm-5.4", { created: 5, context_length: 200_000, max_output_tokens: 8_192, tags: ["tee"], pricing: { currency: "USD", unit: "per_million_tokens", input: 0.0605, output: 0.4 } }),
  model("anthropic/claude-sonnet-latest", { created: 3 }), model("anthropic/claude-opus-latest", { created: 4 }), model("anthropic/claude-haiku-latest"), model("openai/gpt-6.2-sol"), model("other/glm-5.4-mini"),
];
const listed = { body: { object: "list", data: models } }, SECRET = "zlp_s", url = "http://127.0.0.1:10196";
const place = (id: string, named = false) => ({ url, secret: SECRET, model: models.find(one => one.id === id)!, named, models });

describe("finding a model", () => {
  it("takes an ID, the part after its maker, and says what comes close", () => {
    expect(findModel(models, "Z-AI/GLM-5.4").id).toBe("z-ai/glm-5.4");
    expect(findModel(models, "claude-opus-latest").id).toBe("anthropic/claude-opus-latest");
    expect(() => findModel(models, "glm")).toThrow("Close to it: z-ai/glm-5.4, other/glm-5.4-mini.");
    expect(() => findModel(models, "nothing")).toThrow("zlayer models lists them.");
  });

  it("starts a tool with what it is made for, else with a model that can call tools", () => {
    expect(startingModel(models, "claude").id).toBe("anthropic/claude-sonnet-latest");
    expect(startingModel([...models, ...["5", "5.10", "5.9", "4.8:thinking"].map(version => model(`anthropic/claude-sonnet-${version}`))], "claude").id).toBe("anthropic/claude-sonnet-5.10");
    expect(startingModel(models, "codex").id).toBe("openai/gpt-6.2-sol");
    expect(startingModel([model("a/chat", { capabilities: [] }), model("a/tools")], "codex").id).toBe("a/tools");
    expect(() => startingModel([], "claude")).toThrow("may not call any model");
  });

  it("takes the model out of what is meant for the tool, and leaves the tool its own names", () => {
    expect(modelAmong(["--continue", "--model", "glm-5.4", "-p", "hi"], "claude", models)).toEqual({ model: models[0], rest: ["--continue", "-p", "hi"] });
    expect(modelAmong(["--model=glm-5.4"], "claude", models)).toEqual({ model: models[0], rest: [] });
    expect(modelAmong(["--model", "opus"], "claude", models)).toEqual({ model: null, rest: ["--model", "opus"] });
    expect(modelAmong(["exec", "-m", "gpt-6.2-sol", "hi"], "codex", models).rest).toEqual(["exec", "hi"]);
    expect(modelAmong(["-p", "--", "--model", "x"], "claude", models).model).toBeNull();
    expect(() => modelAmong(["--model", "gpt-9"], "claude", models)).toThrow("There is no model");
  });

  it("lists the newest first, with prices, and answers a search", async () => {
    const all = fakeTerminal([listed]), some = fakeTerminal([listed]);
    await listModels(all.at, {}, [], { json: false, all: false });
    expect(all.lines[0]).toBe("6 models, newest first. Prices are for a million tokens.");
    expect(all.lines[3]).toMatch(/^z-ai\/glm-5\.4 +200K +\$0\.0605 +\$0\.40 +tee$/);
    await listModels(some.at, {}, ["claude", "opus"], { json: true, all: false });
    expect(JSON.parse(some.lines[0]!).map((one: Model) => one.id)).toEqual(["anthropic/claude-opus-latest"]);
    // Without a key the list is public, so none is asked for.
    expect(some.asked[0]).toMatchObject({ path: "/v1/models", token: null });
  });
});

describe("the settings of the tools", () => {
  it("points Claude Code at the proxy, with the Claude family and nothing that goes around it", () => {
    const { env, without, args } = setupFor("claude", place("anthropic/claude-sonnet-latest"));
    expect(env).toEqual({
      ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: SECRET, ANTHROPIC_MODEL: "anthropic/claude-sonnet-latest",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "anthropic/claude-sonnet-latest", ANTHROPIC_DEFAULT_OPUS_MODEL: "anthropic/claude-opus-latest",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "anthropic/claude-sonnet-latest", ANTHROPIC_DEFAULT_HAIKU_MODEL: "anthropic/claude-haiku-latest",
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: "1000000", CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_ATTRIBUTION_HEADER: "0", CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
    });
    expect(without).toContain("ANTHROPIC_API_KEY");
    // A name without a number stands for no model that Claude Code could know.
    expect(args).toEqual([]);
  });

  it("tells Claude Code which of its models each numbered one is", () => {
    const numbered = ["anthropic/claude-sonnet-5.6", "anthropic/claude-opus-5", "anthropic/claude-opus-4.8", "anthropic/claude-opus-4.8:thinking"].map(id => model(id));
    const { env, args } = setupFor("claude", { ...place("anthropic/claude-sonnet-latest"), model: numbered[0]!, models: [...models, ...numbered] });
    expect(env).toMatchObject({ ANTHROPIC_MODEL: "anthropic/claude-sonnet-5.6", ANTHROPIC_DEFAULT_OPUS_MODEL: "anthropic/claude-opus-5", ANTHROPIC_DEFAULT_HAIKU_MODEL: "anthropic/claude-haiku-latest" });
    expect(args[0]).toBe("--settings");
    expect(JSON.parse(args[1]!)).toEqual({ modelOverrides: { "claude-sonnet-5-6": "anthropic/claude-sonnet-5.6", "claude-opus-5": "anthropic/claude-opus-5", "claude-opus-4-8": "anthropic/claude-opus-4.8" } });
  });

  it("uses a model of another maker for everything once it is named", () => {
    const { env } = setupFor("claude", place("z-ai/glm-5.4", true));
    expect(new Set(Object.entries(env).filter(([name]) => name.endsWith("_MODEL")).map(([, value]) => value))).toEqual(new Set(["z-ai/glm-5.4"]));
    expect(env).toMatchObject({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: "200000", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8192" });
  });

  it("gives Codex a provider of its own for one run", () => {
    const { env, args } = setupFor("codex", place("openai/gpt-6.2-sol"));
    expect(env).toEqual({ ZLAYER_PROXY_SECRET: SECRET });
    expect(args.filter(arg => arg !== "-c")).toEqual([
      'model="openai/gpt-6.2-sol"', 'model_provider="zlayer"', "model_context_window=1000000", 'web_search="disabled"', "analytics.enabled=false",
      'model_providers.zlayer.name="ZeroLayer"', `model_providers.zlayer.base_url="${url}/v1"`, 'model_providers.zlayer.env_key="ZLAYER_PROXY_SECRET"', 'model_providers.zlayer.wire_api="responses"',
    ]);
  });

  it("prints the same as lines, with a secret that stays, and never the API key", async () => {
    const printed = [];
    for (const tool of ["claude", "codex", "opencode", "openai"]) {
      const { at, text } = fakeTerminal([listed]);
      await showSettings(at, tool, {});
      printed.push(text());
    }
    const { proxySecret } = await loadConfig();
    expect(proxySecret).toMatch(/^zlp_[\w-]{43}$/);
    for (const text of printed) {
      expect(text).toContain(proxySecret!);
      expect(text).not.toContain(API_KEY);
    }
    expect(printed[0]!.trim().split("\n").every(line => /^(unset [A-Z_ ]+|export [A-Z_]+=[\w.:/@+-]+)$/.test(line))).toBe(true);
    expect(JSON.parse(printed[2]!.slice(printed[2]!.indexOf("{")))).toMatchObject({ model: "zlayer/claude-sonnet-latest", providers: { zlayer: { settings: { baseURL: `${url}/v1` }, models: { "claude-sonnet-latest": { modelID: "anthropic/claude-sonnet-latest" } } } } });
    await expect(showSettings(fakeTerminal().at, "vim", {})).rejects.toThrow("zlayer env takes");
  });
});

describe("zlayer run", () => {
  /** A stand-in for a tool: it makes one request with the settings it was given and writes down what it saw. */
  async function install(name: string) {
    const path = join(folder, name);
    await writeFile(path, `#!${process.execPath}
const { writeFileSync } = require("node:fs"), { env, argv } = process;
fetch(env.ANTHROPIC_BASE_URL + "/v1/messages", { method: "POST", headers: { authorization: "Bearer " + env.ANTHROPIC_AUTH_TOKEN, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: env.ANTHROPIC_MODEL, max_tokens: 9, messages: [{ role: "user", content: "mail grace@zlayer.run" }] }) })
  .then(response => response.json()).then(answer => { writeFileSync(${JSON.stringify(join(folder, "seen.json"))}, JSON.stringify({ answer, args: argv.slice(2), key: env.ANTHROPIC_API_KEY ?? null, noProxy: env.NO_PROXY })); process.exit(7); });
`);
    await chmod(path, 0o755);
    vi.stubEnv("PATH", folder);
  }

  it("starts the tool behind a proxy of its own, hands on its exit code, and says what stayed here", async () => {
    await install("claude");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-own");
    vi.stubEnv("NO_PROXY", "intra.example");
    const { at, asked, asides, lines } = fakeTerminal([listed, { body: { type: "message", content: [{ type: "text", text: "Sent to [EMAIL_1]" }] } }]);
    expect(await runTool(at, "claude", ["--model", "glm-5.4", "-p", "hi"], {})).toBe(7);
    expect(JSON.parse(await readFile(join(folder, "seen.json"), "utf8"))).toEqual({ answer: { type: "message", content: [{ type: "text", text: "Sent to grace@zlayer.run" }] }, args: ["-p", "hi"], key: null, noProxy: "intra.example,127.0.0.1" });
    expect(asked[1]).toMatchObject({ path: "/v1/messages", token: `Bearer ${API_KEY}`, body: { model: "z-ai/glm-5.4", messages: [{ role: "user", content: "mail [EMAIL_1]" }] } });
    expect(asides.join("\n")).toContain("Claude Code through ZeroLayer, with z-ai/glm-5.4");
    expect(asides.join("\n")).toContain("1 request through ZeroLayer.\n1 private value stayed out of it: 1 email.");
    // What the tool prints may go into a file, so nothing is added to it.
    expect(lines).toEqual([]);
  });

  it("hides listed words, and can leave a kind or everything as it is", async () => {
    await install("claude");
    await writeFile(join(folder, "words.txt"), "mail\n");
    const run = async (flags: object) => {
      const { at, asked, asides } = fakeTerminal([listed, { body: { content: [] } }]);
      await runTool(at, "claude", [], flags);
      return [(asked[1]!.body as any).messages[0].content, asides.join("\n")];
    };
    expect((await run({}))[0]).toBe("[TERM_1] [EMAIL_1]");
    expect((await run({ keep: "email" }))[0]).toBe("[TERM_1] grace@zlayer.run");
    const [text, said] = await run({ mask: false });
    expect(text).toBe("mail grace@zlayer.run");
    expect(said).toContain("Masking was off.");
    await expect(run({ keep: "names" })).rejects.toThrow("--keep takes secret, wallet,");
  });

  it("says what is missing: the tool, a key, or a tool it knows", async () => {
    vi.stubEnv("PATH", folder);
    await expect(runTool(fakeTerminal([listed]).at, "codex", [], {})).rejects.toThrow("Codex is not installed here.");
    await expect(runTool(fakeTerminal().at, "vim", [], {})).rejects.toThrow("zlayer run starts claude or codex.");
    await saveConfig({});
    await expect(runTool(fakeTerminal().at, "claude", [], {})).rejects.toThrow("Run zlayer login");
  });
});

describe("ask and mask", () => {
  const chunk = (content: string) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "z-ai/glm-5.4", choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;

  it("asks with what was typed and piped in, and puts the values back while the answer arrives", async () => {
    const { at, asked, asides, text } = fakeTerminal([{ body: `${chunk("Mail [EMA")}${chunk("IL_1]\u001b[2J now")}data: [DONE]\n\n`, headers: { "content-type": "text/event-stream" } }], { piped: "from grace@zlayer.run\n" });
    await ask(at, ["Who", "wrote", "this?"], {});
    expect((asked[0]!.body as any)).toMatchObject({ model: "auto", stream: true });
    expect((asked[0]!.body as any).messages.at(-1)).toEqual({ role: "user", content: "Who wrote this?\n\nfrom [EMAIL_1]" });
    // An answer cannot clear the screen or move the cursor.
    expect(text().replaceAll("\n", "")).toBe("Mail grace@zlayer.run[2J now");
    expect(asides.join("\n")).toContain("Masked before it was sent: 1 email.");
    await expect(ask(fakeTerminal().at, [], {})).rejects.toThrow("Ask something");
  });

  it("shows a text as it would leave, and sends nothing", async () => {
    const { at, asked, asides, text } = fakeTerminal([], { piped: `key ghp_${"Ab3dEf6h".repeat(5)} for grace@zlayer.run\n` });
    await showMasked(at, undefined, {});
    expect(text()).toBe("key [SECRET_1] for [EMAIL_1]");
    expect(asides.join("\n")).toContain("2 values masked. Nothing was sent.");
    expect(asked).toEqual([]);
    await expect(showMasked(fakeTerminal().at, join(folder, "none.txt"), {})).rejects.toThrow("could not be read");
  });
});
