import { execFileSync } from "node:child_process";
import { cpus, release, totalmem, version } from "node:os";

export function captureEnvironment(
  repository: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const git = (...args: string[]): string | null => {
    try {
      return execFileSync("git", args, {
        cwd: repository,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return null;
    }
  };
  const status = git("status", "--porcelain", "--untracked-files=normal");
  const processors = cpus();
  // Record only benchmark context, never the whole environment or a hostname.
  return {
    capturedAt: new Date().toISOString(),
    machine: env.ZEDBEE_BENCHMARK_MACHINE ?? null,
    commit: git("rev-parse", "HEAD"),
    workingTreeDirty: status === null ? null : status.length > 0,
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    osRelease: release(),
    osVersion: version(),
    cpuModels: [...new Set(processors.map((cpu) => cpu.model))],
    logicalCpus: processors.length,
    memoryBytes: totalmem(),
    githubActions:
      env.GITHUB_ACTIONS === "true"
        ? {
            runUrl:
              env.GITHUB_SERVER_URL &&
              env.GITHUB_REPOSITORY &&
              env.GITHUB_RUN_ID
                ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}${env.GITHUB_RUN_ATTEMPT ? `/attempts/${env.GITHUB_RUN_ATTEMPT}` : ""}`
                : null,
            job: env.GITHUB_JOB ?? null,
            runnerEnvironment: env.RUNNER_ENVIRONMENT ?? null,
            runnerLabel: env.ZEDBEE_BENCHMARK_RUNNER ?? null,
            image: env.ImageOS ?? null,
            imageVersion: env.ImageVersion ?? null,
          }
        : null,
  };
}
