/**
 * Request and response types of version 1 of the ZeroLayer API. Every request type accepts more fields than it lists, so
 * new ones work before this package names them. docs.zlayer.run/api/overview describes every field.
 */

type Extra = { [field: string]: unknown };

// Models

export type ModelCapability = "tools" | "vision" | "reasoning" | "structured_output" | "pdf_input" | "audio_input" | "video_input" | "parallel_tool_calls";

/** Listed prices in US dollars per million tokens. A price the model does not have is left out. */
export type ModelPricing = {
  currency: "USD";
  unit: "per_million_tokens";
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
  /** The prices of a request whose input is longer than `above_input_tokens`, for all of its tokens. */
  long_context?: { above_input_tokens: number; input: number; output: number; cache_read?: number; cache_write?: number };
};

export type Model = {
  /** The ID to pass as `model`, in the form `provider/model`. */
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  name?: string;
  /** Null where it is not known. So are the other fields that may be null. */
  context_length?: number | null;
  max_output_tokens?: number | null;
  pricing?: ModelPricing;
  capabilities?: ModelCapability[];
  reasoning_efforts?: string[];
  /** Whether the weights of the model are published. */
  open_weights?: boolean | null;
  /** The day it is withdrawn, as YYYY-MM-DD, once one is announced. */
  retirement_date?: string | null;
  /** What sets it apart from its maker's own: "uncensored", "roleplay", or "tee" for one that runs in an enclave. */
  tags?: string[];
};

export type ModelList = { object: "list"; data: Model[] };

// Chat Completions (OpenAI format)

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } }
  | ({ type: string } & Extra);

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type ChatMessage =
  | ({ role: "system" | "developer"; content: string | ChatContentPart[]; name?: string } & Extra)
  | ({ role: "user"; content: string | ChatContentPart[]; name?: string } & Extra)
  | ({ role: "assistant"; content?: string | ChatContentPart[] | null; tool_calls?: ToolCall[]; reasoning?: string } & Extra)
  | ({ role: "tool"; content: string | ChatContentPart[]; tool_call_id: string } & Extra);

export type ChatTool = { type: "function"; function: { name: string; description?: string; parameters?: Record<string, unknown>; strict?: boolean } };

