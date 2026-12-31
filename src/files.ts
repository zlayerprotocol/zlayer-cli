import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The folder of the command line: $ZLAYER_HOME, else $XDG_CONFIG_HOME/zlayer, else ~/.config/zlayer. */
export const home = () => process.env.ZLAYER_HOME || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "zlayer");

export async function readJson<T>(name: string, missing: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(join(home(), name), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return missing;
    throw error;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${join(home(), name)} is not valid JSON. Correct it, or remove it and run zlayer login again.`);
  }
}

/** Writes a file that only this person can read. It is swapped in whole, so a crash never leaves half a file. */
export async function writeJson(name: string, value: unknown): Promise<void> {
  await mkdir(home(), { recursive: true, mode: 0o700 });
  const path = join(home(), name), draft = `${path}.${randomBytes(6).toString("hex")}`;
  try {
    const file = await open(draft, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(draft, path);
    await chmod(path, 0o600);
  } catch (error) {
    await rm(draft, { force: true });
    throw error;
  }
}
