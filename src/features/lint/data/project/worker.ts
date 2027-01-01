import { relativeRepositoryPath } from "../../../../shared/repository-path.js";
import { comparedMessage } from "../../../../core/findings/attribution/compared-message.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../../../core/catalog/supported-eslint-version.js";
import { writeSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { projectEslintMessageText } from "../../contract/project/protocol.js";
import type {
  ProjectEslintDiagnostic,
  ProjectEslintFailureCode,
  ProjectEslintRequest,
} from "../../contract/project/types.js";

type ProjectESLint = InstanceType<typeof import("eslint").ESLint>;

type LintMessage = Awaited<
  ReturnType<ProjectESLint["lintFiles"]>
>[number]["messages"][number];

function send(value: unknown): void {
  const serialized = JSON.stringify(value);
  const payload =
    Buffer.byteLength(serialized) <= LIMITS.projectEslint.messageBytes
      ? serialized
      : JSON.stringify({ ok: false, code: "PROJECT_ESLINT_OUTPUT_LIMIT" });
  writeSync(4, payload + "\n");
}

/** A failure with a specific protocol code; anything else is CONFIG_INVALID. */
class WorkerFailure extends Error {
  constructor(readonly code: ProjectEslintFailureCode) {
    super(code);
  }
}

async function loadProjectEslint(
  raw: ProjectEslintRequest,
): Promise<ProjectESLint> {
  const require = createRequire(import.meta.url);
  const { ESLint } = require(raw.installation.entry) as typeof import("eslint");
  if (ESLint.version !== SUPPORTED_PROJECT_ESLINT_VERSION)
    throw new WorkerFailure("PROJECT_ESLINT_VERSION_UNSUPPORTED");
  const eslint = new ESLint({ cwd: resolve(raw.treeRoot, raw.projectRoot) });
  if ((await eslint.findConfigFile()) !== raw.configFile)
    throw new WorkerFailure("PROJECT_ESLINT_CONFIG_UNSUPPORTED");
  return eslint;
}

async function partitionFiles(
  eslint: ProjectESLint,
  raw: ProjectEslintRequest,
): Promise<{ checkedFiles: string[]; ignoredFiles: string[] }> {
  const checkedFiles: string[] = [],
    ignoredFiles: string[] = [];
  for (const file of raw.files) {
    const absolute = resolve(raw.treeRoot, file);
    if (await eslint.isPathIgnored(absolute)) {
      ignoredFiles.push(file);
      continue;
    }
    const config = (await eslint.calculateConfigForFile(absolute)) as
      { processor?: unknown } | undefined;
    if (config?.processor !== undefined)
      throw new WorkerFailure("PROJECT_ESLINT_CONFIG_UNSUPPORTED");
    if (config === undefined) ignoredFiles.push(file);
    else checkedFiles.push(file);
  }
  return { checkedFiles, ignoredFiles };
}

// Raw source-bearing diagnostics never cross the worker boundary in redacted mode.
function diagnosticFor(
  file: string,
  message: LintMessage,
  fullMessages: boolean,
): ProjectEslintDiagnostic {
  return {
    file,
    ruleId: message.ruleId,
    severity: message.severity,
    ...comparedMessage(message.message, `${message.severity}\0`),
    message: projectEslintMessageText(message.message, fullMessages),
    ...(message.line ? { line: message.line } : {}),
    ...(message.column ? { column: message.column } : {}),
    ...(message.endLine ? { endLine: message.endLine } : {}),
    ...(message.endColumn ? { endColumn: message.endColumn } : {}),
  };
}

async function lintDiagnostics(
  eslint: ProjectESLint,
  raw: ProjectEslintRequest,
  checkedFiles: readonly string[],
): Promise<ProjectEslintDiagnostic[]> {
  if (checkedFiles.length === 0) return [];
  const results = await eslint.lintFiles(
    checkedFiles.map((file) => resolve(raw.treeRoot, file)),
  );
  const diagnostics: ProjectEslintDiagnostic[] = [];
  for (const result of results)
    for (const message of result.messages) {
      if (message.fatal) throw new Error("Incomplete parsing");
      const file = relativeRepositoryPath(raw.treeRoot, result.filePath);
      diagnostics.push(diagnosticFor(file, message, raw.fullMessages));
    }
  return diagnostics;
}

async function runRequest(raw: ProjectEslintRequest): Promise<void> {
  if (raw.type !== "run") throw new Error("Invalid request");
  const eslint = await loadProjectEslint(raw);
  const { checkedFiles, ignoredFiles } = await partitionFiles(eslint, raw);
  const diagnostics = await lintDiagnostics(eslint, raw, checkedFiles);
  send({
    ok: true,
    result: {
      version: SUPPORTED_PROJECT_ESLINT_VERSION,
      diagnostics,
      checkedFiles,
      ignoredFiles,
    },
  });
}

process.on("disconnect", () => process.exit(0));

process.once("message", (raw: ProjectEslintRequest) => {
  void runRequest(raw).catch((error: unknown) => {
    send({
      ok: false,
      code:
        error instanceof WorkerFailure
          ? error.code
          : "PROJECT_ESLINT_CONFIG_INVALID",
    });
  });
});
