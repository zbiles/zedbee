import { LIMITS } from "../../settings/limits.js";
import { render } from "ink";
import type { InkRenderOptions, InkSession } from "../shared/ink-options.js";
import type { TerminalPresentation } from "../../reports/presentation.js";
import type { ScanReport } from "../../scan/report.js";
import { validateTemporaryReportPath } from "../../reports/report-path.js";
import { CURSOR_HOME } from "../../terminal/alternate-screen-render.js";
import { createScanProgress, updateScanProgress } from "./live-dashboard.js";
import { renderStaticInk } from "../../terminal/render-static.js";
import { ScanApp } from "./app.js";
import { ScanResultDashboard } from "./result-dashboard.js";

export interface InkSessionDependencies {
  readonly interactive?: boolean;
  readonly wait?: (milliseconds: number) => Promise<void>;
}

export function inkMaxFps(_animations: boolean): number {
  return LIMITS.terminal.framesPerSecond;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Observes events and the final report; analysis and persistence belong to the controller. */
export async function openInkSession(
  viewOptions: InkRenderOptions,
  onError: () => void,
  dependencies: InkSessionDependencies = {},
): Promise<InkSession> {
  const progress = createScanProgress();
  const started = performance.now();
  let failed = false;
  const notifyError = (): void => {
    failed = true;
    try {
      onError();
    } catch {
      /* Error observers are presentation only. */
    }
  };
  let homeTemporaryScreen =
    viewOptions.requestedFormat === "auto" &&
    process.stdout.isTTY === true &&
    dependencies.interactive !== false;
  const app = render(
    <ScanApp
      progress={progress}
      startedAt={started}
      elapsedMs={0}
      width={viewOptions.width}
      color={viewOptions.color}
      animations={viewOptions.animations}
    />,
    {
      exitOnCtrlC: false,
      patchConsole: false,
      maxFps: inkMaxFps(viewOptions.animations),
      alternateScreen: viewOptions.requestedFormat === "auto",
      onRender() {
        if (!homeTemporaryScreen) return;
        homeTemporaryScreen = false;
        try {
          process.stdout.write(CURSOR_HOME);
        } catch {
          notifyError();
        }
      },
      ...(dependencies.interactive === undefined
        ? {}
        : { interactive: dependencies.interactive }),
    },
  );
  // Observe asynchronous Ink failures immediately, without exposing their causes.
  const exited = app.waitUntilExit();
  void exited.catch(notifyError);
  const rerender = (
    report?: ScanReport,
    presentation?: TerminalPresentation,
  ): void => {
    app.rerender(
      <ScanApp
        progress={progress}
        startedAt={started}
        elapsedMs={Math.max(0, performance.now() - started)}
        width={viewOptions.width}
        color={viewOptions.color}
        animations={viewOptions.animations}
        {...(report === undefined ? {} : { report })}
        {...(presentation === undefined ? {} : { presentation })}
      />,
    );
  };
  const ticker = viewOptions.animations
    ? setInterval(() => {
        if (failed) return;
        try {
          rerender();
        } catch {
          notifyError();
        }
      }, LIMITS.terminal.animationFrameMs)
    : undefined;
  let liveMounted = true;
  const close = async (): Promise<void> => {
    if (ticker !== undefined) clearInterval(ticker);
    if (!liveMounted) return;
    liveMounted = false;
    app.unmount();
    await exited;
  };
  return {
    update(event) {
      if (!liveMounted || failed) return;
      updateScanProgress(progress, event);
      rerender();
    },
    async finish(report, presentation) {
      viewOptions.signal?.throwIfAborted();
      if (viewOptions.animations) {
        const remaining =
          LIMITS.terminal.minimumDisplayMs -
          Math.max(0, performance.now() - started);
        if (remaining > 0) await (dependencies.wait ?? wait)(remaining);
      }
      viewOptions.signal?.throwIfAborted();
      if (ticker !== undefined) clearInterval(ticker);
      if (failed) return;
      if (viewOptions.requestedFormat === "auto") {
        await close();
        viewOptions.signal?.throwIfAborted();
        await renderStaticInk(
          <ScanResultDashboard
            report={report}
            presentation={presentation}
            width={viewOptions.width}
            color={viewOptions.color}
          />,
          {
            width: viewOptions.width,
            ...(presentation.automatic &&
            presentation.reportStatus === "available" &&
            presentation.reportPath !== undefined
              ? {
                  trailingLine: validateTemporaryReportPath(
                    presentation.reportPath,
                  ),
                }
              : {}),
            ...(viewOptions.signal === undefined
              ? {}
              : { signal: viewOptions.signal }),
          },
        );
      } else {
        rerender(report, presentation);
        await app.waitUntilRenderFlush();
      }
    },
    close,
  };
}
