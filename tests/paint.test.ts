import { describe, expect, it } from "vitest";
import { Paint, SETTLED, wrapped } from "../src/paint.js";

const bare = (lines: string[]) => lines.map(line => line.replace(/\x1b\[[\d;]*m/g, ""));

describe("lines in a narrow terminal", () => {
  it("break between words, under the first word", () => {
    expect(wrapped("short", 20)).toEqual(["short"]);
    expect(wrapped("", 20)).toEqual([""]);
    expect(wrapped("room from them all", 10)).toEqual(["room from", "them all"]);
    expect(wrapped("  Masked: secrets, wallets, IP addresses", 20)).toEqual(["  Masked: secrets,", "  wallets, IP", "  addresses"]);
    expect(wrapped("a-word-longer-than-the-line and more", 10)).toEqual(["a-word-longer-than-the-line", "and more"]);
  });

  it("count what is seen, not the colour, and keep a tile with its word", () => {
    const paint = new Paint(24);
    expect(bare(wrapped(paint.state(SETTLED, `Claude Code with ${paint.bold("a/model")}`), 20))).toEqual(["■ Claude Code with", "  a/model"]);
    expect(wrapped(paint.dim("one two"), 7)).toEqual([paint.dim("one two")]);
  });
});
