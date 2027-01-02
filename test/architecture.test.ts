import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** These hold several folders, each with its own place in the order. */
const GROUPS = new Set(["shared", "core", "features"]);

/** Folders inside `core/checks`, lowest first, held to the same order. */
const CHECK_KIT = [
  "contract",
  "failures",
  "project",
  "cache",
  "results",
  "compiler",
  "applicability",
  "processes",
].map((folder) => `core/checks/${folder}`);

/**
 * Folders under `src`, lowest first. A folder may import itself and any folder
 * before it, never one after it. Type-only imports count: a type that two
 * layers share belongs in the lower one.
 */
const LAYERS = [
  "shared/settings",
  "shared",
  "shared/text",
  "shared/ui",
  "shared/command",
  "core/platform",
  "checkout",
  "core/catalog",
  "core/git",
  "core/files",
  "core/project",
  "core/findings",
  "core/configuration",
  "core/performance",
  ...CHECK_KIT,
  "features/hooks",
  "features/formatting",
  "features/vulnerabilities",
  "features/managed-eslint",
  "features/lint",
  "features/complexity",
  "features/react",
  "features/types",
  "features/structural-security",
  "features/secrets",
  "features/duplication",
  "features/dependency-architecture",
  "features/dead-code",
  "features/python",
  "features/check-workers",
  "features/check-engine",
  "features/reports",
  "features/telemetry",
  "features/service",
  "features/analysis",
  "features/scan",
  "features/fix",
  "features/init",
  "features/check-catalog",
  "features/doctor",
  "features/updates",
  "features/agent",
  "app",
];

/** Files directly in `src` are entry points. They may import every layer. */
const ENTRY_POINTS = "entry points";

const RANKS = new Map<string, number>(
  [...LAYERS, ENTRY_POINTS].map((layer, rank) => [layer, rank]),
);

const SOURCE_ROOT = fileURLToPath(new URL("../src", import.meta.url));

const SOURCE_FILES = readdirSync(SOURCE_ROOT, { recursive: true })
  .map((entry) => join(SOURCE_ROOT, String(entry)))
  .filter((path) => /\.(?:[cm]?ts|tsx|[cm]?js)$/u.test(path));

/** Where an import points, or `undefined` for a package. */
function importTarget(path: string, specifier: string): string | undefined {
  if (specifier.startsWith("#src/"))
    return join(SOURCE_ROOT, specifier.slice("#src/".length));
  return specifier.startsWith(".")
    ? resolve(dirname(path), specifier)
    : undefined;
}

function importTargets(path: string, text: string): string[] {
  return importedSpecifiers(path, text)
    .map((specifier) => importTarget(path, specifier))
    .filter((target) => target !== undefined);
}

