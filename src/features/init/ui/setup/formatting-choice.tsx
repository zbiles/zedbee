import type { ReactNode } from "react";
import { Box } from "ink";
import type { InitFormattingChoice, InitProposal } from "../../domain/types.js";
import { choiceMark, focusMarker } from "../../../../shared/ui/choice-row.js";
import type { ThemeTone } from "../../../../shared/ui/theme.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import { formattingFocusIndex } from "../../state/focus.js";
import { offeredFormattingChoices } from "../../state/formatting-options.js";
import type { SetupSectionProps } from "../../state/setup/section-props.js";

type FormattingDetection = InitProposal["formattingDetection"];

const FORMATTING_LABELS: Readonly<Record<InitFormattingChoice, string>> = {
  copy: "Copy my settings — one-time import into Zedbee's Prettier.",
  project:
    "Use my project's Prettier — its version, configuration, and plugins.",
  managed: "Use Zedbee defaults — keep the bundled Prettier and settings.",
  off: "Do not check formatting — other Zedbee checks still run.",
};

const PROJECT_PRETTIER_DISCLOSURE =
  "The project formatter, its configuration, and its plugins are executable code. Trusting them covers every detected Prettier project's formatter across this repository's branches and worktrees, including its future versions and edits.";

function FormattingLine({
  tone = "secondary",
  bold = false,
  color,
  children,
}: {
  readonly tone?: ThemeTone;
  readonly bold?: boolean;
  readonly color: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Box paddingX={4}>
      <TonedText bold={bold} tone={tone} color={color}>
        {children}
      </TonedText>
    </Box>
  );
}

function detectionLines(detection: FormattingDetection): readonly string[] {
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

function ProjectPrettierTrust({
  confirmed,
  color,
}: {
  readonly confirmed: boolean;
  readonly color: boolean;
}) {
  return (
    <>
      <FormattingLine tone="warning" color={color}>
        {PROJECT_PRETTIER_DISCLOSURE}
      </FormattingLine>
      <FormattingLine bold={confirmed} color={color}>
        {confirmed
          ? "[✓] Executable-code trust confirmed — press T to withdraw it."
          : "[ ] Press T to confirm executable-code trust before review."}
      </FormattingLine>
    </>
  );
}

function ExecutableEvaluation({
  trustConfirmed,
  evaluated,
  color,
}: {
  readonly trustConfirmed: boolean;
  readonly evaluated: boolean;
  readonly color: boolean;
}) {
  if (evaluated) {
    return (
      <FormattingLine color={color}>
        Detected executable configurations evaluated once through their owning
        project Prettier installations; unsupported values stay listed as
        limitations.
      </FormattingLine>
    );
  }
  return (
    <>
      <FormattingLine tone="warning" color={color}>
        {PROJECT_PRETTIER_DISCLOSURE}
      </FormattingLine>
      <FormattingLine color={color}>
        {trustConfirmed
          ? "Press E to evaluate all detected executable configurations once through their owning project Prettier installations."
          : "Press T to confirm executable-code trust, then E to evaluate all detected executable configurations once."}
      </FormattingLine>
    </>
  );
}

function FormattingOptions({
  value,
  detection,
  color,
}: {
  readonly value: InitFormattingChoice;
  readonly detection: FormattingDetection;
  readonly color: boolean;
}) {
  return (
    <>
      {detectionLines(detection).map((line) => (
        <FormattingLine key={line} color={color}>
          {line}
        </FormattingLine>
      ))}
      {offeredFormattingChoices(detection).map((choice) => (
        <FormattingLine key={choice} bold={choice === value} color={color}>
          {choiceMark(choice === value)} {FORMATTING_LABELS[choice]}
        </FormattingLine>
      ))}
    </>
  );
}

export function FormattingChoice({
  proposal,
  value,
  detection,
  trustConfirmed,
  canEvaluate,
  evaluated,
  focus,
  activeTargetRef,
  color,
}: SetupSectionProps & {
  readonly value: InitFormattingChoice;
  readonly detection: FormattingDetection;
  readonly trustConfirmed: boolean;
  readonly canEvaluate: boolean;
  readonly evaluated: boolean;
}) {
  const focused = focus === formattingFocusIndex(proposal);
  const limitations =
    value === "copy" ? (proposal.formattingImport?.limitations ?? []) : [];
  return (
    <Box ref={focused ? activeTargetRef : undefined} flexDirection="column">
      <Box paddingRight={2}>
        <Box width={2}>
          <TonedText tone="yellow" color={color}>
            {focusMarker(focused)}{" "}
          </TonedText>
        </Box>
        <TonedText bold tone="primary" color={color}>
          Formatting
        </TonedText>
      </Box>
      <FormattingOptions value={value} detection={detection} color={color} />
      {value === "project" ? (
        <ProjectPrettierTrust confirmed={trustConfirmed} color={color} />
      ) : null}
      {limitations.map((limitation) => (
        <FormattingLine key={limitation} tone="warning" color={color}>
          Copy limitation: {limitation}
        </FormattingLine>
      ))}
      {value === "copy" && canEvaluate ? (
        <ExecutableEvaluation
          trustConfirmed={trustConfirmed}
          evaluated={evaluated}
          color={color}
        />
      ) : null}
    </Box>
  );
}
