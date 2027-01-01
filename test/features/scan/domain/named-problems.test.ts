import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { ObservationCacheStore } from "../../../../src/core/checks/cache/store.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const token = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;

async function project() {
  const repo = await createGitRepository("zedbee-named-problems-");
  const manifest = (dependencies: object) =>
    repo.write(
      "package.json",
      JSON.stringify({
        name: "app",
        type: "module",
        main: "src/index.ts",
        dependencies,
      }),
    );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "thorough",
      checks: {
        formatting: "off",
        lint: "off",
        types: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
        structuralSecurity: "off",
        secrets: "off",
        duplication: "off",
        reactCorrectness: "off",
        reactAccessibility: "off",
        vulnerabilities: "off",
      },
    }),
  );
  await manifest({ "old-package": "1" });
  await repo.write("src/index.ts", "export {};\n");
  await repo.commitAll("baseline");

  const root = await mkdtemp(join(tmpdir(), "zedbee-named-cache-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const cache = new ObservationCacheStore({ root });
  let analyzed = 0;
  const scan = async (diagnosticMessages?: "contextual" | "source-free") => {
    await repo.git(["add", "."]);
    analyzed = 0;
    const executor = createLocalAnalyzerExecutor();
    try {
      const report = await runScan({
        repositoryRoot: repo.root,
        executor,
        cache: {
          get: (key) => cache.get(key),
          set: (key, value) => {
            analyzed += 1;
            return cache.set(key, value);
          },
        },
        ...(diagnosticMessages === undefined ? {} : { diagnosticMessages }),
      });
      expect(report.checks.map(({ status }) => status)).not.toContain(
        "incomplete",
      );
      return report.summary.findings.map(({ message }) => message).sort();
    } finally {
      await executor.close();
    }
  };
  const cached = async () =>
    (
      await Promise.all(
        (await readdir(root)).map((file) => readFile(join(root, file), "utf8")),
      )
    ).join("\n");
  return { repo, manifest, scan, cached, analyzed: () => analyzed };
}

it("names what each new problem is about, but not in the cache", async () => {
  const { repo, manifest, scan, cached } = await project();
  await manifest({ "old-package": "1", "left-pad": "1" });
  await repo.write(
    "src/index.ts",
    'import chalk from "chalk";\nimport { b } from "./b.js";\nimport "./gone.js";\nexport const a = 1;\nconsole.log(chalk, b);\n',
  );
  await repo.write(
    "src/b.ts",
    'import { c } from "./c.js";\nexport const b = c;\nexport const spare = 2;\n',
  );
  await repo.write(
    "src/c.ts",
    'import { a } from "./index.js";\nexport const c = () => a;\n',
  );
  const named = [
    "Dependency cycle 'src/b.ts > src/c.ts > src/index.ts > src/b.ts' introduced or enlarged.",
    "Dependency cycle 'src/c.ts > src/index.ts > src/b.ts > src/c.ts' introduced or enlarged.",
    "Dependency cycle 'src/index.ts > src/b.ts > src/c.ts > src/index.ts' introduced or enlarged.",
    "Export 'spare' is unused.",
    "Import './gone.js' cannot be resolved.",
    "Imported dependency 'chalk' is not declared.",
    "Imported package 'chalk' is not declared as a production dependency.",
    "Production dependency 'left-pad' is unused.",
  ];
  const first = await scan();
  for (const message of named) expect(first).toContain(message);
  const stored = await cached();
  expect(stored).toContain("Export is unused.");
  expect(stored).not.toMatch(/'(?:spare|chalk|left-pad|\.\/gone\.js)'/u);

  expect(await scan()).toEqual(first);
  const sourceFree = await scan("source-free");
  expect(sourceFree).toHaveLength(first.length);
  expect(sourceFree.join("\n")).not.toMatch(/spare|chalk|left-pad|gone|src\//u);
});

it("reuses saved results when only old problems remain", async () => {
  const { repo, scan, analyzed } = await project();
  await repo.write("src/index.ts", "export const a = 1;\n");
  expect(await scan()).toEqual([]);
  expect(analyzed()).toBeGreaterThan(0);
  expect(await scan()).toEqual([]);
  expect(analyzed()).toBe(0);
});

it("hides a name that looks like a secret", async () => {
  const { repo, scan } = await project();
  await repo.write(
    "src/index.ts",
    'import { used } from "./b.js";\nconsole.log(used);\n',
  );
  await repo.write(
    "src/b.ts",
    `export const used = 1;\nexport const ${token} = 2;\n`,
  );
  const messages = await scan();
  expect(messages).toContain("Export '[redacted value]' is unused.");
  expect(messages.join("\n")).not.toContain(token);
});
