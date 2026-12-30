import type { ReactNode } from "react";
import { Box, Text } from "ink";
import {
  configurationOverrideLine,
  configurationSummary,
  configurationValueLine,
} from "../domain/configuration-presentation.js";
import type { CheckDescription } from "../../../core/checks/contract/description.js";
import { displayRepositoryPath } from "../../../shared/display-text.js";
import type { ThemeTone } from "../../../shared/ui/theme.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import {
  applicabilityDisplay,
  customizedValues,
  formattingSettings,
  severityTone,
} from "../state/check-entry.js";

interface EntryProps {
  readonly check: CheckDescription;
  readonly color: boolean;
}

function Detail({
  tone = "secondary",
  color,
  children,
}: {
  readonly tone?: ThemeTone;
  readonly color: boolean;
  readonly children: ReactNode;
}) {
  return (
    <TonedText tone={tone} color={color}>
      {children}
    </TonedText>
  );
}

function EntryHeading({ check, color }: EntryProps) {
  const applicability = applicabilityDisplay(check.applicability);
  return (
    <Box>
      <TonedText bold tone="primary" color={color}>
        {check.id}
      </TonedText>
      <Box flexGrow={1} minWidth={1} />
      <TonedText bold tone={applicability.tone} color={color}>
        {applicability.label}
      </TonedText>
      <Text> </Text>
      <TonedText bold tone={severityTone(check.severity)} color={color}>
        SEVERITY: {check.severity.toUpperCase()}
      </TonedText>
    </Box>
  );
}

function EngineLines({ check, color }: EntryProps) {
  const { engine, effectiveEngines = [] } = check;
  return (
    <>
      <Detail color={color}>
        Engine: {engine.name} {engine.version} ({engine.license})
      </Detail>
      {effectiveEngines.length > 1
        ? effectiveEngines.map((scoped) => (
            <Detail key={`${scoped.kind}:${scoped.projectRoot}`} color={color}>
              Engine scope {scoped.projectRoot}: {scoped.name} {scoped.version}{" "}
              ({scoped.license})
            </Detail>
          ))
        : null}
    </>
  );
}

function CoverageLines({ check, color }: EntryProps) {
  const targets =
    check.targets.length === 0 ? "none" : check.targets.join(", ");
  return (
    <>
      <Detail color={color}>
        Targets: {targets} · Timing: {check.timing} · Cost:{" "}
        {check.executionClass}
      </Detail>
      {check.unownedPaths?.length ? (
        <Text>
          Skipped without project owner:{" "}
          {check.unownedPaths.map(displayRepositoryPath).join(", ")}
        </Text>
      ) : null}
      {check.uncoveredPaths?.length ? (
        <Detail tone="warning" color={color}>
          Uncovered paths: {check.uncoveredPaths.join(", ")}
        </Detail>
      ) : null}
      <Detail color={color}>Network: {check.network}</Detail>
    </>
  );
}

/** Every formatting setting, whether or not the repository changed it. */
function FormattingSettings({ check, color }: EntryProps) {
  return (
    <>
      <Text> </Text>
      <Detail color={color}>Effective settings:</Detail>
      {formattingSettings(check).map(({ key, name, value }) => (
        <Detail
          key={key}
          tone={value.source === "repository" ? "warning" : "secondary"}
          color={color}
        >
          {configurationValueLine(name, value)}
        </Detail>
      ))}
    </>
  );
}

function CustomizedValues({ check, color }: EntryProps) {
  return customizedValues(check).map(([key, value]) => (
    <Detail key={key} tone="warning" color={color}>
      {configurationValueLine(key, value)}
    </Detail>
  ));
}

function ConfigurationLines({ check, color }: EntryProps) {
  const { configuration } = check;
  return (
    <>
      <Detail color={color}>{configurationSummary(configuration)}</Detail>
      {check.id === "formatting" ? (
        <FormattingSettings check={check} color={color} />
      ) : (
        <CustomizedValues check={check} color={color} />
      )}
      {configuration.overrides.map(({ files, values, excludeFiles }, index) => (
        <Detail
          key={`${index}:${files.join("|")}:${Object.keys(values).join("|")}`}
          color={color}
        >
          {configurationOverrideLine(files, values, excludeFiles)}
        </Detail>
      ))}
    </>
  );
}

export function CheckEntry({ check, color }: EntryProps) {
  return (
    <Box flexDirection="column" paddingX={2}>
      <EntryHeading check={check} color={color} />
      <Detail color={color}>{check.description}</Detail>
      <EngineLines check={check} color={color} />
      <CoverageLines check={check} color={color} />
      <ConfigurationLines check={check} color={color} />
      {check.automaticFix === undefined ? null : (
        <Detail color={color}>Automatic fix: {check.automaticFix}</Detail>
      )}
      <Detail tone="muted" color={color}>
        Limitation: {check.limitation}
      </Detail>
      {check.reason === undefined ? null : (
        <Detail tone="warning" color={color}>
          Reason: {check.reason}
        </Detail>
      )}
    </Box>
  );
}
