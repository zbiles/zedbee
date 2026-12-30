import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packPreview } from "./packaging/preview-package.mjs";

const [beta, destination, ...extra] = process.argv.slice(2);
if (!beta || !destination || extra.length > 0)
  throw new Error(
    "Usage: node scripts/pack-preview.mjs <beta-version> <existing-output-directory>",
  );
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
process.stdout.write(`${packPreview({ root, beta, destination })}\n`);
