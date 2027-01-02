import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Lockfile,
  buildProductionInventory,
  findProductionDependencies,
  createFixtureRoot,
  writeLockfile,
  runLicenseCheck,
  writePackage,
} from "./production-licenses-fixture.js";

describe("production license inventory", () => {
  it("reads installed metadata and emits packages in deterministic name/version order", async () => {
    const root = await createFixtureRoot();
    const lockfile: Lockfile = {
      name: "fixture-root",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          name: "fixture-root",
          version: "1.0.0",
          license: "PolyForm-Small-Business-1.0.0",
          dependencies: { zeta: "1.0.0", alpha: "2.0.0" },
        },
        "node_modules/zeta": { version: "1.0.0", license: "ISC" },
        "node_modules/alpha": { version: "2.0.0", license: "MIT" },
      },
    };
    await writeFile(
      join(root, "package-lock.json"),
      `${JSON.stringify(lockfile, null, 2)}\n`,
    );
    await writePackage(
      root,
      "node_modules/zeta",
      {
        name: "zeta",
        version: "1.0.0",
        license: "ISC",
        repository: "example/zeta",
      },
      "LICENCE.md",
    );
    await writePackage(
      root,
      "node_modules/alpha",
      {
        name: "alpha",
        version: "2.0.0",
        license: "MIT",
        repository: { type: "git", url: "https://example.test/alpha.git" },
      },
      "LICENSE",
    );

    const inventory = await buildProductionInventory(root);

    expect(inventory).toEqual({
      schemaVersion: 1,
      packages: [
        {
          name: "alpha",
          version: "2.0.0",
          license: "MIT",
          repository: { type: "git", url: "https://example.test/alpha.git" },
          licenseFile: "node_modules/alpha/LICENSE",
          legalFiles: ["node_modules/alpha/LICENSE"],
          dependencyPath: ["fixture-root@1.0.0", "alpha@2.0.0"],
        },
        {
          name: "zeta",
          version: "1.0.0",
          license: "ISC",
          repository: "example/zeta",
          licenseFile: "node_modules/zeta/LICENCE.md",
          legalFiles: ["node_modules/zeta/LICENCE.md"],
          dependencyPath: ["fixture-root@1.0.0", "zeta@1.0.0"],
        },
      ],
    });
  });

  it("includes optional platform packages that are not installed on the current OS", async () => {
    const root = await createFixtureRoot();
    await writeLockfile(root, {
      name: "fixture-root",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          name: "fixture-root",
          version: "1.0.0",
          optionalDependencies: {
            "native-linux": "1.0.0",
            "native-windows": "1.0.0",
          },
        },
        "node_modules/native-linux": {
          version: "1.0.0",
          license: "MIT",
          optional: true,
          os: ["linux"],
        },
        "node_modules/native-windows": {
          version: "1.0.0",
          license: "MIT",
          optional: true,
          os: ["win32"],
          repository: "example/native-windows",
        },
      },
    });
    await writePackage(root, "node_modules/native-linux", {
      name: "native-linux",
      version: "1.0.0",
      license: "MIT",
      repository: "installed metadata must not affect the inventory",
    });

    const inventory = await buildProductionInventory(root);

    expect(inventory.packages).toEqual([
      {
        name: "native-linux",
        version: "1.0.0",
        license: "MIT",
        repository: null,
        licenseFile: null,
        legalFiles: [],
        dependencyPath: ["fixture-root@1.0.0", "native-linux@1.0.0"],
      },
      {
        name: "native-windows",
        version: "1.0.0",
        license: "MIT",
        repository: "example/native-windows",
        licenseFile: null,
        legalFiles: [],
        dependencyPath: ["fixture-root@1.0.0", "native-windows@1.0.0"],
      },
    ]);
  });

  it("fails the command with a denied transitive dependency's complete path", async () => {
    const root = await createFixtureRoot();
    const lockfile: Lockfile = {
      name: "fixture-root",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          name: "fixture-root",
          version: "1.0.0",
          license: "PolyForm-Small-Business-1.0.0",
          dependencies: { "production-parent": "1.0.0" },
        },
        "node_modules/production-parent": {
          version: "1.0.0",
          license: "MIT",
          dependencies: { "denied-child": "2.0.0" },
        },
        "node_modules/denied-child": {
          version: "2.0.0",
          license: "LGPL-3.0-only",
        },
      },
    };
    await writeFile(
      join(root, "package-lock.json"),
      `${JSON.stringify(lockfile, null, 2)}\n`,
    );
    await writePackage(root, "node_modules/production-parent", {
      name: "production-parent",
      version: "1.0.0",
      license: "MIT",
    });
    await writePackage(root, "node_modules/denied-child", {
      name: "denied-child",
      version: "2.0.0",
      license: "LGPL-3.0-only",
    });

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("LGPL-3.0-only");
    expect(result.stderr).toContain(
      "fixture-root@1.0.0 > production-parent@1.0.0 > denied-child@2.0.0",
    );
    const writtenInventory = await buildProductionInventory(root);
    expect(writtenInventory.packages).toHaveLength(2);
  });

  it("uses incomplete exit code 2 for malformed JSON", async () => {
    const root = await createFixtureRoot();
    await writeLockfile(root, "{ not valid JSON\n");

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("package-lock.json");
  });

  it.each([
    {
      name: "an unsupported lockfile version",
      lockfile: {
        name: "unsupported-version",
        version: "1.0.0",
        lockfileVersion: 2,
        packages: { "": { name: "unsupported-version", version: "1.0.0" } },
      },
    },
    {
      name: "a malformed packages collection",
      lockfile: {
        name: "malformed-packages",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: [],
      },
    },
  ])("uses incomplete exit code 2 for $name", async ({ lockfile }) => {
    const root = await createFixtureRoot();
    await writeLockfile(root, lockfile as unknown as Lockfile);

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("package-lock.json");
  });

  it("uses incomplete exit code 2 when required installed metadata is unreadable", async () => {
    const root = await createFixtureRoot();
    await writeLockfile(root, {
      name: "missing-metadata",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          name: "missing-metadata",
          version: "1.0.0",
          dependencies: { required: "1.0.0" },
        },
        "node_modules/required": { version: "1.0.0", license: "MIT" },
      },
    });

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr.replaceAll("\\", "/")).toContain(
      "node_modules/required/package.json",
    );
  });

  it("rejects escaping lockfile paths before reading outside the repository", async () => {
    const base = await createFixtureRoot();
    const root = join(base, "repository");
    await mkdir(root, { recursive: true });
    await writeLockfile(root, {
      name: "containment-fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          name: "containment-fixture",
          version: "1.0.0",
          dependencies: { "../../outside-package": "1.0.0" },
        },
        "node_modules/../../outside-package": {
          version: "1.0.0",
          license: "MIT",
        },
      },
    });
    await writePackage(
      base,
      "outside-package",
      { name: "outside-package", version: "1.0.0", license: "MIT" },
      "LICENSE",
    );

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("unsafe package-lock.json path");
    await expect(
      readFile(join(root, "licenses", "production-inventory.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it.each([
  ["a", "z"],
  ["z", "a"],
])(
  "retains required coverage through a hoisted diamond (%s optional, %s required)",
  (optional, required) => {
    const parent = { version: "1.0.0", dependencies: { shared: "1.0.0" } };
    const result = findProductionDependencies({
      name: "fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": {
          dependencies: { [required]: "1.0.0" },
          optionalDependencies: { [optional]: "1.0.0" },
        },
        ["node_modules/" + optional]: parent,
        ["node_modules/" + required]: parent,
        "node_modules/shared": {
          version: "1.0.0",
          dependencies: { child: "1.0.0" },
        },
        "node_modules/child": {
          version: "1.0.0",
          dependencies: { shared: "1.0.0" },
        },
      },
    });
    for (const name of ["shared", "child"]) {
      const entry = result.find(
        (item) => item.packagePath === "node_modules/" + name,
      );
      expect(entry).toMatchObject({ optional: false, conditional: false });
      expect(entry?.dependencyPath).toContain(required + "@1.0.0");
    }
  },
);

it("refuses to use fallback metadata for a missing package that is also required", async () => {
  const root = await createFixtureRoot();
  const parent = {
    name: "a",
    version: "1.0.0",
    dependencies: { shared: "1.0.0" },
    license: "MIT",
  };
  await writeLockfile(root, {
    name: "test",
    version: "1.0.0",
    lockfileVersion: 3,
    packages: {
      "": {
        optionalDependencies: { a: "1.0.0" },
        dependencies: { z: "1.0.0" },
      },
      "node_modules/a": parent,
      "node_modules/z": { ...parent, name: "z" },
      "node_modules/shared": {
        name: "shared",
        version: "1.0.0",
        license: "MIT",
      },
    },
  });
  for (const name of ["a", "z"])
    await writePackage(root, "node_modules/" + name, { ...parent, name });
  await expect(buildProductionInventory(root)).rejects.toMatchObject({
    code: "ENOENT",
  });
});
