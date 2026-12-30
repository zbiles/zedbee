interface CommandInvocation {
  readonly executable: string;
  readonly args: readonly string[];
}

interface NpmLookup {
  readonly nodeExecutable?: string;
  readonly npmExecPath?: string;
  readonly pathValue?: string;
}

export function resolveNpmCliPath(options?: NpmLookup): string;
export function commandInvocation(
  command: string,
  args: readonly string[],
  options?: NpmLookup & { readonly npmCliPath?: string },
): CommandInvocation;
