/** Interpret CLI timeout flags without loading the command implementation. */
export function scanTimeoutOverrides(
  argv: readonly string[],
  timeout: string | false | undefined,
): Readonly<{ timeout?: string; noTimeout?: true }> {
  if (argv.includes("--no-timeout")) return { noTimeout: true };
  return typeof timeout === "string" ? { timeout } : {};
}
