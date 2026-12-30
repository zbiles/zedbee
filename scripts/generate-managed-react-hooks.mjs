import { generateManagedHooks } from "./build/managed-react-hooks.mjs";

const [operation, ...extra] = process.argv.slice(2);
if (!["--write", "--check"].includes(operation) || extra.length > 0)
  throw new Error("Usage: generate-managed-react-hooks.mjs --write|--check");
generateManagedHooks(process.cwd(), operation === "--write");
process.stdout.write("Managed Hooks artifacts verified.\n");
