import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { sha256 } from "../../scripts/shared/hash.mjs";
import { jsonText } from "../../scripts/shared/json-file.mjs";
import { withTemporaryDirectoryAsync } from "../../scripts/shared/temporary-directory.mjs";
import { loadModule } from "../support/load-module.mjs";
import type * as BuildIdentity from "./build-identity.mjs";
import type * as Cli from "./cli-measurement.mjs";
import type { CoordinatorOptions } from "./coordinator-options.mjs";

import type * as Fixture from "./repository-fixture.mjs";

const { selectBuilds } = await loadModule<typeof BuildIdentity>(
  import.meta.url,
  "./build-identity.mts",
);
const { measureCli } = await loadModule<typeof Cli>(
  import.meta.url,
  "./cli-measurement.mts",
);
const { createRepositoryFixture } = await loadModule<typeof Fixture>(
  import.meta.url,
  "./repository-fixture.mts",
);
const ENTRY_POINT = fileURLToPath(
  new URL("../snapshot-preparation.mts", import.meta.url),
);

/** Measure in a fresh child that imports only the requested build. */
async function measureInWorker(root: string, repository: string) {
  const child = await execa(
    process.execPath,
    [
      "--experimental-strip-types",
      ENTRY_POINT,
      "--worker",
      "--implementation-root",
      root,
      "--repository",
      repository,
    ],
    {
      env: {
        NODE_OPTIONS: "",
        NODE_PATH: "",
        ZEDBEE_TELEMETRY_DISABLED: "1",
        ZEDBEE_NO_UPDATE_CHECK: "1",
      },
    },
  );
  return JSON.parse(child.stdout);
}

async function measureBuild({
  options,
  root,
  repository,
  sampleRoot,
}: {
  options: CoordinatorOptions;
  root: string;
  repository: string;
  sampleRoot: string;
}): Promise<object[]> {
  const rows: object[] = [];
  if (options.kind !== "cli")
    rows.push({
      kind: "preparation",
      ...(await measureInWorker(root, repository)),
    });
  if (options.kind === "preparation") return rows;
  for (const cache of options.cacheModes)
    for (const executor of options.executorModes)
      rows.push({
        kind: "cli",
        ...(await measureCli({
          implementationRoot: root,
          repositoryRoot: repository,
          sampleRoot: `${sampleRoot}-${cache}-${executor}`,
          cache,
          executor,
        })),
      });
  return rows;
}

/** Sample every build on one repository, discarding a first warm-up round. */
async function measureScenario(
  options: CoordinatorOptions,
  temporary: string,
  { count, scenario }: { count: number; scenario: string },
): Promise<object[]> {
  const { roots, samples } = options;
  const repository = join(temporary, `${count}-${scenario}`);
  await mkdir(repository);
  const manifest = await createRepositoryFixture(repository, count, scenario);
  const results: object[] = [];
  for (let sample = -1; sample < samples; sample++) {
    // Alternate the order, so neither build always runs first.
    const order = sample % 2 === 0 ? roots : [...roots].reverse();
    for (const root of order) {
      const rows = await measureBuild({
        options,
        root,
        repository,
        sampleRoot: join(
          temporary,
          "samples",
          `${count}-${scenario}-${sample}-${roots.indexOf(root)}`,
        ),
      });
      if (sample >= 0)
        results.push(
          ...rows.map((row) => ({
            root,
            count,
            scenario,
            sample,
            ...manifest,
            ...row,
          })),
        );
    }
  }
  return results;
}

/** Identify the harness, so results from different versions stay apart. */
async function hashHarness(): Promise<string> {
  const directory = dirname(fileURLToPath(import.meta.url));
  const support = join(directory, "..", "support");
  const files = [
    ENTRY_POINT,
    ...(await readdir(directory)).sort().map((name) => join(directory, name)),
    ...(await readdir(support)).sort().map((name) => join(support, name)),
  ];
  return sha256(
    Buffer.concat(await Promise.all(files.map((path) => readFile(path)))),
  );
}

/** Measure the selected builds and save every sample as one artifact. */
export async function coordinateMeasurements(
  options: CoordinatorOptions,
): Promise<void> {
  const { kind, cacheModes, executorModes, samples, output } = options;
  const builds = await selectBuilds(options);
  await withTemporaryDirectoryAsync(
    "zedbee-preparation-bench-",
    async (temporary) => {
      const results: object[] = [];
      for (const count of options.sizes)
        for (const scenario of options.scenarios)
          results.push(
            ...(await measureScenario(options, temporary, { count, scenario })),
          );
      await builds.assertUnchanged();
      const artifact = {
        schemaVersion: 1,
        kind,
        cacheModes,
        executorModes,
        samples,
        identities: builds.identities,
        ...(builds.selectedRevisions
          ? { selectedRevisions: builds.selectedRevisions }
          : {}),
        harnessHash: await hashHarness(),
        environment: {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          cpu: cpus()[0]?.model,
        },
        memory: "per-child maxRSS normalized from KiB to bytes",
        percentile: "nearest rank",
        results,
      };
      await mkdir(dirname(output), { recursive: true });
      await writeFile(output, jsonText(artifact));
      process.stdout.write(
        `Saved ${results.length} benchmark samples to ${output}\n`,
      );
    },
  );
}
