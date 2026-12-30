export function releaseReadiness(
  packageJson: unknown,
  remoteUrls: readonly string[],
): Readonly<{ ready: true }> | Readonly<{ ready: false; message: string }>;

export function assertPerformanceEvidence(env?: NodeJS.ProcessEnv): void;
