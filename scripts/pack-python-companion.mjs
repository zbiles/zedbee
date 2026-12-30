#!/usr/bin/env node
// Offline release preparation: inputs are the official Ruff release archives.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packPythonCompanion } from "./packaging/python-companion.mjs";

const [source, output] = process.argv.slice(2);
if (!source || !output)
  throw new Error(
    "Usage: node scripts/pack-python-companion.mjs <official-archives-directory> <output-directory>",
  );
packPythonCompanion({
  root: resolve(fileURLToPath(new URL("..", import.meta.url))),
  source: resolve(source),
  output: resolve(output),
});
