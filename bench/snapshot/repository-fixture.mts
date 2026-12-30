import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { sha256 } from "../../scripts/shared/hash.mjs";

const WORKSPACES = ["web", "e2e", "extension"] as const;
const WRITE_BATCH = 32;
const LARGE_FILE_BYTES = 16 * 1024 * 1024;

const CHECKS = [
  "formatting",
  "lint",
  "types",
  "secrets",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "structuralSecurity",
  "reactCorrectness",
  "reactAccessibility",
  "duplication",
  "dependencyArchitecture",
  "deadCode",
  "vulnerabilities",
];

function fixtureGit(root: string) {
  return (parameters: string[]) =>
    execa("git", parameters, {
      cwd: root,
      env: {
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Benchmark",
        GIT_AUTHOR_EMAIL: "bench@example.invalid",
        GIT_COMMITTER_NAME: "Benchmark",
        GIT_COMMITTER_EMAIL: "bench@example.invalid",
        HUSKY: "0",
      },
    });
}

function compilerConfig(strict: boolean): string {
  return JSON.stringify({
    compilerOptions: {
      strict,
      types: [],
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      resolveJsonModule: true,
      esModuleInterop: true,
    },
    include: ["src"],
  });
}

async function writeProject(root: string): Promise<void> {
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "snapshot-benchmark",
      private: true,
      workspaces: WORKSPACES,
    }),
  );
  await writeFile(
    join(root, ".zedbeerc.jsonc"),
    JSON.stringify({
      schemaVersion: 1,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECKS.map((id) => [id, id === "types" ? "error" : "off"]),
      ),
    }),
  );
  for (const name of WORKSPACES) {
    await mkdir(join(root, name, "src", "deep", "nested"), { recursive: true });
    await writeFile(
      join(root, name, "package.json"),
      JSON.stringify({ name, private: true }),
    );
    await writeFile(join(root, name, "tsconfig.json"), compilerConfig(true));
  }
}

/** Write in bounded batches; the count excludes Git internals and cache. */
async function writeSources(root: string, count: number): Promise<void> {
  for (let offset = 0; offset < count; offset += WRITE_BATCH)
    await Promise.all(
      Array.from(
        { length: Math.min(WRITE_BATCH, count - offset) },
        async (_, i) => {
          const index = offset + i;
          const name = WORKSPACES[index % 3]!;
          await writeFile(
            join(
              root,
              name,
              "src",
              index % 2 ? "deep/nested" : "",
              `value-${index}.ts`,
            ),
            `export const value = ${index};\n`,
          );
        },
      ),
    );
  await writeFile(join(root, "web", "src", "data.json"), '{"value":1}\n');
  await writeFile(
    join(root, "web", "src", "consumer.ts"),
    'import data from "./data.json";\nexport const value: number = data.value;\n',
  );
}

/** Make the one change that the scenario measures. */
async function writeChange(root: string, scenario: string): Promise<void> {
  const web = join(root, "web");
  if (scenario === "ts")
    await writeFile(
      join(web, "src", "value-0.ts"),
      "export const value = 42;\n",
    );
  else if (scenario === "config")
    await writeFile(join(web, "tsconfig.json"), compilerConfig(false));
  else await writeFile(join(web, "src", "data.json"), '{"value":2}\n');
}

/** Commit a synthetic project, stage one change, and identify the result. */
export async function createRepositoryFixture(
  root: string,
  count: number,
  scenario: string,
) {
  const git = fixtureGit(root);
  await git(["init", "--quiet"]);
  await writeProject(root);
  await writeSources(root, count);
  if (scenario === "large")
    await writeFile(
      join(root, "unchanged.bin"),
      Buffer.alloc(LARGE_FILE_BYTES, 65),
    );
  await git(["add", "."]);
  await git(["commit", "--quiet", "-m", "baseline"]);
  await writeChange(root, scenario);
  await git(["add", "."]);
  const manifest = await git(["ls-files", "--stage", "-z"]);
  return {
    files: manifest.stdout.split("\0").filter(Boolean).length,
    manifestHash: sha256(manifest.stdout),
  };
}
