import type { InitProposal } from "#src/features/init/contract/types.js";

export type FormattingDetection = InitProposal["formattingDetection"];

export function detectionLines(
  detection: FormattingDetection,
): readonly string[] {
  if (detection === undefined || detection.length === 0) {
    return [
      "No project Prettier setup detected; Zedbee keeps its managed formatter.",
    ];
  }
  return detection.map((entry) => {
    const location =
      entry.projectRoot === "." ? "repository root" : entry.projectRoot;
    const description =
      entry.status === "missing"
        ? `Prettier setup detected in ${location}, but no installation was found`
        : `Detected Prettier${entry.version === undefined ? "" : ` ${entry.version}`} in ${location} (${entry.status})`;
    return `${description}.${entry.executableConfig ? " Executable configuration detected." : ""}`;
  });
}
