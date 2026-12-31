import { APIConnectionError, APIError, APITimeoutError, APIUserAbortError, InvalidKeyFormatError, ZeroLayerError } from "./errors.js";
import { parseKey } from "./key.js";
import { Masker, type MaskOptions, type PreparedRequest } from "./mask/index.js";
import { Stream } from "./streaming.js";
import type {
  ChatCompletion, ChatCompletionChunk, ChatCompletionCreateParams, ChatCompletionCreateParamsNonStreaming, ChatCompletionCreateParamsStreaming,
  Message, MessageCreateParams, MessageCreateParamsNonStreaming, MessageCreateParamsStreaming, MessageStreamEvent, Model, ModelList,
  Response as ApiResponse, ResponseCreateParams, ResponseCreateParamsNonStreaming, ResponseCreateParamsStreaming, ResponseStreamEvent,
} from "./types.js";

export const DEFAULT_BASE_URL = "https://api.zlayer.run/v1";
/** The version of the Messages format that is sent with /v1/messages requests. */
export const ANTHROPIC_VERSION = "2023-06-01";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type ClientOptions = {
  /** A zlk_ key from space.zlayer.run. Defaults to the ZLAYER_API_KEY environment variable. */
  apiKey?: string;
  /** Defaults to ZLAYER_API_URL, else https://api.zlayer.run/v1. */
  baseURL?: string;
  /**
   * Put numbered placeholders in the place of secrets, wallets, email addresses, phone, card and account numbers, public
   * IP addresses and words you list, before a request leaves this machine, and put the values back in the answer. Off by
   * default. `true` finds every kind by pattern. Pass options to choose kinds or to list words.
   */
  mask?: boolean | MaskOptions;
  /** A fetch to use in place of the global one. */
  fetch?: FetchLike;
  /** How many times to retry a request that failed in a way a retry can fix. Default 2. */
  maxRetries?: number;
  /** Milliseconds to wait for an answer (for a stream, for its first byte) before giving up. Default 600000. */
  timeout?: number;
  /** Headers sent with every request. */
  defaultHeaders?: Record<string, string>;
};

export type RequestOptions = {
  signal?: AbortSignal;
  timeout?: number;
  maxRetries?: number;
  /** Sent as Idempotency-Key, the same on every retry. A fresh one is made for each POST when left out. */
  idempotencyKey?: string;
  headers?: Record<string, string>;
  /** Masking for this request: `false` turns it off, `true` turns it on, and options change the fields they name in the client's setting. */
  mask?: boolean | MaskOptions;
};

type Mask = { masker: Masker; options: MaskOptions };
const maskWith = (options: MaskOptions): Mask => ({ masker: new Masker(options), options });

const env = (name: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name] || undefined;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const TIMEOUT = Symbol("timeout");

/** Statuses a retry can fix. 402 is never retried: it needs credit or a higher limit, not another attempt. */
const retryable = (status: number, code: string | null) => (status === 409 ? code === "request_in_progress" : [408, 429, 500, 502, 503, 504].includes(status));

/** The longest Retry-After the client waits for by itself. A longer one is handed back to the caller as the error. */
const MAX_RETRY_AFTER_MS = 60_000;

/**
 * How long to wait before the next attempt: Retry-After in seconds or as an HTTP date, else exponential backoff with
 * jitter. Null when Retry-After asks for more than a minute: retrying sooner would only fail again, so the error goes
 * back to the caller, with the header, to wait or give up.
 */
function retryDelay(headers: Headers | null, attempt: number): number | null {
  const header = headers?.get("retry-after");
  if (header) {
    const seconds = Number(header), ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(ms)) return ms > MAX_RETRY_AFTER_MS ? null : Math.max(0, ms);
  }
  return Math.min(500 * 2 ** attempt, 8_000) * (1 - Math.random() * 0.25);
}

