// Puts in release/ what a release consists of: the command with the SDK inside it, the SDK on its own, the installer and
// their checksums. The command needs no package from anywhere, so installing it asks no registry for anything.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)), release = join(root, "release");
const json = async path => JSON.parse(await readFile(join(root, path), "utf8"));
// Without this, tar on macOS adds a second file for the attributes of each file.
const env = { ...process.env, COPYFILE_DISABLE: "1" };

const command = await json("package.json"), sdk = await json("sdk/package.json");
if (command.version !== sdk.version || command.dependencies["zlayer-sdk"] !== sdk.version) throw new Error("The command and the SDK are released together, so their versions must be the same.");

const folder = `zlayer-${command.version}`, staging = await mkdtemp(join(tmpdir(), "zlayer-bundle-")), into = join(staging, folder);
const inside = join(into, "node_modules", "zlayer-sdk");
await mkdir(inside, { recursive: true });
await mkdir(release, { recursive: true });
for (const name of ["dist", "README.md", "LICENSE"]) await cp(join(root, name), join(into, name), { recursive: true });
for (const name of ["dist", "README.md", "LICENSE", "package.json"]) await cp(join(root, "sdk", name), join(inside, name), { recursive: true });

const { workspaces: _workspaces, scripts: _scripts, devDependencies: _tools, files: _files, ...manifest } = command;
await writeFile(join(into, "package.json"), `${JSON.stringify({ ...manifest, bundleDependencies: ["zlayer-sdk"] }, null, 2)}\n`);

execFileSync("tar", ["-czf", join(release, "zlayer-cli.tgz"), "-C", staging, folder], { env });
execFileSync("npm", ["pack", "--workspace", "zlayer-sdk", "--pack-destination", release, "--silent"], { cwd: root, env });
await cp(join(root, "install.sh"), join(release, "install.sh"));

const names = ["zlayer-cli.tgz", `zlayer-sdk-${sdk.version}.tgz`, "install.sh"], lines = [];
for (const name of names) lines.push(`${createHash("sha256").update(await readFile(join(release, name))).digest("hex")}  ${name}`);
await writeFile(join(release, "SHA256SUMS"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
