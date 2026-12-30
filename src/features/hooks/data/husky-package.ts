import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function huskyPackageRoot(): string {
  return dirname(fileURLToPath(import.meta.resolve("husky")));
}

let bundledRuntime: Promise<string> | undefined;

/** Only bundled stock runtime bytes establish verified dispatch. */
export function bundledHuskyRuntime(): Promise<string> {
  bundledRuntime ??= readFile(join(huskyPackageRoot(), "husky"), "utf8").catch(
    (error: unknown) => {
      bundledRuntime = undefined;
      throw error;
    },
  );
  return bundledRuntime;
}

export function bundledHuskyLicense(): Promise<string> {
  return readFile(join(huskyPackageRoot(), "LICENSE"), "utf8");
}
