export interface WorktreeInstallOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly report?: (message: string) => void;
}

export function linkedWorktree(
  cwd: string,
): { readonly root: string; readonly gitDirectory: string } | undefined;

export function installWorktreePackages(
  cwd: string,
  options?: WorktreeInstallOptions,
): Promise<readonly string[]>;