function validBaseUrl(value: string): string {
  if (!URL.canParse(value)) throw new ZeroLayerError(`The base URL ${JSON.stringify(value)} is not a URL.`);
  const url = new URL(value);
  // The key travels in a header, so plain http is for a server on this machine only.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new ZeroLayerError("The base URL must use https.");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/** A list that can be awaited whole or iterated item by item with `for await`. */
export class ListPromise<Item, List extends { data: Item[] }> implements PromiseLike<List>, AsyncIterable<Item> {
  private promise: Promise<List> | null = null;

  constructor(private readonly load: () => Promise<List>) {}

  then<A = List, B = never>(onfulfilled?: ((value: List) => A | PromiseLike<A>) | null, onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
    this.promise ??= this.load();
    return this.promise.then(onfulfilled, onrejected);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Item> {
    yield* (await this).data;
  }
}

/**
 * The client of the ZeroLayer API: Chat Completions and Responses in the OpenAI format, Messages in the Anthropic
 * format, and the list of models.
 *
 * ```ts
 * const client = new ZeroLayer({ mask: true }); // reads ZLAYER_API_KEY
 * const answer = await client.chat.completions.create({ model: "auto", messages: [{ role: "user", content: "Hi" }] });
 * ```
 */
export class ZeroLayer {
  readonly baseURL: string;
  readonly maxRetries: number;
  readonly timeout: number;
  private readonly apiKey: string;
  private readonly fetcher: FetchLike;
  private readonly defaultHeaders: Record<string, string>;
  private readonly mask: Mask | null;

  constructor(options: ClientOptions = {}) {
    this.baseURL = validBaseUrl(options.baseURL ?? env("ZLAYER_API_URL") ?? DEFAULT_BASE_URL);
    this.maxRetries = options.maxRetries ?? 2;
    this.timeout = options.timeout ?? 600_000;
    this.defaultHeaders = options.defaultHeaders ?? {};
    this.mask = options.mask ? maskWith(options.mask === true ? {} : options.mask) : null;
    const key = options.apiKey ?? env("ZLAYER_API_KEY");
    if (!key) throw new ZeroLayerError("No API key. Pass apiKey or set ZLAYER_API_KEY. Keys are made at space.zlayer.run.");
    const parsed = parseKey(key);
    if (!parsed.ok) throw new InvalidKeyFormatError(parsed.reason);
    this.apiKey = parsed.key;
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  }

  readonly models = {
    /** The models this key may call. Await it for the list, or iterate it with `for await`. */
    list: (options?: RequestOptions): ListPromise<Model, ModelList> => new ListPromise(() => this.json<ModelList>("GET", "/models", undefined, options)),
    /** One model by its ID, such as `anthropic/claude-opus-5`. */
    retrieve: (id: string, options?: RequestOptions): Promise<Model> => this.json<Model>("GET", `/models/${id.split("/").map(encodeURIComponent).join("/")}`, undefined, options),
  };

  readonly chat = {
    completions: {
      /** Chat Completions, the format most tools speak. */
      create: ((params: ChatCompletionCreateParams, options?: RequestOptions) => this.post("/chat/completions", params, options)) as {
        (params: ChatCompletionCreateParamsStreaming, options?: RequestOptions): Promise<Stream<ChatCompletionChunk>>;
        (params: ChatCompletionCreateParamsNonStreaming, options?: RequestOptions): Promise<ChatCompletion>;
        (params: ChatCompletionCreateParams, options?: RequestOptions): Promise<ChatCompletion | Stream<ChatCompletionChunk>>;
      },
    },
  };

  readonly messages = {
    /** Messages, the format of the Anthropic SDK and of Claude Code. */
    create: ((params: MessageCreateParams, options: RequestOptions = {}) =>
      this.post("/messages", params, { ...options, headers: { "anthropic-version": ANTHROPIC_VERSION, ...options.headers } })) as {
      (params: MessageCreateParamsStreaming, options?: RequestOptions): Promise<Stream<MessageStreamEvent>>;
      (params: MessageCreateParamsNonStreaming, options?: RequestOptions): Promise<Message>;
      (params: MessageCreateParams, options?: RequestOptions): Promise<Message | Stream<MessageStreamEvent>>;
    },
  };

  readonly responses = {
    /** Responses, the newer format of the OpenAI SDK and of Codex. Nothing is stored: send the whole conversation each time. */
    create: ((params: ResponseCreateParams, options?: RequestOptions) => this.post("/responses", params, options)) as {
      (params: ResponseCreateParamsStreaming, options?: RequestOptions): Promise<Stream<ResponseStreamEvent>>;
      (params: ResponseCreateParamsNonStreaming, options?: RequestOptions): Promise<ApiResponse>;
      (params: ResponseCreateParams, options?: RequestOptions): Promise<ApiResponse | Stream<ResponseStreamEvent>>;
    },
  };

  private post(path: string, params: { stream?: boolean | null }, options?: RequestOptions): Promise<unknown> {
    return params.stream ? this.stream(path, params, options) : this.json("POST", path, params, options);
  }

  /** The request as it should be sent, when masking is on for it: placeholders in the body, and what puts values back. */
  private masked(path: string, body: unknown, setting: RequestOptions["mask"]): PreparedRequest | null {
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    // Options for one request change only the fields they name. The rest come from the client's.
    const mask = setting === false ? null : setting === undefined ? this.mask : setting === true ? this.mask ?? maskWith({}) : maskWith({ ...this.mask?.options, ...setting });
    if (!mask) return null;
    const prepared = mask.masker.prepare(body as Record<string, unknown>, path);
    if (prepared.masked.length) mask.options.onMask?.(prepared.masked, { path });
    return prepared;
  }

  private async json<T>(method: "GET" | "POST", path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    const prepared = this.masked(path, body, options.mask);
    const { response, timedOut, done } = await this.send(method, path, prepared ? prepared.body : body, options);
    try {
      const text = await response.text();
      let parsed: T;
      try {
        parsed = JSON.parse(text) as T;
      } catch {
        throw new APIError(response.status, undefined, `The API answered HTTP ${response.status} with a body that is not JSON.`, response.headers);
      }
      return prepared ? prepared.answers.restore(parsed) : parsed;
    } catch (error) {
      if (error instanceof ZeroLayerError) throw error;
      if (options.signal?.aborted) throw new APIUserAbortError();
      if (timedOut()) throw new APITimeoutError(options.timeout ?? this.timeout);
      throw new APIConnectionError("The connection broke while reading the answer.", { cause: error });
    } finally {
      done();
    }
  }

  private async stream<Event>(path: string, body: unknown, options: RequestOptions = {}): Promise<Stream<Event>> {
    const prepared = this.masked(path, body, options.mask);
    const { response, controller, done } = await this.send("POST", path, prepared ? prepared.body : body, options);
    // The timeout covers the wait for the first byte. A stream may then run as long as the model writes.
    done();
    options.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    if (!prepared || prepared.answers.empty || !response.body) return new Stream<Event>(response, controller);
    // Placeholders go back to values as the events arrive, also when one is cut across two events.
    const restored = new Response(prepared.answers.stream(response.body), { status: response.status, statusText: response.statusText, headers: response.headers });
    return new Stream<Event>(restored, controller);
  }

  /** Sends one request, retrying what a retry can fix. Resolves with a successful response and throws an APIError otherwise. */
  private async send(method: "GET" | "POST", path: string, body: unknown, options: RequestOptions) {
    const maxRetries = options.maxRetries ?? this.maxRetries, timeout = options.timeout ?? this.timeout;
    const headers = new Headers({ accept: "application/json", ...this.defaultHeaders, ...options.headers });
    headers.set("authorization", `Bearer ${this.apiKey}`);
    if (method === "POST") {
      headers.set("content-type", "application/json");
      headers.set("idempotency-key", options.idempotencyKey ?? `sdk_${crypto.randomUUID()}`);
    }
    const encoded = body === undefined ? undefined : JSON.stringify(body);

    for (let attempt = 0; ; attempt++) {
      if (options.signal?.aborted) throw new APIUserAbortError();
      const controller = new AbortController(), onAbort = () => controller.abort();
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(TIMEOUT), timeout);
      const done = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const timedOut = () => controller.signal.reason === TIMEOUT;

      let response: Response;
      try {
        // A redirect could carry the key and the prompt to another host.
        response = await this.fetcher(this.baseURL + path, { method, headers, body: encoded, redirect: "error", signal: controller.signal });
      } catch (error) {
        done();
        if (options.signal?.aborted) throw new APIUserAbortError();
        if (attempt < maxRetries) {
          await sleep(retryDelay(null, attempt) ?? 0);
          continue;
        }
        throw timedOut() ? new APITimeoutError(timeout) : new APIConnectionError(undefined, { cause: error });
      }
      if (response.ok) return { response, controller, timedOut, done };

      const text = await response.text().catch(() => "");
      done();
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { /* An error page of something in between. The status says enough. */ }
      const error = APIError.from(response.status, parsed, response.headers), delay = retryDelay(response.headers, attempt);
      if (attempt >= maxRetries || !retryable(response.status, error.code) || delay === null) throw error;
      await sleep(delay);
    }
  }
}
