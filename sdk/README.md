# zlayer-sdk

TypeScript client for the ZeroLayer API. It speaks three formats, streams, retries what a retry can fix, and can mask private values on your own machine before a request leaves it. It has no dependencies.

It is part of each [release](https://github.com/zlayerprotocol/zlayer-cli/releases) and not on npm yet. Save its file in your project and install it from there:

```bash
curl -fsSLO https://github.com/zlayerprotocol/zlayer-cli/releases/download/v0.1.0/zlayer-sdk-0.1.0.tgz
npm install ./zlayer-sdk-0.1.0.tgz
```

Needs Node.js 20.12 or newer, and a key from [space.zlayer.run](https://space.zlayer.run) in `ZLAYER_API_KEY`.

```ts
import ZeroLayer from "zlayer-sdk";

const client = new ZeroLayer({ mask: true });

const answer = await client.chat.completions.create({
  model: "auto",
  messages: [{ role: "user", content: "Tell sam@zlayer.run that the invoice is paid." }],
});
console.log(answer.choices[0]?.message.content);
```

The model is asked to tell `[EMAIL_1]`. Your program gets the answer with the address back in it.

## Formats

| Call | Format |
| --- | --- |
| `client.chat.completions.create` | Chat Completions of OpenAI |
| `client.responses.create` | Responses of OpenAI. Nothing is stored, so send the whole conversation each time |
| `client.messages.create` | Messages of Anthropic |
| `client.models.list`, `client.models.retrieve` | The models your key may call, with their prices |

A provider may offer a model in one format and not in another. Such a request fails and costs nothing, and `client.chat.completions` is the one to fall back on.

With `stream: true` a call returns the events one by one:

```ts
const stream = await client.messages.create({
  model: "anthropic/claude-sonnet-5.6",
  max_tokens: 1024,
  stream: true,
  messages: [{ role: "user", content: "Name three uses of a Merkle tree." }],
});

for await (const event of stream) {
  if (event.type === "content_block_delta" && event.delta.type === "text_delta") process.stdout.write(event.delta.text);
}
```

## Masking

Masking is off until you ask for it. `mask: true` finds secrets, EVM wallets, email addresses, phone numbers with a country code, card numbers, IBANs and public IP addresses by their form. Choose the kinds, or add words of your own:

```ts
const client = new ZeroLayer({
  mask: {
    kinds: ["secret", "email", "phone"],
    terms: ["Northwind", "Project Heron"],
    onMask: masked => console.log(masked.map(({ placeholder, label }) => `${placeholder} ${label}`)),
  },
});
```

`onMask` gets the placeholders and never the values. One request can have a setting of its own, as in `create(params, { mask: false })`. A name that you did not list, a street address and the content of pictures and PDF files are sent as written.

To use masking with another client, take it alone:

```ts
import { Masker } from "zlayer-sdk/mask";

const masker = new Masker({ terms: ["Northwind"] });
const { body, masked, answers } = masker.prepare({ messages: [{ role: "user", content: "Ask sam@zlayer.run" }] }, "/chat/completions");
```

Send `body`, then give the parsed answer to `answers.restore`, or the bytes of a stream to `answers.stream`.

## Errors

A request that the API refuses throws an `APIError` with its `status`, `code`, `message` and `requestId`. The class says what happened: `AuthenticationError`, `PaymentRequiredError`, `RateLimitError` and so on.

```ts
import { PaymentRequiredError } from "zlayer-sdk";

try {
  await client.chat.completions.create({ model: "auto", messages: [{ role: "user", content: "Hello" }] });
} catch (error) {
  if (error instanceof PaymentRequiredError) console.error("Add credit or raise a limit.", error.requestId);
  else throw error;
}
```

Requests that fail on the way, at a rate limit or on the side of the server are tried again twice, with the same `Idempotency-Key`. `maxRetries` and `timeout` change that for the client or for one request.

The documentation is at [docs.zlayer.run](https://docs.zlayer.run).