/** Every module specifier in a file: static, re-exported, type and dynamic. */
function importedSpecifiers(path: string, text: string): string[] {
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    let specifier: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      specifier = node.moduleSpecifier;
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      specifier = node.argument.literal;
    else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      specifier = node.arguments[0];
    if (specifier !== undefined && ts.isStringLiteralLike(specifier))
      specifiers.push(specifier.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
  return specifiers;
}

function layerOf(path: string): string {
  const [first, second, ...rest] = relative(SOURCE_ROOT, path).split(sep);
  if (first === "core" && second === "checks") return `core/checks/${rest[0]!}`;
  if (second === undefined) return ENTRY_POINTS;
  return GROUPS.has(first!) && rest.length > 0 ? `${first}/${second}` : first!;
}

/** Describes each import that reaches a later layer, or an unlisted one. */
function wrongWayImports(path: string, text: string): string[] {
  const from = layerOf(path);
  const fromRank = RANKS.get(from) ?? -1;
  return importTargets(path, text)
    .filter((target) => !relative(SOURCE_ROOT, target).startsWith(".."))
    .filter((target) => (RANKS.get(layerOf(target)) ?? Infinity) > fromRank)
    .map(
      (target) =>
        `${relative(SOURCE_ROOT, path)} (${from}) imports ${relative(SOURCE_ROOT, target)} (${layerOf(target)})`,
    );
}

/** Layers inside a feature, lowest first. Each uses only itself and those below. */
const FEATURE_LAYERS = ["contract", "data", "domain", "state", "ui", "cli"];

interface FeatureFile {
  readonly feature: string;
  readonly layer: string;
  readonly isFrontDoor: boolean;
  readonly isCommandDefinition: boolean;
}

function featureFile(path: string): FeatureFile | undefined {
  const [group, feature, ...rest] = relative(SOURCE_ROOT, path).split(sep);
  if (group !== "features" || feature === undefined) return undefined;
  const file = rest.join("/").replace(/\.[a-z]+$/u, "");
  return {
    feature,
    layer: rest.length > 1 ? rest[0]! : "",
    isFrontDoor: file === "index",
    isCommandDefinition: /^cli\/(?:.+-)?definition$/u.test(file),
  };
}

/** Why a file may not import this one, if features or their layers forbid it. */
function boundaryProblem(from: string, to: string): string | undefined {
  const target = featureFile(to);
  if (target === undefined) return undefined;
  const source = featureFile(from);
  if (source?.feature !== target.feature) {
    // The app lists every command, and loads the rest of a feature only to run it.
    if (layerOf(from) === "app" && target.isCommandDefinition) return undefined;
    return target.isFrontDoor ? undefined : "goes around the front door";
  }
  if (target.isFrontDoor) return "imports its own front door";
  const rank = FEATURE_LAYERS.indexOf(source.layer);
  return rank >= 0 && FEATURE_LAYERS.indexOf(target.layer) > rank
    ? `reaches up from ${source.layer} to ${target.layer}`
    : undefined;
}

function boundaryProblems(path: string, text: string): string[] {
  return importTargets(path, text).flatMap((target) => {
    const problem = boundaryProblem(path, target);
    return problem === undefined
      ? []
      : [
          `${relative(SOURCE_ROOT, path)} ${problem}: ${relative(SOURCE_ROOT, target)}`,
        ];
  });
}

/** Packages that draw the terminal screens. */
const SCREEN_PACKAGES = new Set(["ink", "react"]);

/** Why a layer may not use this module, if it mixes rules with screens. */
function mixedConcern(from: string, specifier: string): string | undefined {
  const source = featureFile(from);
  if (source === undefined) return undefined;
  const drawsScreens = source.layer === "ui" || source.layer === "state";
  if (!drawsScreens && source.layer !== "cli")
    return SCREEN_PACKAGES.has(specifier) || specifier.includes("shared/ui/")
      ? "uses screen code"
      : undefined;
  return source.layer === "ui" && specifier.startsWith("node:")
    ? "reaches the system"
    : undefined;
}

describe("feature boundaries", () => {
  it("keep screens and business rules apart", () => {
    expect(
      SOURCE_FILES.flatMap((path) =>
        importedSpecifiers(path, readFileSync(path, "utf8")).flatMap(
          (specifier) => {
            const problem = mixedConcern(path, specifier);
            return problem === undefined
              ? []
              : [`${relative(SOURCE_ROOT, path)} ${problem}: ${specifier}`];
          },
        ),
      ),
    ).toEqual([]);
  });

  it("are crossed only through each feature's index.ts, from the top down", () => {
    expect(
      SOURCE_FILES.flatMap((path) =>
        boundaryProblems(path, readFileSync(path, "utf8")),
      ),
    ).toEqual([]);
  });

  it.each([
    ["features/fix/cli/a.ts", "#src/features/scan/domain/b.js", "front door"],
    ["features/fix/domain/a.ts", "#src/features/fix/ui/b.js", "reaches up"],
    ["features/fix/domain/a.ts", "../ui/b.js", "reaches up"],
    ["features/fix/domain/a.ts", "../index.js", "its own front door"],
    ["app/a.ts", "../features/fix/domain/b.js", "front door"],
  ])("refuse %s importing %s", (path, specifier, problem) => {
    expect(
      boundaryProblems(join(SOURCE_ROOT, path), `import "${specifier}";`),
    ).toEqual([expect.stringContaining(problem)]);
  });

  it.each([
    ["features/fix/cli/a.ts", "#src/features/scan/index.js"],
    ["features/fix/ui/a.ts", "../domain/b.js"],
    ["app/a.ts", "../features/fix/cli/definition.js"],
  ])("allow %s importing %s", (path, specifier) => {
    expect(
      boundaryProblems(join(SOURCE_ROOT, path), `import "${specifier}";`),
    ).toEqual([]);
  });
});

/** The module in `await import("module")`, wherever that sits in `node`. */
function awaitedModule(node: ts.Node | undefined): ts.Node | undefined {
  while (node !== undefined && ts.isParenthesizedExpression(node))
    node = node.expression;
  if (node === undefined || !ts.isAwaitExpression(node)) return undefined;
  const call = node.expression;
  return ts.isCallExpression(call) &&
    call.expression.kind === ts.SyntaxKind.ImportKeyword
    ? call.arguments[0]
    : undefined;
}

/** What one piece of syntax takes from another module, by its exported name. */
function takenNames(node: ts.Node): [ts.Node | undefined, string[]] {
  const original = (item: {
    readonly name: ts.Node;
    readonly propertyName?: ts.Node;
  }) => (item.propertyName ?? item.name).getText();
  if (ts.isImportDeclaration(node)) {
    const names = node.importClause?.namedBindings;
    return [
      node.moduleSpecifier,
      names !== undefined && ts.isNamedImports(names)
        ? names.elements.map(original)
        : [],
    ];
  }
  if (ts.isExportDeclaration(node))
    return [
      node.moduleSpecifier,
      node.exportClause !== undefined && ts.isNamedExports(node.exportClause)
        ? node.exportClause.elements.map(original)
        : [],
    ];
  if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name))
    return [awaitedModule(node.initializer), node.name.elements.map(original)];
  if (ts.isPropertyAccessExpression(node))
    return [awaitedModule(node.expression), [node.name.text]];
  return [undefined, []];
}

