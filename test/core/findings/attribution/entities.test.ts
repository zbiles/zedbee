import {
  sourceEntityName,
  syntaxIdentity,
} from "../../../helpers/source-identity.js";
import { describe, expect, it, vi } from "vitest";
import {
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../../src/core/findings/analysis-reuse.js";
import * as ts from "typescript";
import {
  collectChangedEntities,
  collectMetricEntitySpans,
} from "../../../../src/core/findings/attribution/entities.js";

// Keep the real TypeScript parser and syntax validation while counting work.
vi.mock("typescript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("typescript")>();
  return {
    ...actual,
    createSourceFile: vi.fn(actual.createSourceFile),
    transpileModule: vi.fn(actual.transpileModule),
  };
});

describe("collectChangedEntities", () => {
  it("validates and collects syntax once for metric and changed entities in a session", async () => {
    const session = createAnalysisReuseSession();
    const source =
      "class Worker { run() { return () => 1; } }\nfunction other() {}";
    vi.mocked(ts.createSourceFile).mockClear();
    try {
      await withAnalysisReuseSession(session, async () => {
        const spans = collectMetricEntitySpans(source, "src/worker.ts");
        const changed = collectChangedEntities(source, "src/worker.ts", [
          { start: 1, end: 1 },
        ]);
        expect(changed.map(({ name }) => name)).toEqual([
          sourceEntityName("Worker"),
          expect.stringMatching(/^anonymous@/u),
          sourceEntityName("run"),
        ]);
        expect(
          spans.some(
            ({ entity }) =>
              entity.identity ===
              changed.find(({ name }) => name === sourceEntityName("run"))
                ?.identity,
          ),
        ).toBe(true);
        expect(collectMetricEntitySpans(source, "src/worker.ts")).toEqual(
          spans,
        );
        expect(ts.createSourceFile).toHaveBeenCalledTimes(1);
        expect(ts.transpileModule).not.toHaveBeenCalled();
        expect(() =>
          collectChangedEntities(source, "src/worker.ts", [
            { start: 0, end: 1 },
          ]),
        ).toThrow(TypeError);
        const other = collectMetricEntitySpans(
          source + "\nfunction added() {}",
          "src/worker.ts",
        );
        expect(
          other.some(({ entity }) => entity.name === sourceEntityName("added")),
        ).toBe(true);
        expect(
          collectMetricEntitySpans(source, "src/other.ts").every(
            ({ entity }) => entity.file === "src/other.ts",
          ),
        ).toBe(true);
      });
    } finally {
      await session.close();
    }
  });
  it("uses the supported TypeScript compiler API shared with typed linting", () => {
    expect(typeof ts.createSourceFile).toBe("function");

    expect(
      collectChangedEntities(
        "class Profile { get name() { return 'zedbee'; } }",
        "src/profile.ts",
        [{ start: 1, end: 1 }],
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "class",
        name: sourceEntityName("Profile"),
        identity: syntaxIdentity("class:src/profile.ts:Profile"),
      }),
      expect.objectContaining({
        kind: "method",
        name: sourceEntityName("name"),
        identity: syntaxIdentity(
          "method:src/profile.ts:class=Profile/member-scope=instance/member-role=get/method=name",
        ),
      }),
    ]);
  });

  it("owns a changed branch with the enclosing declaration's full span", () => {
    const source = [
      "export function parseOrder(value: string) {",
      "  if (value.length === 0) {",
      "    return undefined;",
      "  }",
      "  return value;",
      "}",
    ].join("\n");

    expect(
      collectChangedEntities(source, "src/parser.ts", [{ start: 3, end: 3 }]),
    ).toEqual([
      {
        kind: "function",
        name: sourceEntityName("parseOrder"),
        file: "src/parser.ts",
        startLine: 1,
        endLine: 6,
        identity: syntaxIdentity("function:src/parser.ts:parseOrder"),
      },
    ]);
  });

  it("collects methods, arrows, classes, default exports, and JSX components deterministically", () => {
    const source = [
      "export class Parser {",
      "  parse() { return 1; }",
      "}",
      "export const Button = () => <button />;",
      "export default function () { return <Button />; }",
    ].join("\n");

    expect(
      collectChangedEntities(source, "src/ui.tsx", [{ start: 1, end: 5 }]).map(
        ({ kind, name, startLine, endLine }) => ({
          kind,
          name,
          startLine,
          endLine,
        }),
      ),
    ).toEqual([
      {
        kind: "class",
        name: sourceEntityName("Parser"),
        startLine: 1,
        endLine: 3,
      },
      {
        kind: "method",
        name: sourceEntityName("parse"),
        startLine: 2,
        endLine: 2,
      },
      {
        kind: "function",
        name: sourceEntityName("Button"),
        startLine: 4,
        endLine: 4,
      },
      { kind: "function", name: "default", startLine: 5, endLine: 5 },
    ]);
  });

  it.each(["js", "jsx", "ts", "tsx"])(
    "parses .%s without typechecking or executing it",
    (extension) => {
      const source = extension.includes("x")
        ? "const View = () => <MissingComponent />;"
        : extension === "ts"
          ? "const run = (value: MissingType) => value;"
          : "const run = (value) => value;";
      const [entity] = collectChangedEntities(
        source,
        `src/input.${extension}`,
        [{ start: 1, end: 1 }],
      );

      expect(entity).toMatchObject({
        kind: "function",
        startLine: 1,
        endLine: 1,
      });
    },
  );

  it("collects nested owners and does not collect declarations outside the changed range", () => {
    const source = [
      "function outer() {",
      "  function inner() {",
      "    return true;",
      "  }",
      "  return inner();",
      "}",
      "function untouched() { return false; }",
    ].join("\n");

    expect(
      collectChangedEntities(source, "src/nested.js", [
        { start: 3, end: 3 },
      ]).map(({ name }) => name),
    ).toEqual([sourceEntityName("outer"), sourceEntityName("inner")]);
    expect(
      collectChangedEntities(source, "src/nested.js", [{ start: 7, end: 7 }]),
    ).toEqual([
      expect.objectContaining({ name: sourceEntityName("untouched") }),
    ]);
  });

  it("returns immutable canonical data without retaining source text", () => {
    const secret = "DO_NOT_REPORT_THIS_SOURCE";
    const entities = collectChangedEntities(
      `function safe() { return ${JSON.stringify(secret)}; }`,
      "./src\\safe.ts",
      [{ start: 1, end: 1 }],
    );

    expect(Object.isFrozen(entities)).toBe(true);
    expect(Object.isFrozen(entities[0])).toBe(true);
    expect(entities[0]?.file).toBe("src/safe.ts");
    expect(JSON.stringify(entities)).not.toContain(secret);
  });

  it.each(["ts", "mts", "cts"])(
    "reads a .d.%s declaration file",
    (extension) => {
      const source = "export declare class Shape {\n  area(): number;\n}\n";
      expect(
        collectChangedEntities(source, `src/shape.d.${extension}`, [
          { start: 1, end: 1 },
        ]).map(({ name }) => name),
      ).toContain(sourceEntityName("Shape"));
    },
  );

  it.each(["const a: number = 1;", "interface Shape {}", "enum Size { Big }"])(
    "refuses TypeScript syntax in a JavaScript file: %s",
    (source) => {
      expect(() => collectMetricEntitySpans(source, "src/a.js")).toThrow(
        SyntaxError,
      );
    },
  );

  it("fails closed for unsupported paths, invalid ranges, and syntax errors", () => {
    expect(() =>
      collectChangedEntities("function ok() {}", "src/input.vue", [
        { start: 1, end: 1 },
      ]),
    ).toThrow(TypeError);
    expect(() =>
      collectChangedEntities("function ok() {}", "../input.ts", [
        { start: 1, end: 1 },
      ]),
    ).toThrow(TypeError);
    expect(() =>
      collectChangedEntities("function ok() {}", "src/input.ts", [
        { start: 0, end: 1 },
      ]),
    ).toThrow(TypeError);
    expect(() =>
      collectChangedEntities("function ok() {}", "src/input.ts", [
        { start: 2, end: 2 },
      ]),
    ).toThrow(TypeError);
    expect(() =>
      collectChangedEntities("function broken( {", "src/input.ts", [
        { start: 1, end: 1 },
      ]),
    ).toThrow(SyntaxError);
  });

  it("uses code-unit ordering without consulting the host locale", () => {
    const original = String.prototype.localeCompare;
    String.prototype.localeCompare = () => {
      throw new Error("locale ordering must not be consulted");
    };
    try {
      const entities = collectChangedEntities(
        "const zulu = () => 1; const alpha = () => 2;",
        "src/order.ts",
        [{ start: 1, end: 1 }],
      );
      expect(entities.map(({ name }) => name)).toEqual(
        [sourceEntityName("alpha"), sourceEntityName("zulu")].sort(),
      );
    } finally {
      String.prototype.localeCompare = original;
    }
  });
});
