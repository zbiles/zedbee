import { lintSource } from "@secretlint/core";
import { SECRET_LINT_CONFIG } from "./secret-lint-config.js";

export async function detectDiagnosticSecrets(
  content: string,
  filePath: string,
): Promise<readonly (readonly [number, number] | undefined)[]> {
  const { messages } = await lintSource({
    source: { content, filePath, contentType: "text" },
    options: {
      config: SECRET_LINT_CONFIG,
      maskSecrets: true,
      noPhysicFilePath: true,
    },
  });
  return messages.map(({ range }) => range);
}

export function diagnosticCredentialValues(source: string): string[] {
  // Visit each contiguous key once, including long generated property names.
  const keys = /[\w-]+/gu;
  const credential =
    /(?:secret|password|token|credential|api[_-]?key|access[_-]?key)/iu;
  const assignment = /["']?\s*[:=]\s*["']([^"'\r\n]+)["']/uy;
  const values: string[] = [];
  for (let key = keys.exec(source); key !== null; key = keys.exec(source)) {
    if (!credential.test(key[0])) continue;
    assignment.lastIndex = keys.lastIndex;
    const value = assignment.exec(source);
    if (value === null) continue;
    values.push(value[1]!);
    keys.lastIndex = assignment.lastIndex;
  }
  return values;
}
