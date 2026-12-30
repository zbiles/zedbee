import { lstat, realpath, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { Ajv } from "ajv";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  packageRoot,
  packDirectory,
  temporaryReportRoot,
  tarballFiles,
  installedNodeModules,
  cancellationOptions,
  preparePackagedCli,
  removePackagedCli,
  createInstalledRepository,
  runZedbee,
  runPackagedCli,
} from "./packaged-cli-fixture.js";

beforeAll(preparePackagedCli);

afterAll(removePackagedCli);

describe("packaged Zedbee CLI", () => {
  it("runs captured Knip from the installed package through the default service on repeat scans", async () => {
    const repository = await createInstalledRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        schemaVersion: 2,
        profile: "fast",
        checks: Object.fromEntries(
          [
            "formatting",
            "lint",
            "types",
            "cyclomaticComplexity",
            "readabilityComplexity",
            "structuralSecurity",
            "secrets",
            "duplication",
            "dependencyArchitecture",
            "deadCode",
            "reactCorrectness",
            "reactAccessibility",
            "vulnerabilities",
          ].map((id) => [id, id === "deadCode" ? "error" : "off"]),
        ),
      }),
    );
    await repository.write(
      "package.json",
      JSON.stringify({
        name: "knip-packaged-fixture",
        private: true,
        main: "src/index.ts",
      }),
    );
    await repository.write(
      "src/index.ts",
      'import { used } from "./lib.js";\nconsole.log(used);\n',
    );
    await repository.write("src/lib.ts", "export const used = 1;\n");
    await repository.commitAll("captured Knip baseline");
    await repository.write(
      "src/lib.ts",
      "export const used = 1;\nexport const unused = 2;\n",
    );
    await repository.git(["add", "--", "src/lib.ts"]);
    const findings = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await runZedbee(repository.root);
      expect(result.exitCode, result.stderr || result.stdout).toBe(1);
      const report = JSON.parse(result.stdout) as {
        checks: Array<{
          checkId: string;
          findings: Array<{ location?: { file: string } }>;
        }>;
      };
      const knip = report.checks.find(({ checkId }) => checkId === "deadCode");
      expect(knip?.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            location: expect.objectContaining({ file: "src/lib.ts" }),
          }),
        ]),
      );
      findings.push(knip!.findings);
    }
    expect(findings[1]).toEqual(findings[0]);
    expect(tarballFiles).toContain("dist/vendor/knip/dist/index.js");
    expect(tarballFiles).toContain("dist/vendor/knip/LICENSE");
    expect(
      tarballFiles.some((path) =>
        /^node_modules\/(?:oxc-parser|oxc-resolver|@oxc-parser\/|@oxc-resolver\/)/u.test(
          path,
        ),
      ),
    ).toBe(false);
    for (const entry of [
      "domain/knip-worker.js",
      "domain/executor.js",
      "data/resolver.wasm",
      "data/resolver.LICENSE",
      "data/resolver.provenance.json",
    ]) {
      expect(tarballFiles).toContain(`dist/features/dead-code/${entry}`);
    }
    // Reused processes must not keep this short-lived caller directory as cwd.
    // The first session only loaded Knip; typed lint initializes after removal.
    await rm(repository.root, { recursive: true, force: true });
    const nextRepository = await createInstalledRepository();
    await nextRepository.write("value.ts", "export const value = 1;\n");
    await nextRepository.git(["add", "--", "value.ts"]);
    const next = await runZedbee(nextRepository.root);
    expect(next.exitCode, `${next.stderr}\n${next.stdout}`).toBe(0);
    expect(JSON.parse(next.stdout).checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ checkId: "lint", status: "completed" }),
      ]),
    );
  });

  it("ships runnable analyzer entries and every engine adapter outside the source repository", async () => {
    for (const entry of [
      "features/check-engine/data/runner/worker.js",
      "features/check-engine/data/runner/supervisor.js",
      "core/checks/processes/bootstrap.js",
      "core/checks/processes/windows-job.js",
    ]) {
      expect(tarballFiles).toContain(`dist/${entry}`);
    }
    const installedRoot = await realpath(join(installedNodeModules, "zedbee"));
    expect(relative(packageRoot, installedRoot)).toMatch(/^\.\./u);
    await expect(lstat(join(installedRoot, "src"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      lstat(join(installedNodeModules, "tsx")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    // The path comes from the installed package, never a source-tree import.
    const registry = pathToFileURL(
      join(installedRoot, "dist/features/check-engine/data/runner/registry.js"),
    );
    const result = await execa(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      const { loadAnalyzerAdapter } = await import(${JSON.stringify(
        registry.href,
      )});
      const ids = ["formatting", "lint", "types", "cyclomaticComplexity", "readabilityComplexity", "structuralSecurity", "secrets", "duplication", "dependencyArchitecture", "deadCode", "reactCorrectness", "reactAccessibility", "vulnerabilities"];
      console.log(JSON.stringify(await Promise.all(ids.map(async id => (await loadAnalyzerAdapter(id)).id))));
    `,
      ],
      {
        cwd: packDirectory,
        env: { NODE_OPTIONS: undefined, NODE_PATH: undefined },
      },
    );
    expect(JSON.parse(result.stdout)).toEqual([
      "formatting",
      "lint",
      "types",
      "cyclomaticComplexity",
      "readabilityComplexity",
      "structuralSecurity",
      "secrets",
      "duplication",
      "dependencyArchitecture",
      "deadCode",
      "reactCorrectness",
      "reactAccessibility",
      "vulnerabilities",
    ]);
    expect(result.stderr).toBe("");
  });

  it("provides installed help and safe scan diagnostics without a runtime TypeScript loader", async () => {
    const repository = await createInstalledRepository();
    const help = await runPackagedCli(repository.root, ["scan", "--help"]);
    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stdout).toContain("--debug");
    expect(help.stdout).toContain("--no-service");
    const sourceMarker = "privateInstalledWorkerSourceMarker";
    await repository.write(
      "value.ts",
      `export const ${sourceMarker}={answer:42}\n`,
    );
    await repository.git(["add", "--", "value.ts"]);
    const result = await runZedbee(repository.root, "json", ["--debug"]);
    expect(result.exitCode, `${result.stderr}\n${result.stdout}`).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcome: "blocked",
      exitCode: 1,
    });
    expect(result.stderr).toContain("ZEDBEE DIAGNOSTICS");
    expect(result.stderr).not.toContain(sourceMarker);
    expect(result.stderr).not.toContain(repository.root);
    expect(result.stderr).not.toContain(packageRoot);
  });

  it("ships the public managed-fix guide without private planning artifacts", () => {
    expect(tarballFiles).toContain("docs/managed-fixes.md");
    expect(tarballFiles).not.toEqual(
      expect.arrayContaining([
        expect.stringMatching(/(?:^|\/)\.superpowers(?:\/|$)/u),
        expect.stringMatching(/(?:^|\/)(?:plan|spec)s?(?:\/|\.|$)/iu),
      ]),
    );
  });

  it("runs through the executable npm bin launcher", async () => {
    const repository = await createInstalledRepository();
    const launcher = join(
      repository.root,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "zedbee.cmd" : "zedbee",
    );

    const result = await execa(launcher, ["--help"], {
      cwd: repository.root,
      reject: false,
      stdin: "ignore",
      ...cancellationOptions(),
    });

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("Usage: zedbee");
  });

  it("exposes the installed CLI help and command set", async () => {
    const repository = await createInstalledRepository();

    const result = await runPackagedCli(repository.root, ["--help"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Usage: zedbee");
    for (const command of [
      "init",
      "scan",
      "fix",
      "checks",
      "doctor",
      "service",
    ]) {
      expect(result.stdout).toContain(command);
    }
  });

  it("runs the code interface outside the source tree and exits by itself", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.git(["add", "--", "value.ts"]);
    const result = await execa(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { scan } from "zedbee";
      const report = await scan();
      console.log(JSON.stringify({ outcome: report.outcome, incomplete: report.summary.incomplete }));
    `,
      ],
      {
        cwd: repository.root,
        env: {
          NODE_OPTIONS: "",
          NODE_PATH: "",
          TMPDIR: temporaryReportRoot,
          TMP: temporaryReportRoot,
          TEMP: temporaryReportRoot,
        },
        reject: false,
        stdin: "ignore",
        ...cancellationOptions(),
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      outcome: "pass",
      incomplete: 0,
    });
  });

  it("ships customization schema and effective check metadata", async () => {
    const repository = await createInstalledRepository();
    const config = {
      $schema: "./node_modules/zedbee/schema/zedbee.schema.json",
      schemaVersion: 2,
      profile: "fast",
      checks: {
        formatting: {
          severity: "error",
          settings: {
            printWidth: 100,
            singleAttributePerLine: true,
            singleQuote: true,
          },
        },
        lint: { rules: { "no-console": "warn" } },
        cyclomaticComplexity: { max: 12, blockWorsening: false },
        duplication: {
          threshold: 3,
          settings: { minLines: 8, minTokens: 70, mode: "strict" },
        },
      },
      overrides: [
        {
          files: ["src/**/*.ts"],
          checks: {
            formatting: { settings: { printWidth: 88 } },
            lint: { rules: { "no-console": "off" } },
          },
        },
      ],
    } as const;
    await repository.write(".zedbeerc.jsonc", `${JSON.stringify(config)}\n`);
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);

    const shippedSchema = JSON.parse(
      await repository.read("node_modules/zedbee/schema/zedbee.schema.json"),
    );
    const validate = new Ajv({
      allErrors: true,
      strictTuples: false,
    }).compile(shippedSchema);
    expect(validate(config), validate.errors?.map(String).join("\n")).toBe(
      true,
    );

    const result = await runPackagedCli(repository.root, [
      "checks",
      "--format",
      "json",
    ]);
    expect(result.exitCode, `${result.stderr}\n${result.stdout}`).toBe(0);
    const output = JSON.parse(result.stdout) as {
      checks: Array<{
        id: string;
        configuration: {
          customized: boolean;
          values: Record<
            string,
            { value: unknown; source: string; customized: boolean }
          >;
          overrides: Array<{
            files: string[];
            values: Record<string, unknown>;
          }>;
        };
      }>;
    };
    const check = (id: string) =>
      output.checks.find((candidate) => candidate.id === id)?.configuration;

    expect(check("formatting")).toMatchObject({
      customized: true,
      values: {
        "settings.printWidth": {
          value: 100,
          source: "repository",
          customized: true,
        },
        "settings.singleQuote": {
          value: true,
          source: "repository",
          customized: true,
        },
        "settings.singleAttributePerLine": {
          value: true,
          source: "repository",
          customized: true,
        },
      },
      overrides: [
        {
          files: ["src/**/*.ts"],
          values: { "settings.printWidth": 88 },
        },
      ],
    });
    expect(check("lint")).toMatchObject({
      customized: true,
      values: {
        "rules.no-console": {
          value: "warn",
          source: "repository",
          customized: true,
        },
      },
      overrides: [
        {
          files: ["src/**/*.ts"],
          values: { "rules.no-console": "off" },
        },
      ],
    });
    expect(check("cyclomaticComplexity")).toMatchObject({
      customized: true,
      values: {
        max: { value: 12, source: "repository", customized: true },
        blockWorsening: {
          value: false,
          source: "repository",
          customized: true,
        },
      },
    });
    expect(check("duplication")).toMatchObject({
      customized: true,
      values: {
        threshold: { value: 3, source: "repository", customized: true },
        "settings.minLines": {
          value: 8,
          source: "repository",
          customized: true,
        },
        "settings.minTokens": {
          value: 70,
          source: "repository",
          customized: true,
        },
        "settings.mode": {
          value: "strict",
          source: "repository",
          customized: true,
        },
      },
    });
  });

  // Separate cases identify failures in JSON, redirected text, and help.
  it("runs doctor as JSON from the installed package", async () => {
    const repository = await createInstalledRepository();

    const result = await runPackagedCli(repository.root, [
      "doctor",
      "--format",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ exitCode: 0 });
  });

  it("renders redirected doctor output as plain text from the installed package", async () => {
    const repository = await createInstalledRepository();
    const redirected = await runPackagedCli(repository.root, ["doctor"]);

    expect(redirected.exitCode, redirected.stderr).toBe(0);
    expect(redirected.stdout).toContain("PASS git:");
    expect(redirected.stdout).not.toContain("DOCTOR");
    expect(redirected.stdout).not.toMatch(/\u001b\[/u);
  });

  it("shows doctor help from the installed package", async () => {
    const repository = await createInstalledRepository();
    const help = await runPackagedCli(repository.root, ["doctor", "--help"]);

    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stdout).toContain("auto");
    expect(help.stdout).toContain("--no-color");
  });
});