function frontDoorNames(): { offered: string[]; used: Set<string> } {
  const offered: string[] = [];
  const used = new Set<string>();
  for (const path of SOURCE_FILES) {
    const isFrontDoor = featureFile(path)?.isFrontDoor ?? false;
    const visit = (node: ts.Node): void => {
      const [specifier, names] = takenNames(node);
      if (specifier !== undefined && ts.isStringLiteralLike(specifier)) {
        const target = importTarget(path, specifier.text);
        for (const name of target === undefined ? [] : names)
          used.add(`${target!.replace(/\.js$/u, ".ts")}: ${name}`);
      }
      if (
        isFrontDoor &&
        ts.isExportDeclaration(node) &&
        node.exportClause !== undefined &&
        ts.isNamedExports(node.exportClause)
      )
        for (const { name } of node.exportClause.elements)
          offered.push(`${path}: ${name.text}`);
      ts.forEachChild(node, visit);
    };
    visit(
      ts.createSourceFile(
        path,
        readFileSync(path, "utf8"),
        ts.ScriptTarget.Latest,
        true,
      ),
    );
  }
  return { offered, used };
}

describe("feature front doors", () => {
  it("offer only what another folder uses", () => {
    const { offered, used } = frontDoorNames();
    expect(offered.length).toBeGreaterThan(0);
    expect(
      offered
        .filter((name) => !used.has(name))
        .map((name) => relative(SOURCE_ROOT, name)),
    ).toEqual([]);
  });
});

