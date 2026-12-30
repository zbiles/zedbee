import { configurationTextLines } from "../domain/configuration-presentation.js";
import { displayRepositoryPath } from "../../../shared/display-text.js";
import { terminalText } from "../../../shared/ui/text/style.js";
import type { ChecksCommandResult } from "../domain/contract.js";

export function renderText(
  result: ChecksCommandResult,
  color: boolean,
): string {
  return `${result.checks
    .map((check) => {
      const targets =
        check.targets.length === 0 ? "none" : check.targets.join(", ");
      const configurationLines = configurationTextLines(
        check.configuration,
        check.id === "formatting" ? "settings." : undefined,
      )
        .map((line) => `  ${line}`)
        .join("\n");
      const header = terminalText(check.id, "primary", color);
      const body = [
        terminalText(`  ${check.description}`, "secondary", color),
        terminalText(`  Limitation: ${check.limitation}`, "secondary", color),
        terminalText(
          `  [${check.severity}/${check.timing}] ${check.applicability}; ${check.executionClass}; targets: ${targets}; engine: ${check.engine.name} ${check.engine.version} (${check.engine.license}); network: ${check.network}`,
          "secondary",
          color,
        ),
        ...(check.effectiveEngines !== undefined &&
        check.effectiveEngines.length > 1
          ? check.effectiveEngines.map((engine) =>
              terminalText(
                `  Engine scope ${engine.projectRoot}: ${engine.name} ${engine.version} (${engine.license})`,
                "secondary",
                color,
              ),
            )
          : []),
        ...configurationLines
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => terminalText(line, "secondary", color)),
        ...(check.automaticFix === undefined
          ? []
          : [
              terminalText(
                `  Automatic fix: ${check.automaticFix}`,
                "secondary",
                color,
              ),
            ]),
        ...(check.uncoveredPaths?.length
          ? [
              terminalText(
                `  Uncovered paths: ${check.uncoveredPaths.join(", ")}`,
                "reason",
                color,
              ),
            ]
          : []),
        ...(check.unownedPaths?.length
          ? [
              terminalText(
                `  Skipped without project owner: ${check.unownedPaths.map(displayRepositoryPath).join(", ")}`,
                "reason",
                color,
              ),
            ]
          : []),
        ...(check.reason === undefined
          ? []
          : [terminalText(`  Reason: ${check.reason}`, "reason", color)]),
      ];
      return [header, ...body].join("\n");
    })
    .join("\n\n")}\n`;
}
