import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Lockfile,
  evaluateLicense,
  generateThirdPartyNotices,
  buildProductionInventory,
  findProductionDependencies,
  createFixtureRoot,
  readLockfileFixture,
  writeLockfile,
  runLicenseCheck,
  writePackage,
} from "./production-licenses-fixture.js";

describe("evaluateLicense", () => {
  it("allows an allowlisted SPDX identifier", () => {
    expect(evaluateLicense("MIT")).toEqual({ allowed: true, selected: "MIT" });
  });

  it("allows an OR expression when either branch is allowlisted", () => {
    expect(evaluateLicense("(MIT OR GPL-3.0-only)")).toEqual({
      allowed: true,
      selected: "MIT",
    });
  });

  it("requires every branch of an AND expression to be allowlisted", () => {
    expect(evaluateLicense("(MIT AND Apache-2.0)").allowed).toBe(true);
    expect(evaluateLicense("(MIT AND LGPL-3.0-only)").allowed).toBe(false);
  });

  it("selects the allowed OR branch with the fewest attribution obligations", () => {
    expect(evaluateLicense("MPL-2.0 OR MIT")).toEqual({
      allowed: true,
      selected: "MIT",
    });
  });

  it.each([
    "GPL-3.0-only",
    "AGPL-3.0-only",
    "LGPL-3.0-only",
    "SSPL-1.0",
    "BUSL-1.1",
    "Commons-Clause",
    "PolyForm-Small-Business-1.0.0",
    "UNLICENSED",
    "SEE LICENSE IN LICENSE",
    "not valid SPDX (",
  ])("denies %s", (license) => {
    expect(evaluateLicense(license).allowed).toBe(false);
  });

  it("explains missing license metadata", () => {
    expect(evaluateLicense(undefined)).toEqual({
      allowed: false,
      reason: "missing license metadata",
    });
  });
});

describe("production dependency reachability", () => {
  it("includes a vendored dev tool and its runtime dependencies in production notices", async () => {
    const root = await createFixtureRoot();
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ vendoredDependencies: { tool: "1.0.0" } }),
    );
    await writeLockfile(root, {
      name: "fixture-root",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          name: "fixture-root",
          version: "1.0.0",
          devDependencies: { tool: "1.0.0", tests: "1.0.0" },
        },
        "node_modules/tool": {
          version: "1.0.0",
          dev: true,
          dependencies: { runtime: "2.0.0" },
        },
        "node_modules/runtime": { version: "2.0.0", dev: true },
        "node_modules/tests": { version: "1.0.0", dev: true },
      },
    });
    await writePackage(root, "node_modules/tool", {
      name: "tool",
      version: "1.0.0",
      license: "MIT",
    });
    await writePackage(root, "node_modules/runtime", {
      name: "runtime",
      version: "2.0.0",
      license: "MIT",
    });
    const inventory = await buildProductionInventory(root);
    expect(inventory.packages.map(({ name }) => name)).toEqual([
      "runtime",
      "tool",
    ]);
    const notices = await generateThirdPartyNotices(root);
    expect(notices).toContain("## tool@1.0.0");
    expect(notices).toContain("## runtime@2.0.0");
    expect(notices).not.toContain("## tests@");
  });

  it("walks dependencies and optional dependencies but excludes dev-only packages", () => {
    const lockfile: Lockfile = {
      name: "fixture-root",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          name: "fixture-root",
          version: "1.0.0",
          dependencies: { "production-parent": "1.0.0" },
          optionalDependencies: { "optional-production": "1.0.0" },
          devDependencies: { "dev-only": "1.0.0" },
        },
        "node_modules/production-parent": {
          version: "1.0.0",
          dependencies: { "production-child": "2.0.0" },
        },
        "node_modules/production-child": { version: "2.0.0" },
        "node_modules/optional-production": {
          version: "1.0.0",
          optional: true,
        },
        "node_modules/dev-only": { version: "1.0.0", dev: true },
      },
    };

    expect(
      findProductionDependencies(lockfile).map(
        ({ packagePath }) => packagePath,
      ),
    ).toEqual([
      "node_modules/optional-production",
      "node_modules/production-child",
      "node_modules/production-parent",
    ]);
  });

  it("includes required peers and excludes optional peers from a real v3 lockfile", async () => {
    const root = await createFixtureRoot();
    const lockfile = await readLockfileFixture("peer-package-lock.json");
    await writeLockfile(root, lockfile);
    await writePackage(root, "node_modules/production-plugin", {
      name: "production-plugin",
      version: "1.0.0",
      license: "MIT",
    });
    await writePackage(root, "node_modules/required-peer", {
      name: "required-peer",
      version: "2.0.0",
      license: "LGPL-3.0-only",
    });
    await writePackage(root, "node_modules/optional-peer", {
      name: "optional-peer",
      version: "3.0.0",
      license: "GPL-3.0-only",
    });

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "peer-fixture@1.0.0 > production-plugin@1.0.0 > required-peer@2.0.0",
    );
    expect(result.stderr).not.toContain("optional-peer@3.0.0");
    const inventory = await buildProductionInventory(root);
    expect(inventory.packages.map(({ name }) => name)).toEqual([
      "production-plugin",
      "required-peer",
    ]);
  });

  it("follows a contained workspace link target from a real v3 lockfile", async () => {
    const root = await createFixtureRoot();
    const lockfile = await readLockfileFixture(
      "workspace-link-package-lock.json",
    );
    await writeLockfile(root, lockfile);
    await writePackage(root, "packages/production-workspace", {
      name: "production-workspace",
      version: "1.0.0",
      license: "MIT",
    });
    await mkdir(join(root, "node_modules"), { recursive: true });
    await symlink(
      join(root, "packages", "production-workspace"),
      join(root, "node_modules", "production-workspace"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await writePackage(root, "node_modules/denied-workspace-child", {
      name: "denied-workspace-child",
      version: "2.0.0",
      license: "AGPL-3.0-only",
    });

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "workspace-link-fixture@1.0.0 > production-workspace@1.0.0 > denied-workspace-child@2.0.0",
    );
  });
});
