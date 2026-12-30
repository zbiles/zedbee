import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NODE_ENGINE_RANGE } from "../../src/features/doctor/domain/node-support.js";
import {
  projectRoot,
  type Lockfile,
  generateThirdPartyNotices,
  buildProductionInventory,
  createFixtureRoot,
  writeLockfile,
  runLicenseCheck,
  runLicenseGenerate,
  writeAllowedFixture,
  writePackage,
} from "./production-licenses-fixture.js";

describe("production license inventory", () => {
  it("captures every legal file and generates deterministic complete notices", async () => {
    const root = await createFixtureRoot();
    await writeLockfile(root, {
      name: "notice-fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { alpha: "1.0.0" } },
        "node_modules/alpha": { version: "1.0.0", license: "MIT" },
      },
    });
    await writePackage(root, "node_modules/alpha", {
      name: "alpha",
      version: "1.0.0",
      license: "MIT",
    });
    await writeFile(
      join(root, "node_modules/alpha/NOTICE"),
      "alpha notice with upstream spaces   \n",
    );
    await writeFile(
      join(root, "node_modules/alpha/COPYING.md"),
      "alpha copying\n",
    );

    const inventory = await buildProductionInventory(root);
    const first = await generateThirdPartyNotices(root);
    const second = await generateThirdPartyNotices(root);

    expect(inventory.packages[0]?.legalFiles).toEqual([
      "node_modules/alpha/COPYING.md",
      "node_modules/alpha/LICENSE",
      "node_modules/alpha/NOTICE",
    ]);
    expect(second).toBe(first);
    expect(first).toContain("## alpha@1.0.0");
    expect(first).toContain("fixture license");
    expect(first).toContain("alpha copying");
    expect(first).toContain("alpha notice with upstream spaces\n");
    expect(first).not.toMatch(/[ \t]+$/mu);
  });

  it("fails closed when an allowed production package has no license text", async () => {
    const root = await createFixtureRoot();
    await writeLockfile(root, {
      name: "missing-text",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { alpha: "1.0.0" } },
        "node_modules/alpha": { version: "1.0.0", license: "MIT" },
      },
    });
    await writePackage(
      root,
      "node_modules/alpha",
      { name: "alpha", version: "1.0.0", license: "MIT" },
      null,
    );

    await expect(generateThirdPartyNotices(root)).rejects.toThrow(
      /missing license.*text/i,
    );
  });

  it.each([
    { name: "axe-core", version: "4.13.0", license: "MPL-2.0" },
    {
      name: "caniuse-lite",
      version: "1.0.30001809",
      license: "CC-BY-4.0",
    },
  ])(
    "requires reviewed obligations for $name@$version",
    async ({ name, version, license }) => {
      const root = await createFixtureRoot();
      await writeLockfile(root, {
        name: "obligation-fixture",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { [name]: version } },
          [`node_modules/${name}`]: { version, license },
        },
      });
      await writePackage(root, `node_modules/${name}`, {
        name,
        version,
        license,
      });

      await expect(generateThirdPartyNotices(root)).rejects.toThrow(
        /reviewed obligation/i,
      );

      await mkdir(join(root, "licenses"), { recursive: true });
      await writeFile(
        join(root, "licenses", "reviewed-obligations.json"),
        `${JSON.stringify({
          schemaVersion: 1,
          obligations: [
            {
              name,
              version,
              license,
              sourceUrl: `https://example.test/source/${name}/${version}`,
              attribution: `${name} upstream contributors`,
              changes: "none",
              notice: "Zedbee distributes this dependency unmodified.",
            },
          ],
        })}\n`,
      );

      const notices = await generateThirdPartyNotices(root);
      expect(notices).toContain(
        `Source: https://example.test/source/${name}/${version}`,
      );
      expect(notices).toContain(`Attribution: ${name} upstream contributors`);
      expect(notices).toContain("Changes: none");
      expect(notices).toContain(
        "Zedbee distributes this dependency unmodified.",
      );
    },
  );

  it.each([
    ["MPL-2.0 AND MIT", "MPL-2.0"],
    ["MIT AND CC-BY-4.0", "CC-BY-4.0"],
  ])(
    "requires an exact reviewed obligation for compound license %s",
    async (license, obligationLicense) => {
      const root = await createFixtureRoot();
      await writeLockfile(root, {
        name: "compound-obligation-fixture",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { alpha: "1.0.0" } },
          "node_modules/alpha": { version: "1.0.0", license },
        },
      });
      await writePackage(root, "node_modules/alpha", {
        name: "alpha",
        version: "1.0.0",
        license,
      });

      await expect(generateThirdPartyNotices(root)).rejects.toThrow(
        new RegExp(`reviewed obligation.*${obligationLicense}`, "i"),
      );

      await mkdir(join(root, "licenses"), { recursive: true });
      await writeFile(
        join(root, "licenses", "reviewed-obligations.json"),
        `${JSON.stringify({
          schemaVersion: 1,
          obligations: [
            {
              name: "alpha",
              version: "1.0.0",
              license: obligationLicense,
              sourceUrl: "https://example.test/alpha/1.0.0",
              attribution: "Alpha contributors",
              changes: "none",
              notice: "Alpha obligation notice.",
            },
          ],
        })}\n`,
      );

      await expect(generateThirdPartyNotices(root)).resolves.toContain(
        "Alpha obligation notice.",
      );
    },
  );

  it("does not require an unselected obligation from an OR expression", async () => {
    const root = await createFixtureRoot();
    await writeLockfile(root, {
      name: "or-obligation-fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { alpha: "1.0.0" } },
        "node_modules/alpha": {
          version: "1.0.0",
          license: "MPL-2.0 OR MIT",
        },
      },
    });
    await writePackage(root, "node_modules/alpha", {
      name: "alpha",
      version: "1.0.0",
      license: "MPL-2.0 OR MIT",
    });

    await expect(generateThirdPartyNotices(root)).resolves.not.toContain(
      "Compliance notice:",
    );
  });

  it.each([
    ["removed", "1.0.0"],
    ["alpha", "9.9.9"],
  ])("rejects a stale reviewed obligation for %s@%s", async (name, version) => {
    const root = await createFixtureRoot();
    await writeAllowedFixture(root);
    await mkdir(join(root, "licenses"), { recursive: true });
    await writeFile(
      join(root, "licenses", "reviewed-obligations.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        obligations: [
          {
            name,
            version,
            license: "MPL-2.0",
            sourceUrl: "https://example.test/stale",
            attribution: "Stale contributors",
            changes: "none",
            notice: "Stale notice.",
          },
        ],
      })}\n`,
    );

    await expect(generateThirdPartyNotices(root)).rejects.toThrow(
      /stale reviewed obligation/i,
    );
  });

  it("accepts only the reviewed exact-version Yoga override", async () => {
    const root = await createFixtureRoot();
    await mkdir(join(root, "licenses", "overrides"), { recursive: true });
    await writeFile(
      join(root, "licenses", "reviewed-overrides.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        overrides: [
          {
            name: "yoga-layout",
            version: "3.2.1",
            license: "MIT",
            sourceUrl:
              "https://raw.githubusercontent.com/facebook/yoga/v3.2.1/LICENSE",
            textFile: "licenses/overrides/yoga-layout-3.2.1-LICENSE",
          },
        ],
      })}\n`,
    );
    await writeFile(
      join(root, "licenses", "overrides", "yoga-layout-3.2.1-LICENSE"),
      "reviewed Yoga MIT text\n",
    );
    const writeYoga = async (version: string) => {
      await writeLockfile(root, {
        name: "yoga-fixture",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { "yoga-layout": version } },
          "node_modules/yoga-layout": { version, license: "MIT" },
        },
      });
      await writePackage(
        root,
        "node_modules/yoga-layout",
        { name: "yoga-layout", version, license: "MIT" },
        null,
      );
    };

    await writeYoga("3.2.1");
    await expect(generateThirdPartyNotices(root)).resolves.toContain(
      "reviewed Yoga MIT text",
    );
    await writeYoga("3.2.2");
    await expect(generateThirdPartyNotices(root)).rejects.toThrow(
      /missing license.*text/i,
    );
  });
});

