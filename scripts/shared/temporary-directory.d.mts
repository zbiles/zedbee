export function withTemporaryDirectory<T>(
  prefix: string,
  use: (directory: string) => T,
): T;
export function withTemporaryDirectoryAsync<T>(
  prefix: string,
  use: (directory: string) => Promise<T>,
): Promise<T>;
