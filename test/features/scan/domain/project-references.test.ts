import { describe, expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const CORE = "packages/core/src/index.ts";
const APP = "packages/app/src/main.ts";
const UNUSED = "export const unused = 1;\n";
const IMPORTS_CORE =
  'import { a } from "../../core/src/index";\nexport const b = a(1);\n';

/** Two composite projects, where the app references the core. */
async function repositoryWith(app: string) {
  const repository = await createGitRepository("zedbee-references-");
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          id === "lint" || id === "types" ? { severity: "error" } : "off",
        ]),
      ),
    }),
  );
  await repository.write(
    "package.json",
    JSON.stringify({ name: "fixture", private: true }),
  );
  const project = {
    compilerOptions: {
      strict: true,
      module: "esnext",
      moduleResolution: "bundler",
      target: "es2022",
      types: [],
      composite: true,
      rootDir: "src",
      outDir: "dist",
    },
    include: ["src"],
  };
  await repository.write(
    "tsconfig.json",
    JSON.stringify({
      files: [],
      references: [{ path: "packages/app" }, { path: "packages/core" }],
    }),
  );
  await repository.write(
    "packages/core/tsconfig.json",
    JSON.stringify(project),
  );
  await repository.write(
    "packages/app/tsconfig.json",
    JSON.stringify({ ...project, references: [{ path: "../core" }] }),
  );
  await repository.write(
    CORE,
    "export function a(x: number) {\n  return x;\n}\n",
  );
  await repository.write(APP, app);
  await repository.commitAll("base");
  return repository;
}

async function scanAfter(app: string, path: string, source: string) {
  const repository = await repositoryWith(app);
  await repository.write(path, source);
  await repository.git(["add", "--all"]);
  const report = await runScan({
    repositoryRoot: repository.root,
    cache: false,
  });
  return {
    outcome: report.outcome,
    findings: report.summary.findings.map(({ rule, location }) => [
      rule,
      location?.file,
    ]),
  };
}

describe("imports from a referenced TypeScript project", () => {
  it("reports an unchanged caller that a referenced project breaks", async () => {
    expect(
      await scanAfter(
        IMPORTS_CORE,
        CORE,
        "export function a(x: string) {\n  return x;\n}\n",
      ),
    ).toEqual({ outcome: "blocked", findings: [["typescript/TS2345", APP]] });
  });

  it("knows the types a referenced project exports", async () => {
    expect(
      await scanAfter(
        IMPORTS_CORE,
        APP,
        IMPORTS_CORE.replace("const b", "const b: string"),
      ),
    ).toEqual({ outcome: "blocked", findings: [["typescript/TS2322", APP]] });
  });

  it("reports a declaration error, which composite projects check for", async () => {
    expect(
      await scanAfter(
        UNUSED,
        APP,
        "export const hidden = class {\n  private x = 1;\n  get() {\n    return this.x;\n  }\n};\n",
      ),
    ).toEqual({ outcome: "blocked", findings: [["typescript/TS4094", APP]] });
  });

  it("allows a first import from a referenced project", async () => {
    expect(await scanAfter(UNUSED, APP, IMPORTS_CORE)).toEqual({
      outcome: "pass",
      findings: [],
    });
  });
});
