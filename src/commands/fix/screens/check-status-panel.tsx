import { Box } from "ink";
import type { FixPlanCheck, FixPlanCheckIssue } from "../../../fixes/types.js";
import {
  BrandedCommandPanel,
  BrandedCommandPanelRule,
} from "../../../shared/ui/branded-command-frame.js";
import { PanelItems } from "../../../shared/ui/panel-items.js";
import { StatusRow } from "../../../shared/ui/status-row.js";
import type { ThemeTone } from "../../../shared/ui/theme.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { countLabel } from "../../../shared/count-label.js";

const STATUS_DISPLAY: Readonly<
  Record<FixPlanCheck["status"], { label: string; tone: ThemeTone }>
> = {
  completed: { label: "READY", tone: "pass" },
  incomplete: { label: "INCOMPLETE", tone: "failure" },
  "not-applicable": { label: "NOT APPLICABLE", tone: "muted" },
};

function statusLabel(status: FixPlanCheck["status"], compact: boolean): string {
  return compact && status === "not-applicable"
    ? "N/A"
    : STATUS_DISPLAY[status].label;
}

function CheckIssue({
  issue,
  color,
}: {
  readonly issue: FixPlanCheckIssue;
  readonly color: boolean;
}) {
  return (
    <Box flexDirection="column">
      <TonedText tone="secondary" color={color}>
        {issue.message}
      </TonedText>
      {issue.path === undefined ? null : (
        <TonedText tone="muted" color={color}>
          Path: {issue.path}
        </TonedText>
      )}
      {issue.remediation === undefined ? null : (
        <TonedText tone="warning" color={color}>
          Remediation: {issue.remediation}
        </TonedText>
      )}
    </Box>
  );
}

function CheckDetails({
  check,
  color,
}: {
  readonly check: FixPlanCheck;
  readonly color: boolean;
}) {
  if (check.status === "incomplete" && check.issues.length > 0) {
    return check.issues.map((issue) => (
      <CheckIssue
        key={`${issue.code}:${issue.path ?? ""}`}
        issue={issue}
        color={color}
      />
    ));
  }
  return (
    <TonedText tone="secondary" color={color}>
      {check.status === "completed"
        ? `${countLabel(check.fixes, "fix", "fixes")} available`
        : check.status === "not-applicable"
          ? (check.reason ?? "No applicable target was found.")
          : "The check could not finish."}
    </TonedText>
  );
}

export function CheckStatusPanel({
  checks,
  width,
  color,
  footer,
}: {
  readonly checks: readonly FixPlanCheck[];
  readonly width: number;
  readonly color: boolean;
  readonly footer: string;
}) {
  const compact = width < 48;
  return (
    <BrandedCommandPanel title="CHECK STATUS" width={width} color={color}>
      <PanelItems
        items={checks}
        itemKey={(check) => check.checkId}
        renderItem={(check) => (
          <>
            <StatusRow
              bold
              label={check.checkId}
              status={statusLabel(check.status, compact)}
              statusTone={STATUS_DISPLAY[check.status].tone}
              color={color}
            />
            <Box flexDirection="column" paddingX={2}>
              <CheckDetails check={check} color={color} />
            </Box>
          </>
        )}
        width={width}
        color={color}
      />
      <BrandedCommandPanelRule width={width} color={color} />
      <Box paddingX={2}>
        <TonedText tone="secondary" color={color}>
          {footer}
        </TonedText>
      </Box>
    </BrandedCommandPanel>
  );
}
