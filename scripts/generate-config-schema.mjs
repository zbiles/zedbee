import { readFile, writeFile } from "node:fs/promises";
import { serializeConfigJsonSchema } from "../dist/core/configuration/json-schema.js";

const target = new URL("../schema/zedbee.schema.json", import.meta.url);

async function main(mode) {
  if (mode !== "--write" && mode !== "--check")
    throw new Error("Expected --write or --check.");
  const generated = await serializeConfigJsonSchema();
  if (mode === "--write") {
    await writeFile(target, generated, "utf8");
    process.stdout.write("Configuration schema updated.\n");
    return;
  }
  if ((await readFile(target, "utf8").catch(() => "")) !== generated)
    throw new Error(
      "Configuration schema is stale; run npm run schema:generate.",
    );
  process.stdout.write("Configuration schema is current.\n");
}

main(process.argv[2]).catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Schema command failed."}\n`,
  );
  process.exitCode = 1;
});