describe("source folder layers", () => {
  it("lists every folder exactly once", () => {
    const folders = new Set(SOURCE_FILES.map(layerOf));
    folders.delete(ENTRY_POINTS);
    expect([...LAYERS].sort()).toEqual([...folders].sort());
  });

  it("imports only from the same or an earlier folder", () => {
    expect(
      SOURCE_FILES.flatMap((path) =>
        wrongWayImports(path, readFileSync(path, "utf8")),
      ),
    ).toEqual([]);
  });

  it.each([
    ["static", 'import { a } from "../checks/a.js";'],
    ["aliased", 'import { a } from "#src/core/checks/a.js";'],
    ["type-only", 'import type { A } from "../checks/a.js";'],
    ["re-export", 'export * from "../checks/a.js";'],
    ["inline type", 'type A = import("../checks/a.js").A;'],
    ["dynamic", 'await import("../checks/a.js");'],
    ["entry point", 'import { a } from "../cli.js";'],
  ])("catches a wrong-way %s import", (_kind, text) => {
    expect(
      wrongWayImports(join(SOURCE_ROOT, "shared", "a.ts"), text),
    ).toHaveLength(1);
  });

  it("allows an import from an earlier folder", () => {
    expect(
      wrongWayImports(
        join(SOURCE_ROOT, "app", "a.ts"),
        'import { a } from "../shared/a.js";',
      ),
    ).toEqual([]);
  });
});

/** The source file a relative specifier names, if it is inside `src`. */
function importedFile(path: string, specifier: string): string | undefined {
  const target = importTarget(path, specifier);
  if (target === undefined || specifier.endsWith(".json")) return undefined;
  if (relative(SOURCE_ROOT, target).startsWith("..")) return undefined;
  const found = [
    target,
    target.replace(/\.([cm]?)js$/u, ".$1ts"),
    target.replace(/\.js$/u, ".tsx"),
  ].find((candidate) => SOURCE_FILES.includes(candidate));
  if (found === undefined)
    throw new Error(`${path} imports ${specifier}, which is not in src`);
  return found;
}

/** Every file reached by following imports, the start only through a cycle. */
function reachableFiles(
  start: string,
  imports: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  const reached = new Set<string>();
  const pending = [...(imports.get(start) ?? [])];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (reached.has(file)) continue;
    reached.add(file);
    pending.push(...(imports.get(file) ?? []));
  }
  return reached;
}

/** Groups of files that all import each other, directly or through others. */
function importCycles(
  imports: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const reached = new Map(
    [...imports.keys()].map((file) => [file, reachableFiles(file, imports)]),
  );
  const groups = new Set(
    [...reached]
      .filter(([file, files]) => files.has(file))
      .map(([file, files]) =>
        [...files]
          .filter((other) => reached.get(other)?.has(file))
          .sort()
          .join("\n"),
      ),
  );
  return [...groups].sort().map((group) => group.split("\n"));
}

/** Modules a file loads as it starts: not types, and not dynamic imports. */
function startupSpecifiers(path: string): string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
  );
  return source.statements.flatMap((node) => {
    const loads =
      (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) ||
      (ts.isExportDeclaration(node) && !node.isTypeOnly);
    return loads &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
      ? [node.moduleSpecifier.text]
      : [];
  });
}

/** The files that each file loads as it starts. */
function startupImports(): ReadonlyMap<string, readonly string[]> {
  return new Map(
    SOURCE_FILES.map((path) => [
      path,
      startupSpecifiers(path)
        .map((specifier) => importedFile(path, specifier))
        .filter((target) => target !== undefined),
    ]),
  );
}

/** Threads and processes that start often, so each must stay small. */
const HELPER_ENTRIES = [
  "core/checks/processes/bootstrap.ts",
  "features/check-workers/data/supervisor.ts",
  "features/dead-code/data/knip-worker.ts",
  "features/formatting/data/project-worker.ts",
  "features/lint/data/project/worker.ts",
  "features/service/data/identity-worker.ts",
  "features/telemetry/worker.ts",
  "features/updates/worker.ts",
];

/** Modules that reach files, processes, threads or the network. */
const SYSTEM_MODULE =
  /^(?:execa|node:(?:child_process|dgram|fs|http|http2|https|net|os|tls|worker_threads)(?:\/.+)?)$/u;

