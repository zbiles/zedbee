import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { CapturedDependencies } from "../../../../src/core/checks/cache/captured-dependencies.js";
import { sanitizeDependencyInputManifest } from "../../../../src/core/checks/cache/dependency-inputs.js";
import { createInspectionFixture } from "../../project/fixture.js";

describe("captured dependency view", () => {
  it("strict optional reads refuse an oversized dependency without passthrough", async () => {
    const live = await createInspectionFixture();
    const path = join(live.root, "node_modules/huge/index.d.ts");
    await live.write(
      "node_modules/huge/index.d.ts",
      "x".repeat(LIMITS.dependencyInputs.fileBytes + 1),
    );
    const view = new CapturedDependencies({ repositoryRoot: live.root });
    expect(view.readCapturedFile(path)).toBeUndefined();
    expect(view.failure()).toMatchObject({
      reason: "capacity",
      resource: "fileBytes",
    });
    expect(view.readCapturedFile(path)).toBeUndefined();
  });

  it("preserves proven truncation as input mutation rather than setup failure", async () => {
    const live = await createInspectionFixture();
    await live.write("node_modules/x/index.d.ts", "export const x: number;");
    const view = new CapturedDependencies({ repositoryRoot: live.root });
    const read = vi.spyOn(fs, "readSync").mockImplementationOnce(() => 0);
    syncBuiltinESMExports();
    try {
      view.readFile(join(live.root, "node_modules/x/index.d.ts"));
      expect(view.failure()).toEqual({ reason: "inputs-changed" });
    } finally {
      read.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("bypasses retention for oversized dependencies without hiding them from the engine", async () => {
    const live = await createInspectionFixture();
    const source = " ".repeat(LIMITS.dependencyInputs.fileBytes + 1);
    await live.write("node_modules/x/index.d.ts", source);
    const view = new CapturedDependencies({ repositoryRoot: live.root });
    const path = join(live.root, "node_modules/x/index.d.ts");
    expect(view.fileExists(path)).toBe(true);
    expect(view.readFile(path)).toBe(source);
    expect(view.manifest()).toBeUndefined();
  });

  it("rejects oversized manifests and duplicated probes", () => {
    const probe = { kind: "missing", path: "packages:missing.d.ts" };
    expect(() =>
      sanitizeDependencyInputManifest({
        version: 1,
        roots: "a".repeat(64),
        probes: [probe, probe],
      }),
    ).toThrow();
    expect(() =>
      sanitizeDependencyInputManifest({
        version: 1,
        roots: "a".repeat(64),
        probes: Array.from(
          { length: LIMITS.dependencyInputs.probes + 1 },
          (_, index) => ({
            kind: "missing",
            path: `packages:${index}.d.ts`,
          }),
        ),
      }),
    ).toThrow();
    expect(() =>
      sanitizeDependencyInputManifest({
        version: 1,
        roots: "a".repeat(64),
        probes: Array.from(
          { length: Math.ceil(LIMITS.dependencyInputs.metadataBytes / 3000) },
          (_, index) => ({
            kind: "missing",
            path: `packages:${"x".repeat(3000)}${index}.d.ts`,
          }),
        ),
      }),
    ).toThrow();
  });

  it("bypasses cache when modification time changes during its descriptor read", async () => {
    const live = await createInspectionFixture();
    await live.write("node_modules/x/index.d.ts", "export const x: number;");
    const path = join(live.root, "node_modules/x/index.d.ts");
    const metadata = fs.statSync(path);
    const view = new CapturedDependencies({ repositoryRoot: live.root });
    const originalRead = fs.readSync;
    const read = vi
      .spyOn(fs, "readSync")
      .mockImplementation((...args: unknown[]) => {
        const result = Reflect.apply(originalRead, fs, args);
        fs.writeFileSync(path, "export const x: string;");
        // Equal-length rewrites can share a timestamp on a fast filesystem.
        // Explicitly exercise the modification-time change being detected.
        fs.utimesSync(path, metadata.atime, new Date(metadata.mtimeMs + 1000));
        return result;
      });
    syncBuiltinESMExports();
    try {
      expect(view.readFile(path)).toBe("export const x: number;");
      expect(view.manifest()).toBeUndefined();
    } finally {
      read.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("preserves file existence when bytes cannot be captured", async () => {
    const live = await createInspectionFixture();
    await live.write("node_modules/x/index.d.ts", "export {};");
    const path = join(live.root, "node_modules/x/index.d.ts");
    const view = new CapturedDependencies({ repositoryRoot: live.root });
    const open = vi.spyOn(fs, "openSync").mockImplementation(() => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    syncBuiltinESMExports();
    try {
      expect(view.fileExists(path)).toBe(true);
      expect(view.readFile(path)).toBeUndefined();
      expect(view.manifest()).toBeUndefined();
      expect(view.failure()).toMatchObject({ reason: "unreadable-input" });
    } finally {
      open.mockRestore();
      syncBuiltinESMExports();
    }
  });
});

it("normalizes repeated dependency lookups once per captured view and still validates fresh bytes", async () => {
  const f = await createInspectionFixture();
  const path = join(f.root, "node_modules/example/index.d.ts");
  await f.write(
    "node_modules/example/index.d.ts",
    "export const value: number;",
  );
  const view = new CapturedDependencies({ repositoryRoot: f.root });
  const normalize = vi.spyOn(
    (view as unknown as { roots: { identify(path: string): string } }).roots,
    "identify",
  );
  for (let i = 0; i < 1000; i++) {
    expect(view.fileExists(path)).toBe(true);
    expect(view.readFile(path)).toBe("export const value: number;");
  }
  // This is the expensive normalization boundary observed in the CPU profile,
  // not a timer threshold that depends on machine load.
  expect(normalize).toHaveBeenCalledTimes(1);
  const manifest = view.manifest()!;
  await f.write(
    "node_modules/example/index.d.ts",
    "export const value: string;",
  );
  expect(view.readFile(path)).toBe("export const value: number;");
  expect(view.validate(manifest)).toBe(false);
});

it("resolves a folder once for all the missing files looked up in it", async () => {
  const f = await createInspectionFixture();
  const folder = "node_modules/example/lib";
  await f.write(`${folder}/index.d.ts`, "export const value: number;");
  const view = new CapturedDependencies({ repositoryRoot: f.root });
  const resolved = vi.spyOn(fs, "realpathSync");
  syncBuiltinESMExports();
  let timesResolved: number;
  try {
    for (let i = 0; i < 50; i++) {
      expect(view.fileExists(join(f.root, folder, `no${i}.ts`))).toBe(false);
      expect(view.fileExists(join(f.root, folder, `no/${i}.ts`))).toBe(false);
    }
    timesResolved = resolved.mock.calls.filter(
      ([path]) => path === join(f.root, folder),
    ).length;
  } finally {
    resolved.mockRestore();
    syncBuiltinESMExports();
  }
  expect(timesResolved).toBe(1);

  const manifest = view.manifest()!;
  expect(view.validate(manifest)).toBe(true);
  // The answer belongs to this capture only: a folder that now leads
  // elsewhere must still be noticed.
  const outside = await createInspectionFixture();
  await rename(join(f.root, folder), join(f.root, "node_modules/moved"));
  await symlink(outside.root, join(f.root, folder));
  expect(view.validate(manifest)).toBe(false);
});

it("evicts optional lookup acceleration before denying mandatory capture metadata", async () => {
  const f = await createInspectionFixture();
  await f.write("node_modules/example/index.d.ts", "export {};");
  const view = new CapturedDependencies({ repositoryRoot: f.root });
  expect(view.fileExists(join(f.root, "node_modules/example/index.d.ts"))).toBe(
    true,
  );
  // Exercise the boundary without allocating 32 MiB of artificial probe strings.
  const budget = (
    view as unknown as {
      store: { metadataBytes: number; lookupBytes: number };
    }
  ).store;
  expect(budget.lookupBytes).toBeGreaterThan(0);
  budget.metadataBytes = LIMITS.dependencyInputs.metadataBytes - 800;
  expect(
    view.fileExists(join(f.root, "node_modules/example/missing.d.ts")),
  ).toBe(false);
  expect(view.failure()).toBeUndefined();
  expect(budget.metadataBytes + budget.lookupBytes).toBeLessThanOrEqual(
    LIMITS.dependencyInputs.metadataBytes,
  );
  expect(view.validate(view.manifest()!)).toBe(true);
});
