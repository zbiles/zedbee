/**
 * Experimental programmatic API for Zedbee.
 *
 * The command-line interface is the supported v1 interface. These exports may
 * change between releases without the normal compatibility guarantees.
 *
 * @packageDocumentation
 * @experimental
 */
import type { ScanEvent } from "./features/check-engine/index.js";
import { resolveGitRepositoryRoot } from "./core/git/repository-root.js";
import type { ScanReport } from "./features/reports/index.js";
import { runScan } from "./features/scan/index.js";
import { defined } from "./shared/defined.js";

export interface ScanOptions {
  /** Any folder in the repository; the current folder by default. */
  readonly cwd?: string;
  /** Scan the commits since this ref instead of the staged changes. */
  readonly base?: string;
  /** Scan every current edit, staged or not. */
  readonly workingTree?: boolean;
  /** Repository settings to use instead of `.zedbeerc.jsonc`. */
  readonly config?: string;
  /** How long one Git command may run, such as `30s`, or `off`. */
  readonly timeout?: string;
  /** Run the project's own Prettier, whose configuration is code. */
  readonly trustPrettier?: boolean;
  /** Reuse earlier results for unchanged work; on by default. */
  readonly cache?: boolean;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: ScanEvent) => void;
}

/** Scans a repository and returns the same report the command line shows. */
export async function scan(options: ScanOptions = {}): Promise<ScanReport> {
  const { cwd = process.cwd(), base, config, timeout, cache } = options;
  return runScan(
    defined({
      repositoryRoot: await resolveGitRepositoryRoot(cwd),
      baseRef: base,
      workingTree: options.workingTree,
      configPath: config,
      timeout: timeout === "off" ? undefined : timeout,
      noTimeout: timeout === "off" ? true : undefined,
      projectPrettierTrust: options.trustPrettier,
      cache: cache === false ? (false as const) : undefined,
      signal: options.signal,
      onEvent: options.onEvent,
    }),
  );
}

export { CHECK_IDS, type CheckId } from "./core/catalog/check-ids.js";
export {
  PROFILE_IDS,
  type ProfileId,
} from "./core/configuration/profile-ids.js";
export type { ScanEvent, ScanReport };

export type {
  Attribution,
  CheckError,
  CheckResult,
  CheckStatus,
  Finding,
  RunSummary,
  Severity,
  SourceLocation,
} from "./core/findings/types.js";
