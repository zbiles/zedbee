import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { selectBaseline } from "../../bench/phases/baseline-selection.mjs";

import { captureEnvironment } from "../../bench/phases/environment.mjs";

import {
  renderBaselineReport,
  writeBaselineReport,
} from "../../bench/phases/history-file.mjs";

import {
  parseBaselineReport,
  parseBenchmarkHistory,
} from "../../bench/phases/history-parser.mjs";

it("records the Actions run and runner image without copying unrelated environment data", () => {
  const environment = captureEnvironment(process.cwd(), {
    GITHUB_ACTIONS: "true",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "example/project",
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_JOB: "verify",
    RUNNER_ENVIRONMENT: "github-hosted",
    ZEDBEE_BENCHMARK_RUNNER: "ubuntu-latest",
    ImageOS: "ubuntu24",
    ImageVersion: "20260927.1.0",
    SECRET_TOKEN: "must-not-appear",
  });
  expect(environment.githubActions).toMatchObject({
    runUrl: "https://github.com/example/project/actions/runs/123/attempts/2",
    runnerLabel: "ubuntu-latest",
    image: "ubuntu24",
    imageVersion: "20260927.1.0",
  });
  expect(environment.node).toBe(process.version);
  expect(environment.platform).toBe(process.platform);
  expect(environment.commit).toMatch(/^[a-f0-9]{40}$/);
  expect(JSON.stringify(environment)).not.toContain("must-not-appear");
});

it("stores full-precision timings and environment in a single readable baseline", async () => {
  const root = await mkdtemp(join(tmpdir(), "zedbee-benchmark-report-"));
  try {
    const baseline = {
      schemaVersion: 1 as const,
      environment: captureEnvironment(process.cwd(), {}),
      fixtures: {
        small: {
          "adapter.lint.execute": { coldMs: 544.959, warmMs: 514.8498 },
        },
      },
    };
    await writeBaselineReport(root, baseline);
    expect(await readdir(root)).toEqual(["README.md"]);
    const report = await readFile(join(root, "README.md"), "utf8");
    expect(report).toContain("| Lint | 544.959 | 514.8498 |");
    expect(report).not.toContain("<!--");
    expect(parseBenchmarkHistory(report)[0]?.fixtures).toEqual({
      small: { "adapter.lint.execute": { coldMs: 544.959, warmMs: 514.8498 } },
    });
    expect(report).toContain(process.version);
    expect(report).toContain(baseline.environment.commit!);
    expect(baseline.environment.githubActions).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("appends dated runs, preserves earlier results, and compares only matching environments", async () => {
  const root = await mkdtemp(join(tmpdir(), "zedbee-benchmark-history-"));
  try {
    const environment = {
      ...captureEnvironment(process.cwd(), {}),
      capturedAt: "2026-09-01T00:00:00Z",
    };
    const first = {
      schemaVersion: 1 as const,
      environment,
      fixtures: {
        small: { "adapter.lint.execute": { coldMs: 100, warmMs: 80 } },
      },
    };
    await writeBaselineReport(root, first);
    const original = await readFile(join(root, "README.md"), "utf8");
    await writeBaselineReport(root, {
      ...first,
      environment: {
        ...environment,
        capturedAt: "2026-09-02T00:00:00Z",
        cpuModels: ["Different CPU"],
      },
      fixtures: {
        small: { "adapter.lint.execute": { coldMs: 20, warmMs: 10 } },
      },
    });
    const second = {
      ...first,
      environment: { ...environment, capturedAt: "2026-09-03T00:00:00Z" },
      fixtures: {
        small: { "adapter.lint.execute": { coldMs: 125, warmMs: 60 } },
      },
    };
    await writeBaselineReport(root, second);
    const report = await readFile(join(root, "README.md"), "utf8");
    expect(report.startsWith(original)).toBe(true);
    const runs = parseBenchmarkHistory(report);
    expect(runs).toHaveLength(3);
    expect(runs[0]?.fixtures.small?.["adapter.lint.execute"]).toEqual({
      coldMs: 100,
      warmMs: 80,
    });
    expect(
      selectBaseline(runs, environment).fixtures.small?.[
        "adapter.lint.execute"
      ],
    ).toEqual({ coldMs: 125, warmMs: 60 });
    expect(report).toContain("+25 ms (+25.00%)");
    expect(report).toContain("-20 ms (-25.00%)");
    expect(() =>
      selectBaseline(runs, { ...environment, node: "v99.0.0" }),
    ).toThrow(/matching environment/);
    expect(await readdir(root)).toEqual(["README.md"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("retains historical measurements without guessing their environment", () => {
  const history = parseBenchmarkHistory(
    renderBaselineReport({
      schemaVersion: 1,
      provenance: "GitHub Actions; original environment not recorded",
      fixtures: {
        small: {
          "adapter.lint.execute": { coldMs: 544.959, warmMs: 514.8498 },
        },
      },
    }),
  );
  expect(history[0]?.fixtures.small?.["adapter.lint.execute"]?.coldMs).toBe(
    544.959,
  );
  expect(() =>
    selectBaseline(history, captureEnvironment(process.cwd(), {})),
  ).toThrow(/matching environment/);
});

it("reads plain phase labels and edited timings regardless of table alignment", () => {
  const report = `## Results\r
### small fixture\r
| Phase | First batch (ms) | Subsequent batch (ms) |\r
| :--- | ---: | ---: |\r
| Lint    | 12.3456 | 0 |\r
### monorepo fixture\r
| Phase | First batch (ms) | Subsequent batch (ms) |\r
| --- | ---: | ---: |\r
| Inspection | 7 | 8 |\r
## Notes\r
Unrelated prose.\r
`;
  expect(parseBaselineReport(report).fixtures).toEqual({
    small: { "adapter.lint.execute": { coldMs: 12.3456, warmMs: 0 } },
    monorepo: { inspection: { coldMs: 7, warmMs: 8 } },
  });
});

it.each([
  "| Lint | NaN | 1 |",
  "| Lint | -1 | 1 |",
  "| Lint | | 1 |",
  "| Unknown phase | 1 | 1 |",
  "| Lint | 1 | 1 |\n| Lint | 2 | 2 |",
  "",
])("rejects invalid or ambiguous baseline rows: %s", (row) => {
  expect(() =>
    parseBaselineReport(`## Results\n### small fixture\n${row}\n`),
  ).toThrow();
});

it("does not attribute historical measurements to the computer rendering the report", () => {
  const report = renderBaselineReport({ schemaVersion: 1, fixtures: {} });
  expect(report).toContain("Not recorded");
  expect(report).not.toContain(process.version);
});
