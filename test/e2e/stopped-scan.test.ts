import { readdir } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { expect, it } from "vitest";
import { createGitRepository } from "../helpers/git-repository.js";
import {
  expectNoSnapshots,
  runCli,
  temporaryDirectory,
} from "./base-scan-fixture.js";

async function startScan() {
  const repository = await createGitRepository("zedbee-stopped-scan-");
  await repository.write("package.json", '{"name":"t","private":true}\n');
  for (let index = 0; index < 100; index++)
    await repository.write(`f${index}.ts`, `export const v = ${index};\n`);
  await repository.git(["add", "--all"]);
  const temporary = await temporaryDirectory("zedbee-stopped-tmp-");
  const scan = runCli(repository.root, ["scan", "--no-cache"], {
    TMPDIR: temporary,
    ZEDBEE_TELEMETRY_DISABLED: "1",
  });
  await expect
    .poll(async () => (await readdir(temporary)).join(), {
      timeout: 30_000,
      interval: 20,
    })
    .toContain("zedbee-snapshot-");
  return { scan, temporary };
}

const onPosix = it.skipIf(process.platform === "win32");

onPosix("removes its snapshot when the terminal closes", async () => {
  const { scan, temporary } = await startScan();
  // A closing terminal takes the output away and signals more than once.
  scan.stdout.destroy();
  scan.stderr.destroy();
  scan.kill("SIGHUP");
  await setTimeout(50);
  scan.kill("SIGHUP");
  const { exitCode, signal } = await scan;
  // Node stops listening as it exits, so the second signal may end it instead.
  expect(exitCode ?? signal).toBeOneOf([129, "SIGHUP"]);
  await expectNoSnapshots(temporary);
});

onPosix("finishes the scan when nothing reads its output", async () => {
  const { scan, temporary } = await startScan();
  scan.stdout.destroy();
  scan.stderr.destroy();
  const { exitCode, signal } = await scan;
  expect(signal).toBeUndefined();
  expect(exitCode).not.toBe(1);
  await expectNoSnapshots(temporary);
});
