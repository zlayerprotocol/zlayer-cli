#!/bin/sh
# Installs the command zlayer, or brings it up to date:
#
#   curl -fsSL https://zlayer.run/install.sh | sh
#
# It downloads one file from the releases of github.com/zlayerprotocol/zlayer-cli, compares its checksum, unpacks it in
# ~/.local/share/zlayer and links the command in a folder of your PATH. It needs no password and installs nothing else.
# ZLAYER_VERSION=0.1.0 chooses a version other than the newest.
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "zlayer runs on Node.js 22.12 or newer, and there is no Node.js here yet. Get it from https://nodejs.org, then run this line again." >&2
  exit 1
fi
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)'; then
  echo "zlayer runs on Node.js 22.12 or newer, and this is $(node --version). Update it from https://nodejs.org, then run this line again." >&2
  exit 1
fi

node --input-type=module - <<'INSTALLER'
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const ARCHIVE = "zlayer-cli.tgz";
const stop = text => { console.error(text); process.exit(1); };
if (!["darwin", "linux"].includes(process.platform)) stop("This installs zlayer on macOS and Linux. On Windows, run it inside WSL.");

const releases = process.env.ZLAYER_RELEASES || "https://github.com/zlayerprotocol/zlayer-cli/releases";
const wanted = (process.env.ZLAYER_VERSION || "").replace(/^v/, "");
const source = wanted ? `${releases}/download/v${wanted}` : `${releases}/latest/download`;

async function download(name) {
  const address = `${source}/${name}`;
  try {
    const answer = await fetch(address, { signal: AbortSignal.timeout(60_000) });
    if (answer.ok) return Buffer.from(await answer.arrayBuffer());
    stop(answer.status === 404 && wanted ? `There is no version ${wanted}.` : `${address} answered ${answer.status}. Nothing was installed.`);
  } catch (error) {
    stop(`${address} could not be reached (${error.cause?.code ?? error.message}). Nothing was installed.`);
  }
}

const [archive, sums] = await Promise.all([download(ARCHIVE), download("SHA256SUMS")]);
const expected = sums.toString("utf8").split("\n").find(line => line.endsWith(`  ${ARCHIVE}`))?.slice(0, 64);
if (createHash("sha256").update(archive).digest("hex") !== expected) stop("The download does not match its checksum. Nothing was installed.");

// Everything in the archive lies in one folder that carries the version, so an update never touches the version before it.
const files = execFileSync("tar", ["-tzf", "-"], { input: archive, encoding: "utf8" }).split("\n").filter(Boolean);
const folder = files[0].split("/")[0];
if (!/^zlayer-\d+\.\d+\.\d+[\w.-]*$/.test(folder) || files.some(file => !file.startsWith(`${folder}/`) || file.split("/").includes(".."))) stop("The download is not a release of zlayer. Nothing was installed.");

const home = homedir(), share = join(process.env.XDG_DATA_HOME || join(home, ".local", "share"), "zlayer");
const usual = join(home, ".local", "bin"), path = (process.env.PATH || "").split(delimiter).filter(Boolean).map(entry => resolve(entry));
const writable = place => { try { accessSync(place, constants.W_OK); return true; } catch { return false; } };
const bin = path.includes(usual) ? usual : [join(home, "bin"), "/opt/homebrew/bin", "/usr/local/bin"].find(place => path.includes(place) && writable(place)) ?? usual;
const link = join(bin, "zlayer"), there = lstatSync(link, { throwIfNoEntry: false });
if (there && !(there.isSymbolicLink() && resolve(bin, readlinkSync(link)).startsWith(share + sep))) stop(`${link} is another program. Move it away, then run this line again. Nothing was installed.`);

mkdirSync(share, { recursive: true });
mkdirSync(bin, { recursive: true });
execFileSync("tar", ["-xzf", "-", "-C", share], { input: archive });
const command = join(share, folder, "dist", "cli.js"), draft = `${link}.${randomBytes(6).toString("hex")}`;
const version = execFileSync(process.execPath, [command, "--version"], { encoding: "utf8" }).trim();
// The new link takes the place of the old one in a single step.
symlinkSync(command, draft);
renameSync(draft, link);

const { Paint } = await import(pathToFileURL(join(share, folder, "dist", "paint.js")).href), paint = Paint.of(process.stdout);
const shell = basename(process.env.SHELL || ""), profile = { zsh: "~/.zshrc", bash: process.platform === "darwin" ? "~/.bash_profile" : "~/.bashrc" }[shell] ?? "~/.profile";
const reach = shell === "fish" ? `fish_add_path ${bin}` : `echo 'export PATH="${bin}:$PATH"' >> ${profile}`;
const first = path.map(place => join(place, "zlayer")).find(place => existsSync(place));
console.log(["",
  paint.tiles(9),
  "",
  `${paint.bold("zlayer")} ${paint.dim(version)} is installed.`,
  "",
  ...(path.includes(bin) ? [] : [`${bin} is not in your PATH yet. Add it, then open a new terminal:`, "", `  ${reach}`, ""]),
  ...(first && first !== link ? [`Another zlayer comes first in your PATH: ${first}`, ""] : []),
  "  zlayer login        sign in with a short code",
  "  zlayer run claude   open Claude Code on ZeroLayer",
  ""].join("\n"));
INSTALLER
