import { fileURLToPath } from "node:url";
import { DEFAULT_FORMATTING_SETTINGS } from "../../../../../src/core/configuration/checks/formatting.js";

export const workerEntry = fileURLToPath(
  new URL("./fixtures/worker.mjs", import.meta.url),
);

export const request = (mode: string) => ({
  version: 1 as const,
  checkId: "formatting" as const,
  operation: "format-working-source" as const,
  input: {
    file: "a.js",
    source: JSON.stringify({ mode }),
    settings: DEFAULT_FORMATTING_SETTINGS,
  },
});
