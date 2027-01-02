import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as formatDiff from "../../../../src/features/formatting/data/format-diff.js";
import { CheckIncompleteError } from "../../../../src/core/checks/failures/incomplete-error.js";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { changeSetFromMap } from "../../../../src/core/git/change-set.js";
import type { PythonCheckId } from "../../../../src/features/python/domain/adapters.js";
import { ruleMessage } from "../../../../src/features/python/domain/rule-messages.js";
import {
  lintDefaults,
  securityDefaults,
} from "../../../../src/features/python/domain/ruff-rules.js";
import { createPythonAnalysis } from "../../../../src/features/python/domain/session.js";

const parser = fileURLToPath(
  new URL(
    "../../../../node_modules/@lezer/python/dist/index.js",
    import.meta.url,
  ),
);

interface Edit {
  /** Another changed file, where the code came from. */
  readonly source?: { readonly before: string; readonly after: string };
  readonly before: string | Buffer;
  readonly after: string | Buffer;
  /** One-based lines of `after` that the change added. */
  readonly added: readonly number[];
}

/** Each finding of one check on an edited file, and whether it is blamed. */
async function findings(
  id: PythonCheckId,
  { before, after, added, source }: Edit,
  max = 1,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "python-ruff-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const snapshots = {
    baselineDir: join(root, "before"),
    targetDir: join(root, "after"),
  };
  await mkdir(snapshots.baselineDir);
  await mkdir(snapshots.targetDir);
  await writeFile(join(snapshots.baselineDir, "app.py"), before);
  await writeFile(join(snapshots.targetDir, "app.py"), after);
  if (source) {
    await writeFile(join(snapshots.baselineDir, "source.py"), source.before);
    await writeFile(join(snapshots.targetDir, "source.py"), source.after);
  }
  const addedRanges = added.map((line) => ({ start: line, end: line }));
  const context = {
    snapshots,
    changeSet: changeSetFromMap(
      new Map([
        ["app.py", { path: "app.py", status: "modified", addedRanges }],
        ...(source
          ? ([
              [
                "source.py",
                { path: "source.py", status: "modified", addedRanges: [] },
              ],
            ] as const)
          : []),
      ]),
      false,
    ),
    target: { id: "python", kind: "repository", relativeRoot: "." },
    signal: new AbortController().signal,
    policyForFile: (check: string) => ({
      severity: check === id ? "error" : "off",
      engine: "managed",
      max,
      blockWorsening: true,
    }),
  } as unknown as CheckRunContext;
  const run = createPythonAnalysis({
    status: "available",
    executable: process.env.ZEDBEE_TEST_RUFF!,
    parser,
    cleanup: async () => {},
  });
  return (await run(id, context)).findings.map(
    ({ rule, location, attribution }) =>
      `${attribution.staged ? "new" : "old"} ${rule} ${location?.startLine}`,
  );
}