/** Imports of types alone that would still load the other file when run. */
function typeImportsThatLoad(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest);
  return source.statements.flatMap((node) => {
    if (!ts.isImportDeclaration(node)) return [];
    const clause = node.importClause;
    const names = clause?.namedBindings;
    return clause !== undefined &&
      !clause.isTypeOnly &&
      clause.name === undefined &&
      names !== undefined &&
      ts.isNamedImports(names) &&
      names.elements.every((element) => element.isTypeOnly) &&
      ts.isStringLiteral(node.moduleSpecifier)
      ? [`${name}: ${node.moduleSpecifier.text}`]
      : [];
  });
}

describe("type imports", () => {
  it("load nothing when Swarm runs", () => {
    expect(
      SOURCE_FILES.flatMap((path) =>
        typeImportsThatLoad(
          relative(SOURCE_ROOT, path),
          readFileSync(path, "utf8"),
        ),
      ),
    ).toEqual([]);
  });

  it("are told apart from imports that load on purpose", () => {
    const text = [
      'import { type A } from "./a.js";',
      'import type { B } from "./b.js";',
      'import { type C, d } from "./c.js";',
      'import "./e.js";',
    ].join("\n");
    expect(typeImportsThatLoad("x.ts", text)).toEqual(["x.ts: ./a.js"]);
  });
});

