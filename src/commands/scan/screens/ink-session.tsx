import { defined } from "../../../shared/defined.js";
import { render } from "ink";
import type { ScanEvent } from "../../../checks/dispatch/events.js";
import type { TerminalPresentation } from "../../../reports/presentation.js";
import { validateTemporaryReportPath } from "../../../reports/report-path.js";
import type { ScanReport } from "../../../scan/report.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { CURSOR_HOME } from "../../../shared/ui/alternate-screen-render.js";
import {
  renderStaticInk,
  type StaticInkOptions,
} from "../../../shared/ui/render-static.js";
import type { InkRenderOptions, InkSession } from "../../shared/ink-options.js";
import { ScanApp, type ScanAppProps } from "./app.js";
import { createScanProgress, updateScanProgress } from "./live/progress.js";
import { ScanResultDashboard } from "./result/dashboard.js";

interface InkSessionDependencies {
  readonly interactive?: boolean;
  readonly wait?: (milliseconds: number) => Promise<void>;
}

export function inkMaxFps(_animations: boolean): number {
  return LIMITS.terminal.framesPerSecond;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function resultRenderOptions(
  { width, signal }: InkRenderOptions,
  presentation: TerminalPresentation,
): StaticInkOptions {
  const { automatic, reportStatus, reportPath } = presentation;
  return {
    width,
    ...(automatic && reportStatus === "available" && reportPath !== undefined
      ? { trailingLine: validateTemporaryReportPath(reportPath) }
      : {}),
    ...defined({ signal }),
  };
}

/** One live dashboard, from its first frame to the final result. */
class LiveInkSession {
  private readonly progress = createScanProgress();
  private readonly started = performance.now();
  private readonly app: ReturnType<typeof render>;
  private readonly exited: Promise<unknown>;
  private readonly ticker: ReturnType<typeof setInterval> | undefined;
  private homeTemporaryScreen: boolean;
  private failed = false;
  private liveMounted = true;

  constructor(
    private readonly viewOptions: InkRenderOptions,
    private readonly onError: () => void,
    private readonly dependencies: InkSessionDependencies,
  ) {
    this.homeTemporaryScreen =
      viewOptions.requestedFormat === "auto" &&
      process.stdout.isTTY === true &&
      dependencies.interactive !== false;
    this.app = render(this.view({ elapsedMs: 0 }), this.renderOptions());
    // Observe asynchronous Ink failures immediately, without exposing their causes.
    this.exited = this.app.waitUntilExit();
    void this.exited.catch(() => this.notifyError());
    this.ticker = viewOptions.animations
      ? setInterval(() => this.tick(), LIMITS.terminal.animationFrameMs)
      : undefined;
  }

  update(event: ScanEvent): void {
    if (!this.liveMounted || this.failed) return;
    updateScanProgress(this.progress, event);
    this.rerender();
  }

  async finish(
    report: ScanReport,
    presentation: TerminalPresentation,
  ): Promise<void> {
    const { signal, animations, requestedFormat } = this.viewOptions;
    signal?.throwIfAborted();
    if (animations) await this.waitForMinimumDisplay();
    signal?.throwIfAborted();
    this.stopTicker();
    if (this.failed) return;
    if (requestedFormat === "auto") {
      await this.close();
      signal?.throwIfAborted();
      await this.renderResult(report, presentation);
    } else {
      this.rerender({ report, presentation });
      await this.app.waitUntilRenderFlush();
    }
  }

  async close(): Promise<void> {
    this.stopTicker();
    if (!this.liveMounted) return;
    this.liveMounted = false;
    this.app.unmount();
    await this.exited;
  }

  private renderOptions(): Parameters<typeof render>[1] {
    const { requestedFormat, animations } = this.viewOptions;
    const { interactive } = this.dependencies;
    return {
      exitOnCtrlC: false,
      patchConsole: false,
      maxFps: inkMaxFps(animations),
      alternateScreen: requestedFormat === "auto",
      onRender: () => this.moveToScreenStart(),
      ...defined({ interactive }),
    };
  }

  private moveToScreenStart(): void {
    if (!this.homeTemporaryScreen) return;
    this.homeTemporaryScreen = false;
    try {
      process.stdout.write(CURSOR_HOME);
    } catch {
      this.notifyError();
    }
  }

  private notifyError(): void {
    this.failed = true;
    try {
      this.onError();
    } catch {
      /* Error observers are presentation only. */
    }
  }

  private view(
    state: Pick<ScanAppProps, "elapsedMs" | "report" | "presentation">,
  ) {
    const { width, color, animations } = this.viewOptions;
    return (
      <ScanApp
        progress={this.progress}
        startedAt={this.started}
        width={width}
        color={color}
        animations={animations}
        {...state}
      />
    );
  }

  private rerender(
    result: Pick<ScanAppProps, "report" | "presentation"> = {},
  ): void {
    this.app.rerender(this.view({ elapsedMs: this.elapsedMs(), ...result }));
  }

  private tick(): void {
    if (this.failed) return;
    try {
      this.rerender();
    } catch {
      this.notifyError();
    }
  }

  private elapsedMs(): number {
    return Math.max(0, performance.now() - this.started);
  }

  private stopTicker(): void {
    if (this.ticker !== undefined) clearInterval(this.ticker);
  }

  private async waitForMinimumDisplay(): Promise<void> {
    const remaining = LIMITS.terminal.minimumDisplayMs - this.elapsedMs();
    if (remaining > 0) await (this.dependencies.wait ?? wait)(remaining);
  }

  private async renderResult(
    report: ScanReport,
    presentation: TerminalPresentation,
  ): Promise<void> {
    const { width, color } = this.viewOptions;
    await renderStaticInk(
      <ScanResultDashboard
        report={report}
        presentation={presentation}
        width={width}
        color={color}
      />,
      resultRenderOptions(this.viewOptions, presentation),
    );
  }
}

/** Observes events and the final report; analysis and persistence belong to the controller. */
export async function openInkSession(
  viewOptions: InkRenderOptions,
  onError: () => void,
  dependencies: InkSessionDependencies = {},
): Promise<InkSession> {
  const session = new LiveInkSession(viewOptions, onError, dependencies);
  // Plain functions, so callers can pass one on or spread the session.
  return {
    update: (event) => session.update(event),
    finish: (report, presentation) => session.finish(report, presentation),
    close: () => session.close(),
  };
}