export type ChatCompletionCreateParams = {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  max_completion_tokens?: number;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  tools?: ChatTool[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  response_format?: { type: "text" | "json_object" } | { type: "json_schema"; json_schema: { name: string; schema?: Record<string, unknown>; strict?: boolean } };
  reasoning_effort?: string;
  stop?: string | string[];
  temperature?: number;
  top_p?: number;
} & Extra;

export type ChatCompletionCreateParamsStreaming = ChatCompletionCreateParams & { stream: true };
export type ChatCompletionCreateParamsNonStreaming = ChatCompletionCreateParams & { stream?: false | null };

export type CompletionUsage = { prompt_tokens: number; completion_tokens: number; total_tokens: number } & Extra;

export type ChatCompletion = {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: {
    index: number;
    message: { role: "assistant"; content: string | null; reasoning?: string; tool_calls?: ToolCall[] } & Extra;
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter";
  }[];
  usage: CompletionUsage;
} & Extra;

export type ChatCompletionChunk = {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: {
    index: number;
    delta: {
      role?: "assistant";
      content?: string | null;
      reasoning?: string;
      tool_calls?: { index: number; id?: string; type?: "function"; function?: { name?: string; arguments?: string } }[];
    } & Extra;
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
  }[];
  usage?: CompletionUsage | null;
} & Extra;

// Messages (Anthropic format)

export type MessageParam = { role: "user" | "assistant"; content: string | ({ type: string } & Extra)[] } & Extra;

export type MessageTool = { name: string; description?: string; input_schema: Record<string, unknown> } & Extra;

export type MessageCreateParams = {
  model: string;
  max_tokens: number;
  messages: MessageParam[];
  system?: string | ({ type: string } & Extra)[];
  stream?: boolean;
  tools?: MessageTool[];
  tool_choice?: { type: "auto" | "any" | "none" } | { type: "tool"; name: string } | Extra;
  thinking?: Extra;
  stop_sequences?: string[];
  temperature?: number;
  top_p?: number;
  top_k?: number;
} & Extra;

export type MessageCreateParamsStreaming = MessageCreateParams & { stream: true };
export type MessageCreateParamsNonStreaming = MessageCreateParams & { stream?: false | null };

export type ContentBlock =
  | ({ type: "text"; text: string } & Extra)
  | ({ type: "tool_use"; id: string; name: string; input: unknown } & Extra)
  | ({ type: "thinking"; thinking: string; signature?: string } & Extra)
  | ({ type: string } & Extra);

export type Message = {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: ContentBlock[];
  stop_reason: string | null;
  stop_sequence?: string | null;
  usage: { input_tokens: number; output_tokens: number } & Extra;
} & Extra;

/** One event of a streamed message, in the order the format gives them. */
export type MessageStreamEvent =
  | { type: "message_start"; message: Message }
  | { type: "content_block_start"; index: number; content_block: ContentBlock }
  | {
      type: "content_block_delta";
      index: number;
      delta:
        | { type: "text_delta"; text: string }
        | { type: "input_json_delta"; partial_json: string }
        | { type: "thinking_delta"; thinking: string }
        | { type: "signature_delta"; signature: string };
    }
  | { type: "content_block_stop"; index: number }
  | { type: "message_delta"; delta: { stop_reason: string | null; stop_sequence?: string | null }; usage: Message["usage"] }
  | { type: "message_stop" }
  | { type: "ping" };

export type MessageCountTokensParams = {
  model: string;
  messages: MessageParam[];
  system?: string | ({ type: string } & Extra)[];
  tools?: MessageTool[];
} & Extra;

export type MessageTokensCount = { input_tokens: number };

// Responses (OpenAI format)

export type ResponseCreateParams = {
  model: string;
  input: string | Extra[];
  instructions?: string;
  max_output_tokens?: number;
  stream?: boolean;
  tools?: ({ type: "function" | "custom" | "local_shell" } & Extra)[];
  tool_choice?: unknown;
  parallel_tool_calls?: boolean;
  text?: { format?: Extra; verbosity?: string };
  reasoning?: { effort?: string; summary?: string };
  include?: "reasoning.encrypted_content"[];
  truncation?: string;
  prompt_cache_key?: string;
  /** ZeroLayer does not store responses: false or left out. */
  store?: false;
  temperature?: number;
  top_p?: number;
} & Extra;

export type ResponseCreateParamsStreaming = ResponseCreateParams & { stream: true };
export type ResponseCreateParamsNonStreaming = ResponseCreateParams & { stream?: false | null };

export type Response = {
  id: string;
  object: "response";
  created_at: number;
  model: string;
  status: string;
  output: Extra[];
  usage: { input_tokens: number; output_tokens: number; total_tokens: number } & Extra;
} & Extra;

/** Parts of a streamed response that arrive a piece at a time. */
type ResponsePiece =
  | "output_text" | "refusal" | "reasoning_text" | "reasoning_summary_text" | "function_call_arguments" | "custom_tool_call_input";

/** One event of a streamed response. */
export type ResponseStreamEvent = { sequence_number: number } & (
  | ({ type: `response.${ResponsePiece}.delta`; item_id: string; output_index: number; delta: string } & Extra)
  | ({ type: `response.${ResponsePiece}.done`; item_id: string; output_index: number } & Extra)
  | { type: "response.created" | "response.queued" | "response.in_progress" | "response.completed" | "response.incomplete"; response: Response }
  | { type: "response.output_item.added" | "response.output_item.done"; output_index: number; item: { type: string } & Extra }
  | ({ type: `response.${"content_part" | "reasoning_summary_part"}.${"added" | "done"}` | "response.output_text.annotation.added"; item_id: string; output_index: number } & Extra)
);
