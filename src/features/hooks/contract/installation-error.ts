/** Setup stopped at the repository's hooks. The message is safe to show. */
export class HookInstallationError extends Error {
  constructor(
    message: string,
    readonly projectRoots: readonly string[] = [],
  ) {
    super(message);
  }
}
