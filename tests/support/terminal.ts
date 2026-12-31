import { Paint } from "../../src/paint.js";
import type { Terminal } from "../../src/terminal.js";

type Answer = { status?: number; body: unknown; headers?: Record<string, string> } | Error;
export type Asked = { method: string; path: string; token: string | null; body: unknown };

/** A terminal that keeps what is written to it, and a console that answers from a list. No time passes in it. */
export function fakeTerminal(answers: Answer[] = [], { live = false, yes = true, secret = "", piped = "" } = {}) {
  const lines: string[] = [], warnings: string[] = [], asides: string[] = [], asked: Asked[] = [], slept: number[] = [], questions: string[] = [];
  const at: Terminal = {
    paint: new Paint(1), live,
    fetch: async (input, init) => {
      const request = new Request(input as string, init), text = await request.text();
      asked.push({ method: request.method, path: new URL(request.url).pathname, token: request.headers.get("authorization"), body: text ? JSON.parse(text) : undefined });
      const answer = answers.shift();
      if (!answer) throw new Error("The test has no more answers.");
      if (answer instanceof Error) throw answer;
      return new Response(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json", ...answer.headers } });
    },
    say: (line = "") => { lines.push(line); },
    rows: rows => { for (const row of rows) lines.push(row.join("  ")); },
    write: text => { lines.push(text); },
    warn: line => { warnings.push(line); },
    aside: draw => { asides.push(...draw(new Paint(1))); },
    sleep: async ms => { slept.push(ms); },
    light: async draw => { lines.push(...draw(2)); },
    wait: () => ({ say() {}, stop() {} }),
    openBrowser: async () => false,
    confirm: async question => { questions.push(question); return yes; },
    readSecret: async () => secret,
    readPiped: async () => piped,
  };
  return { at, lines, warnings, asides, asked, slept, questions, text: () => lines.join("\n") };
}
