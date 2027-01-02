export const MAX_COMMAND_OUTPUT: number;
export function gitOutput(
  cwd: string,
  args: readonly string[],
  label?: string,
): string;
