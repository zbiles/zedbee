import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  generateThirdPartyNotices,
  NOTICES_FILE,
} from "./licensing/license-artifacts.mjs";

const root = process.cwd();
await writeFile(
  resolve(root, NOTICES_FILE),
  await generateThirdPartyNotices(root),
);
console.log("Generated third-party notices.");
