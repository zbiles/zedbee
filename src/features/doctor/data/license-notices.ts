import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Whether this installation still ships its third-party license text. */
export async function noticesArePresent(): Promise<boolean> {
  const noticesPath = fileURLToPath(
    new URL("../../../../THIRD_PARTY_NOTICES.md", import.meta.url),
  );
  return (await readFile(noticesPath, "utf8")).trim().length > 0;
}
