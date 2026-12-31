import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // The tests run on the source of the SDK, so they never pass on an old build of it.
  resolve: { alias: [{ find: /^zlayer-sdk\/mask$/, replacement: source("./sdk/src/mask/index.ts") }, { find: /^zlayer-sdk$/, replacement: source("./sdk/src/index.ts") }] },
  test: { include: ["tests/**/*.test.ts"] },
});
