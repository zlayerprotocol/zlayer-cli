import { findSensitive, type FindOptions, type MaskKind } from "./find.js";

/** The placeholder sent for the `n`th value of a kind, such as `[CARD_1]`. */
export const placeholderFor = (kind: MaskKind, n: number) => `[${kind.toUpperCase()}_${n}]`;

/**
 * Added to the system prompt of a request that holds placeholders. Without it some models refuse to write a
 * placeholder back, reading it as a secret they must not repeat; with it they put it where the value belongs. The text
 * is fixed, so a conversation keeps the same prompt prefix and prompt caching keeps working.
 */
export const MASK_NOTE =
  "Some values in this conversation were replaced on the user's machine before it was sent. [SECRET_n], [WALLET_n], [EMAIL_n], [PHONE_n], [CARD_n], [IBAN_n], [IP_n] and [TERM_n] (n is a number) each stand for one real secret, wallet address, email address, phone number, payment card number, IBAN, IP address, or word the user chose to hide, and the user's own client puts the real value back wherever you write the placeholder, including in tool calls and files. Where the value belongs, write the placeholder exactly as it appears; do not ask for the real value.";

/** A placeholder as it may already appear in a request, for example in a project's own tests. */
export const LITERAL_PLACEHOLDER = /\[(?:SECRET|WALLET|EMAIL|PHONE|CARD|IBAN|IP|TERM)_\d+\]/g;

/** One value replaced in a request: its placeholder and what kind of value it is. Never the value itself. */
export type Masked = { placeholder: string; kind: MaskKind; label: string };

/**
 * The values found in one request and the placeholder each is sent as. Numbers follow first appearance, so the same
 * request always gives the same placeholders, and a number already written literally in the request is skipped.
 */
export class Vault {
  readonly found: Masked[] = [];
  private readonly byValue = new Map<string, Masked & { value: string }>();
  private readonly counts: Record<MaskKind, number> = { secret: 0, wallet: 0, email: 0, phone: 0, card: 0, iban: 0, ip: 0, term: 0 };

  constructor(
    private readonly taken: ReadonlySet<string> = new Set(),
    private readonly find: FindOptions = {},
  ) {}

  /** Finds what `text` holds and gives each new value its placeholder. `decode` turns a match into the value. */
  collect(text: string, decode: (match: string) => string = match => match): void {
    for (const finding of findSensitive(text, this.find)) {
      const value = decode(text.slice(finding.start, finding.end));
      if (!value || this.byValue.has(value)) continue;
      let name: string;
      do name = placeholderFor(finding.kind, ++this.counts[finding.kind]);
      while (this.taken.has(name));
      const entry = { placeholder: name, kind: finding.kind, label: finding.label, value };
      this.byValue.set(value, entry);
      this.found.push({ placeholder: name, kind: finding.kind, label: finding.label });
    }
  }

  get entries(): { value: string; placeholder: string; kind: MaskKind }[] {
    return [...this.byValue.values()].map(({ value, placeholder, kind }) => ({ value, placeholder, kind }));
  }
}

const COUNT_WORDS: [MaskKind, string, string][] = [
  ["secret", "secret", "secrets"],
  ["wallet", "wallet", "wallets"],
  ["email", "email", "emails"],
  ["phone", "phone number", "phone numbers"],
  ["card", "card number", "card numbers"],
  ["iban", "IBAN", "IBANs"],
  ["ip", "IP address", "IP addresses"],
  ["term", "listed term", "listed terms"],
];

/** How many of each kind, for a log line: "2 secrets, 1 email". */
export function describeCounts(found: readonly Masked[]): string {
  const parts: string[] = [];
  for (const [kind, one, many] of COUNT_WORDS) {
    const count = found.filter(item => item.kind === kind).length;
    if (count) parts.push(`${count} ${count === 1 ? one : many}`);
  }
  return parts.join(", ");
}
