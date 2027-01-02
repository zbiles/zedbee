import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * `package.json` points `#src` at the built files. Tests need the source,
 * except where a built file imports another one.
 */
const sourceImports: Plugin = {
  name: "source-imports",
  enforce: "pre",
  resolveId(id, importer) {
    if (!id.startsWith("#src/") || importer?.startsWith(folder("dist/")))
      return null;
    return this.resolve(folder(id.slice(1)), importer);
  },
};

export default defineConfig({
  plugins: [sourceImports],
  resolve: { alias: { "#test": folder("test") } },
  test: {
    environment: "node",
    env: { ZEDBEE_TELEMETRY_DISABLED: "1" },
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/setup.ts"],
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    // Deadlines belong to the whole run (scripts/run-with-deadline.mjs locally, the
    // Actions job in CI), not individual tests or setup/cleanup hooks.
    testTimeout: 0,
    hookTimeout: 0,
    ...(process.platform === "win32" ? { maxWorkers: 2 } : {}),
  },
});
