import { Text } from "ink";
import type { CheckDescription } from "../../../core/checks/contract/description.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
  BrandedCommandPanel,
} from "../../../shared/ui/branded-command-frame.js";
import { PanelItems } from "../../../shared/ui/panel-items.js";
import { renderStaticInk } from "../../../shared/ui/render-static.js";
import { CheckEntry } from "./check-entry.js";

export function ChecksDashboard({
  checks,
  width,
  color,
}: {
  readonly checks: readonly CheckDescription[];
  readonly width: number;
  readonly color: boolean;
}) {
  const panelWidth = brandedCommandContentWidth(width);
  return (
    <BrandedCommandFrame width={width} color={color}>
      <BrandedCommandPanel title="CHECKS" width={panelWidth} color={color}>
        <PanelItems
          items={checks}
          itemKey={(check) => check.id}
          renderItem={(check) => <CheckEntry check={check} color={color} />}
          width={panelWidth}
          color={color}
        />
        <Text> </Text>
      </BrandedCommandPanel>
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
