import { useState } from "react";
import { Box, render, useInput } from "ink";
import {
  BrandedCommandFrame,
  brandedCommandContentWidth,
} from "../../../../shared/ui/branded-command-frame.js";
import { alternateScreenRenderOptions } from "../../../../shared/ui/alternate-screen-render.js";
import { PlainWordmark } from "../../../../shared/ui/pixels/wordmark.js";
import { isCancellationInput } from "../../../../shared/ui/prompt-input.js";
import { useTerminalSize } from "../../../../shared/ui/use-terminal-size.js";
import { TerminalViewport } from "../../../../shared/ui/viewport.js";
import type { InitPromptOptions } from "../../state/prompt-options.js";
import { ProjectPanel } from "./project-panel.js";
import {
  useProjectInstall,
  type ProjectInstallOptions,
} from "../../state/install/use-project-install.js";

const PAGE_ROWS = 10;
const BRANDED_FRAME_ROWS = 36;
/** Rows the brand and the panel take up around the folder list. */
const ROWS_AROUND_TARGETS = 33;

interface InstallProjectAppProps extends ProjectInstallOptions {
  readonly width: number;
  readonly color: boolean;
}

export function InstallProjectApp({
  width,
  color,
  ...options
}: InstallProjectAppProps) {
  const { columns, rows } = useTerminalSize({ columns: width, rows: 40 });
  const [offset, setOffset] = useState(0);
  const { selected, busy, error, select, start, cancel } =
    useProjectInstall(options);
  useInput((input, key) => {
    if (isCancellationInput(input, key)) {
      cancel();
    } else if (key.pageDown || key.pageUp) {
      const delta = key.pageDown ? PAGE_ROWS : -PAGE_ROWS;
      setOffset((value) => Math.max(0, value + delta));
    } else if (busy) {
      return;
    } else if (key.upArrow || key.downArrow) {
      select(key.downArrow ? 1 : -1);
    } else if (key.return) {
      start();
    }
  });
  const panel = (
    <ProjectPanel
      targets={options.targets}
      selected={selected}
      visibleTargets={Math.max(2, rows - ROWS_AROUND_TARGETS)}
      busy={busy}
      error={error}
      width={brandedCommandContentWidth(columns)}
      color={color}
    />
  );
  return (
    <TerminalViewport
      width={columns}
      height={rows}
      offset={offset}
      color={color}
      onOffsetChange={setOffset}
    >
      {rows < BRANDED_FRAME_ROWS ? (
        <Box flexDirection="column" paddingX={1}>
          <PlainWordmark color={color} />
          {panel}
        </Box>
      ) : (
        <BrandedCommandFrame width={columns} color={color}>
          {panel}
        </BrandedCommandFrame>
      )}
    </TerminalViewport>
  );
}

/** Asks where to install Zedbee and returns whether it was installed. */
export async function runProjectInstallPrompt(
  targets: InstallProjectAppProps["targets"],
  options: InitPromptOptions,
  install: InstallProjectAppProps["install"],
): Promise<boolean> {
  let installed = false;
  const app = render(
    <InstallProjectApp
      targets={targets}
      {...options}
      install={install}
      onDecision={(value) => {
        installed = value;
      }}
    />,
    alternateScreenRenderOptions(),
  );
  await app.waitUntilExit();
  return installed;
}
