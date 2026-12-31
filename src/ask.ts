import { readFile } from "node:fs/promises";
import { ZeroLayer } from "zlayer-sdk";
import { LITERAL_PLACEHOLDER, Masker, describeCounts, type Masked } from "zlayer-sdk/mask";
import { apiKey, apiUrl, loadConfig } from "./config.js";
import { machineRules } from "./machine.js";
import { describeMasking, readMasking, type MaskFlags } from "./masking.js";
import { SETTLED, edgeAt, plain, printable, type Paint } from "./paint.js";
import type { Terminal } from "./terminal.js";

/** One question to a model, and a look at what masking does to a text. */

const kept = (masked: readonly Masked[]) => (paint: Paint) => ["", masked.length ? `${paint.tiles(masked.length)}  Masked before it was sent: ${describeCounts(masked)}.` : paint.state(SETTLED, "Nothing in it had to be masked.")];

/** The placeholders of a text in the colours of the edge, so that they are found at a glance. */
function lit(text: string, masked: readonly Masked[], paint: Paint): string {
  const places = new Map(masked.map(({ placeholder }, i) => [placeholder, i / Math.max(9, masked.length - 1)]));
  return text.replace(LITERAL_PLACEHOLDER, found => (places.has(found) ? paint.color(edgeAt(places.get(found)!), found) : found));
}

export async function ask(at: Terminal, words: readonly string[], { model = "auto", ...flags }: MaskFlags & { model?: string }): Promise<void> {
  const question = words.join(" ").trim(), piped = (await at.readPiped(question ? 3_000 : undefined)).trim(), content = [question, piped].filter(Boolean).join("\n\n");
  if (!content) throw new Error('Ask something, as in: zlayer ask "What does a Merkle proof show?"');
  const config = await loadConfig(), masking = await readMasking(flags);
  let masked: readonly Masked[] = [], last = "\n", answered = "";
  const client = new ZeroLayer({
    apiKey: apiKey(config), baseURL: apiUrl(config), fetch: (...request) => at.fetch(...request),
    mask: { kinds: masking.mask ? masking.kinds : [], terms: masking.terms, replace: machineRules(), onMask: found => { masked = found; } },
  });
  for await (const chunk of await client.chat.completions.create({ model, stream: true, messages: [{ role: "user", content }] })) {
    const text = printable(chunk.choices[0]?.delta.content ?? "");
    answered = chunk.model;
    if (text) { at.write(text); last = text; }
  }
  if (!last.endsWith("\n")) at.write("\n");
  at.aside(paint => [...(masking.mask ? kept(masked)(paint) : [""]), paint.dim(`Answered by ${plain(answered)}`)]);
}

/** Prints a text as it would leave this computer. Nothing is sent. */
export async function showMasked(at: Terminal, file: string | undefined, flags: MaskFlags): Promise<void> {
  const text = file ? await readFile(file, "utf8").catch(() => { throw new Error(`${file} could not be read.`); }) : await at.readPiped();
  if (!text) throw new Error("Give it a file, as in zlayer mask notes.txt, or pipe a text into it.");
  const masking = await readMasking(flags), masker = new Masker({ on: masking.mask, kinds: masking.kinds, terms: masking.terms, replace: machineRules() });
  const { body, masked } = masker.prepare({ messages: [{ role: "user", content: text }] }, "/chat/completions"), sent = (body.messages as { content: string }[]).at(-1)!.content;
  at.say(lit(sent.replace(/\n$/, ""), masked, at.paint));
  at.aside(paint => ["", masked.length ? `${paint.tiles(masked.length)}  ${masked.length} ${masked.length === 1 ? "value" : "values"} masked. Nothing was sent.` : paint.state(SETTLED, `Nothing to mask. Looked for ${describeMasking(masking)}.`)]);
}
