import { spawn } from "node:child_process";
import { LASTING_DIRECTORY } from "./lasting-directory.js";
import { fileURLToPath } from "node:url";

export function launchBackgroundNode(
  entry: URL,
  env: Readonly<Record<string, string | undefined>>,
): void {
  const path = fileURLToPath(entry);
  const child = spawn(process.execPath, [path], {
    cwd: LASTING_DIRECTORY,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...env },
  });
  child.on("error", () => {});
  child.unref();
}
