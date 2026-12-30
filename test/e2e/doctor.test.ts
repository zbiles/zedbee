import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOCTOR_DIAGNOSTIC_IDS } from "../../src/features/doctor/domain/diagnostics.js";
import { CHECK_IDS } from "../../src/core/catalog/check-ids.js";
import { createGitRepository } from "../helpers/git-repository.js";
import {
  installPackedFixture,
  packedTarball,
} from "../helpers/packed-install.js";

const packageRoot = join(import.meta.dirname, "../..");
let packDirectory: string;
let tarballPath: string;

beforeAll(async () => {
  packDirectory = await mkdtemp(join(tmpdir(), "zedbee-doctor-pack-"));
  tarballPath = (await packedTarball(packageRoot)).path;
});

afterAll(async () => {
  await rm(packDirectory, { recursive: true, force: true });
});

async function repository() {
  const fixture = await createGitRepository();
  await fixture.write(
    "package.json",
    '{"name":"doctor-fixture","private":true}\n',
  );
  await fixture.write(".gitignore", "node_modules\n");
  await fixture.write("src/index.ts", "export const ready = true;\n");
  await fixture.commitAll("fixture");
  await installPackedFixture(
    tarballPath,
    packageRoot,
    fixture.root,
    join(packDirectory, "install-cache"),
  );
  return fixture;
}

async function run(root: string, command: "checks" | "doctor") {
  return execa(
    process.execPath,
    [
      join(root, "node_modules", "zedbee", "dist", "cli.js"),
      command,
      "--format",
      "json",
    ],
    {
      cwd: root,
      reject: false,
      stdin: "ignore",
      env: { ...process.env, NO_COLOR: "1" },
    },
  );
}

describe("diagnostic command surface", () => {
  it("invokes doctor without running a scan and emits every deterministic diagnostic", async () => {
    const fixture = await repository();
    const result = await run(fixture.root, "doctor");
    const report = JSON.parse(result.stdout) as {
      exitCode: number;
      diagnostics: Array<{ id: string; message: string }>;
    };

    expect(result.exitCode).toBe(report.exitCode);
    expect(report.diagnostics.map(({ id }) => id)).toEqual(
      DOCTOR_DIAGNOSTIC_IDS,
    );
    expect(JSON.stringify(report)).not.toContain("zedbee-snapshot-");
    expect(JSON.stringify(report)).not.toContain(fixture.root);
  });

  it("invokes checks and lists the canonical configured check catalog", async () => {
    const fixture = await repository();
    const result = await run(fixture.root, "checks");
    const report = JSON.parse(result.stdout) as {
      exitCode: number;
      checks: Array<{ id: string }>;
    };

    expect(result.exitCode).toBe(0);
    expect(report.exitCode).toBe(0);
    expect(report.checks.map(({ id }) => id)).toEqual(CHECK_IDS);
  });
});
