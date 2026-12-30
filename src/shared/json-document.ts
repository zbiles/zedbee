/** The version of every JSON document a command prints. */
export const JSON_VERSION = 2;

/** One command's JSON output. Each opens with the same three fields. */
export function jsonDocument(
  command: string,
  exitCode: number,
  payload: object,
): string {
  return `${JSON.stringify(
    { schemaVersion: JSON_VERSION, command, exitCode, ...payload },
    null,
    2,
  )}\n`;
}
