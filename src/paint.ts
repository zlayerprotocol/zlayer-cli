/**
 * How the command line looks: the lit square tiles of ZeroLayer, in the colours of its edge. Colour is only ever added
 * to what the text already says, and falls away where the output is not a terminal or NO_COLOR is set.
 */
type Rgb = readonly [red: number, green: number, blue: number];

/** The part of the edge that can be read on a dark and on a light ground. */
const EDGE: readonly Rgb[] = [[255, 174, 80], [254, 122, 128], [254, 86, 166], [203, 151, 187]];
export const SETTLED: Rgb = [111, 211, 163], PENDING: Rgb = [255, 174, 80], FAILED: Rgb = [255, 107, 94];

/** The colour at a place along the edge, from 0 to 1. */
export function edgeAt(place: number): Rgb {
  const at = Math.min(0.9999, Math.max(0, place)) * (EDGE.length - 1), i = Math.floor(at), share = at - i, from = EDGE[i]!, to = EDGE[i + 1]!;
  return [0, 1, 2].map(k => Math.round(from[k]! + (to[k]! - from[k]!) * share)) as unknown as Rgb;
}

/** Tile letters on a grid of four by five, row by row, as the console draws them. */
const LETTERS: Record<string, string> = {
  B: "###.#..####.#..####.", C: ".####...#...#....###", D: "###.#..##..##..####.", F: "#####...###.#...#...", G: ".####...#.###..#.###",
  H: "#..##..######..##..#", J: "..##...#...##..#.##.", K: "#..##.#.##..#.#.#..#", L: "#...#...#...#...####", M: "#..##########..##..#",
  N: "#..###.##.###..##..#", P: "###.#..####.#...#...", Q: ".##.#..##..##.##.###", R: "###.#..####.#.#.#..#", S: ".####....##....####.",
  T: "####.##..##..##..##.", V: "#..##..##..#.##..##.", W: "#..##..##########..#", X: "#..##..#.##.#..##..#", Z: "####...#.##.#...####",
};
const COLUMNS = 19, TILE = "■";

export class Paint {
  /** `depth` is the number of bits a terminal has for a colour: 1 for none, 4, 8 or 24. */
  constructor(readonly depth: number) {}
  static of(stream: NodeJS.WriteStream) { return new Paint(stream.isTTY ? stream.getColorDepth() : 1); }

  private wrap(open: string, close: string, text: string) { return this.depth > 1 ? `\x1b[${open}m${text}\x1b[${close}m` : text; }
  bold(text: string) { return this.wrap("1", "22", text); }
  dim(text: string) { return this.wrap("2", "22", text); }
  color([red, green, blue]: Rgb, text: string) {
    if (this.depth >= 24) return this.wrap(`38;2;${red};${green};${blue}`, "39", text);
    // Six steps for each colour in the palette of 256. Below that, colour would no longer be that of the edge.
    if (this.depth >= 8) return this.wrap(`38;5;${16 + 36 * Math.round(red / 51) + 6 * Math.round(green / 51) + Math.round(blue / 51)}`, "39", text);
    return text;
  }
  /** A state is a small tile beside its word. */
  state(color: Rgb, text: string) { return `${this.color(color, TILE)} ${text}`; }

  /**
   * A code like BCDF-GHJK in lit tiles, four letters to a line, the way the console shows it. With `share` below 1 only a
   * part of the tiles is lit, roughly from the left.
   */
  code(code: string, share = 1): string[] {
    return code.split("-").flatMap((part, line) => [
      ...(line ? [""] : []),
      ...Array.from({ length: 5 }, (_, row) => [...part].map((letter, place) => Array.from({ length: 4 }, (_, column) => {
        const x = place * 5 + column, order = (x / COLUMNS) * 0.6 + (((x * 7 + row * 13 + line * 5) % 10) / 10) * 0.3;
        const on = LETTERS[letter]?.[row * 4 + column] === "#" && share > order;
        return on ? this.color(edgeAt((x + (line * 5 + row)) / (COLUMNS + 9)), TILE) : this.dim("·");
      }).join(" ")).join("   ")),
    ]);
  }

  /** A row of lit tiles, one for each of something, along the edge. */
  tiles(count: number, most = 32): string {
    const shown = Math.min(count, most);
    return Array.from({ length: shown }, (_, i) => this.color(edgeAt(i / Math.max(9, shown - 1)), TILE)).join(" ");
  }

  /** Tiles through which a light runs, for as long as something is awaited. */
  waiting(tick: number, count = 9): string {
    return Array.from({ length: count }, (_, i) => {
      const behind = (tick - i + count * 100) % (count + 3);
      return behind < 5 ? this.color(edgeAt(behind / 5), TILE) : this.dim("·");
    }).join(" ");
  }
}

/** Text from elsewhere, without anything that could steer a terminal or turn the direction of the text. */
export const plain = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").slice(0, 200);

/** An answer as it may be written to a terminal: every line kept, without what could steer it. */
export const printable = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

/** The width of a text as it is seen: colour takes no room. */
const seen = (text: string) => [...text.replace(/\x1b\[[\d;]*m/g, "")].length;

/** A line broken between words so that it fits, with its further parts under the first word. */
export function wrapped(line: string, width: number): string[] {
  const inset = " ".repeat(/^(?:■ )? */.exec(line.replace(/\x1b\[[\d;]*m/g, ""))![0].length), lines: string[] = [];
  let current = "";
  for (const word of line.split(/(?<=\S)(?<!■(?:\x1b\[[\d;]*m)?) (?=\S)/)) {
    if (current && seen(current) + 1 + seen(word) > width) { lines.push(current); current = inset + word; }
    else current = current ? `${current} ${word}` : word;
  }
  return [...lines, current];
}

/** Rows in columns as wide as their longest cell. Cells may carry colour, so their width is that of what is seen. */
export function table(rows: string[][], gap = 3): string[] {
  const widths = rows.reduce<number[]>((all, row) => row.map((cell, i) => Math.max(all[i] ?? 0, seen(cell))), []);
  return rows.map(row => row.map((cell, i) => (i === row.length - 1 ? cell : cell + " ".repeat(widths[i]! - seen(cell) + gap))).join("").trimEnd());
}

const NANOS = 1_000_000_000n;
/** Nanodollars as dollars, cut to cents and never rounded up. Less than a cent keeps its digits. */
export function usd(nanos: bigint): string {
  const amount = nanos < 0n ? -nanos : nanos, fraction = (amount % NANOS).toString().padStart(9, "0");
  const digits = amount > 0n && amount < 10_000_000n ? fraction.replace(/0+$/, "") : fraction.slice(0, 2);
  return `${nanos < 0n ? "-" : ""}$${(amount / NANOS).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${digits}`;
}

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const date = (iso: string) => day.format(new Date(iso));
