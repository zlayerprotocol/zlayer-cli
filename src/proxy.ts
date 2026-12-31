import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Answers, Masked } from "zlayer-sdk/mask";
import type { Machine } from "./machine.js";
import { Tally } from "./masking.js";

/**
 * A server on this computer that speaks the formats of OpenAI and Anthropic, so that coding tools and scripts work
 * unchanged. It masks each request, sends it to the ZeroLayer API with the key of this terminal, and puts the masked
 * values back in the answer. Of what the tool sends along, only the body and three plain headers go on.
 *
 * Only this computer can use it: it listens on 127.0.0.1, asks for a secret of its own, and refuses a Host header other
 * than its own address, so a web page cannot reach it by pointing a domain at 127.0.0.1.
 */

/** One request as it went through: never its content. */
export type Passed = { path: string; model: string | null; status: number; masked: readonly Masked[] };
export type ProxyOptions = {
  /** 0 for any free one. */
  port: number;
  secret: string;
  apiKey: string;
  /** The address of the API, with /v1 at its end. */
  apiUrl: string;
  machine: Machine;
  fetch?: typeof fetch;
  passed?: (request: Passed) => void;
};
export type RunningProxy = { url: string; port: number; tally: Tally; close(): Promise<void> };

/** The largest request the API takes. */
const MAX_BODY = 4_500_000;
const POSTS = new Set(["/v1/messages", "/v1/messages/count_tokens", "/v1/chat/completions", "/v1/responses"]);
const SENT = ["accept", "anthropic-version", "anthropic-beta", "idempotency-key"], RETURNED = ["content-type", "retry-after", "x-request-id", "x-zlayer-output-cap"];

/** Answers with an error in the format of the tool that asked. */
function refuse(request: IncomingMessage, answer: ServerResponse, status: number, message: string) {
  if (answer.headersSent) return void answer.destroy();
  const anthropic = Boolean(request.headers["anthropic-version"]) || (request.url ?? "").startsWith("/v1/messages");
  const type = status === 401 ? "authentication_error" : status === 404 && anthropic ? "not_found_error" : status >= 500 ? "api_error" : "invalid_request_error";
  answer.writeHead(status, { "content-type": "application/json" });
  answer.end(JSON.stringify(anthropic ? { type: "error", error: { type, message } } : { error: { message, type, param: null, code: "proxy_error" } }));
}

function knows(request: IncomingMessage, secret: string): boolean {
  const { authorization, "x-api-key": key } = request.headers;
  const shown = Buffer.from(authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : typeof key === "string" ? key.trim() : ""), known = Buffer.from(secret);
  return shown.length === known.length && timingSafeEqual(shown, known);
}

async function readBody(request: IncomingMessage): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function modelIn(body: Uint8Array): string | null {
  try {
    const { model } = JSON.parse(new TextDecoder().decode(body)) as { model?: unknown };
    return typeof model === "string" ? model : null;
  } catch {
    return null;
  }
}

const drained = (answer: ServerResponse) => new Promise<void>(done => {
  const go = () => { answer.off("drain", go); answer.off("close", go); done(); };
  answer.once("drain", go);
  answer.once("close", go);
});

/** Hands the answer of the API to the tool, with the masked values back in it. */
async function pass(answer: ServerResponse, response: Response, answers: Answers | null) {
  const headers: Record<string, string> = {}, type = response.headers.get("content-type") ?? "";
  for (const name of RETURNED) { const value = response.headers.get(name); if (value !== null) headers[name] = value; }
  if (answers && type.startsWith("application/json")) {
    const text = answers.answer(await response.text());
    answer.writeHead(response.status, headers);
    return void answer.end(text);
  }
  answer.writeHead(response.status, headers);
  if (!response.body) return void answer.end();
  const reader = (answers && type.startsWith("text/event-stream") ? answers.stream(response.body) : response.body).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return void answer.end();
      if (answer.destroyed) return void (await reader.cancel());
      if (!answer.write(value)) await drained(answer);
    }
  } catch {
    // The connection to the API broke. Cutting this one tells the tool that the answer is not whole.
    answer.destroy();
  }
}

export async function startProxy(options: ProxyOptions): Promise<RunningProxy> {
  const { secret, apiKey, apiUrl, machine, passed = () => {} } = options, send = options.fetch ?? fetch, tally = new Tally();
  let port = options.port;

  async function handle(request: IncomingMessage, answer: ServerResponse) {
    const method = request.method ?? "GET", path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host ?? "")) return refuse(request, answer, 403, "This proxy only answers requests to 127.0.0.1.");
    if (!knows(request, secret)) return refuse(request, answer, 401, "Send the secret of the proxy as the API key. zlayer env shows it.");
    const reads = method === "GET" && /^\/v1\/models(\/.+)?$/.test(path);
    if (!reads && !(method === "POST" && POSTS.has(path))) return refuse(request, answer, 404, `ZeroLayer has no ${method} ${path}.`);
    const encoding = request.headers["content-encoding"];
    if (encoding && encoding !== "identity") return refuse(request, answer, 415, "Send the request without compressing it, so that it can be masked.");
    const body = reads ? null : await readBody(request);
    if (!reads && !body) return refuse(request, answer, 413, "The request is larger than 4.5 MB.");

    const prepared = body && machine.prepare(body, path), headers = new Headers({ authorization: `Bearer ${apiKey}`, "user-agent": "zlayer" });
    if (body) headers.set("content-type", "application/json");
    for (const name of SENT) { const value = request.headers[name]; if (typeof value === "string") headers.set(name, value); }
    if (prepared) tally.add(prepared);
    if (prepared && !path.endsWith("/count_tokens")) tally.requests++;
    const gone = new AbortController();
    answer.on("close", () => { if (!answer.writableFinished) gone.abort(); });
    let response: Response;
    try {
      response = await send(apiUrl + path.slice(3), { method, headers, redirect: "error", signal: gone.signal, ...(prepared ? { body: prepared.body as Uint8Array<ArrayBuffer> } : {}) });
    } catch {
      return gone.signal.aborted ? undefined : refuse(request, answer, 502, `${new URL(apiUrl).host} could not be reached. Check your connection.`);
    }
    if (!reads) passed({ path, model: body && modelIn(body), status: response.status, masked: prepared?.masked ?? [] });
    await pass(answer, response, prepared?.answers ?? null);
  }

  const server = createServer((request, answer) => {
    handle(request, answer).catch(() => refuse(request, answer, 500, "The proxy failed on this request."));
  });
  await new Promise<void>((done, failed) => {
    server.once("error", (error: NodeJS.ErrnoException) => failed(error.code === "EADDRINUSE" ? new Error(`Port ${port} is taken. Choose another with --port.`) : error));
    server.listen(port, "127.0.0.1", done);
  });
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`, port, tally,
    close: () => new Promise(done => { server.close(() => done()); server.closeAllConnections(); }),
  };
}
