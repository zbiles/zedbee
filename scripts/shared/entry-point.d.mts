export function runCommandLine(
  main: () => unknown,
  options?: { failureExitCode?: number },
): Promise<void>;
