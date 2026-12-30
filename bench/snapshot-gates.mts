import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { jsonText } from "../scripts/shared/json-file.mjs";
import type * as MatrixGate from "./snapshot/matrix-gate.mjs";
import type * as PrimaryGate from "./snapshot/primary-gate.mjs";
import { loadModule } from "./support/load-module.mjs";

const { assessSnapshotMatrixCell } = await loadModule<typeof MatrixGate>(
  import.meta.url,
  "./snapshot/matrix-gate.mts",
);
const { assessSnapshotPreparation } = await loadModule<typeof PrimaryGate>(
  import.meta.url,
  "./snapshot/primary-gate.mts",
);

const path = resolve(process.argv[2] ?? "");
const assess = process.argv.includes("--matrix")
  ? assessSnapshotMatrixCell
  : assessSnapshotPreparation;
const result = assess(JSON.parse(await readFile(path, "utf8")));
await writeFile(`${path}.gates.json`, jsonText(result));
process.stdout.write(jsonText(result));
if (!result.passed) process.exitCode = 1;
