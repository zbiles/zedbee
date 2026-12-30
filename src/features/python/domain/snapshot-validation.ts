import { isAbsolute } from "node:path";
import { LIMITS } from "../../../shared/settings/limits.js";
import { incompletePythonAnalysis } from "../contract/analysis-error.js";
import type {
  PythonSnapshotFile,
  PythonSnapshotOptions,
} from "./snapshot-contract.js";

function isValidFile(file: PythonSnapshotFile): boolean {
  return (
    Buffer.byteLength(file.text, "utf8") <= LIMITS.python.fileBytes &&
    Buffer.byteLength(file.path, "utf8") <= 512 &&
    file.path !== "" &&
    !file.path.includes("\\") &&
    !isAbsolute(file.path) &&
    !file.path.split("/").some((p) => !p || p === "." || p === "..") &&
    /\.pyi?$/u.test(file.path)
  );
}

export function validatePythonSnapshot(options: PythonSnapshotOptions): void {
  const timeoutMs = options.timeoutMs ?? LIMITS.python.runMs;
  if (
    !isAbsolute(options.executable) ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  )
    throw incompletePythonAnalysis();
  if (options.files.length > 1000) throw incompletePythonAnalysis();
  const seen = new Set<string>();
  for (const file of options.files) {
    if (!isValidFile(file) || seen.has(file.path))
      throw new Error("Invalid Python snapshot path.");
    seen.add(file.path);
  }
}
