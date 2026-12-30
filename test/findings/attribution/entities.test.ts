import { attributeMetricDelta } from "../../../src/findings/attribution/metrics.js";
import { assertSourceSafeEntityObservation } from "../../../src/findings/attribution/source-identity.js";
import {
  sourceEntityName,
  syntaxIdentity,
} from "../../helpers/source-identity.js";
import { describe, expect, it, vi } from "vitest";
import {
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../src/findings/analysis-reuse.js";
import * as ts from "typescript";
import {
  collectChangedEntities,
  collectMetricEntitySpans,
} from "../../../src/findings/attribution/entities.js";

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
    vi.mocked(ts.transpileModule).mockClear();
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
        expect(ts.transpileModule).toHaveBeenCalledTimes(1);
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

  it("assigns constructors the canonical instance-member identity", () => {
    const [constructor] = collectChangedEntities(
      "class Worker { constructor() { work(); } }",
      "src/worker.ts",
      [{ start: 1, end: 1 }],
    ).filter(({ name }) => name === "constructor");

    expect(constructor).toMatchObject({
      kind: "method",
      name: "constructor",
      identity: syntaxIdentity(
        "method:src/worker.ts:class=Worker/member-scope=instance/member-role=constructor/method=constructor",
      ),
    });
  });

  it("assigns structural identities to callbacks and class-field functions", () => {
    const entities = collectChangedEntities(
      "export function outer(xs: number[]) { return xs.map(x => x ? 1 : 0); } class Worker { task = () => work(); }",
      "src/functions.ts",
      [{ start: 1, end: 1 }],
    );

    expect(entities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "function",
          name: expect.stringMatching(/^anonymous@/u),
          identity: expect.stringMatching(
            new RegExp(
              `function=${sourceEntityName("outer")}/function=anonymous%40`,
              "u",
            ),
          ),
        }),
        expect.objectContaining({
          kind: "function",
          name: sourceEntityName("task"),
          identity: expect.stringContaining(
            `member-scope=instance/member-role=field/function=${sourceEntityName("task")}`,
          ),
        }),
      ]),
    );
  });

  it("distinguishes same-named members in separate inline object literals", () => {
    const methods = collectChangedEntities(
      "consume({ run(){ if (a) work(); } }, { run(){ if (a) { if (b) work(); } } });",
      "src/objects.ts",
      [{ start: 1, end: 1 }],
    ).filter(({ name }) => name === sourceEntityName("run"));

    expect(methods).toHaveLength(2);
    expect(new Set(methods.map(({ identity }) => identity)).size).toBe(2);
    expect(
      methods.every(({ identity }) => identity.includes("object-scope=")),
    ).toBe(true);
  });

  it.each([
    ["anonymous", "class", "class"],
    ["same-named", "class Observer", "class Observer"],
    ["differently-named", "class FirstObserver", "class SecondObserver"],
  ])("distinguishes members of %s inline classes", (_label, first, second) => {
    const members = [
      "constructor(private callback: () => void) {}",
      "observe() { this.callback(); }",
      "get active() { return true; }",
      "set active(value: boolean) {}",
      "task = () => this.callback();",
    ].join(" ");
    const source = `install(${first} { ${members} });\ninstall(${second} { ${members} });`;
    const file = "src/observers.ts";
    const entities = collectChangedEntities(source, file, [
      { start: 1, end: 2 },
    ]);

    expect(entities).toHaveLength(10);
    expect(new Set(entities.map(({ identity }) => identity)).size).toBe(10);
    expect(
      collectMetricEntitySpans(source, file)
        .map(({ entity }) => entity.identity)
        .sort(),
    ).toEqual(entities.map(({ identity }) => identity).sort());
    expect(
      collectChangedEntities(`\n${source}\nconst unrelated = 0;`, file, [
        { start: 2, end: 3 },
      ]).map(({ identity }) => identity),
    ).toEqual(entities.map(({ identity }) => identity));
  });

  it.each([
    "[class { observe() {} }, class { observe() {} }]",
    "ready ? class { observe() {} } : class { observe() {} }",
    "install(class { observe() {} }, class { observe() {} })",
  ])(
    "distinguishes classes nested in one variable initializer: %s",
    (expression) => {
      const entities = collectChangedEntities(
        `const observers = ${expression};`,
        "src/observers.ts",
        [{ start: 1, end: 1 }],
      );

      expect(entities).toHaveLength(2);
      expect(new Set(entities.map(({ identity }) => identity)).size).toBe(2);
    },
  );

  it("keeps the variable's stable ownership through class expression wrappers", () => {
    const [entity] = collectChangedEntities(
      "const Observer = ((class { observe() {} } as unknown)!);",
      "src/observer.ts",
      [{ start: 1, end: 1 }],
    );

    expect(entity?.identity).toBe(
      syntaxIdentity(
        "method:src/observer.ts:variable=Observer/member-scope=instance/member-role=method/method=observe",
      ),
    );
  });

  it("keeps nested class scopes consistent across collectors and independent owners", () => {
    const source =
      "function setup() { install(class { run() { install(class { observe() {} }); } }); install(class { observe() {} }); }";
    const file = "src/observers.ts";
    const entities = collectChangedEntities(source, file, [
      { start: 1, end: 1 },
    ]);

    expect(entities).toHaveLength(4);
    expect(new Set(entities.map(({ identity }) => identity)).size).toBe(4);
    expect(
      collectMetricEntitySpans(source, file)
        .map(({ entity }) => entity.identity)
        .sort(),
    ).toEqual(entities.map(({ identity }) => identity).sort());
    expect(
      collectChangedEntities(
        `function unrelated() { install(class { observe() {} }); }\n${source}`,
        file,
        [{ start: 2, end: 2 }],
      ).map(({ identity }) => identity),
    ).toEqual(entities.map(({ identity }) => identity));
  });

  it("keeps an anonymous function entity for unresolved computed properties", () => {
    const entities = collectChangedEntities(
      'const key = "run"; export const value = { [key]: () => ready ? 1 : 0 };',
      "value.ts",
      [{ start: 1, end: 1 }],
    );

    expect(entities).toContainEqual({
      kind: "function",
      name: "anonymous@1.1.0.1.0.1",
      file: "value.ts",
      startLine: 1,
      endLine: 1,
      identity: syntaxIdentity(
        "function:value.ts:variable=value/function=anonymous%401.1.0.1.0.1",
      ),
    });
  });

  it("distinguishes duplicate same-named class-field functions", () => {
    const fields = collectChangedEntities(
      "class Worker { task = () => ready ? 1 : 0; task = () => fallback ? 1 : 0; }",
      "src/fields.ts",
      [{ start: 1, end: 1 }],
    ).filter(({ name }) => name === sourceEntityName("task"));

    expect(fields).toHaveLength(2);
    expect(new Set(fields.map(({ identity }) => identity)).size).toBe(2);
    expect(
      fields.every(({ identity }) => identity.includes("field-scope=")),
    ).toBe(true);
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

  it("distinguishes repeated names by lexical owner without line-based identity", () => {
    const source = [
      "class Alpha {",
      "  parse() {",
      "    function visit() { return 1; }",
      "    return visit();",
      "  }",
      "}",
      "class Beta {",
      "  parse() {",
      "    function visit() { return 2; }",
      "    return visit();",
      "  }",
      "}",
    ].join("\n");
    const entities = collectChangedEntities(source, "src/owners.ts", [
      { start: 1, end: 12 },
    ]);
    const repeated = entities.filter(
      ({ name }) =>
        name === sourceEntityName("parse") ||
        name === sourceEntityName("visit"),
    );

    expect(repeated.map(({ identity }) => identity)).toEqual([
      syntaxIdentity(
        "method:src/owners.ts:class=Alpha/member-scope=instance/member-role=method/method=parse",
      ),
      syntaxIdentity(
        "function:src/owners.ts:class=Alpha/member-scope=instance/member-role=method/method=parse/function=visit",
      ),
      syntaxIdentity(
        "method:src/owners.ts:class=Beta/member-scope=instance/member-role=method/method=parse",
      ),
      syntaxIdentity(
        "function:src/owners.ts:class=Beta/member-scope=instance/member-role=method/method=parse/function=visit",
      ),
    ]);
    expect(new Set(repeated.map(({ identity }) => identity)).size).toBe(4);
    expect(
      repeated.every(({ identity }) => !/:\d+(?:$|\/)/u.test(identity)),
    ).toBe(true);
  });

  it("distinguishes same-named instance accessors by semantic role", () => {
    const source = [
      "class Profile {",
      "  get name() { return this.value; }",
      "  set name(value: string) { this.value = value; }",
      "  private value = '';",
      "}",
    ].join("\n");

    const accessors = collectChangedEntities(source, "src/profile.ts", [
      { start: 2, end: 3 },
    ]).filter(({ name }) => name === sourceEntityName("name"));

    expect(accessors.map(({ identity }) => identity)).toEqual([
      syntaxIdentity(
        "method:src/profile.ts:class=Profile/member-scope=instance/member-role=get/method=name",
      ),
      syntaxIdentity(
        "method:src/profile.ts:class=Profile/member-scope=instance/member-role=set/method=name",
      ),
    ]);
    expect(new Set(accessors.map(({ identity }) => identity)).size).toBe(2);
  });

  it("distinguishes same-named static and instance methods", () => {
    const source = [
      "class Parser {",
      "  parse() { return 'instance'; }",
      "  static parse() { return 'static'; }",
      "}",
    ].join("\n");

    const methods = collectChangedEntities(source, "src/parser.ts", [
      { start: 2, end: 3 },
    ]).filter(({ name }) => name === sourceEntityName("parse"));

    expect(methods.map(({ identity }) => identity)).toEqual([
      syntaxIdentity(
        "method:src/parser.ts:class=Parser/member-scope=instance/member-role=method/method=parse",
      ),
      syntaxIdentity(
        "method:src/parser.ts:class=Parser/member-scope=static/member-role=method/method=parse",
      ),
    ]);
    expect(new Set(methods.map(({ identity }) => identity)).size).toBe(2);
  });

  it("skips TypeScript overload signatures and keeps executable implementation identities stable", () => {
    const source = [
      "function convert(value: string): string;",
      "function convert(value: number): number;",
      "function convert(value: string | number) { return value; }",
      "class Converter {",
      "  convert(value: string): string;",
      "  convert(value: number): number;",
      "  convert(value: string | number) { return value; }",
      "}",
    ].join("\n");

    const entities = collectChangedEntities(source, "src/convert.ts", [
      { start: 1, end: 8 },
    ]).filter(({ name }) => name === sourceEntityName("convert"));

    expect(
      entities.map(({ identity, startLine, endLine }) => ({
        identity,
        startLine,
        endLine,
      })),
    ).toEqual([
      {
        identity: syntaxIdentity("function:src/convert.ts:convert"),
        startLine: 3,
        endLine: 3,
      },
      {
        identity: syntaxIdentity(
          "method:src/convert.ts:class=Converter/member-scope=instance/member-role=method/method=convert",
        ),
        startLine: 7,
        endLine: 7,
      },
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

it("uses the same unique identity in metric and changed-entity views", () => {
  const source =
    "function outer(key: boolean) {\n if (key) { function helper() { return 1; } helper(); }\n else { function helper() { return 2; } helper(); }\n}";
  const spans = collectMetricEntitySpans(source, "sample.ts");
  const first = spans.find(({ entity }) => entity.startLine === 2)!.entity;
  const second = spans.find(({ entity }) => entity.startLine === 3)!.entity;
  expect(second.identity).not.toBe(first.identity);
  const changed = collectChangedEntities(source, "sample.ts", [
    { start: 3, end: 3 },
  ]);
  expect(changed).toContainEqual(second);
  const observation = {
    check: "cyclomaticComplexity",
    rule: "complexity",
    identity: second.identity,
    severity: "error" as const,
    message: "Complexity exceeds policy.",
    entity: { kind: second.kind, name: second.name, file: second.file },
    metric: { name: "cyclomatic", value: 12 },
  };
  expect(() => assertSourceSafeEntityObservation(observation)).not.toThrow();
  expect(
    attributeMetricDelta(undefined, observation, changed, {
      limit: 10,
      blockWorsening: true,
    }).attribution.staged,
  ).toBe(true);
});
