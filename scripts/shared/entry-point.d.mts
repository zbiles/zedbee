export function isEntryPoint(moduleUrl: string): boolean;
export function runCommandLine(
  main: () => unknown,
  options?: { failureExitCode?: number },
): Promise<void>;
