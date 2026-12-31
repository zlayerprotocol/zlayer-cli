import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { PENDING, Paint, table, wrapped } from "./paint.js";

/** What a command may do with the world around it. Tests bring one of their own. */
export type Terminal = {
  paint: Paint;
  fetch: typeof fetch;
  /** Whether a person sits at it, who can be asked something. */
  live: boolean;
  /** One line of the answer, indented by two where a person reads it. */
  say(line?: string): void;
  rows(rows: string[][]): void;
  /** Part of the answer as it is, without a line end of its own. */
  write(text: string): void;
  /** Something the person should know, kept out of the answer. */
  warn(line: string): void;
  /** What happens beside the answer. Nothing where no person reads it. */
  aside(lines: (paint: Paint) => string[]): void;
  sleep(ms: number): Promise<void>;
  /** Draws lines while `share` goes from 0 to 1, or at once where nothing can be drawn twice. */
  light(lines: (share: number) => string[]): Promise<void>;
  /** A line that shows that something is awaited, until it is stopped. */
  wait(text: string, until: number): { say(text: string): void; stop(): void };
  openBrowser(url: string): Promise<boolean>;
  confirm(question: string): Promise<boolean>;
  readSecret(question: string): Promise<string>;
  /** What was piped in, or nothing. With `patience` it gives up on a pipe that stays silent for so many milliseconds. */
  readPiped(patience?: number): Promise<string>;
};

const HIDE = "\x1b[?25l", SHOW = "\x1b[?25h", CLEAR = "\r\x1b[2K";
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const { stdin, stdout, stderr } = process;

/** Starts a program without waiting for it. False when it does not exist. */
const start = (command: string, args: string[]) => new Promise<boolean>(done => {
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.once("error", () => done(false));
  child.once("spawn", () => { child.unref(); done(true); });
});

async function openBrowser(url: string): Promise<boolean> {
  // Over SSH, or on a Linux without a screen, a browser would open where nobody sees it.
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return false;
  if (process.platform === "darwin") return start("open", [url]);
  if (process.platform === "win32") return start("rundll32", ["url.dll,FileProtocolHandler", url]);
  return process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? start("xdg-open", [url]) : false;
}

/** Reads from the keyboard without showing it, or all of stdin when that is not a keyboard. */
async function readSecret(question: string): Promise<string> {
  if (!stdin.isTTY) {
    let text = "";
    for await (const chunk of stdin) text += String(chunk);
    return text;
  }
  stderr.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  try {
    return await new Promise((done, stopped) => {
      let typed = "";
      stdin.on("data", (chunk: Buffer) => {
        for (const letter of chunk.toString("utf8")) {
          if (letter === "\r" || letter === "\n") return done(typed);
          if (letter === "\x03") return stopped(new Error("Stopped."));
          typed = letter === "\x7f" ? typed.slice(0, -1) : typed + letter;
        }
      });
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stdin.removeAllListeners("data");
    stderr.write("\n");
  }
}

async function readPiped(patience?: number): Promise<string> {
  if (stdin.isTTY) return "";
  let text = "", timer: NodeJS.Timeout | undefined;
  stdin.setEncoding("utf8");
  if (patience) timer = setTimeout(() => stdin.destroy(), patience);
  try {
    for await (const chunk of stdin) { clearTimeout(timer); text += String(chunk); }
  } catch {
    // Destroyed above: nobody writes to it.
  }
  clearTimeout(timer);
  return text;
}

export function terminal(): Terminal {
  const live = Boolean(stdin.isTTY && stdout.isTTY), paint = Paint.of(stdout), moves = stdout.isTTY && paint.depth > 1, inset = stdout.isTTY ? "  " : "";
  const say = (line = "") => { stdout.write(`${line && inset}${line.replaceAll("\n", `\n${inset}`)}\n`); };
  return {
    paint, live, say, openBrowser: url => (live ? openBrowser(url) : Promise.resolve(false)), readSecret, readPiped, sleep: pause,
    write: text => { stdout.write(text); },
    aside: lines => { if (stderr.isTTY) stderr.write(lines(Paint.of(stderr)).flatMap(line => wrapped(line, (stderr.columns || 80) - 3)).map(line => `${line && "  "}${line}\n`).join("")); },
    fetch: (...request) => fetch(...request),
    rows: rows => { for (const line of table(rows.map(([name = "", ...rest]) => [paint.dim(name), ...rest]))) say(line); },
    warn: line => { stderr.write(`${inset}${Paint.of(stderr).state(PENDING, line)}\n`); },
    async light(lines) {
      const draw = (share: number) => lines(share).map(line => `${line && inset}${line}`);
      if (!moves) return void stdout.write(`${draw(1).join("\n")}\n`);
      const steps = 14, height = lines(0).length;
      stdout.write(HIDE);
      for (let i = 1; i <= steps; i++) {
        if (i > 1) stdout.write(`\x1b[${height}A`);
        stdout.write(`${draw(i === steps ? 2 : i / steps).join("\n")}\n`);
        if (i < steps) await pause(32);
      }
      stdout.write(SHOW);
    },
    wait(text, until) {
      if (!moves) {
        say(`${text}...`);
        return { say: next => say(`${next}...`), stop() {} };
      }
      let tick = 0, shown = text;
      const draw = () => {
        const left = Math.max(0, Math.round((until - Date.now()) / 1000)), clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
        stdout.write(`${CLEAR}${inset}${paint.waiting(tick++)}   ${shown}  ${paint.dim(clock)}`);
      };
      const stopped = () => { stop(); say("Stopped. Nothing was created."); process.exit(130); };
      const stop = () => { clearInterval(timer); process.off("SIGINT", stopped); stdout.write(CLEAR + SHOW); };
      stdout.write(HIDE);
      draw();
      const timer = setInterval(draw, 90);
      process.once("SIGINT", stopped);
      return { say: next => { shown = next; }, stop };
    },
    async confirm(question) {
      const lines = createInterface({ input: stdin, output: stdout });
      try {
        return /^y(es)?$/i.test((await lines.question(`${inset}${question}`)).trim());
      } finally {
        lines.close();
      }
    },
  };
}
