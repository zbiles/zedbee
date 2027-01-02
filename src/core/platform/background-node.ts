import { spawn } from "node:child_process";
import type { EnvironmentVariables } from "../../shared/settings/environment.js";
import { lastingProcessOptions } from "./lasting-process.js";
import { fileURLToPath } from "node:url";

export function launchBackgroundNode(
  entry: URL,
  env: EnvironmentVariables,
): void {
  const path = fileURLToPath(entry);
  const child = spawn(process.execPath, [path], {
    ...lastingProcessOptions(env),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}
