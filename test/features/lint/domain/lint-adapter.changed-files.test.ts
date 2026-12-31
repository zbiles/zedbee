import { projectLintScopeIsNarrow } from "../../../../src/core/checks/applicability/project-eslint-scope.js";
import { describe, expect, it } from "vitest";
import { createLintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import { createManagedEslint } from "../../../../src/features/managed-eslint/domain/load-engine.js";
import { changes, pair, context } from "./lint-adapter-fixture.js";

describe("lintAdapter", () => {
  it("widens project lint when a config imports a local workspace package", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("package.json", {
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      });
      await fixture.writeJson("packages/rules/package.json", {
        name: "@local/rules",
        private: true,
      });
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "@local/rules/config"; export default rules;\n',
      );
      await fixture.write("packages/rules/index.js", "export default [];\n");
      await fixture.write("app.js", "export const app = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("keeps project lint narrow for a proven installed external config dependency", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "external-config"; export default rules;\n',
      );
      await fixture.write("app.js", "export const app = 1;\n");
    }
    await fixtures.live.writeJson("node_modules/external-config/package.json", {
      name: "external-config",
    });
    const run = await context(
      fixtures,
      changes([
        {
          path: "app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(true);
  });

  it("widens project lint for a package self-reference to a changed helper", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("package.json", {
        name: "review-lint",
        private: true,
        exports: { "./rules": "./rules.mjs" },
      });
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "review-lint/rules"; export default rules;\n',
      );
      await fixture.write("rules.mjs", "export default [];\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "rules.mjs",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint for absolute or unproven bare config imports", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "/tmp/rules.mjs"; export default rules;\n',
      );
      await fixture.write("app.js", "export const app = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint for mixed source and non-source input edits", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("eslint.config.mjs", "export default [];\n");
      await fixture.write("src/app.js", "export const value = 1;\n");
      await fixture.write("policy.md", "old\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/app.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
        {
          path: "policy.md",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint when config imports use package aliases", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.mjs",
        'import rules from "#rules"; export default rules;\n',
      );
      await fixture.write("rules.mjs", "export default [];\n");
      await fixture.write("src/app.js", "export const value = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "rules.mjs",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("widens project lint for a local helper imported by its config", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write(
        "eslint.config.js",
        'import rules from "./lint-rules.js"; export default rules;\n',
      );
      await fixture.write("lint-rules.js", "export default [];\n");
      await fixture.write("src/app.js", "export const value = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "lint-rules.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    expect(await projectLintScopeIsNarrow(run)).toBe(false);
  });

  it("passes only changed source endpoints to both ESLint snapshots", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/changed.js", "debugger;\n");
      await fixture.write("src/unrelated.js", "const unused = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/changed.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    const calls: string[][] = [];
    const adapter = createLintAdapter((options) => {
      const engine = createManagedEslint(options);
      return {
        async lintFiles(patterns) {
          calls.push(typeof patterns === "string" ? [patterns] : [...patterns]);
          return engine.lintFiles(patterns);
        },
      };
    });
    await adapter.collect(run);
    expect(calls).toEqual([["src/changed.js"], ["src/changed.js"]]);
  });

  it("lints the old side of clean code only for a base comparison", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/changed.js", "debugger;\n");
      await fixture.write("src/unrelated.js", "const unused = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/changed.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    await fixtures.staged.write("src/changed.js", "export {};\n");
    const calls: string[][] = [];
    const adapter = createLintAdapter((options) => {
      const engine = createManagedEslint(options);
      return {
        async lintFiles(patterns) {
          calls.push(typeof patterns === "string" ? [patterns] : [...patterns]);
          return engine.lintFiles(patterns);
        },
      };
    });
    await adapter.collect(run);
    expect(calls).toHaveLength(1);
    await adapter.collect({ ...run, baseComparison: true });
    expect(calls).toHaveLength(3);
  });

  it("keeps an ordinary documentation edit from widening source lint", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/changed.js", "debugger;\n");
      await fixture.write("src/unrelated.js", "const unused = 1;\n");
      await fixture.write("README.md", "documentation\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/changed.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
        {
          path: "README.md",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    const calls: string[][] = [];
    const adapter = createLintAdapter((options) => {
      const engine = createManagedEslint(options);
      return {
        async lintFiles(patterns) {
          calls.push(typeof patterns === "string" ? [patterns] : [...patterns]);
          return engine.lintFiles(patterns);
        },
      };
    });
    await adapter.collect(run);
    expect(calls).toEqual([["src/changed.js"], ["src/changed.js"]]);
  });
});
