import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PATTERN_KINDS, describeCounts, type Answers, type Masked, type PatternKind } from "zlayer-sdk/mask";
import { home } from "./files.js";
import { parseTerms } from "./machine.js";

/** What a command is told about masking: --no-mask, --keep and --terms, and the words the person keeps in a file. */
export type MaskFlags = { mask?: boolean; keep?: string; terms?: string };
export type Masking = { mask: boolean; kinds: PatternKind[]; terms: string[] };

const names: Record<PatternKind, string> = {
  secret: "secrets", wallet: "wallets", email: "emails", phone: "phone numbers", card: "card numbers", iban: "IBANs", ip: "IP addresses",
};
/** The words that are always hidden, one to a line, when the person made this file. */
export const wordsFile = () => join(home(), "words.txt");

async function wordsIn(path: string, needed: boolean): Promise<string[]> {
  try {
    return parseTerms(await readFile(path, "utf8"));
  } catch (error) {
    if (!needed && (error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`The words in ${path} could not be read.`);
  }
}

export async function readMasking({ mask = true, keep = "", terms }: MaskFlags): Promise<Masking> {
  const kept = keep.split(",").map(kind => kind.trim()).filter(Boolean);
  for (const kind of kept) if (!(PATTERN_KINDS as readonly string[]).includes(kind)) throw new Error(`--keep takes ${PATTERN_KINDS.join(", ")}, with commas between them.`);
  const words = mask ? [...(await wordsIn(wordsFile(), false)), ...(terms ? await wordsIn(terms, true) : [])] : [];
  return { mask, kinds: PATTERN_KINDS.filter(kind => !kept.includes(kind)), terms: [...new Set(words)] };
}

export function describeMasking({ mask, kinds, terms }: Masking): string {
  if (!mask) return "off";
  const parts = kinds.map(kind => names[kind]);
  if (terms.length) parts.push(terms.length === 1 ? "1 word of yours" : `${terms.length} words of yours`);
  return parts.join(", ") || "nothing";
}

/**
 * Counts what was masked, each value once however often it was sent. It keeps a fingerprint of a value under a key that
 * is forgotten with it, and never the value.
 */
export class Tally {
  requests = 0;
  private readonly key = randomBytes(32);
  private readonly seen = new Map<string, Masked>();

  add({ masked, answers }: { masked: readonly Masked[]; answers: Answers }) {
    for (const one of masked) this.seen.set(createHmac("sha256", this.key).update(answers.answer(one.placeholder)).digest("base64"), one);
  }
  get values(): number { return this.seen.size; }
  /** "2 secrets, 1 email", or nothing. */
  describe(): string { return describeCounts([...this.seen.values()]); }
}
