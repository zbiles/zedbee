import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { isSeq, parseDocument, type Document } from "yaml";
import { isRecord } from "#src/shared/is-record.js";
import {
  DEFAULT_LEFTHOOK_FILE,
  LEFTHOOK_OTHER_FILES,
} from "#src/features/hooks/contract/hook-paths.js";
import type { ScanHookName } from "#src/features/hooks/contract/scan-hook-names.js";
import {
  hasZedbeeScanCommand,
  replaceManagedZedbeeCommand,
  ZEDBEE_COMMAND,
} from "./husky.js";

type ConfigPath = readonly (string | number)[];

interface HookRun {
  readonly path: ConfigPath;
  readonly run: string;
}

/** The runs in a list of jobs, including those inside groups. */
function jobRuns(jobs: unknown, path: ConfigPath): HookRun[] {
  if (!Array.isArray(jobs)) return [];
  return jobs.flatMap((job: unknown, index) => {
    if (!isRecord(job)) return [];
    const own =
      typeof job.run === "string"
        ? [{ path: [...path, index, "run"], run: job.run }]
        : [];
    const group = isRecord(job.group) ? job.group.jobs : undefined;
    return [...own, ...jobRuns(group, [...path, index, "group", "jobs"])];
  });
}

/** Every command line a hook runs, as `commands` or as the newer `jobs`. */
function hookRuns(data: unknown, hookName: ScanHookName): HookRun[] {
  const hook = isRecord(data) ? data[hookName] : undefined;
  if (!isRecord(hook)) return [];
  const commands = isRecord(hook.commands) ? hook.commands : {};
  return [
    ...Object.entries(commands).flatMap(([name, entry]) =>
      isRecord(entry) && typeof entry.run === "string"
        ? [{ path: [hookName, "commands", name, "run"], run: entry.run }]
        : [],
    ),
    ...jobRuns(hook.jobs, [hookName, "jobs"]),
  ];
}

/** Adds the scan the way the hook already lists its work. */
function addScan(
  document: Document,
  hookName: ScanHookName,
  command: string,
): void {
  if (isSeq(document.getIn([hookName, "jobs"]))) {
    document.addIn(
      [hookName, "jobs"],
      document.createNode({ name: "zedbee", run: command }),
    );
    return;
  }
  let name = "zedbee";
  for (
    let suffix = 2;
    document.hasIn([hookName, "commands", name]);
    suffix += 1
  )
    name = `zedbee-${suffix}`;
  document.setIn([hookName, "commands", name, "run"], command);
}

export function updateLefthookConfig(
  before: string | null | undefined,
  command = ZEDBEE_COMMAND,
  hookName: ScanHookName = "pre-commit",
): string {
  const source = before ?? "";
  const document = parseDocument(source, { strict: true });
  if (document.errors.length > 0) {
    throw new HookInstallationError(
      "The Lefthook configuration is not valid YAML. Fix it, then rerun zedbee init.",
    );
  }
  let changed = false;
  let configured = false;
  for (const { path, run } of hookRuns(document.toJS(), hookName)) {
    const updated = replaceManagedZedbeeCommand(run, command);
    if (updated !== run) {
      document.setIn(path, updated);
      changed = true;
    }
    configured ||= hasZedbeeScanCommand(updated, hookName);
  }
  if (configured && !changed) return source;
  if (!configured) addScan(document, hookName, command);
  return document.toString({ lineWidth: 0 });
}

/** A whole-file text search, for the formats Swarm does not parse. */
export function mentionsZedbeeScan(source: string): boolean {
  return source
    .split("\n")
    .some((line) => /^(?!\s*(?:#|\/\/)).*zedbee\b.*\sscan\b/u.test(line));
}

export function hasZedbeeLefthookConfig(
  source: string,
  hookName: ScanHookName = "pre-commit",
  path: string = DEFAULT_LEFTHOOK_FILE,
): boolean {
  if (LEFTHOOK_OTHER_FILES.includes(path)) return mentionsZedbeeScan(source);
  const document = parseDocument(source, { strict: true });
  if (document.errors.length > 0) return false;
  return hookRuns(document.toJS(), hookName).some(({ run }) =>
    hasZedbeeScanCommand(run, hookName),
  );
}