describe("system access", () => {
  it("stays in the data and command layers", () => {
    const problems = SOURCE_FILES.flatMap((path) => {
      const layer = featureFile(path)?.layer ?? "";
      if (!["contract", "domain", "state", "ui"].includes(layer)) return [];
      return startupSpecifiers(path)
        .filter((specifier) => SYSTEM_MODULE.test(specifier))
        .map((specifier) => `${relative(SOURCE_ROOT, path)}: ${specifier}`);
    });
    expect(problems.sort()).toEqual([]);
  });

  it("names every temporary folder from the list a later scan cleans up", () => {
    // The .mjs helpers run alone during setup, so they cannot load the list.
    const named = SOURCE_FILES.filter((path) => !path.endsWith(".mjs")).filter(
      (path) =>
        /\bmkdtemp(?:Sync)?\([^;]*["'`]/u.test(readFileSync(path, "utf8")),
    );
    expect(named.map((path) => relative(SOURCE_ROOT, path))).toEqual([]);
  });

  it("runs Git from the data layer", () => {
    const client = join(SOURCE_ROOT, "core/git/client.ts");
    const users = SOURCE_FILES.filter(
      (path) =>
        ["contract", "domain", "state", "ui"].includes(
          featureFile(path)?.layer ?? "",
        ) &&
        startupSpecifiers(path).some(
          (specifier) => importedFile(path, specifier) === client,
        ),
    );
    // These two only choose the default client that tests can replace.
    expect(users.map((path) => relative(SOURCE_ROOT, path)).sort()).toEqual([
      "features/analysis/domain/dependencies.ts",
      "features/fix/domain/build-plan.ts",
    ]);
  });
});

describe("helper processes", () => {
  it("start without loading another feature", () => {
    const imports = startupImports();
    const doors = HELPER_ENTRIES.flatMap((entry) =>
      [...reachableFiles(join(SOURCE_ROOT, entry), imports)]
        .filter((path) => featureFile(path)?.isFrontDoor)
        .map((path) => `${entry} loads ${relative(SOURCE_ROOT, path)}`),
    );
    expect(doors).toEqual([]);
  });
});

describe("commands", () => {
  it("start without loading the TypeScript compiler", () => {
    const imports = startupImports();
    const commands = SOURCE_FILES.filter((path) =>
      /[\\/]cli[\\/]command\.ts$/u.test(path),
    );
    expect(commands.length).toBeGreaterThan(5);
    const loaders = new Set(
      commands.flatMap((command) =>
        [command, ...reachableFiles(command, imports)].filter((path) =>
          startupSpecifiers(path).includes("typescript"),
        ),
      ),
    );
    expect([...loaders].map((path) => relative(SOURCE_ROOT, path))).toEqual([]);
  });
});

describe("source import cycles", () => {
  it("has none", () => {
    const name = (path: string) =>
      relative(SOURCE_ROOT, path).split(sep).join("/");
    const imports = new Map(
      SOURCE_FILES.map((path) => [
        name(path),
        importedSpecifiers(path, readFileSync(path, "utf8"))
          .map((specifier) => importedFile(path, specifier))
          .filter((target) => target !== undefined)
          .map(name),
      ]),
    );
    expect(importCycles(imports)).toEqual([]);
  });

  it("groups the files of each cycle", () => {
    const imports = new Map([
      ["entry", ["a", "d"]],
      ["a", ["b"]],
      ["b", ["c"]],
      ["c", ["a", "leaf"]],
      ["d", ["e", "a"]],
      ["e", ["d"]],
      ["self", ["self"]],
      ["leaf", []],
    ]);
    expect(importCycles(imports)).toEqual([
      ["a", "b", "c"],
      ["d", "e"],
      ["self"],
    ]);
  });
});

const MAX_FILE_LINES = 400;
const MAX_FUNCTION_LINES = 80;
/** Longer lists become one object, so each argument is named at the call. */
const MAX_PARAMETERS = 4;

/** Files that must stay whole. Everything else splits when it outgrows a limit. */
const WHOLE_FILES: Readonly<Record<string, string>> = {
  "features/init/data/install-dependency.mjs":
    "also ships alone inside the agent plugin",
  "features/telemetry/contract/finding-catalog.ts": "generated",
  "features/telemetry/contract/schema.ts":
    "also vendored whole by the private collector",
};

/** Signatures TypeScript's compiler host fixes. */
const TYPESCRIPT_CALLBACKS = new Set(["readDirectory"]);

/** Return TypeScript's own unnamed resolver callbacks. */
const CONTEXTUAL_CALLBACK_FILES = [
  "core/checks/compiler/host/import-resolution.ts",
];

/** Describes each function longer than the limit. */
function longFunctions(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lineAt = (position: number) =>
    source.getLineAndCharacterOfPosition(position).line;
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body !== undefined) {
      const first = lineAt(node.getStart());
      const lines = lineAt(node.end) - first + 1;
      if (lines > MAX_FUNCTION_LINES)
        found.push(`${path}:${first + 1} has a ${lines}-line function`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Describes each function with too many positional parameters. */
function longParameterLists(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isFunctionLike(node) &&
      node.parameters.length > MAX_PARAMETERS &&
      !TYPESCRIPT_CALLBACKS.has(node.name?.getText() ?? "")
    )
      found.push(`${path}: ${node.getText().split("\n")[0]}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("source size", () => {
  const files = SOURCE_FILES.map((path) => ({
    path: relative(SOURCE_ROOT, path).split(sep).join("/"),
    text: readFileSync(path, "utf8"),
  }));

  it(`keeps files within ${MAX_FILE_LINES} lines`, () => {
    const long = files
      .filter(({ text }) => text.split("\n").length - 1 > MAX_FILE_LINES)
      .map(({ path }) => path);
    expect(long.sort()).toEqual(Object.keys(WHOLE_FILES).sort());
  });

  it(`keeps functions within ${MAX_FUNCTION_LINES} lines`, () => {
    expect(
      files.flatMap(({ path, text }) => longFunctions(path, text)),
    ).toEqual([]);
  });

  it(`takes at most ${MAX_PARAMETERS} positional parameters`, () => {
    const allowed = new Set(CONTEXTUAL_CALLBACK_FILES);
    expect(
      files
        .filter(({ path }) => !allowed.has(path))
        .flatMap(({ path, text }) => longParameterLists(path, text)),
    ).toEqual([]);
  });

  it("measures a function by its own lines", () => {
    const body = "\n".repeat(MAX_FUNCTION_LINES);
    expect(longFunctions("a.ts", `function a() {${body}}`)).toHaveLength(1);
    expect(longFunctions("a.ts", `function a() {}${body}`)).toEqual([]);
  });
});
