import { describe, expect, it, vi, onTestFinished } from "vitest";
import { executeChecksCommand } from "../../../src/features/check-catalog/cli/command.js";
import * as installation from "../../../src/features/python/data/installation.js";
import { createGitRepository } from "../../helpers/git-repository.js";

async function fixture(mixed = false) {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"fixture","private":true}\n');
  await repo.write(
    ".zedbeerc.jsonc",
    '{"schemaVersion":2,"profile":"thorough"}\n',
  );
  await repo.write("src/example.py", "value = 1\n");
  if (mixed) await repo.write("src/example.js", "export const value = 1;\n");
  await repo.commitAll("baseline");
  await repo.write("src/example.py", "value = 2\n");
  if (mixed) await repo.write("src/example.js", "export const value = 2;\n");
  await repo.git(["add", "--all"]);
  return repo;
}

async function checks(root: string, stderr: string[] = []) {
  const stdout: string[] = [];
  const result = await executeChecksCommand(
    { cwd: root, format: "json", color: false },
    {
      stdinIsTTY: false,
      stdoutIsTTY: false,
      width: 80,
      env: {},
      writeStdout: (text) => stdout.push(text),
      writeStderr: (text) => stderr.push(text),
    },
  );
  expect(result.exitCode).toBe(0);
  return JSON.parse(stdout.join("")) as typeof result;
}

describe("checks JSON Python applicability", () => {
  it("describes the optional Python target alongside native mixed-repository targets", async () => {
    const repo = await fixture(true);
    const cleanup = vi.fn(async () => {});
    const spy = vi
      .spyOn(installation, "discoverPythonInstallation")
      .mockResolvedValue({
        status: "available",
        executable: "/verified/ruff",
        parser: "data:text/javascript,",
        cleanup,
      });
    onTestFinished(() => spy.mockRestore());
    const result = await checks(repo.root);
    const lint = result.checks.find((c) => c.id === "lint")!;
    expect(lint.applicability).toBe("applicable");
    expect(lint.targets).toContain("Python (managed)");
    expect(lint.targets.length).toBeGreaterThan(1);
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it("honors a Python-specific disabled check override", async () => {
    const repo = await fixture();
    await repo.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        schemaVersion: 2,
        profile: "thorough",
        overrides: [{ files: ["**/*.py"], checks: { lint: "off" } }],
      }),
    );
    await repo.git(["add", ".zedbeerc.jsonc"]);
    const cleanup = vi.fn(async () => {});
    const spy = vi
      .spyOn(installation, "discoverPythonInstallation")
      .mockResolvedValue({
        status: "available",
        executable: "/verified/ruff",
        parser: "data:text/javascript,",
        cleanup,
      });
    onTestFinished(() => spy.mockRestore());
    const result = await checks(repo.root);
    expect(result.checks.find((c) => c.id === "lint")?.targets).not.toContain(
      "Python (managed)",
    );
    expect(
      result.checks.find((c) => c.id === "structuralSecurity")?.targets,
    ).toContain("Python (managed)");
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it("reports a requested broken installation as incomplete", async () => {
    const repo = await fixture();
    const spy = vi
      .spyOn(installation, "discoverPythonInstallation")
      .mockResolvedValue({
        status: "broken",
        reason: "Reinstall zedbee-python.",
      });
    onTestFinished(() => spy.mockRestore());
    const result = await checks(repo.root);
    expect(result.checks.find((c) => c.id === "lint")).toMatchObject({
      applicability: "incomplete",
      reason: expect.stringContaining("Reinstall zedbee-python"),
    });
  });
  it("says Python files are skipped when the runtime is not installed", async () => {
    const repo = await fixture();
    const spy = vi
      .spyOn(installation, "discoverPythonInstallation")
      .mockResolvedValue({ status: "absent" });
    onTestFinished(() => spy.mockRestore());
    const stderr: string[] = [];
    const result = await checks(repo.root, stderr);
    expect(result.checks.find((c) => c.id === "lint")?.targets).not.toContain(
      "Python (managed)",
    );
    expect(stderr.join("")).toBe(
      "Python checks skipped for 1 changed Python file (runtime not installed). From the repo root: npx --no-install zedbee python install\n",
    );
  });
});
