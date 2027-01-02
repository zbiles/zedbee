import { readFileSync, writeFileSync } from "node:fs";
import { telemetryCatalogModule } from "./build/telemetry-catalog.mjs";

const target = new URL(
  "../src/features/telemetry/contract/finding-catalog.ts",
  import.meta.url,
);
const output = telemetryCatalogModule();
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== output)
    throw Error("Telemetry finding catalog is stale");
} else writeFileSync(target, output);
