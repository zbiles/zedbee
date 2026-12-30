/** Run a command's main function and report a failure as one plain message. */
export async function runCommandLine(main, { failureExitCode = 1 } = {}) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = failureExitCode;
  }
}
