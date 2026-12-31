import type { Model } from "zlayer-sdk";

/**
 * What each coding tool needs so that its requests go through the proxy on this computer. Every setting here is one that
 * the documentation of the tool names for another endpoint. Nothing is written into the files of a tool.
 */
export type Place = {
  /** The address of the proxy, without /v1. */
  url: string;
  secret: string;
  model: Model;
  /** Whether the person named the model. */
  named: boolean;
  models: readonly Model[];
};
export type Setup = { env: Record<string, string>; without: string[]; args: string[] };
export type Tool = { name: string; command: string; site: string };

export const RUNS = {
  claude: { name: "Claude Code", command: "claude", site: "https://code.claude.com/docs" },
  codex: { name: "Codex", command: "codex", site: "https://developers.openai.com/codex" },
} as const satisfies Record<string, Tool>;
export type RunName = keyof typeof RUNS;
export const canRun = (name: string): name is RunName => Object.hasOwn(RUNS, name);

const CLAUDE = /^anthropic\/claude-([a-z]+)-(\d+)(?:\.(\d+))?$/;

/** The newest model of a Claude family. A number says more than "latest" does, and Claude Code may know it. */
function newest(models: readonly Model[], family: string): Model | undefined {
  const numbered = models.flatMap(model => {
    const [, name, major, minor = 0] = CLAUDE.exec(model.id) ?? [];
    return name === family ? [{ model, version: Number(major) * 1_000 + Number(minor) }] : [];
  });
  return numbered.sort((a, b) => b.version - a.version)[0]?.model ?? models.find(({ id }) => id === `anthropic/claude-${family}-latest`);
}

/** The model a tool starts with when nobody named one: what it is made for, else one that can call tools. */
export function startingModel(models: readonly Model[], tool: RunName): Model {
  const made = tool === "claude" ? newest(models, "sonnet") : ["openai/gpt-6.2-sol", "openai/gpt-6.1-sol"].map(id => models.find(model => model.id === id)).find(Boolean);
  const found = made ?? models.find(({ capabilities }) => capabilities?.includes("tools")) ?? models[0];
  if (!found) throw new Error("Your key may not call any model. Change that in the console, on the page of the key.");
  return found;
}

const FAMILIES = ["fable", "opus", "sonnet", "haiku"] as const;

/** code.claude.com/docs/en/llm-gateway-connect and /env-vars. */
function claude({ url, secret, model, named, models }: Place): Setup {
  const env: Record<string, string> = {
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_AUTH_TOKEN: secret,
    ANTHROPIC_MODEL: model.id,
    // Fields that only Anthropic's own endpoint takes stay out of requests.
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
    // Telemetry and error reports would go around the proxy. So would the line that marks a conversation in its prompt.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
  };
  // Who names a model from another maker wants that one, also for the small work in the background.
  const family = !named || model.id.startsWith("anthropic/");
  for (const name of FAMILIES) env[`ANTHROPIC_DEFAULT_${name.toUpperCase()}_MODEL`] = (family && newest(models, name)?.id) || model.id;
  if (model.context_length) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(model.context_length);
  if (model.max_output_tokens && model.max_output_tokens < 32_000) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(model.max_output_tokens);
  // Which of its own models each of ours is, so that it asks no more of one than the model can do.
  const known = Object.fromEntries(models.flatMap(({ id }) => {
    const [, name, major, minor] = CLAUDE.exec(id) ?? [];
    return name ? [[["claude", name, major, minor].filter(Boolean).join("-"), id]] : [];
  }));
  return { env, args: Object.keys(known).length ? ["--settings", JSON.stringify({ modelOverrides: known })] : [], without: ["ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] };
}

export const SECRET_NAME = "ZLAYER_PROXY_SECRET";

/** developers.openai.com/codex/config-advanced, "Custom model providers". */
export const codexSettings = ({ url, model }: Pick<Place, "url" | "model">): [string, string | number | boolean][] => [
  ["model", model.id],
  ["model_provider", "zlayer"],
  ...(model.context_length ? [["model_context_window", model.context_length] as [string, number]] : []),
  // The search that OpenAI hosts is not part of the API.
  ["web_search", "disabled"],
  ["analytics.enabled", false],
  ["model_providers.zlayer.name", "ZeroLayer"],
  ["model_providers.zlayer.base_url", `${url}/v1`],
  ["model_providers.zlayer.env_key", SECRET_NAME],
  ["model_providers.zlayer.wire_api", "responses"],
];

const codex = (place: Place): Setup => ({ env: { [SECRET_NAME]: place.secret }, without: [], args: codexSettings(place).flatMap(([key, value]) => ["-c", `${key}=${JSON.stringify(value)}`]) });

export const setupFor = (tool: RunName, place: Place): Setup => (tool === "claude" ? claude(place) : codex(place));

/** The same as lines for a shell or a settings file, for who starts the proxy apart from the tool. */
export function settingsFor(tool: string, place: Place): string[] {
  const { url, secret, model } = place, exported = (env: Record<string, string>) => Object.entries(env).map(([name, value]) => `export ${name}=${value}`);
  switch (tool) {
    case "claude": {
      const { env, without } = claude(place);
      return [`unset ${without.join(" ")}`, ...exported(env)];
    }
    case "codex": {
      const own = codexSettings(place), top = own.filter(([key]) => !key.includes(".")), rest = own.filter(([key]) => key.startsWith("model_providers."));
      return [
        "# In the shell that Codex starts from:", ...exported({ [SECRET_NAME]: secret }), "",
        "# In ~/.codex/config.toml:", ...top.map(([key, value]) => `${key} = ${JSON.stringify(value)}`), "",
        "[analytics]", "enabled = false", "",
        "[model_providers.zlayer]", ...rest.map(([key, value]) => `${key.split(".").at(-1)} = ${JSON.stringify(value)}`),
      ];
    }
    case "opencode": return [
      "# In the shell that OpenCode starts from:", ...exported({ [SECRET_NAME]: secret }), "",
      "# In opencode.json:",
      ...JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        model: `zlayer/${model.id.split("/").at(-1)}`,
        providers: {
          zlayer: {
            name: "ZeroLayer", env: [SECRET_NAME], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `${url}/v1` },
            models: { [model.id.split("/").at(-1)!]: { modelID: model.id, name: model.name ?? model.id, limit: { context: model.context_length ?? 128_000, output: Math.min(model.max_output_tokens ?? 32_000, 32_000) } } },
          },
        },
      }, null, 2).split("\n"),
    ];
    case "openai": return exported({ OPENAI_BASE_URL: `${url}/v1`, OPENAI_API_KEY: secret });
    default: throw new Error("zlayer env takes claude, codex, opencode or openai. The last one is for everything that reads OPENAI_BASE_URL.");
  }
}