describe("package metadata", () => {
  it("preserves the named caniuse-lite author attribution", async () => {
    const metadata = JSON.parse(
      await readFile(
        join(projectRoot, "licenses", "reviewed-obligations.json"),
        "utf8",
      ),
    ) as { obligations: Array<{ name: string; attribution: string }> };

    expect(
      metadata.obligations.find(({ name }) => name === "caniuse-lite")
        ?.attribution,
    ).toMatch(/Ben Briggs/);
  });

  it("reviews every ast-grep platform package at the exact pinned version", async () => {
    const astGrepMetadata = JSON.parse(
      await readFile(
        join(projectRoot, "node_modules", "@ast-grep", "napi", "package.json"),
        "utf8",
      ),
    ) as { optionalDependencies?: Record<string, string> };
    const reviewedMetadata = JSON.parse(
      await readFile(
        join(projectRoot, "licenses", "reviewed-overrides.json"),
        "utf8",
      ),
    ) as {
      overrides: Array<{
        name: string;
        version: string;
        sourceUrl: string;
        textFile: string;
      }>;
    };
    const astGrepOverrides = reviewedMetadata.overrides
      .filter(({ name }) => name.startsWith("@ast-grep/napi-"))
      .map(({ name, version, sourceUrl, textFile }) => ({
        name,
        version,
        sourceUrl,
        textFile,
      }))
      .sort((left, right) => (left.name < right.name ? -1 : 1));
    const expected = Object.entries(astGrepMetadata.optionalDependencies ?? {})
      .map(([name, version]) => ({
        name,
        version,
        sourceUrl:
          "https://raw.githubusercontent.com/ast-grep/ast-grep/0.45.1/LICENSE",
        textFile: "licenses/overrides/ast-grep-platform-0.45.1-LICENSE",
      }))
      .sort((left, right) => (left.name < right.name ? -1 : 1));

    expect(astGrepOverrides).toEqual(expected);
  });

  it("keeps license verification non-mutating when artifacts are missing", async () => {
    const root = await createFixtureRoot();
    await writeAllowedFixture(root);

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/missing|stale/i);
    await expect(
      readFile(join(root, "THIRD_PARTY_NOTICES.md"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(join(root, "licenses", "production-inventory.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not overwrite stale notices during verification", async () => {
    const root = await createFixtureRoot();
    await writeAllowedFixture(root);
    await writeFile(join(root, "THIRD_PARTY_NOTICES.md"), "stale notices\n");

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/stale/i);
    expect(await readFile(join(root, "THIRD_PARTY_NOTICES.md"), "utf8")).toBe(
      "stale notices\n",
    );
  });

  it("rejects byte-different invalid UTF-8 without rewriting the artifact", async () => {
    const root = await createFixtureRoot();
    await writeAllowedFixture(root);
    await writeFile(
      join(root, "node_modules", "alpha", "LICENSE"),
      "fixture \uFFFD license\n",
    );
    await runLicenseGenerate(root);
    const noticesPath = join(root, "THIRD_PARTY_NOTICES.md");
    const generated = await readFile(noticesPath);
    const replacement = Buffer.from("\uFFFD", "utf8");
    const replacementOffset = generated.indexOf(replacement);
    expect(replacementOffset).toBeGreaterThanOrEqual(0);
    const invalidUtf8 = Buffer.concat([
      generated.subarray(0, replacementOffset),
      Buffer.from([0xff]),
      generated.subarray(replacementOffset + replacement.length),
    ]);
    await writeFile(noticesPath, invalidUtf8);

    const result = await runLicenseCheck(root);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/stale/i);
    expect(await readFile(noticesPath)).toEqual(invalidUtf8);
  });

  it("generates deterministic notices and verifies without a persisted inventory", async () => {
    const root = await createFixtureRoot();
    await writeAllowedFixture(root);

    const firstResult = await runLicenseGenerate(root);
    expect(firstResult.exitCode).toBe(0);
    const first = await readFile(join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
    await expect(
      readFile(join(root, "licenses", "production-inventory.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    const secondResult = await runLicenseGenerate(root);
    expect(secondResult.exitCode).toBe(0);
    const second = await readFile(join(root, "THIRD_PARTY_NOTICES.md"), "utf8");

    expect(second).toEqual(first);
    await expect(runLicenseCheck(root)).resolves.toMatchObject({ exitCode: 0 });

    const lockfile = JSON.parse(
      await readFile(join(root, "package-lock.json"), "utf8"),
    ) as Lockfile;
    lockfile.version = "2.0.0";
    await writeLockfile(root, lockfile);
    await expect(runLicenseCheck(root)).resolves.toMatchObject({ exitCode: 0 });
  });

  it("keeps the approved Node runtime support range", async () => {
    const packageMetadata = JSON.parse(
      await readFile(join(projectRoot, "package.json"), "utf8"),
    ) as { engines?: { node?: string } };

    expect(packageMetadata.engines?.node).toBe(NODE_ENGINE_RANGE);
  });

  it("exposes explicit generation and keeps prepack verification non-mutating", async () => {
    const packageMetadata = JSON.parse(
      await readFile(join(projectRoot, "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };

    expect(packageMetadata.scripts?.["licenses:generate"]).toBe(
      "node scripts/generate-production-licenses.mjs",
    );
    expect(packageMetadata.scripts?.prepack).toBe(
      "npm run build && npm run licenses:check",
    );
  });
});
