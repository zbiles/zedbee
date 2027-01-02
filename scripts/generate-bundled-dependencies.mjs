import { join } from "node:path";
import { buildBundledInventory } from "./packaging/bundled-inventory-builder.mjs";
import { BUNDLED_INVENTORY_PATH } from "./packaging/bundled-inventory.mjs";
import { writeJson } from "./shared/json-file.mjs";

// This is an explicit dependency-update step, never part of build or package
// checks. Review the resulting exact file inventory before accepting it.
const root = process.cwd();
const inventory = buildBundledInventory(root);
writeJson(join(root, BUNDLED_INVENTORY_PATH), inventory);
process.stdout.write(
  `Generated exact bundled file inventory (${inventory.packages.length} packages). Review before committing.\n`,
);
