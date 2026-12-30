import { Box, Text } from "ink";
import type {
  FixPlan,
  FixPlanFile,
  FixPlanItem,
} from "../../../fixes/types.js";
import { LIMITS } from "../../../settings/limits.js";
import { PanelItems } from "../../../terminal/panel-items.js";
import { TonedText } from "../../../terminal/toned-text.js";
import { countLabel } from "../../../shared/count-label.js";

function groupItemsByFile(
  items: readonly FixPlanItem[],
): Map<string, FixPlanItem[]> {
  const itemsByFile = new Map<string, FixPlanItem[]>();
  for (const item of items) {
    const group = itemsByFile.get(item.file);
    if (group === undefined) itemsByFile.set(item.file, [item]);
    else group.push(item);
  }
  return itemsByFile;
}

function applicableFixCount(
  file: FixPlanFile,
  items: readonly FixPlanItem[],
  applicableItems: readonly FixPlanItem[],
): number {
  return (
    file.applicableFixes ??
    (items.some((item) => item.status !== undefined)
      ? applicableItems.length
      : file.fixes)
  );
}

function fixCountsText(fixes: number, items: readonly FixPlanItem[]): string {
  const blocking = items.reduce((count, item) => count + item.blocking, 0);
  const warnings = items.reduce((count, item) => count + item.warnings, 0);
  return [
    countLabel(fixes, "fix", "fixes"),
    ...(blocking > 0 ? [countLabel(blocking, "blocking", "blocking")] : []),
    ...(warnings > 0 ? [countLabel(warnings, "warning")] : []),
  ].join(" · ");
}

/** What applying does to this file, with care for its unstaged changes. */
function ApplyLine({
  file,
  items,
  color,
}: {
  readonly file: FixPlanFile;
  readonly items: readonly FixPlanItem[];
  readonly color: boolean;
}) {
  const applicableItems = items.filter((item) => item.status !== "skipped");
  const fixes = applicableFixCount(file, items, applicableItems);
  if (fixes <= 0) return null;
  if (file.hasUnstagedChanges) {
    return (
      <TonedText tone="warning" color={color}>
        APPLY —
        {applicableItems.some((item) => item.checkId === "formatting")
          ? " format current working file (includes unstaged changes)"
          : " exact fixes preserve unrelated unstaged changes"}
      </TonedText>
    );
  }
  return (
    <TonedText tone="secondary" color={color}>
      APPLY — {fixCountsText(fixes, applicableItems)}
    </TonedText>
  );
}

function FileSummary({
  file,
  items,
  color,
}: {
  readonly file: FixPlanFile;
  readonly items: readonly FixPlanItem[];
  readonly color: boolean;
}) {
  return (
    <Box flexDirection="column" paddingX={2}>
      <TonedText bold tone="primary" color={color}>
        {file.path}
      </TonedText>
      <ApplyLine file={file} items={items} color={color} />
      {items
        .filter((item) => item.status === "skipped")
        .map((item) => (
          <TonedText
            key={`${item.checkId}:${item.findingIds.join(":")}`}
            tone="failure"
            color={color}
          >
            SKIP — {item.reason ?? "Managed exact fix is unavailable."}
          </TonedText>
        ))}
      <Text> </Text>
    </Box>
  );
}

export function FileSummaries({
  plan,
  width,
  reportPath,
  color,
}: {
  readonly plan: FixPlan;
  readonly width: number;
  readonly reportPath: string | undefined;
  readonly color: boolean;
}) {
  const files =
    reportPath === undefined
      ? plan.files
      : plan.files.slice(0, LIMITS.fixes.confirmationFiles);
  const itemsByFile = groupItemsByFile(plan.items);
  return (
    <>
      <PanelItems
        items={files}
        itemKey={(file) => file.path}
        renderItem={(file) => (
          <FileSummary
            file={file}
            items={itemsByFile.get(file.path) ?? []}
            color={color}
          />
        )}
        width={width}
        color={color}
      />
      {plan.files.length > files.length ? (
        <Box paddingX={2} paddingBottom={1}>
          <TonedText tone="muted" color={color}>
            Showing {files.length} of {plan.files.length} planned files. See the
            complete plan for the rest.
          </TonedText>
        </Box>
      ) : null}
    </>
  );
}
