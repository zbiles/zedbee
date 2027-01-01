import { expect, it } from "vitest";
import type { ObservationCheckAdapter } from "../../../../src/core/checks/contract/adapter.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { reactAccessibilityAdapter } from "../../../../src/features/react/domain/accessibility-adapter.js";
import { reactCorrectnessAdapter } from "../../../../src/features/react/domain/correctness-adapter.js";
import { reactContext } from "./correctness-adapter-fixture.js";

interface Edit {
  readonly before: readonly string[];
  readonly after: readonly string[];
  /** The lines the edit added, counted from one. */
  readonly added: readonly number[];
}

async function newProblems(
  adapter: ObservationCheckAdapter,
  { before, after, added }: Edit,
): Promise<readonly string[]> {
  const { changedFiles, run } = await reactContext("react", {
    cleanSource: `${before.join("\n")}\n`,
    stagedSource: `${after.join("\n")}\n`,
  });
  changedFiles.set("src/app.tsx", {
    path: "src/app.tsx",
    status: "modified",
    addedRanges: added.map((line) => ({ start: line, end: line })),
  });
  const id = adapter.id as "reactCorrectness" | "reactAccessibility";
  const context = { ...run, policy: run.config.checks[id] };
  const { findings } = await observationCheckResult(
    id,
    await adapter.collect(context),
    context,
    true,
  );
  return findings
    .filter(({ attribution }) => attribution.staged)
    .map(({ rule, location }) => `${rule}:${location?.startLine}`);
}

const effect = (body: string) => [
  'import { useEffect } from "react";',
  "export function App({ id, n }: { id: number; n: number }) {",
  "  useEffect(() => {",
  `    document.title = String(${body});`,
  "  }, [id]);",
  "  return null;",
  "}",
];

const image = (...attributes: readonly string[]) => [
  "export const App = () => (",
  "  <img",
  ...attributes.map((attribute) => `    ${attribute}`),
  "  />",
  ");",
];

it("reports a dependency that an edited effect now needs", async () => {
  expect(
    await newProblems(reactCorrectnessAdapter, {
      before: effect("id"),
      after: effect("id + n"),
      added: [4],
    }),
  ).toEqual(["react-hooks/exhaustive-deps:5"]);
});

it("reports a hook that an early return was put above", async () => {
  const component = (...first: readonly string[]) => [
    'import { useState } from "react";',
    "export function App({ ready }: { ready: boolean }) {",
    ...first,
    "  const [count] = useState(0);",
    "  return count;",
    "}",
  ];
  expect(
    await newProblems(reactCorrectnessAdapter, {
      before: component(),
      after: component("  if (!ready) return null;"),
      added: [3],
    }),
  ).toEqual(["react-hooks/rules-of-hooks:4"]);
});

it("reports an image whose description was deleted", async () => {
  expect(
    await newProblems(reactAccessibilityAdapter, {
      before: image('src="a.png"', 'alt="A"'),
      after: image('src="a.png"'),
      added: [],
    }),
  ).toEqual(["jsx-a11y/alt-text:2"]);
});

it.each<[string, Edit]>([
  [
    "a line above it changes",
    {
      before: ["export const a = 1;", ...image('src="a.png"')],
      after: ["export const a = 2;", ...image('src="a.png"')],
      added: [1],
    },
  ],
  [
    "lines above it are deleted",
    {
      before: ["const a = 1;", "const b = 2;", ...image('src="a.png"')],
      after: image('src="a.png"'),
      added: [],
    },
  ],
  [
    "a line inside it is deleted",
    {
      before: image('src="a.png"', 'id="a"'),
      after: image('src="a.png"'),
      added: [],
    },
  ],
])("leaves an old problem alone when %s", async (_name, edit) => {
  expect(await newProblems(reactAccessibilityAdapter, edit)).toEqual([]);
});
