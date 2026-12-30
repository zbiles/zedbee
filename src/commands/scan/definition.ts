import type { TelemetryCommandContext } from "../../telemetry/command-context.js";
import type { TelemetrySummary } from "../../telemetry/command-run.js";
import { Option } from "commander";
import { isGitObjectId } from "../../core/git/comparison/base-ref.js";
import type { RequestedOutputFormat } from "../../scan/reporting-options.js";
import { Environment } from "../../shared/settings/environment.js";
import { defined } from "../../shared/defined.js";
import { defineCommand } from "../../shared/command/command-definition.js";
import {
  animationsFlag,
  colorFlag,
  configFlag,
  debugFlag,
  formatFlag,
  serviceFlag,
  trustFlag,
  type AnimationOptions,
  type ColorOptions,
  type ConfigOptions,
  type TrustOptions,
} from "../../shared/command/flags.js";

interface ScanOptions
  extends
    ConfigOptions,
    ColorOptions,
    AnimationOptions,
    TrustOptions<"prettier"> {
  readonly format: RequestedOutputFormat;
  readonly base?: string;
  readonly merge?: boolean;
  readonly workingTree?: boolean;
  readonly hookInvocation?: boolean;
  readonly source?: "include" | "omit";
  readonly messages?: "contextual" | "source-free";
  readonly timeout?: string;
  readonly cache: boolean;
  readonly service: boolean;
  readonly debug?: boolean;
}

const TARGET_OPTIONS = [
  new Option(
    "--base <ref>",
    "scan committed HEAD changes since the unique merge base with this ref",
  ),
  new Option(
    "--merge",
    "compare the staged merge against every parent",
  ).conflicts("base"),
  new Option(
    "--working-tree",
    "scan all current edits, including unstaged and untracked files, without staging them",
  ).conflicts(["base", "merge", "hookInvocation"]),
  new Option(
    "--hook-invocation",
    "mark a generated Git hook invocation",
  ).hideHelp(),
];

const REPORT_OPTIONS = [
  formatFlag(["auto", "ink", "text", "json", "sarif"]),
  new Option("--source <policy>", "source excerpts in the report").choices([
    "include",
    "omit",
  ]),
  new Option(
    "--messages <policy>",
    "managed messages with local names, or source-free for sharing",
  ).choices(["contextual", "source-free"]),
];

const EXECUTION_OPTIONS = [
  configFlag(),
  new Option(
    "--timeout <duration>",
    'stop a Git command after this long, such as 30s, or "off"',
  ),
  trustFlag(
    ["prettier"],
    "for this run, allow the project's own formatter: prettier",
  ),
  new Option("--no-cache", "neither read nor save analysis results"),
  serviceFlag(),
  debugFlag(),
  colorFlag(),
  animationsFlag(),
];

/**
 * Git provides GITHEAD_<oid> inside the automatic merge hook of `git pull`. A
 * later commit of a user's conflict resolution uses MERGE_HEAD instead.
 */
function isAutomaticPullMerge(options: ScanOptions): boolean {
  return (
    options.hookInvocation === true &&
    options.base === undefined &&
    options.format !== "json" &&
    options.format !== "sarif" &&
    /^pull(?: |$)/u.test(Environment.current.gitReflogAction) &&
    Environment.current.gitMergeHeads.some(isGitObjectId)
  );
}

export const scanCommand = (
  executeScanCommand?: typeof import("./command.js").executeScanCommand,
) =>
  defineCommand<ScanOptions, TelemetryCommandContext>({
    name: "scan",
    description: "scan staged changes, the working tree, or a committed target",
    options: [...TARGET_OPTIONS, ...REPORT_OPTIONS, ...EXECUTION_OPTIONS],
    updateNotice: true,
    needsPackages: true,
    skip: (options) =>
      isAutomaticPullMerge(options)
        ? "Swarm skipped the automatic pull merge."
        : undefined,
    async run(options, context) {
      const execute =
        executeScanCommand ?? (await import("./command.js")).executeScanCommand;
      const { base, config, trust, cache, ...rest } = options;
      return execute(
        defined({
          ...rest,
          cwd: context.cwd,
          baseRef: base,
          configPath: config,
          cache: cache ? undefined : (false as const),
          projectPrettierTrust: trust?.includes("prettier"),
          signal: context.signal,
          telemetrySummary: (value: TelemetrySummary) =>
            context.telemetry?.summary(value),
          telemetryObserver:
            context.telemetry?.scanReport === undefined
              ? undefined
              : context.telemetry,
        }),
        context.io,
      );
    },
  });
