import { join } from "node:path";
import { buildVendoredInventory } from "./packaging/vendored-inventory-builder.mjs";
import { VENDORED_INVENTORY_PATH } from "./packaging/vendored-inventory.mjs";
import { writeJson } from "./shared/json-file.mjs";

const root = process.cwd();
const inventory = buildVendoredInventory(root);
writeJson(join(root, VENDORED_INVENTORY_PATH), inventory);
process.stdout.write(
  `Reviewed vendor inventory generated (${inventory.packages.length} packages).\n`,
);
