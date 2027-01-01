import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type {
  ChangeSet,
  ChangedFile,
} from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixtures } from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";

export async function reactContext(
  environment: "react" | "ink",
  options: {
    readonly filePath?: string;
    readonly cleanSource?: string;
    readonly stagedSource?: string;
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly rules?: Readonly<Record<string, "error" | "off">>;
  } = {},
) {
  const filePath = options.filePath ?? "src/app.tsx";
  const cleanSource =
    options.cleanSource ?? "export const App = () => <main />;\n";
  const stagedSource =
    options.stagedSource ??
    [
      'import { useState } from "react";',
      "export function App({ ready }: { ready: boolean }) {",
      "  if (ready) useState(0);",
      "  return [1, 2].map(value => <span>{value}</span>);",
      "}",
      "",
    ].join("\n");
  const { baseline, staged, live } = await createInspectionFixtures();
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", {
      name: "fixture",
      private: true,
      dependencies: {
        ...(environment === "ink"
          ? { react: "19.0.0", ink: "7.0.0" }
          : { react: "19.0.0", "react-dom": "19.0.0" }),
        ...options.dependencies,
      },
    });
    await fixture.write(filePath, cleanSource);
  }
  await staged.write(filePath, stagedSource);
  const config = resolveConfig({
    schemaVersion: 2,
    profile: "recommended",
    ...(options.rules === undefined
      ? {}
      : { checks: { reactCorrectness: { rules: options.rules } } }),
  });
  const changedFiles = new Map<string, ChangedFile>([
    [
      filePath,
      {
        path: filePath,
        status: "modified",
        addedRanges: [{ start: 1, end: 5 }],
      },
    ],
  ]);
  const changeSet: ChangeSet = {
    files: changedFiles,
    isEmpty: false,
    containsAddedLine(file, line) {
      return (
        changedFiles
          .get(file)
          ?.addedRanges.some(
            ({ start, end }) => line >= start && line <= end,
          ) ?? false
      );
    },
  };
  return {
    fixtures: { baseline, staged, live },
    changedFiles,
    run: {
      repositoryRoot: live.root,
      changeSet,
      config,
      snapshots: {
        baselineDir: baseline.root,
        targetDir: staged.root,
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
      },
      baselineInspection: await inspectRepository(baseline.root),
      targetInspection: await inspectRepository(staged.root),
      target: { id: ".", kind: "workspace", relativeRoot: "." },
      policy: config.checks.reactCorrectness,
      policyForFile: testFilePolicyResolver(config, changeSet),
      signal: new AbortController().signal,
    } satisfies CheckRunContext,
  };
}
