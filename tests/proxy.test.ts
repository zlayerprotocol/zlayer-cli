import { request as rawRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { MASK_NOTE } from "zlayer-sdk/mask";
import { Machine } from "../src/machine.js";
import { startProxy, type Passed, type RunningProxy } from "../src/proxy.js";
import { API_KEY } from "./support/key.js";

const SECRET = "zlp_a-secret-of-the-test", TOKEN = `ghp_${"Ab3dEf6h".repeat(5)}`, EMAIL = "grace@zlayer.run";
type Sent = { url: string; headers: Headers; body: any };

let proxy: RunningProxy | null = null;
afterEach(async () => { await proxy?.close(); proxy = null; });

/** A proxy in front of an API that answers with what the test hands over. */
async function running(answer: (sent: Sent, init: RequestInit) => Response | Promise<Response>) {
  const sent: Sent[] = [], passed: Passed[] = [];
  proxy = await startProxy({
    port: 0, secret: SECRET, apiKey: API_KEY, apiUrl: "https://api.zlayer.run/v1", passed: one => passed.push(one),
    machine: new Machine({ home: "/Users/alice", host: "Alices-MacBook-Pro.local", platform: "darwin" }),
    fetch: async (input, init = {}) => {
      const one = { url: String(input), headers: new Headers(init.headers), body: init.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : undefined };
      sent.push(one);
      return answer(one, init);
    },
  });
  return { url: proxy.url, port: proxy.port, tally: proxy.tally, sent, passed };
}
const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "x-api-key": SECRET, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { "content-type": "application/json", ...init.headers } });
const said = (text: string) => json({ choices: [{ index: 0, message: { role: "assistant", content: text } }] });
const chat = (content: string) => ({ model: "test/quick-1", messages: [{ role: "user", content }] });

