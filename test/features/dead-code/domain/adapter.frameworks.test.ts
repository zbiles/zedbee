import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deadCodeAdapter } from "../../../../src/features/dead-code/domain/adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { validateDependencyInputs } from "../../../../src/core/checks/cache/captured-dependencies.js";
import { knipName, context } from "./adapter-fixture.js";

describe("captured Next framework entries", () => {
  it.each(["./route-lib.js", "@/route-lib.js"])(
    "keeps grouped dynamic routes reachable through %s while reporting library exports and orphans",
    async (specifier) => {
      const run = await context(
        "export const used = 1;",
        "export const used = 1;",
        { dependencies: { next: "16.0.0", unrelated: "1.0.0" } },
        async (fixture) => {
          await fixture.writeJson("tsconfig.json", {
            compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } },
          });
          await fixture.write(
            "src/app/(group)/[id]/page.tsx",
            `export { default } from '${specifier.startsWith("@") ? specifier : "../../../route-lib.js"}';`,
          );
          await fixture.write(
            "src/route-lib.ts",
            "export default function Page() { return null; }\nexport const unusedRouteExport = 1;",
          );
          await fixture.write("src/orphan.ts", "export const orphan = 1;");
        },
      );
      const result = await deadCodeAdapter.collect(run);
      const observations = result.targetObservations;
      expect(
        observations.some(
          (item) => item.location?.file === "src/app/(group)/[id]/page.tsx",
        ),
      ).toBe(false);
      expect(
        observations.some(
          (item) =>
            item.location?.file === "src/route-lib.ts" &&
            item.entity?.name === knipName("unusedRouteExport"),
        ),
      ).toBe(true);
      expect(
        observations.some((item) => item.location?.file === "src/orphan.ts"),
      ).toBe(true);
      expect(
        observations.some((item) => item.entity?.name === knipName("next")),
      ).toBe(false);
      expect(
        observations.some(
          (item) => item.entity?.name === knipName("unrelated"),
        ),
      ).toBe(true);
    },
  );

  it.each(["js", "mjs", "cjs", "ts", "mts"])(
    "treats next.config.%s as inert source and follows its imports",
    async (extension) => {
      const marker = join((await createInspectionFixture()).root, "executed");
      const run = await context(
        "export const used = 1;",
        "export const used = 1;",
        {
          dependencies: { next: "16.0.0", unrelated: "1.0.0" },
          scripts: { postinstall: `touch ${marker}` },
        },
        async (fixture) => {
          await fixture.write(
            `next.config.${extension}`,
            `import { writeFileSync } from 'node:fs'; import { value } from './config-helper.js'; writeFileSync(${JSON.stringify(marker)}, 'bad'); export default {value};`,
          );
          await fixture.write(
            "config-helper.ts",
            "export const value = 1; export const unusedConfigExport = 2;",
          );
          await fixture.write(
            "next-env.d.ts",
            '/// <reference types="next" />',
          );
        },
      );
      const observations = (await deadCodeAdapter.collect(run))
        .targetObservations;
      expect(
        observations.some(
          (item) => item.location?.file === `next.config.${extension}`,
        ),
      ).toBe(false);
      expect(
        observations.some(
          (item) => item.entity?.name === knipName("unusedConfigExport"),
        ),
      ).toBe(true);
      expect(
        observations.some((item) => item.entity?.name === knipName("next")),
      ).toBe(false);
      expect(
        observations.some(
          (item) => item.entity?.name === knipName("unrelated"),
        ),
      ).toBe(true);
      await expect(access(marker)).rejects.toThrow();
    },
  );
});

it("uses selected snapshot routes instead of contradictory live Next configuration", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { dependencies: { next: "16" } },
    async (fixture) => {
      await fixture.write(
        "route-helper.ts",
        "export const value=1; export const unusedSelectedExport=2;",
      );
      await fixture.write("orphan.ts", "export const orphan=1;");
    },
  );
  await writeFile(
    join(run.snapshots.targetDir, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { next: "16" } }),
  );
  await mkdir(join(run.snapshots.targetDir, "app"), { recursive: true });
  await writeFile(
    join(run.snapshots.targetDir, "app/page.tsx"),
    "import {value} from '../route-helper.js'; export default value;",
  );
  await writeFile(
    join(run.repositoryRoot, "package.json"),
    JSON.stringify({ name: "live", dependencies: { other: "1" } }),
  );
  await writeFile(
    join(run.repositoryRoot, "next.config.js"),
    "throw new Error('live config must not run');",
  );
  const result = await deadCodeAdapter.collect({
    ...run,
    targetInspection: await inspectRepository(run.snapshots.targetDir),
  });
  expect(
    result.baselineObservations.some(
      (item) =>
        item.location?.file === "route-helper.ts" && item.rule === "files",
    ),
  ).toBe(true);
  expect(
    result.targetObservations.some(
      (item) =>
        item.location?.file === "route-helper.ts" && item.rule === "files",
    ),
  ).toBe(false);
  expect(
    result.targetObservations.some(
      (item) => item.entity?.name === knipName("unusedSelectedExport"),
    ),
  ).toBe(true);
  expect(
    result.targetObservations.some(
      (item) => item.location?.file === "orphan.ts",
    ),
  ).toBe(true);
  const reverse = await deadCodeAdapter.collect({
    ...run,
    snapshots: {
      ...run.snapshots,
      baselineDir: run.snapshots.targetDir,
      targetDir: run.snapshots.baselineDir,
    },
    baselineInspection: await inspectRepository(run.snapshots.targetDir),
    targetInspection: run.baselineInspection,
  });
  expect(
    reverse.targetObservations.some(
      (item) =>
        item.location?.file === "route-helper.ts" && item.rule === "files",
    ),
  ).toBe(true);
});

