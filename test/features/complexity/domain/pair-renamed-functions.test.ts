import { describe, expect, it } from "vitest";
import type { Observation } from "../../../../src/core/findings/types.js";
import { pairRenamedFunctions } from "../../../../src/features/complexity/domain/pair-renamed-functions.js";

const FILE = "src/value.ts";
const BODY = [1, 2, 3, 4, 5, 6].map(
  (value) => `  if (a === ${value}) run(${value});`,
);

interface Sample {
  readonly name: string;
  readonly body?: readonly string[];
  readonly value?: number;
}

/** A file holding these functions one after another, and their measurements. */
function snapshot(...functions: readonly Sample[]) {
  const source: string[] = [];
  const observations = functions.map(
    ({ name, body = BODY, value = 7 }): Observation => {
      const startLine = source.length + 1;
      source.push(`export function ${name}(a: number) {`, ...body, "}");
      return {
        check: "cyclomaticComplexity",
        rule: "cyclomatic-complexity",
        identity: `function:${FILE}:${name}`,
        severity: "error",
        message: "Cyclomatic complexity metric.",
        location: { file: FILE, startLine, endLine: source.length },
        entity: { kind: "function", name, file: FILE },
        metric: { name: "cyclomatic-complexity", value, limit: 5 },
      };
    },
  );
  return { observations, files: { [FILE]: source.join("\n") } };
}

function oldNames(
  before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot>,
) {
  return pairRenamedFunctions(
    before,
    before.observations,
    after,
    ({ metric }) => metric!.value > metric!.limit!,
  ).map(({ identity, entity }) => [identity, entity?.name]);
}

const named = (name: string) => [`function:${FILE}:${name}`, name];

describe("pairRenamedFunctions", () => {
  it("follows a renamed function", () => {
    expect(
      oldNames(snapshot({ name: "before" }), snapshot({ name: "after" })),
    ).toEqual([named("after")]);
  });

  it("follows one that was also edited a little", () => {
    const body = BODY.with(0, "  if (a < 1) return;");
    expect(
      oldNames(snapshot({ name: "before" }), snapshot({ name: "after", body })),
    ).toEqual([named("after")]);
  });

  it("does not follow a function that is still there", () => {
    expect(
      oldNames(
        snapshot({ name: "kept" }),
        snapshot({ name: "kept" }, { name: "copy" }),
      ),
    ).toEqual([named("kept")]);
  });

  it("does not follow different code", () => {
    const body = BODY.map((line) => line.replace("run", "stop"));
    expect(
      oldNames(snapshot({ name: "before" }), snapshot({ name: "after", body })),
    ).toEqual([named("before")]);
  });

  it("tells a renamed function from one nested in it", () => {
    const nested = (name: string) => {
      const { observations, files } = snapshot({
        name,
        body: [`  return function inner() {`, ...BODY, "  };"],
      });
      const [outer] = observations;
      const inner: Observation = {
        ...outer!,
        identity: `function:${FILE}:${name}.inner`,
        location: { file: FILE, startLine: 2, endLine: BODY.length + 3 },
        entity: { kind: "function", name: "inner", file: FILE },
      };
      return { observations: [outer!, inner], files };
    };
    expect(oldNames(nested("before"), nested("after"))).toEqual([
      named("after"),
      [`function:${FILE}:after.inner`, "inner"],
    ]);
  });

  it("does not guess between two candidates", () => {
    expect(
      oldNames(
        snapshot({ name: "before" }),
        snapshot({ name: "one" }, { name: "two" }),
      ),
    ).toEqual([named("before")]);
    expect(
      oldNames(
        snapshot({ name: "one" }, { name: "two" }),
        snapshot({ name: "after" }),
      ),
    ).toEqual([named("one"), named("two")]);
  });
});
