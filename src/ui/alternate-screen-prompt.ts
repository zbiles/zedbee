import type { ReactElement } from "react";
import { render } from "ink";
import { disableTerminalMouse } from "./terminal-mouse.js";

export interface AlternateScreenPromptHandlers<T> {
  onDecision(value: T): void;
  onMouseCleanupReady(cleanup: () => void): void;
}

/** Renders a full-screen prompt until it exits; mouse reporting is always released. */
export async function runAlternateScreenPrompt<T>(
  initial: T,
  signal: AbortSignal | undefined,
  renderOptions: Parameters<typeof render>[1],
  element: (handlers: AlternateScreenPromptHandlers<T>) => ReactElement,
): Promise<T> {
  let decision = initial;
  let cleanupMouse = () => disableTerminalMouse(process.stdout);
  let app: ReturnType<typeof render> | undefined;
  const abort = (): void => {
    app?.unmount();
  };
  signal?.throwIfAborted();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    app = render(
      element({
        onDecision: (value) => {
          decision = value;
        },
        onMouseCleanupReady: (cleanup) => {
          cleanupMouse = cleanup;
        },
      }),
      renderOptions,
    );
    if (signal?.aborted === true) abort();
    await app.waitUntilExit();
    signal?.throwIfAborted();
    return decision;
  } finally {
    signal?.removeEventListener("abort", abort);
    cleanupMouse();
  }
}
