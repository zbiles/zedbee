import { cp, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { importBuilt } from "../support/built-modules.mjs";
import type * as Harness from "../support/cli-harness.mjs";
import { loadModule } from "../support/load-module.mjs";
import { matchesCacheMode } from "../support/sample-modes.mjs";
import type { CacheMode, ExecutorMode } from "./matrix-values.mjs";
import type * as Memory from "./process-memory.mjs";

const { runCompleteCli } = await loadModule<typeof Harness>(
  import.meta.url,
  "../support/cli-harness.mts",
);
const { sampleProcessTree } = await loadModule<typeof Memory>(
  import.meta.url,
  "./process-memory.mts",
);

export interface CliSampleOptions {
  implementationRoot: string;
  repositoryRoot: string;
  sampleRoot: string;
  cache: CacheMode;
  executor: ExecutorMode;
}

interface ServiceStatus {
  state: string;
  pid: number;
}

type Installation = Awaited<ReturnType<typeof installSample>>;

function decision(report: any) {
  return {
    mode: report.mode,
    baseline: report.baseline,
    target: report.target,
    changedFileCount: report.changedFileCount,
    outcome: report.outcome,
    exitCode: report.exitCode,
    checks: report.checks.map(
      ({ durationMs: _duration, ...check }: any) => check,
    ),
  };
}

/** Give the sample its own installation, and so its own service namespace. */
async function installSample({
  implementationRoot,
  sampleRoot,
}: CliSampleOptions) {
  const root = join(sampleRoot, "installation");
  await mkdir(root, { recursive: true });
  // Physical copies keep the installation identity checks intact. Dependencies
  // come from the lockfile install; benchmark setup is outside measured time.
  await cp(join(implementationRoot, "dist"), join(root, "dist"), {
    recursive: true,
  });
  await cp(
    join(implementationRoot, "package.json"),
    join(root, "package.json"),
  );
  // Resolving runtime dependencies via a link is valid here; the prebuilt dist
  // already contains the physically verified vendored files.
  await symlink(
    join(implementationRoot, "node_modules"),
    join(root, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const client = await importBuilt(root, "features/service/domain/client.js");
  const { serviceLocation, serviceIdentity } = await importBuilt(
    root,
    "features/service/domain/identity.js",
  );
  const location = await serviceLocation();
  const identity = await serviceIdentity();
  if ((await client.serviceStatus()).state !== "stopped")
    throw new Error("Sample service namespace was not empty");
  return {
    root,
    location,
    identity,
    serviceStatus: (): Promise<ServiceStatus> => client.serviceStatus(),
    stopService: (): Promise<ServiceStatus> => client.stopService(),
  };
}

function createScan(
  options: CliSampleOptions,
  installation: Installation,
  onSpawn: (pid: number) => void,
) {
  const observations = join(options.sampleRoot, "observed.json");
  const cache = join(options.sampleRoot, "cache");
  return {
    clearCache: () => rm(cache, { recursive: true, force: true }),
    readObservations: async () =>
      JSON.parse(await readFile(observations, "utf8")),
    run: () =>
      runCompleteCli({
        repositoryRoot: options.repositoryRoot,
        cliPath: join(installation.root, "dist/cli.js"),
        args: [
          "scan",
          "--format",
          "json",
          "--source",
          "omit",
          ...(options.cache === "off" ? ["--no-cache"] : []),
          ...(options.executor === "local" ? ["--no-service"] : []),
        ],
        env: {
          XDG_CACHE_HOME: cache,
          ZEDBEE_TELEMETRY_DISABLED: "1",
          ZEDBEE_BENCH_IMPLEMENTATION: installation.root,
          ZEDBEE_BENCH_OBSERVATIONS: observations,
        },
        // runCompleteCli clears NODE_OPTIONS, so the observer has to be an
        // explicit Node argument.
        nodeArguments: [
          "--import",
          fileURLToPath(new URL("./cli-observer.mjs", import.meta.url)),
        ],
        onSpawn,
      }),
  };
}

/** Warm only what this sample declares warm; returns a warm service's pid. */
async function primeSample(
  { cache, executor }: CliSampleOptions,
  installation: Installation,
  scan: ReturnType<typeof createScan>,
): Promise<number | undefined> {
  if (executor !== "warm-service" && cache !== "warm") return undefined;
  await scan.run();
  const state = await installation.serviceStatus();
  if (executor === "warm-service" && state.state !== "running")
    throw new Error("Warm service did not start");
  if (executor === "cold-service") await installation.stopService();
  if (cache !== "warm") await scan.clearCache();
  return executor === "warm-service" ? state.pid : undefined;
}

async function assertServiceUse({
  installation,
  executor,
  serviceSessions,
  after,
  primedPid,
}: {
  installation: Installation;
  executor: ExecutorMode;
  serviceSessions: number;
  after: ServiceStatus;
  primedPid: number | undefined;
}) {
  if (executor === "local") {
    if (serviceSessions !== 0 || after.state !== "stopped")
      throw new Error("Local sample used a service");
    return;
  }
  if (serviceSessions === 0 || after.state !== "running")
    throw new Error("Service sample fell back to local");
  if (primedPid !== undefined && after.pid !== primedPid)
    throw new Error("Warm service was not reused");
  const { ServiceState } = await importBuilt(
    installation.root,
    "features/service/domain/state.js",
  );
  const record = await new ServiceState(installation.location.directory).read();
  if (record?.identity !== installation.identity.content)
    throw new Error("Service build identity mismatch");
}

function assertRequiredChecksRan(report: any) {
  if (
    report.outcome !== "pass" ||
    !report.checks.some(
      (check: any) => check.checkId === "types" && check.status === "completed",
    )
  )
    throw new Error("CLI sample did not execute required checks");
}

/** All setup/priming is outside the timer; each call owns its service install. */
export async function measureCli(options: CliSampleOptions) {
  const { cache, executor } = options;
  const installation = await installSample(options);
  const memory = sampleProcessTree();
  const scan = createScan(options, installation, memory.add);
  try {
    const primedPid = await primeSample(options, installation, scan);
    if (primedPid !== undefined) memory.add(primedPid);
    const before = await installation.serviceStatus();
    if (executor === "cold-service" && before.state !== "stopped")
      throw new Error("Cold service already running");
    const result = await scan.run();
    const observed = await scan.readObservations();
    const report = JSON.parse(result.stdout);
    assertRequiredChecksRan(report);
    if (!matchesCacheMode(cache, observed))
      throw new Error("Declared cache mode was not exercised");
    const after = await installation.serviceStatus();
    await assertServiceUse({
      installation,
      executor,
      serviceSessions: observed.serviceSessions,
      after,
      primedPid,
    });
    if (after.state === "running") memory.add(after.pid);
    return {
      durationMs: result.durationMs,
      observed,
      decision: decision(report),
      service: after,
      cacheMode: cache,
      executorMode: executor,
      serviceTreeMemory: await memory.stop(),
    };
  } finally {
    await memory.stop();
    if ((await installation.stopService()).state !== "stopped")
      throw new Error("Sample-owned service did not stop");
    await rm(options.sampleRoot, { recursive: true, force: true });
  }
}
