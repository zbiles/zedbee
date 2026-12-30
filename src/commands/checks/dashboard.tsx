import { displayRepositoryPath } from "../../shared/display-text.js";
import { Box, Text } from "ink";
import {
  configurationOverrideLine,
  configurationSummary,
  configurationValueLine,
} from "../../checks/contract/configuration-presentation.js";
import type { CheckDescription } from "../../checks/contract/description.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
  BrandedCommandPanel,
  BrandedCommandPanelRule,
} from "../../terminal/branded-command-frame.js";
import { renderStaticInk } from "../../terminal/render-static.js";
import { colorProp, ZEDBEE_THEME } from "../../terminal/theme.js";

function severityTone(severity: string): string {
  if (severity === "error") return ZEDBEE_THEME.failure;
  if (severity === "warn") return ZEDBEE_THEME.warning;
  return ZEDBEE_THEME.muted;
}

function CheckEntry({
  check,
  color,
}: {
  readonly check: CheckDescription;
  readonly color: boolean;
}) {
  const applicable = check.applicability === "applicable";
  const incomplete = check.applicability === "incomplete";
  const applicabilityTone = incomplete
    ? ZEDBEE_THEME.warning
    : applicable
      ? ZEDBEE_THEME.pass
      : ZEDBEE_THEME.muted;
  const targets =
    check.targets.length === 0 ? "none" : check.targets.join(", ");
  const customizedValues = Object.entries(check.configuration.values).filter(
    ([, value]) => value.customized,
  );
  const effectiveSettings =
    check.id === "formatting"
      ? Object.entries(check.configuration.values).filter(([key]) =>
          key.startsWith("settings."),
        )
      : [];

  return (
    <Box flexDirection="column" paddingX={2}>
      <Box>
        <Text bold {...colorProp(color, ZEDBEE_THEME.primary)}>
          {check.id}
        </Text>
        <Box flexGrow={1} minWidth={1} />
        <Text bold {...colorProp(color, applicabilityTone)}>
          {incomplete
            ? "● INCOMPLETE"
            : applicable
              ? "● APPLICABLE"
              : "○ NOT APPLICABLE"}
        </Text>
        <Text> </Text>
        <Text bold {...colorProp(color, severityTone(check.severity))}>
          SEVERITY: {check.severity.toUpperCase()}
        </Text>
      </Box>
      <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
        {check.description}
      </Text>
      <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
        Engine: {check.engine.name} {check.engine.version} (
        {check.engine.license})
      </Text>
      {check.effectiveEngines !== undefined && check.effectiveEngines.length > 1
        ? check.effectiveEngines.map((engine) => (
            <Text
              key={`${engine.kind}:${engine.projectRoot}`}
              wrap="wrap"
              {...colorProp(color, ZEDBEE_THEME.secondary)}
            >
              Engine scope {engine.projectRoot}: {engine.name} {engine.version}{" "}
              ({engine.license})
            </Text>
          ))
        : null}
      <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
        Targets: {targets} · Timing: {check.timing} · Cost:{" "}
        {check.executionClass}
      </Text>
      {check.unownedPaths?.length ? (
        <Text>
          Skipped without project owner:{" "}
          {check.unownedPaths.map(displayRepositoryPath).join(", ")}
        </Text>
      ) : null}
      {check.uncoveredPaths?.length ? (
        <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.warning)}>
          Uncovered paths: {check.uncoveredPaths.join(", ")}
        </Text>
      ) : null}
      <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
        Network: {check.network}
      </Text>
      <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
        {configurationSummary(check.configuration)}
      </Text>
      {check.id === "formatting" ? <Text> </Text> : null}
      {check.id === "formatting" ? (
        <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
          Effective settings:
        </Text>
      ) : null}
      {effectiveSettings.map(([key, value]) => (
        <Text
          key={key}
          wrap="wrap"
          {...colorProp(
            color,
            value.source === "repository"
              ? ZEDBEE_THEME.warning
              : ZEDBEE_THEME.secondary,
          )}
        >
          {configurationValueLine(key.slice("settings.".length), value)}
        </Text>
      ))}
      {check.id === "formatting"
        ? null
        : customizedValues.map(([key, value]) => (
            <Text
              key={key}
              wrap="wrap"
              {...colorProp(color, ZEDBEE_THEME.warning)}
            >
              {configurationValueLine(key, value)}
            </Text>
          ))}
      {check.configuration.overrides.map((override, index) => (
        <Text
          key={`${index}:${override.files.join("|")}:${Object.keys(
            override.values,
          ).join("|")}`}
          wrap="wrap"
          {...colorProp(color, ZEDBEE_THEME.secondary)}
        >
          {configurationOverrideLine(
            override.files,
            override.values,
            override.excludeFiles,
          )}
        </Text>
      ))}
      {check.automaticFix === undefined ? null : (
        <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
          Automatic fix: {check.automaticFix}
        </Text>
      )}
      <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.muted)}>
        Limitation: {check.limitation}
      </Text>
      {check.reason === undefined ? null : (
        <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.warning)}>
          Reason: {check.reason}
        </Text>
      )}
    </Box>
  );
}

function ChecksPanel({
  checks,
  width,
  color,
}: {
  readonly checks: readonly CheckDescription[];
  readonly width: number;
  readonly color: boolean;
}) {
  return (
    <BrandedCommandPanel title="CHECKS" width={width} color={color}>
      {checks.map((check, index) => (
        <Box key={check.id} flexDirection="column">
          <CheckEntry check={check} color={color} />
          {index < checks.length - 1 ? (
            <BrandedCommandPanelRule width={width} color={color} />
          ) : null}
        </Box>
      ))}
      <Text> </Text>
    </BrandedCommandPanel>
  );
}

export function ChecksDashboard({
  checks,
  width,
  color,
}: {
  readonly checks: readonly CheckDescription[];
  readonly width: number;
  readonly color: boolean;
}) {
  return (
    <BrandedCommandFrame width={width} color={color}>
      <ChecksPanel
        checks={checks}
        width={brandedCommandContentWidth(width)}
        color={color}
      />
    </BrandedCommandFrame>
  );
}

export async function runInkChecks(
  checks: readonly CheckDescription[],
  options: { readonly width: number; readonly color: boolean },
): Promise<void> {
  await renderStaticInk(<ChecksDashboard checks={checks} {...options} />, {
    width: options.width,
  });
}
