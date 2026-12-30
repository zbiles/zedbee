import { Box, Text, render } from "ink";
import type { Diagnostic } from "../../../doctor/diagnostic-types.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
  BrandedCommandPanel,
} from "../../../shared/ui/branded-command-frame.js";
import { PanelItems } from "../../../shared/ui/panel-items.js";
import { StatusRow } from "../../../shared/ui/status-row.js";
import type { ThemeTone } from "../../../shared/ui/theme.js";
import { TonedText } from "../../../shared/ui/toned-text.js";

function statusDisplay(status: Diagnostic["status"]): {
  readonly icon: string;
  readonly tone: ThemeTone;
} {
  if (status === "pass") return { icon: "✓", tone: "pass" };
  if (status === "warning") return { icon: "!", tone: "warning" };
  return { icon: "×", tone: "failure" };
}

function DiagnosticEntry({
  diagnostic,
  color,
}: {
  readonly diagnostic: Diagnostic;
  readonly color: boolean;
}) {
  const { icon, tone } = statusDisplay(diagnostic.status);
  return (
    <>
      <StatusRow
        bold
        icon={icon}
        label={diagnostic.id}
        status={diagnostic.status.toUpperCase()}
        statusTone={tone}
        color={color}
      />
      <Box paddingLeft={5} paddingRight={2}>
        <TonedText tone="secondary" color={color}>
          {diagnostic.message}
        </TonedText>
      </Box>
      {diagnostic.remediation === undefined ? null : (
        <Box paddingLeft={5} paddingRight={2}>
          <TonedText tone="warning" color={color}>
            Remediation: {diagnostic.remediation}
          </TonedText>
        </Box>
      )}
    </>
  );
}

export function DoctorDashboard({
  diagnostics,
  width,
  color,
}: {
  diagnostics: readonly Diagnostic[];
  width: number;
  color: boolean;
}) {
  const panelWidth = brandedCommandContentWidth(width);
  return (
    <BrandedCommandFrame width={width} color={color}>
      <BrandedCommandPanel title="DOCTOR" width={panelWidth} color={color}>
        <PanelItems
          items={diagnostics}
          itemKey={(diagnostic) => diagnostic.id}
          renderItem={(diagnostic) => (
            <DiagnosticEntry diagnostic={diagnostic} color={color} />
          )}
          width={panelWidth}
          color={color}
        />
        <Text> </Text>
      </BrandedCommandPanel>
    </BrandedCommandFrame>
  );
}

export async function runInkDoctor(
  diagnostics: readonly Diagnostic[],
  options: { readonly width: number; readonly color: boolean },
): Promise<void> {
  const app = render(
    <DoctorDashboard diagnostics={diagnostics} {...options} />,
    { exitOnCtrlC: false, patchConsole: false, maxFps: 1 },
  );
  try {
    await app.waitUntilRenderFlush();
  } finally {
    app.unmount();
    await app.waitUntilExit();
  }
}
