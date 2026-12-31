import { homedir, hostname } from "node:os";
import { posix, win32 } from "node:path";
import { Masker, type Answers, type Masked, type PatternKind, type Replacement } from "zlayer-sdk/mask";

/**
 * Takes what points at this computer out of requests, and puts it back in the answers, so tools that work with whole
 * paths keep working.
 *
 * Replaced both ways: the home folder (`/Users/alice` is sent as `/Users/user`), the same folder in the form Claude Code
 * uses for its project folders (`-Users-alice-app`), and the name of the computer (sent as `this-computer`). Left out:
 * the identifiers some tools put in the body (`metadata.user_id`, `user` and `safety_identifier`). The replacement is
 * fixed text, so the same request always becomes the same bytes and prompt caching keeps working.
 *
 * Secrets, personal details and listed words become numbered placeholders for each request, through zlayer-sdk/mask.
 *
 * Not touched: the username outside of paths, names nobody listed, and everything else no pattern finds.
 */

export const HOST_PLACEHOLDER = "this-computer";
const PLACEHOLDER_USER = "user";

/** Characters that continue a part of a path, an encoded project folder or the name of a computer. */
const PATH_NEXT = "[A-Za-z0-9_\\-]", ENCODED_NEXT = "[A-Za-z0-9]", HOST_EDGE = "[A-Za-z0-9\\-]";
const encodeFolder = (path: string) => path.replace(/[^a-zA-Z0-9]/g, "-");

export type MachineDetails = { home?: string; host?: string; platform?: NodeJS.Platform };
export type MachineOptions = {
  /** Whether private data becomes placeholders. Default true. */
  mask?: boolean;
  /** Words to hide as written, such as names of clients or projects. */
  terms?: readonly string[];
  /** The kinds to find by pattern. Default: all. */
  kinds?: readonly PatternKind[];
};
/** A request as it will be sent, with what puts its details back in its answer. */
export type Prepared = { body: Uint8Array; answers: Answers; masked: Masked[] };

/** The replacements for this computer: its home folder and its name. */
export function machineRules({ home = homedir(), host = hostname(), platform = process.platform }: MachineDetails = {}): Replacement[] {
  const paths = platform === "win32" ? win32 : posix, user = paths.basename(home), rules: Replacement[] = [];
  if (home.length > 3 && user && user !== PLACEHOLDER_USER) {
    const placeholder = paths.join(paths.dirname(home), PLACEHOLDER_USER), slashes = (path: string) => path.replace(/\\/g, "/");
    rules.push({ from: home, to: placeholder, after: PATH_NEXT });
    if (platform === "win32") rules.push({ from: slashes(home), to: slashes(placeholder), after: PATH_NEXT });
    rules.push({ from: encodeFolder(home), to: encodeFolder(placeholder), after: ENCODED_NEXT });
  }
  for (const name of new Set([host, host.replace(/\.local$/i, "")])) {
    if (name.length >= 4 && name.toLowerCase() !== "localhost" && name !== HOST_PLACEHOLDER) rules.push({ from: name, to: HOST_PLACEHOLDER, before: HOST_EDGE, after: HOST_EDGE });
  }
  return rules;
}

export class Machine {
  private readonly masker: Masker;

  constructor(details: MachineDetails = {}, { mask = true, terms, kinds }: MachineOptions = {}) {
    this.masker = new Masker({ on: mask, terms, kinds, replace: machineRules(details) });
  }

  /**
   * The body as it should be sent, and what puts its details back in its answer. `path` is the path of the API the body
   * goes to. What is not a JSON object goes as it is.
   */
  prepare(body: Uint8Array, path?: string): Prepared {
    const unchanged: Prepared = { body, answers: this.masker.answers, masked: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return unchanged;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return unchanged;
    // Identifiers go first, so a value in them that is never sent gets no placeholder.
    const prepared = this.masker.prepare(withoutIdentifiers(parsed as Record<string, unknown>), path), after = JSON.stringify(prepared.body);
    return { body: after === JSON.stringify(parsed) ? body : new TextEncoder().encode(after), answers: prepared.answers, masked: prepared.masked };
  }
}

function withoutIdentifiers({ user: _user, safety_identifier: _safety, metadata, ...body }: Record<string, unknown>): Record<string, unknown> {
  if (metadata === undefined) return body;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || !("user_id" in metadata)) return { ...body, metadata };
  const { user_id: _id, ...rest } = metadata as Record<string, unknown>;
  return Object.keys(rest).length ? { ...body, metadata: rest } : body;
}

/** The words in a file: one word or phrase to a line. Empty lines and lines that start with # are skipped. */
export const parseTerms = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
