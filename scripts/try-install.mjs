// Installs what `npm run bundle` made the way a person would, with install.sh, into empty home folders, and uses it there.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const release = fileURLToPath(new URL("../release", import.meta.url));
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

// The releases page: the newest version, that version by its number, and a copy that somebody has changed on the way.
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname, name = basename(path);
  if (!/^(\/changed)?\/(latest\/download|download\/v[\d.]+)\//.test(path) || (path.includes("/v") && !path.includes(`/v${version}/`))) return response.writeHead(404).end();
  const file = await readFile(join(release, name));
  response.end(path.startsWith("/changed") && name.endsWith(".tgz") ? Buffer.concat([file, Buffer.from("x")]) : file);
});
await new Promise(ready => server.listen(0, "127.0.0.1", ready));
const releases = `http://127.0.0.1:${server.address().port}`;

const run = (file, args, env, input = "") => new Promise(done => {
  const child = execFile(file, args, { env }, (error, out, err) => done({ code: error ? error.code : 0, out, err }));
  child.stdin.end(input);
});
/** A home folder with nothing in it but Node.js. `reached` says whether its own programs are in the PATH. */
async function person(reached) {
  const home = await mkdtemp(join(tmpdir(), "zlayer-install-")), tools = join(home, "tools"), bin = join(home, ".local", "bin");
  await mkdir(tools);
  await symlink(process.execPath, join(tools, "node"));
  const env = { HOME: home, SHELL: "/bin/zsh", PATH: [...(reached ? [bin] : []), tools, "/usr/bin", "/bin"].join(":"), ZLAYER_RELEASES: releases };
  return { env, bin, link: join(bin, "zlayer"), install: more => run("sh", [join(release, "install.sh")], { ...env, ...more }) };
}

const first = await person(true);
for (const more of [{}, { ZLAYER_VERSION: version }, { ZLAYER_VERSION: `v${version}` }]) {
  const { code, out, err } = await first.install(more);
  assert.equal(code, 0, err);
  assert.match(out, new RegExp(`zlayer ${version.replaceAll(".", "\\.")} is installed`));
  assert.doesNotMatch(out, /PATH/);
}
assert.deepEqual(await readdir(first.bin), ["zlayer"], "Installing again leaves nothing behind.");
assert.equal((await run("sh", ["-c", "zlayer --version"], first.env)).out.trim(), version);
const masked = await run("sh", ["-c", "zlayer mask"], first.env, "Ask sam@zlayer.run about 0x8b03ee41a9a731495677bda11a1c4690059b52a1\n");
assert.equal(masked.out.trim(), "Ask [EMAIL_1] about [WALLET_1]", masked.err);

const second = await person(false), told = await second.install();
assert.equal(told.code, 0, told.err);
assert.match(told.out, /is not in your PATH yet[\s\S]*>> ~\/\.zshrc/);
assert.equal((await run(second.link, ["--version"], second.env)).out.trim(), version);

const third = await person(true), changed = await third.install({ ZLAYER_RELEASES: `${releases}/changed` });
assert.equal(changed.code, 1);
assert.match(changed.err, /does not match its checksum/);
assert.equal((await third.install({ ZLAYER_VERSION: "9.9.9" })).err.trim(), "There is no version 9.9.9.");
assert.ok(!existsSync(third.link) && !existsSync(join(third.env.HOME, ".local")), "A refused download leaves nothing behind.");
await mkdir(third.bin, { recursive: true });
await writeFile(third.link, "another program");
assert.match((await third.install()).err, /is another program/);
assert.equal(await readFile(third.link, "utf8"), "another program");

server.close();
console.log(`install.sh works on ${process.platform} with Node.js ${process.versions.node}: a first install, an update, a chosen version, a home folder outside the PATH, a changed download, a missing version and another program of the same name.`);
