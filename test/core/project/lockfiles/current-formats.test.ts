import { describe, expect, it } from "vitest";
import { parseBunLockfile } from "../../../../src/core/project/lockfiles/parse-bun.js";
import { parsePnpmLockfile } from "../../../../src/core/project/lockfiles/parse-pnpm.js";
import { parseYarnLockfile } from "../../../../src/core/project/lockfiles/parse-yarn.js";
import type { DependencyInventory } from "../../../../src/core/project/lockfiles/types.js";

const packages = (inventory: DependencyInventory) =>
  inventory.map(({ name, version }) => `${name}@${version}`);

const PINNED_PNPM = `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.4.2
        version: 12.4.2

packages:

  pnpm@12.4.2:
    resolution: {integrity: sha512-pnpm}

---
lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      is-number:
        specifier: 7.0.0
        version: 7.0.0

packages:

  is-number@7.0.0:
    resolution: {integrity: sha512-number}
`;

const COMMIT = "98e8ff1da1a89f93d1397a24d7413ed15421c139";

const modernYarn = (version: number, entries: string) =>
  `__metadata:\n  version: ${version}\n\n${entries}`;

const modernEntry = (resolution: string, version: string) =>
  `"${resolution}":\n  version: ${version}\n  resolution: "${resolution}"\n`;

describe("pnpm lockfiles", () => {
  it("reads the project's packages when the project pins pnpm", () => {
    const [record, ...rest] = parsePnpmLockfile(PINNED_PNPM, "pnpm-lock.yaml");
    expect(rest).toEqual([]);
    expect(record).toMatchObject({
      name: "is-number",
      version: "7.0.0",
      importer: ".",
    });
    const line = PINNED_PNPM.split("\n")[record!.line! - 1];
    expect(line).toContain("sha512-number");
  });

  it("uses the npm version of a Git package and skips local folders", () => {
    const address = `https://codeload.github.com/acme/private/tar.gz/${COMMIT}`;
    const inventory = parsePnpmLockfile(
      `lockfileVersion: '9.0'
importers:
  apps/web:
    dependencies:
      is-number:
        specifier: github:acme/private
        version: ${address}
      shared:
        specifier: file:../shared
        version: file:shared
packages:
  is-number@${address}:
    resolution: {tarball: '${address}'}
    version: 7.0.0
  internal@git+ssh://git@example.com/acme/internal.git#${COMMIT}:
    resolution: {type: git}
  shared@file:shared:
    resolution: {directory: shared, type: directory}
`,
      "pnpm-lock.yaml",
    );
    expect(inventory).toMatchObject([
      { name: "is-number", version: "7.0.0", importer: "apps/web" },
    ]);
    expect(inventory).toHaveLength(1);
  });
});

describe("Yarn lockfiles", () => {
  it.each([9, 10])("reads format %i", (version) => {
    const contents = modernYarn(
      version,
      modernEntry("is-number@npm:7.0.0", "7.0.0"),
    );
    expect(packages(parseYarnLockfile(contents, "yarn.lock"))).toEqual([
      "is-number@7.0.0",
    ]);
  });

  it("reads Git packages and skips local ones in modern lockfiles", () => {
    const entries = [
      modernEntry(`a@https://github.com/x/a.git#commit=${COMMIT}`, "1.0.0"),
      modernEntry(
        `@s/b@ssh://git@github.com/x/b.git#commit=${COMMIT}`,
        "2.0.0",
      ),
      modernEntry(`c@git@github.com:x/c.git#commit=${COMMIT}`, "3.0.0"),
      modernEntry(
        "d@link:./d::locator=root%40workspace%3A.",
        "0.0.0-use.local",
      ),
      modernEntry(
        "e@portal:../e::locator=root%40workspace%3A.",
        "0.0.0-use.local",
      ),
      modernEntry(
        "f@file:./f#./f::hash=abc&locator=root%40workspace%3A.",
        "1.0.0",
      ),
    ].join("\n");
    expect(
      packages(parseYarnLockfile(modernYarn(8, entries), "yarn.lock")),
    ).toEqual(["@s/b@2.0.0", "a@1.0.0", "c@3.0.0"]);
  });

  it("reads Git packages and skips local ones in Yarn 1 lockfiles", () => {
    const contents = `# yarn lockfile v1

"is-number@git+ssh://git@github.com/x/is-number.git#7.0.0":
  version "7.0.0"
  resolved "git+ssh://git@github.com/x/is-number.git#${COMMIT}"

"@s/shared@file:./shared":
  version "1.0.0"
`;
    expect(packages(parseYarnLockfile(contents, "yarn.lock"))).toEqual([
      "is-number@7.0.0",
    ]);
  });
});

describe("Bun lockfiles", () => {
  it("reads version 2, scoped packages at any depth, and folders containing @", () => {
    const contents = JSON.stringify({
      lockfileVersion: 2,
      packages: {
        "@acme/b": ["@acme/b@workspace:packages/@acme/b"],
        "@j/gen": ["@j/gen@0.3.5", "", {}, "sha512-a"],
        "@j/gen/@j/trace": ["@j/trace@0.3.31", "", {}, "sha512-b"],
        "a/@j/uri/c": ["c@3.0.1", "", {}, "sha512-c"],
      },
    });
    expect(parseBunLockfile(contents, "bun.lock")).toMatchObject([
      { name: "@j/gen", dependencyPath: ["@j/gen"] },
      { name: "@j/trace", dependencyPath: ["@j/gen", "@j/trace"] },
      { name: "c", dependencyPath: ["a", "@j/uri", "c"] },
    ]);
  });

  it("skips Git packages, whose npm version is not recorded", () => {
    const contents = JSON.stringify({
      lockfileVersion: 1,
      packages: {
        a: ["a@github:acme/private#98e8ff1", {}, "acme-private-98e8ff1"],
        b: [`b@git+ssh://git@example.com/acme/b.git#${COMMIT}`, {}, COMMIT],
        c: ["c@1.0.0", "", {}, "sha512-c"],
      },
    });
    expect(packages(parseBunLockfile(contents, "bun.lock"))).toEqual([
      "c@1.0.0",
    ]);
  });
});
