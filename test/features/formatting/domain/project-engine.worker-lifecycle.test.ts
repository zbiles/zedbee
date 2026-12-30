import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { pathToFileURL } from "node:url";
import { openProjectFormatter } from "../../../../src/features/formatting/domain/project-engine.js";
import { resolveProjectPrettierInstallation } from "../../../../src/features/formatting/domain/project-installation.js";
import { requireProjectPrettierTrust } from "../../../../src/features/formatting/data/project-trust.js";
import { createProjectPrettierFixture } from "../../../helpers/project-prettier.js";
import { buildSnapshotPair } from "../../../../src/core/git/snapshot/build.js";
import { GitClient } from "../../../../src/core/git/client.js";
import { realpath } from "node:fs/promises";

describe("project Prettier engine", () => {
  it("finishes concurrent requests on the same session in order", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write("value.ts", "const value = 1;\n");
    await fixture.stage("value.ts");
    const session = await fixture.open({ source: "index", trust: true });

    const replies = await Promise.all([
      session.classify("value.ts"),
      session.format("value.ts", "const value=1"),
      session.format("value.ts", "const value=2"),
    ]);
    expect(replies).toEqual([
      { kind: "supported" },
      { kind: "formatted", text: "const value = 1;\n" },
      { kind: "formatted", text: "const value = 2;\n" },
    ]);
  });

  it("retires its worker on close", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(".prettierrc.json", "{}");
    await fixture.write("value.ts", "export const value = 1;\n");
    await fixture.stage(".prettierrc.json", "value.ts");

    const session = await fixture.open({ source: "index", trust: true });
    await session.close();
    await expect(
      session.format("value.ts", "export const value = 1;"),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_WORKER_FAILED" });
  });

  it("retires descendant processes when the worker exits cleanly", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    const pidPath = join(fixture.root, "CHILD_PID");
    await fixture.write(
      "prettier.config.mjs",
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        "child.unref();",
        `writeFileSync(${JSON.stringify(pidPath)}, String(child.pid));`,
        "export default {};",
      ].join("\n"),
    );
    await fixture.write("value.ts", "export const value = 1;\n");
    await fixture.stage("prettier.config.mjs", "value.ts");

    const session = await fixture.open({ source: "index", trust: true });
    await session.format("value.ts", "export const value = 1;");
    const descendantPid = Number(await readFile(pidPath, "utf8"));
    onTestFinished(() => {
      try {
        process.kill(descendantPid, "SIGKILL");
      } catch {
        // The session is expected to have retired it already.
      }
    });

    await session.close();

    expect(() => process.kill(descendantPid, 0)).toThrow();
  });

  it("rejects pending work immediately when the worker exits", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "evil.config.mjs",
      "process.exit(1);\nexport default {};\n",
    );
    await fixture.stage("evil.config.mjs");

    const session = await fixture.open({ source: "index", trust: true });

    await expect(
      session.readConfigForImport("evil.config.mjs"),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_WORKER_FAILED" });
    await expect(
      session.format("value.ts", "export const value = 1;"),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_WORKER_FAILED" });
  });

  it("invalidates the session when a configuration forges an unknown reply id", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "forged.config.mjs",
      [
        "process.send?.({",
        "  type: 'reply',",
        "  reply: { id: 999, operation: 'classify', result: { kind: 'supported' } },",
        "});",
        "export default {};",
      ].join("\n"),
    );
    await fixture.stage("forged.config.mjs");

    const session = await fixture.open({ source: "index", trust: true });

    await expect(
      session.readConfigForImport("forged.config.mjs"),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_PROTOCOL_INVALID" });
    await expect(
      session.format("value.ts", "export const value = 1;"),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_PROTOCOL_INVALID" });
  });

  it("rejects an already-cancelled session before spawning", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(".prettierrc.json", "{}");
    await fixture.write("value.ts", "export const value = 1;\n");
    await fixture.stage(".prettierrc.json", "value.ts", "package.json");
    const git = new GitClient(fixture.root);
    const snapshot = await buildSnapshotPair(fixture.root, git);
    onTestFinished(() => snapshot.cleanup());
    const permit = await requireProjectPrettierTrust(fixture.root, ".", true);
    const installation = await resolveProjectPrettierInstallation(
      fixture.root,
      ".",
      snapshot.targetDir,
    );
    const controller = new AbortController();
    controller.abort();

    await expect(
      openProjectFormatter({
        checkoutRoot: await realpath(fixture.root),
        snapshotRoot: snapshot.targetDir,
        projectRoot: ".",
        installation,
        permit,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_WORKER_FAILED" });
  });

  it("rejects the ready handshake promptly on abort after spawn", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "package.json",
      `{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}\n`,
    );
    await fixture.write(
      "slow-entry.mjs",
      "await new Promise((resolve) => setTimeout(resolve, 4_000));\n" +
        "export async function format(source) { return source; }\n" +
        "export async function resolveConfigFile() { return null; }\n" +
        "export async function resolveConfig() { return {}; }\n" +
        "export async function getFileInfo() { return { ignored: false, inferredParser: 'babel' }; }\n",
    );
    await fixture.stage("package.json", "slow-entry.mjs");
    const git = new GitClient(fixture.root);
    const snapshot = await buildSnapshotPair(fixture.root, git);
    onTestFinished(() => snapshot.cleanup());
    const permit = await requireProjectPrettierTrust(fixture.root, ".", true);
    const installation = await resolveProjectPrettierInstallation(
      fixture.root,
      ".",
      snapshot.targetDir,
    );
    const slowInstallation = {
      ...installation,
      entryUrl: pathToFileURL(join(fixture.root, "slow-entry.mjs")).href,
    };
    const controller = new AbortController();
    const startedAt = Date.now();

    const opening = openProjectFormatter({
      checkoutRoot: await realpath(fixture.root),
      snapshotRoot: snapshot.targetDir,
      projectRoot: ".",
      installation: slowInstallation,
      permit,
      signal: controller.signal,
    });
    // Abort while startup is still waiting for the slow worker's ready.
    await new Promise((resolve) => setTimeout(resolve, 150));
    controller.abort();

    await expect(opening).rejects.toMatchObject({
      code: "PROJECT_PRETTIER_WORKER_FAILED",
    });
    const elapsed = Date.now() - startedAt;
    // The rejection must be prompt: the worker deliberately sleeps past
    // this bound, and the startup timer alone is 10 seconds.
    expect(elapsed).toBeLessThan(2_000);
  });
});

