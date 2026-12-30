import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import type { CommitBenchmarkOptions } from "./arguments.mjs";

import type { BenchmarkFixture } from "./benchmark-fixture.mjs";

const COMMAND_TIMEOUT_MS = 600_000;
const MAX_REPORT_BYTES = 128 * 1024 * 1024;

function isolatedEnvironment(runtime: string): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([key]) => !key.startsWith("GITHEAD_"),
  );
  return {
    ...Object.fromEntries(inherited),
    NODE_OPTIONS: "",
    ZEDBEE_TELEMETRY_DISABLED: "1",
    ZEDBEE_NO_UPDATE_CHECK: "1",
    TMPDIR: runtime,
    TMP: runtime,
    TEMP: runtime,
    XDG_CACHE_HOME: join(runtime, "cache"),
  };
}

/** Run the selected installation with its own cache and temporary files. */
export async function createBenchmarkCli(
  { execution }: CommitBenchmarkOptions,
  { cli, repository, comparison, comparisonParents }: BenchmarkFixture,
) {
  const runtime = await mkdtemp(
    join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "zcp-"),
  );
  const env = isolatedEnvironment(runtime);
  // Git names each incoming merge parent this way while a merge hook runs.
  const mergeHeads =
    comparison === "merge"
      ? Object.fromEntries(
          comparisonParents
            .slice(1)
            .map((parent) => [`GITHEAD_${parent}`, parent]),
        )
      : {};
  const invoke = (args: string[], scan = false) =>
    execa(process.execPath, [cli, ...args], {
      cwd: repository,
      extendEnv: false,
      env: scan ? { ...env, ...mergeHeads } : env,
      reject: false,
      stdin: "ignore",
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: MAX_REPORT_BYTES,
      killDescendants: true,
    });
  return {
    runtime,
    cacheRoot: join(runtime, "cache"),
    invoke,
    async stopService() {
      if (execution !== "service") return;
      if ((await invoke(["service", "stop"])).exitCode !== 0)
        throw Error("Benchmark service cleanup failed.");
    },
  };
}

export type BenchmarkCli = Awaited<ReturnType<typeof createBenchmarkCli>>;

/** Which options this installation accepts; older releases had fewer. */
export async function detectCliFeatures({ invoke }: BenchmarkCli) {
  const help = await invoke(["scan", "--help"]);
  if (help.exitCode !== 0)
    throw Error("The selected CLI installation could not start.");
  // False for a release before the command flags were simplified.
  const currentFlags = help.stdout.includes("--debug");
  return {
    currentFlags,
    sourceFreeMessages:
      currentFlags || help.stdout.includes("--diagnostic-messages"),
    uncached: help.stdout.includes("--no-cache"),
  };
}

export type CliFeatures = Awaited<ReturnType<typeof detectCliFeatures>>;