it("isolates sibling framework detection and honors empty root shadowing through the worker", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { workspaces: ["web", "plain"] },
    async (fixture) => {
      await fixture.writeJson("web/package.json", {
        name: "web",
        dependencies: { next: "16" },
      });
      await fixture.writeJson("plain/package.json", { name: "plain" });
      await mkdir(join(fixture.root, "web/app"), { recursive: true });
      await fixture.write("web/src/app/page.tsx", "export default 1;");
      await fixture.write(
        "web/src/pages/index.tsx",
        "import {value} from '../../helper.js'; export default value;",
      );
      await fixture.write(
        "web/helper.ts",
        "export const value=1; export const unusedSiblingExport=2;",
      );
      await fixture.write("plain/app/page.tsx", "export default 1;");
    },
  );
  const web = (
    await deadCodeAdapter.collect({
      ...run,
      target: { id: "web", kind: "workspace", relativeRoot: "web" },
    })
  ).targetObservations;
  expect(
    web.some(
      (item) =>
        item.location?.file === "web/src/app/page.tsx" && item.rule === "files",
    ),
  ).toBe(true);
  expect(
    web.some((item) => item.location?.file === "web/src/pages/index.tsx"),
  ).toBe(false);
  expect(
    web.some((item) => item.entity?.name === knipName("unusedSiblingExport")),
  ).toBe(true);
  const plain = (
    await deadCodeAdapter.collect({
      ...run,
      target: { id: "plain", kind: "workspace", relativeRoot: "plain" },
    })
  ).targetObservations;
  expect(
    plain.some(
      (item) =>
        item.location?.file === "plain/app/page.tsx" && item.rule === "files",
    ),
  ).toBe(true);
});

it("keeps captured Vite modules and their imports reachable while preserving orphan and unused-export findings", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { devDependencies: { vite: "7", "unused-plugin": "1" } },
    async (f) => {
      await f.write(
        "index.html",
        '<script type="module" src="/src/bootstrap.tsx?version=1#start"></script>',
      );
      await f.write(
        "src/bootstrap.tsx",
        'import {value} from "./reachable.js"; console.log(value);',
      );
      await f.write(
        "src/reachable.ts",
        "export const value=1; export const unusedViteExport=2;",
      );
      await f.write("src/orphan.ts", "export const orphan=1;");
      await f.write(
        "vite.config.ts",
        'import {value} from "./config-helper.js"; export default {value};',
      );
      await f.write("config-helper.ts", "export const value=1;");
    },
  );
  const result = await deadCodeAdapter.collect(run);
  const observations = result.targetObservations;
  for (const file of [
    "src/bootstrap.tsx",
    "config-helper.ts",
    "vite.config.ts",
  ])
    expect(observations.some((item) => item.location?.file === file)).toBe(
      false,
    );
  expect(
    observations.some(
      (item) => item.entity?.name === knipName("unusedViteExport"),
    ),
  ).toBe(true);
  expect(
    observations.some((item) => item.location?.file === "src/orphan.ts"),
  ).toBe(true);
  expect(
    observations.some((item) => item.entity?.name === knipName("vite")),
  ).toBe(false);
  expect(
    observations.some(
      (item) => item.entity?.name === knipName("unused-plugin"),
    ),
  ).toBe(true);
  expect(result.dependencyInputs?.probes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "target:index.html", kind: "file" }),
      expect.objectContaining({ path: "target:vite.config.ts", kind: "file" }),
      expect.objectContaining({
        path: "target:vite.config.js",
        kind: "missing",
      }),
    ]),
  );
  expect(validateDependencyInputs(result.dependencyInputs, run, "knip")).toBe(
    true,
  );
  await writeFile(
    join(run.snapshots.targetDir, "index.html"),
    '<script type=module src="/src/orphan.ts"></script>',
  );
  expect(validateDependencyInputs(result.dependencyInputs, run, "knip")).toBe(
    false,
  );
});

it("accepts a newly configured explicit entry absent from baseline while validating the staged side", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    {},
    async (f) => {
      await f.write("src/new-start.ts", "console.log(1);");
    },
  );
  await rm(join(run.snapshots.baselineDir, "src/new-start.ts"));
  const config = resolveConfig({
    schemaVersion: 2,
    profile: "thorough",
    checks: { deadCode: { entryPoints: ["src/new-start.ts"] } },
  });
  const result = await deadCodeAdapter.collect({
    ...run,
    config,
    policy: config.checks.deadCode,
    baselineInspection: await inspectRepository(run.snapshots.baselineDir),
  });
  expect(
    result.targetObservations.some(
      (item) => item.location?.file === "src/new-start.ts",
    ),
  ).toBe(false);
});

it("roots contained HTML source symlinks without inventing a cross-workspace entry", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { devDependencies: { vite: "7" } },
    async (f) => {
      await f.write(
        "index.html",
        '<script type=module src="/src/alias.ts"></script>',
      );
      await f.write("src/bootstrap.ts", "console.log(1);");
      await f.symlink("bootstrap.ts", "src/alias.ts");
    },
  );
  const result = await deadCodeAdapter.collect(run);
  expect(
    result.targetObservations.filter(
      (item) =>
        item.rule === "files" &&
        ["src/alias.ts", "src/bootstrap.ts"].includes(
          item.location?.file ?? "",
        ),
    ),
  ).toEqual([]);
});
