import { LIMITS } from "../../../shared/settings/limits.js";
import { incompletePythonAnalysis } from "../contract/analysis-error.js";
import { recordRuffReport } from "./ruff-diagnostics.js";
import {
  createPrivateSnapshot,
  removePrivateSnapshot,
  writeSource,
} from "../data/private-snapshot.js";
import { runRuff, type RuffOutput } from "../data/ruff-process.js";
import { addToRuleGroup, ruffBatches, type RuleGroups } from "./ruff-rules.js";
import {
  selectedChecks,
  type PythonFileResult,
  type PythonSnapshotFile,
  type PythonSnapshotOptions,
  type PythonSnapshotResult,
} from "./snapshot-contract.js";
import { validatePythonSnapshot } from "./snapshot-validation.js";
import { loadPythonParser, recordSyntaxMetrics } from "./syntax-metrics.js";

const NEWEST_PYTHON = "py314";

/** The private copy of one snapshot, and the results gathered for it. */
interface Workspace {
  readonly root: string;
  readonly options: PythonSnapshotOptions;
  readonly results: ReadonlyMap<string, PythonFileResult>;
}

function ruff(
  { root, options }: Workspace,
  args: string[],
  input?: string,
): Promise<RuffOutput> {
  return runRuff({
    executable: options.executable,
    args,
    cwd: root,
    timeoutMs: options.timeoutMs ?? LIMITS.python.runMs,
    signal: options.signal,
    input,
  });
}

/** Write each source, score its syntax, and group it by Ruff rule selection. */
async function prepareSources(workspace: Workspace): Promise<RuleGroups> {
  const { root, options, results } = workspace;
  const parser = await loadPythonParser(options);
  const groups: RuleGroups = new Map();
  for (const file of options.files) {
    await writeSource(root, file);
    addToRuleGroup(groups, file);
    if (parser)
      await recordSyntaxMetrics(file, parser, results.get(file.path)!);
  }
  return groups;
}

async function checkFiles(
  workspace: Workspace,
  rules: string,
  files: readonly PythonSnapshotFile[],
): Promise<void> {
  const out = await ruff(workspace, [
    "check",
    "--isolated",
    "--no-cache",
    "--output-format",
    "json",
    "--ignore-noqa",
    // Ruff assumes an old version, and calls names from newer ones undefined.
    "--target-version",
    NEWEST_PYTHON,
    "--config",
    "lint.mccabe.max-complexity=0",
    "--select",
    rules,
    "--",
    ...files.map((f) => f.path),
  ]);
  if (out.code !== 0 && out.code !== 1) throw incompletePythonAnalysis();
  recordRuffReport(out.out, workspace.root, files, workspace.results);
}

async function formatFile(
  workspace: Workspace,
  file: PythonSnapshotFile,
): Promise<void> {
  const out = await ruff(
    workspace,
    ["format", "--isolated", "--no-cache", "--stdin-filename", file.path, "-"],
    file.text,
  );
  const result = workspace.results.get(file.path)!;
  if (out.code !== 0) (result.incompleteChecks ??= []).push("formatting");
  else result.formattedText = out.out;
}

export async function analyzePythonSnapshot(
  options: PythonSnapshotOptions,
): Promise<PythonSnapshotResult> {
  validatePythonSnapshot(options);
  const root = await createPrivateSnapshot();
  try {
    const files: PythonFileResult[] = options.files.map((f) => ({
      path: f.path,
      diagnostics: [],
    }));
    const results = new Map(files.map((r) => [r.path, r]));
    const workspace: Workspace = { root, options, results };
    const groups = await prepareSources(workspace);
    for (const [rules, group] of groups)
      for (const batch of ruffBatches(options.executable, rules, group))
        await checkFiles(workspace, rules, batch);
    for (const file of options.files)
      if (selectedChecks(file).includes("formatting"))
        await formatFile(workspace, file);
    return { files };
  } finally {
    await removePrivateSnapshot(root);
  }
}