describe.skipIf(!process.env.ZEDBEE_TEST_RUFF)("with a real Ruff", () => {
  it("compares a file converted to UTF-8 with its old version", async () => {
    const text = "import os\nname = 'é'\n";
    expect(
      await findings("lint", {
        before: Buffer.from(text, "latin1"),
        after: `${text}import sys\n`,
        added: [2, 3],
      }),
    ).toEqual(["new E402 3", "old F401 1", "new F401 3"]);
  });

  it.each([
    "cyclomaticComplexity",
    "readabilityComplexity",
    "structuralSecurity",
  ] as const)("lets a commit repair broken syntax: %s", async (id) => {
    const before = "def f(:\n    return 1\n";
    const after = "def f():\n    return 1\n";
    expect(await findings(id, { before, after, added: [1] })).toEqual([]);
  });

  it("does not blame a repair for a problem it did not touch", async () => {
    const before = "def f(:\n    return 1\n\n\neval('1')\n";
    const after = "def f():\n    return 1\n\n\neval('1')\n";
    expect(
      await findings("structuralSecurity", { before, after, added: [1] }),
    ).toEqual(["old S307 5"]);
  });

  it("stays incomplete when a repaired function is over the limit", async () => {
    const body = "    if a:\n        if a:\n            return 1\n";
    await expect(
      findings("cyclomaticComplexity", {
        before: `def f(a:\n${body}`,
        after: `def f(a):\n${body}`,
        added: [1],
      }),
    ).rejects.toMatchObject({
      code: "PYTHON_PARSE_INCOMPLETE",
      path: "app.py",
      message: expect.stringContaining(
        "earlier version has invalid syntax",
      ) as unknown,
    });
  });

  it.each([
    ["a byte order mark", "\uFEFFx = 1\n"],
    ["an empty yield", "def g():\n    x = yield\n    return x\n"],
    ["a yield on its own line", "def g():\n    yield  # wait\n"],
    ["a number that ends in a dot", "x = 360./2\ny = 1. if x else 2.\n"],
    [
      "a with statement that unpacks",
      "with a() as (\n    b,\n    c,\n):\n    pass\n",
    ],
    ["a decorator from a list", "@buttons[0].clicked\ndef g():\n    pass\n"],
    ["a decorator expression", "@(a or b)\ndef g():\n    pass\n"],
    [
      "alternative class patterns",
      "match x:\n    case str() | int():\n        pass\n",
    ],
    ["a type parameter default", "class A[T = int]:\n    pass\n"],
    ["an unpacked index", "a[*b]\n"],
    ["a template string", "x = t'{y}'\n"],
  ])("scores the functions around %s", async (_name, valid) => {
    const after = `${valid}\ndef f(a):\n    if a:\n        if a:\n            return 1\n`;
    const line = after.split("\n").indexOf("def f(a):") + 1;
    const edit = { before: "", after, added: [line] };
    expect(await findings("cyclomaticComplexity", edit, 2)).toEqual([
      `new C901 ${line}`,
    ]);
    expect(await findings("readabilityComplexity", edit, 2)).toEqual([
      `new readability-complexity ${line}`,
    ]);
  });

  it.each(["cyclomaticComplexity", "readabilityComplexity"] as const)(
    "does not score syntax that Python rejects: %s",
    async (id) => {
      // The parser recovers from this one, so only Ruff can reject it.
      const after = "def f(a):\n    return a[*]\n";
      await expect(
        findings(id, { before: "", after, added: [2] }),
      ).rejects.toMatchObject({
        code: "PYTHON_PARSE_INCOMPLETE",
        message: "This file has invalid Python syntax on line 2.",
      });
    },
  );

  // Valid, but the parser that scores functions does not know it.
  const unscored = 'def f(a):\n    if a:\n        print(f"{a:=}")\n';

  it.each(["cyclomaticComplexity", "readabilityComplexity"] as const)(
    "says that a file it cannot score is valid: %s",
    async (id) => {
      const edit = { before: "", after: unscored, added: [1, 2, 3] };
      await expect(findings(id, edit)).rejects.toMatchObject({
        code: "PYTHON_PARSE_INCOMPLETE",
        message: expect.stringContaining("is valid Python") as unknown,
        remediation: expect.stringContaining(id) as unknown,
      });
      expect(await findings("lint", edit)).toEqual([]);
    },
  );

  it("does not call an earlier version it cannot score invalid", async () => {
    const after = "def f(a):\n    if a:\n        print(a)\n";
    await expect(
      findings(
        "cyclomaticComplexity",
        { before: unscored, after, added: [3] },
        1,
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        "earlier version uses syntax that Zedbee cannot score yet",
      ) as unknown,
    });
  });

  describe("keeps old complexity old", () => {
    const body = (indent = "    ") =>
      ["if a:", "    if b:", "        call(a)", "        call(b)", "other(a)"]
        .map((line) => `${indent}${line}\n`)
        .join("");
    const method = `    def run(a, b):\n${body("        ")}`;
    const register = (type: string, code: string) =>
      `@f.register\ndef _(a: ${type}, b):\n${code}`;

    it.each([
      [
        "a renamed function",
        `def old(a, b):\n${body()}`,
        `def new(a, b):\n${body()}`,
        [1],
      ],
      [
        "a renamed class",
        `class Old:\n${method}`,
        `class New:\n${method.replace("other", "changed")}`,
        [1, 7],
      ],
      [
        "a function that becomes a method",
        `def run(a, b):\n${body()}`,
        `class New:\n${method}`,
        [1, 2, 3, 4, 5, 6, 7],
      ],
      [
        "a new decorator role",
        `class A:\n${method}`,
        `class A:\n    @property\n${method.replace("other", "changed")}`,
        [2, 8],
      ],
      [
        "a namesake added above",
        register("int", body()),
        register("str", "    pass\n") +
          register("int", body().replace("other", "changed")),
        [1, 2, 3, 9],
      ],
      [
        "a nested function whose parent is renamed",
        `def old():\n${method}`,
        `def new():\n${method.replace("other", "changed")}`,
        [1, 7],
      ],
    ])("for %s", async (_name, before, after, added) => {
      for (const id of [
        "cyclomaticComplexity",
        "readabilityComplexity",
      ] as const) {
        const found = await findings(id, { before, after, added }, 2);
        expect(found.length).toBeGreaterThan(0);
        expect(found.filter((line) => line.startsWith("new"))).toEqual([]);
      }
    });

    it.each([
      ["moved unchanged", "other", "old"],
      ["moved and edited", "changed", "new"],
    ])("for a function that is %s to another file", async (_name, to, age) => {
      const moved = `def run(a, b):\n${body()}`;
      expect(
        await findings(
          "cyclomaticComplexity",
          {
            before: "",
            after: moved.replace("other", to),
            added: [1, 2, 3, 4, 5, 6],
            source: { before: `x = 1\n${moved}`, after: "x = 1\n" },
          },
          2,
        ),
      ).toEqual([`${age} C901 1`]);
    });

    it.each([
      [
        "a copy",
        `def old(a, b):\n${body()}`,
        `def old(a, b):\n${body()}def new(a, b):\n${body()}`,
        [7, 8, 9, 10, 11, 12],
        7,
      ],
      [
        "a rename that adds a branch",
        `def old(a, b):\n${body()}`,
        `def new(a, b):\n${body()}    if b:\n        pass\n`,
        [1, 7, 8],
        1,
      ],
    ])("but not for %s", async (_name, before, after, added, line) => {
      expect(
        (
          await findings("cyclomaticComplexity", { before, after, added }, 2)
        ).filter((found) => found.startsWith("new")),
      ).toEqual([`new C901 ${line}`]);
    });
  });

  it("says what each rule it selects reports", async () => {
    const { stdout } = await execa(process.env.ZEDBEE_TEST_RUFF!, [
      ...["rule", "--all", "--output-format", "json"],
    ]);
    const rules = JSON.parse(stdout) as { code: string | null }[];
    const selected = rules
      .map(({ code }) => code ?? "")
      .filter((code) =>
        [...lintDefaults, ...securityDefaults].some(
          (prefix) =>
            code.startsWith(prefix) && /^(?:[ES]\d|F\d{3}$)/u.test(code),
        ),
      );
    expect(selected.length).toBeGreaterThan(50);
    expect(
      selected.filter((code) =>
        ruleMessage(code, "lint").includes("rule reported"),
      ),
    ).toEqual([]);
  });

  it("knows the names and annotations of new Python versions", async () => {
    const after = `class A:
    def copy(self) -> A:
        raise ExceptionGroup("x", [PythonFinalizationError(missing)])
`;
    expect(
      await findings("lint", { before: "", after, added: [1, 2, 3] }),
    ).toEqual(["new F821 3"]);
  });

  it("does not blame new code for the old format above it", async () => {
    const before = "import os\n\ndef f(a,b):\n    return {'k':a}\n";
    const after = `${before}\n\ndef g(a, b):\n    return b\n`;
    const added = [5, 6, 7, 8];
    expect(await findings("formatting", { before, after, added })).toEqual([]);
  });

  it("blames the format on a change that only deletes lines", async () => {
    const before = "def f():\n    return 1\n\n\ndef g():\n    return 2\n";
    const after = "def f():\n    return 1\n\ndef g():\n    return 2\n";
    expect(await findings("formatting", { before, after, added: [] })).toEqual([
      "new ruff-format 4",
    ]);
    expect(
      await findings("formatting", {
        before: `x='a'\n\n\n${before}`,
        after: `x='a'\n\n\n${after}`,
        added: [],
      }),
    ).toEqual([]);
  });

  it("does not blame an edited line for blank lines missing above it", async () => {
    const before = "x = 1\ndef f():\n    return x\n";
    const after = "x = 1\ndef g():\n    return x\n";
    expect(await findings("formatting", { before, after, added: [2] })).toEqual(
      [],
    );
  });

  it("names the file whose formats take too long to compare", async () => {
    const after = "x = 'a'\n";
    const compare = vi
      .spyOn(formatDiff, "formattingChanges")
      .mockImplementationOnce(() => {
        throw new CheckIncompleteError({
          code: "FORMATTING_DIFF_TIMEOUT",
          message: "Too slow.",
          remediation: "Format it with Prettier.",
        });
      });
    onTestFinished(() => compare.mockRestore());
    await expect(
      findings("formatting", { before: "", after, added: [1] }),
    ).rejects.toMatchObject({
      code: "FORMATTING_DIFF_TIMEOUT",
      path: "app.py",
      remediation: expect.stringContaining("Ruff") as unknown,
    });
  });

  const use = "def f(x):\n    return json.loads(x)\n";

  it("blames a deleted import for the name it leaves undefined", async () => {
    const edit = { before: `import json\n\n\n${use}`, after: use, added: [] };
    expect(await findings("lint", edit)).toEqual(["new F821 2"]);
  });

  it("blames a deleted use for the import it leaves unused", async () => {
    const edit = {
      before: `import json\n\n\n${use}`,
      after: "import json\n",
      added: [],
    };
    expect(await findings("lint", edit)).toEqual(["new F401 1"]);
  });

  it("does not blame a change for problems the file already had", async () => {
    const edit = {
      before: `import os\nx = 1\n\n\n${use}`,
      after: `import os\n\n\n${use}`,
      added: [],
    };
    expect((await findings("lint", edit)).sort()).toEqual([
      "old F401 1",
      "old F821 5",
    ]);
  });

  it("does not blame a repair for problems broken syntax had hidden", async () => {
    const edit = {
      before: `x = (\n\n\n${use}`,
      after: `x = ()\n\n\n${use}`,
      added: [1],
    };
    expect(await findings("lint", edit)).toEqual(["old F821 5"]);
  });

  it("does not blame a deletion inside an old problem that spans lines", async () => {
    const edit = {
      before: "eval(\n    # why\n    '1'\n)\n",
      after: "eval(\n    '1'\n)\n",
      added: [],
    };
    expect(await findings("structuralSecurity", edit)).toEqual(["old S307 1"]);
  });
});
