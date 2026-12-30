import { lstat, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  temporaryReportRoot,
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
  it("initializes a raw hook non-interactively from the installed package", async () => {
    const repository = await createInstalledRepository();
    const manifest = JSON.parse(await repository.read("package.json"));
    await repository.write(
      "package.json",
      JSON.stringify({ ...manifest, devDependencies: { zedbee: "*" } }),
    );
    await rm(join(repository.root, ".zedbeerc.jsonc"));

    const result = await runPackagedCli(repository.root, [
      "init",
      "--profile",
      "fast",
      "--hook",
      "raw",
      "--yes",
      "--format",
      "json",
      "--no-color",
      "--no-animations",
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("\u001b[?1000h");
    expect(result.stdout).not.toContain("\u001b[?1006h");
    expect(result.stdout).not.toContain("\u001b[?1006l");
    expect(result.stdout).not.toContain("\u001b[?1000l");
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({ applied: true });
    expect(await repository.read(".zedbeerc.jsonc")).toContain(
      '"profile": "fast"',
    );
    expect(await repository.read(".git/hooks/pre-commit")).toContain(
      "'node_modules/zedbee/dist/checkout/start.mjs'",
    );
  });

  it("initializes and runs a hook with Zedbee installed only in web", async () => {
    const repository = await createInstalledRepository();
    await rm(join(repository.root, ".zedbeerc.jsonc"));
    await rm(join(repository.root, "package.json"));
    await rm(join(repository.root, "node_modules"));
    await repository.write(
      "web/package.json",
      JSON.stringify({ name: "web", devDependencies: { zedbee: "*" } }),
    );
    await symlink(
      installedNodeModules,
      join(repository.root, "web/node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const result = await runPackagedCli(join(repository.root, "web"), [
      "init",
      "--profile",
      "fast",
      "--hook",
      "raw",
      "--yes",
      "--format",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(await repository.read(".git/hooks/pre-commit")).toContain(
      "'web/node_modules/zedbee/dist/checkout/start.mjs'",
    );
    const config = JSON.parse(await repository.read(".zedbeerc.jsonc"));
    expect(config.$schema).toBe(
      "./web/node_modules/zedbee/schema/zedbee.schema.json",
    );
    expect(
      await readFile(join(repository.root, config.$schema), "utf8"),
    ).toContain('"$schema"');
    await expect(repository.read("package.json")).rejects.toMatchObject({
      code: "ENOENT",
    });
    const invoked = await repository.git(["hook", "run", "pre-commit"]);
    expect(invoked.exitCode, invoked.stderr + invoked.stdout).toBe(0);
  });

  it("shares tracked hook setup, activates prepare, and passes its own setup commit", async () => {
    const repository = await createInstalledRepository();
    const manifest = JSON.parse(await repository.read("package.json"));
    await repository.write(
      "package.json",
      JSON.stringify({ ...manifest, devDependencies: { zedbee: "*" } }),
    );
    await rm(join(repository.root, ".zedbeerc.jsonc"));
    const result = await runPackagedCli(repository.root, [
      "init",
      "--hook",
      "tracked",
      "--yes",
      "--format",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ applied: true });
    expect(
      (await repository.git(["config", "core.hooksPath"])).stdout.trim(),
    ).toBe(".husky/_");
    await repository.git(["config", "--unset", "core.hooksPath"]);
    await rm(join(repository.root, ".husky/_"), { recursive: true });
    const installed = await execa("npm", ["run", "prepare"], {
      cwd: repository.root,
      env: { CI: "", HUSKY: "1" },
      reject: false,
      ...cancellationOptions(),
    });
    expect(installed.exitCode, installed.stderr).toBe(0);
    expect(
      (await repository.git(["config", "core.hooksPath"])).stdout.trim(),
    ).toBe(".husky/_");
    expect(await repository.read(".husky/pre-commit")).toContain(
      "'node_modules/zedbee/dist/checkout/start.mjs'",
    );
    await repository.git(["add", "--all"]);
    const scanned = await runZedbee(repository.root, "json", ["--no-service"]);
    const report = JSON.parse(scanned.stdout);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        checkId: "lint",
        status: "completed",
        findings: [],
      }),
    );
    expect(scanned.exitCode, scanned.stdout + scanned.stderr).toBe(0);
    const committed = await execa(
      "git",
      ["commit", "-m", "Set up tracked hooks"],
      {
        cwd: repository.root,
        env: {
          CI: "",
          HUSKY: "1",
          NODE_OPTIONS: undefined,
          NODE_PATH: undefined,
          TMPDIR: temporaryReportRoot,
          TMP: temporaryReportRoot,
          TEMP: temporaryReportRoot,
        },
        reject: false,
        stdin: "ignore",
        ...cancellationOptions(),
      },
    );
    expect(committed.exitCode, committed.stdout + committed.stderr).toBe(0);
  });

  it("does not report its installed CLI dependency as unused without a hook or script alias", async () => {
    const repository = await createInstalledRepository();
    const initialized = await runPackagedCli(repository.root, [
      "init",
      "--hook",
      "none",
      "--checks",
      "deadCode",
      "--yes",
      "--format",
      "json",
    ]);
    expect(initialized.exitCode, initialized.stderr).toBe(0);
    await expect(
      lstat(join(repository.root, ".git/hooks/pre-commit")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await repository.write(
      "package.json",
      JSON.stringify({
        name: "zedbee-cli-only-fixture",
        private: true,
        main: "index.ts",
        devDependencies: {
          zedbee: "0.1.0-beta.4",
          "unused-fixture-dependency": "1.0.0",
        },
      }),
    );
    await repository.write("index.ts", "console.log('fixture');\n");
    await repository.git([
      "add",
      "--",
      "package.json",
      ".zedbeerc.jsonc",
      "index.ts",
    ]);
    const scanned = await runZedbee(repository.root, "json", ["--no-service"]);
    expect(scanned.exitCode, scanned.stderr).toBe(1);
    const report = JSON.parse(scanned.stdout);
    const deadCode = report.checks.find(
      (check: { checkId: string }) => check.checkId === "deadCode",
    );
    expect(deadCode.status).toBe("completed");
    expect(
      deadCode.findings.filter(
        (finding: { rule: string }) => finding.rule === "devDependencies",
      ),
    ).toHaveLength(1);
  });
});