describe("the proxy", () => {
  it("masks a Claude Code request, pays with the key of the terminal, and puts the values back in the stream", async () => {
    const events = [
      { type: "message_start", message: { id: "m", content: [] } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Write to [EMA" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "IL_1] about /Users/user/a.ts" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_stop" },
    ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
    const { url, sent, passed } = await running(() => new Response(events, { headers: { "content-type": "text/event-stream", "x-request-id": "req_1", "set-cookie": "a=b", server: "x" } }));
    const response = await fetch(`${url}/v1/messages?beta=true`, post(
      { model: "anthropic/claude-sonnet-latest", max_tokens: 99, stream: true, metadata: { user_id: "device_1" }, system: [{ type: "text", text: "Be brief." }], messages: [{ role: "user", content: `The token ${TOKEN} of ${EMAIL} is in /Users/alice/a.ts` }] },
      { "anthropic-version": "2023-06-01", "anthropic-beta": "some-beta", "x-claude-code-session-id": "s1", "user-agent": "claude-cli/2" },
    ));
    const answer = await response.text();
    expect(answer.match(/"text":"([^"]*)"/g)!.map(part => part.slice(8, -1)).join("")).toBe(`Write to ${EMAIL} about /Users/alice/a.ts`);
    expect(Object.fromEntries(response.headers)).toMatchObject({ "content-type": "text/event-stream", "x-request-id": "req_1" });
    expect(response.headers.get("set-cookie") ?? response.headers.get("server")).toBeNull();

    expect(sent[0]!.url).toBe("https://api.zlayer.run/v1/messages");
    expect(Object.fromEntries(sent[0]!.headers)).toEqual({ authorization: `Bearer ${API_KEY}`, "user-agent": "zlayer", "content-type": "application/json", accept: "*/*", "anthropic-version": "2023-06-01", "anthropic-beta": "some-beta" });
    expect(sent[0]!.body.messages[0].content).toBe("The token [SECRET_1] of [EMAIL_1] is in /Users/user/a.ts");
    expect(sent[0]!.body.system.map((block: { text: string }) => block.text)).toEqual(["Be brief.", MASK_NOTE]);
    expect(sent[0]!.body.metadata).toBeUndefined();
    expect(passed).toEqual([{ path: "/v1/messages", model: "anthropic/claude-sonnet-latest", status: 200, masked: [{ placeholder: "[SECRET_1]", kind: "secret", label: "GitHub token" }, { placeholder: "[EMAIL_1]", kind: "email", label: "email address" }] }]);
  });

  it("serves the OpenAI formats too, and lists models without reading anything into it", async () => {
    const { url, sent, passed } = await running(({ url: address }) => (address.endsWith("/models") ? json({ object: "list", data: [{ id: "test/quick-1" }] }) : said("Ask [EMAIL_1].")));
    const answer = await (await fetch(`${url}/v1/chat/completions`, { ...post(chat(`Who is ${EMAIL}?`)), headers: { authorization: `Bearer ${SECRET}` } })).json() as any;
    expect(answer.choices[0].message.content).toBe(`Ask ${EMAIL}.`);
    expect(await (await fetch(`${url}/v1/models?limit=1000`, { headers: { authorization: `Bearer ${SECRET}` } })).json()).toEqual({ object: "list", data: [{ id: "test/quick-1" }] });
    expect(sent.map(one => one.url)).toEqual(["https://api.zlayer.run/v1/chat/completions", "https://api.zlayer.run/v1/models"]);
    expect(passed).toHaveLength(1);
  });

  it("counts each value once, however often it is sent and whatever its number is", async () => {
    const { url, tally } = await running(() => said("ok"));
    for (const text of [`${EMAIL} and ${TOKEN}`, `${EMAIL} again`, `chen.wei@zlayer.run first, then ${EMAIL}`]) await fetch(`${url}/v1/chat/completions`, post(chat(text)));
    expect(tally.requests).toBe(3);
    expect(tally.values).toBe(3);
    expect(tally.describe()).toBe("1 secret, 2 emails");
  });

  it("hands on an error of the API as it is", async () => {
    const error = { error: { message: "Too many requests.", type: "rate_limit_error", param: null, code: "rate_limited" } };
    const { url } = await running(() => json(error, { status: 429, headers: { "retry-after": "7" } }));
    const response = await fetch(`${url}/v1/chat/completions`, post(chat("hi")));
    expect([response.status, response.headers.get("retry-after"), await response.json()]).toEqual([429, "7", error]);
  });

  it("says in the format of the tool when the API cannot be reached", async () => {
    const { url } = await running(() => Promise.reject(new Error("offline")));
    const anthropic = await fetch(`${url}/v1/messages`, post({ model: "m", messages: [] })), openai = await fetch(`${url}/v1/responses`, post({ model: "m", input: "hi" }));
    expect([anthropic.status, await anthropic.json()]).toEqual([502, { type: "error", error: { type: "api_error", message: "api.zlayer.run could not be reached. Check your connection." } }]);
    expect(await openai.json()).toMatchObject({ error: { type: "api_error", code: "proxy_error" } });
  });

  it("stops the request to the API when the tool goes away", async () => {
    let signal: AbortSignal | null | undefined;
    const { url } = await running((_sent, init) => {
      signal = init.signal;
      return new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode(": one\n\n")); } }), { headers: { "content-type": "text/event-stream" } });
    });
    const leaving = new AbortController(), response = await fetch(`${url}/v1/messages`, { ...post({ model: "m", stream: true, messages: [] }), signal: leaving.signal });
    await response.body!.getReader().read();
    leaving.abort();
    await expect.poll(() => signal?.aborted).toBe(true);
  });

  it("answers only this computer, with its secret, on the paths it has, and never without masking", async () => {
    const { url, port, sent } = await running(() => json({}));
    const status = async (path: string, init?: RequestInit) => (await fetch(url + path, init)).status;
    expect(await status("/v1/models")).toBe(401);
    expect(await status("/v1/models", { headers: { "x-api-key": `${SECRET}x` } })).toBe(401);
    expect(await status("/v1/models", { headers: { "x-api-key": API_KEY } })).toBe(401);
    expect(await status("/v1/files", { headers: { "x-api-key": SECRET } })).toBe(404);
    expect(await status("/api/hello", { method: "HEAD", headers: { "x-api-key": SECRET } })).toBe(404);
    expect(await status("/v1/messages", post("{}", { "content-encoding": "gzip" }))).toBe(415);
    expect(await status("/v1/messages", post(JSON.stringify({ text: "a".repeat(4_600_000) })))).toBe(413);
    // A page that points its own domain at 127.0.0.1 sends that domain along.
    const foreign = await new Promise<number>((done, failed) => {
      rawRequest({ host: "127.0.0.1", port, path: "/v1/models", headers: { host: "evil.example", "x-api-key": SECRET } }, response => { response.resume(); done(response.statusCode ?? 0); }).on("error", failed).end();
    });
    expect(foreign).toBe(403);
    expect(sent).toEqual([]);
  });

  it("says so when its port is taken", async () => {
    const { port } = await running(() => json({}));
    await expect(startProxy({ port, secret: SECRET, apiKey: API_KEY, apiUrl: "https://api.zlayer.run/v1", machine: new Machine() })).rejects.toThrow(`Port ${port} is taken.`);
  });
});
