import { useEffect, useRef, useState } from "react";
import { useApp } from "ink";
import type { ProjectInstallTarget } from "../../../../setup/install-project.js";
import { terminalErrorText } from "../../../../shared/ui/error-text.js";

export interface ProjectInstallOptions {
  readonly targets: readonly ProjectInstallTarget[];
  readonly signal?: AbortSignal;
  install(target: ProjectInstallTarget, signal: AbortSignal): Promise<void>;
  onDecision(installed: boolean): void;
}

/** The selected folder and the one install that may be running for it. */
export function useProjectInstall({
  targets,
  signal,
  install,
  onDecision,
}: ProjectInstallOptions) {
  const { exit } = useApp();
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const operation = useRef<AbortController | null>(null);
  const canceled = useRef(false);

  const finish = (installed: boolean): void => {
    onDecision(installed);
    exit();
  };
  const cancel = (): void => {
    canceled.current = true;
    // A running install finishes the prompt itself, once it has stopped.
    if (operation.current !== null) operation.current.abort();
    else finish(false);
  };
  const select = (offset: 1 | -1): void => {
    setSelected((value) => (value + offset + targets.length) % targets.length);
    setError(undefined);
  };
  const start = (): void => {
    if (operation.current !== null) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError(undefined);
    void install(targets[selected]!, controller.signal)
      .then(() => finish(!canceled.current))
      .catch((cause: unknown) => {
        if (canceled.current) finish(false);
        else setError(terminalErrorText(cause, "Installation failed."));
      })
      .finally(() => {
        operation.current = null;
        setBusy(false);
      });
  };

  useEffect(() => {
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    return () => {
      signal?.removeEventListener("abort", cancel);
      operation.current?.abort();
    };
  }, [signal]);
  return { selected, busy, error, select, start, cancel };
}