it("batches files in one worker and retires it before the next session", async () => {
  const fixture = await createProjectPrettierFixture();
  onTestFinished(() => fixture.dispose());
  await fixture.write(
    "prettier.config.mjs",
    "export default {semi: process.pid % 2 === 0};",
  );
  await fixture.write(
    "node_modules/pid-plugin/package.json",
    '{"name":"pid-plugin","type":"module","exports":"./index.js"}',
  );
  await fixture.write(
    "node_modules/pid-plugin/index.js",
    `export const languages=[{name:"pid",parsers:["pid"],extensions:[".pid"]}];export const parsers={pid:{parse:()=>({}),astFormat:"pid",locStart:()=>0,locEnd:()=>0}};export const printers={pid:{print:()=>String(process.pid)}};`,
  );
  await fixture.write(
    "package.json",
    '{"name":"fixture","devDependencies":{"prettier":"^3.0.0","pid-plugin":"*"}}',
  );
  await fixture.write(
    "prettier.config.mjs",
    'export default {plugins:["pid-plugin"]};',
  );
  await fixture.write("a.pid", "a");
  await fixture.write("b.pid", "b");
  await fixture.stage("package.json", "prettier.config.mjs", "a.pid", "b.pid");
  const first = await fixture.open({ source: "index", trust: true });
  const a = await first.format("a.pid", "a");
  expect(await first.format("b.pid", "b")).toEqual(a);
  await first.close();
  if (a.kind !== "formatted") throw new Error("Expected formatted PID");
  expect(() => process.kill(Number(a.text), 0)).toThrow();
  const second = await fixture.open({ source: "index", trust: true });
  expect(await second.format("a.pid", "a")).not.toEqual(a);
});
