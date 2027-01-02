import { afterEach, expect, it } from "vitest";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installationIdentity } from "../../../../src/features/service/data/identity.js";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "zedbee-service-identity-")),
  );
  roots.push(root);
  await mkdir(join(root, "dist"));
  await writeFile(join(root, "dist", "entry.js"), "export {};");
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "zedbee",
      version: "1.0.0",
      dependencies: { engine: "1.0.0" },
    }),
  );
  const dependency = join(root, "node_modules", "engine");
  await mkdir(dependency, { recursive: true });
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({ name: "engine", version: "1.0.0", main: "engine.js" }),
  );
  await writeFile(join(dependency, "engine.js"), "export const engine = 1;");
  return { root, dependency };
}
it("detects same-version code, native asset, transitive dependency and installed path changes", async () => {
  const { root, dependency } = await fixture();
  const first = await installationIdentity(root, "dist");
  expect(await installationIdentity(root, "dist")).toBe(first);
  await writeFile(join(dependency, "engine.js"), "export const engine = 2;");
  const second = await installationIdentity(root, "dist");
  expect(second).not.toBe(first);
  await writeFile(join(dependency, "native.node"), Buffer.from([0, 1, 2]));
  expect(await installationIdentity(root, "dist")).not.toBe(second);
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({
      name: "engine",
      version: "1.0.0",
      dependencies: { nested: "1" },
    }),
  );
  await mkdir(join(dependency, "node_modules", "nested"), { recursive: true });
  await writeFile(
    join(dependency, "node_modules", "nested", "package.json"),
    JSON.stringify({ name: "nested", version: "1.0.0" }),
  );
  const nested = join(dependency, "node_modules", "nested", "asset");
  await writeFile(nested, "before");
  const third = await installationIdentity(root, "dist");
  await writeFile(nested, "after");
  expect(await installationIdentity(root, "dist")).not.toBe(third);
});
it("represents absent optional dependencies but rejects missing required dependencies and content links", async () => {
  const { root, dependency } = await fixture();
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({
      name: "engine",
      optionalDependencies: { absent: "1" },
      peerDependencies: { peer: "1" },
      peerDependenciesMeta: { peer: { optional: true } },
    }),
  );
  expect(await installationIdentity(root, "dist")).toMatch(/^[a-f0-9]{64}$/);
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({ name: "engine", dependencies: { absent: "1" } }),
  );
  await expect(installationIdentity(root, "dist")).rejects.toThrow();
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({ name: "engine" }),
  );
  await symlink(join(root, "package.json"), join(dependency, "external"));
  await expect(installationIdentity(root, "dist")).rejects.toThrow();
});
it("includes installed packages whose name also identifies a Node builtin", async () => {
  const { root, dependency } = await fixture();
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({ name: "engine", dependencies: { punycode: "2" } }),
  );
  const nested = join(dependency, "node_modules", "punycode");
  await mkdir(nested, { recursive: true });
  await writeFile(
    join(nested, "package.json"),
    JSON.stringify({ name: "punycode", version: "2.3.1" }),
  );
  const first = await installationIdentity(root, "dist");
  await writeFile(join(nested, "implementation.js"), "changed");
  expect(await installationIdentity(root, "dist")).not.toBe(first);
});

it("stays the same when files are only read", async () => {
  const { root, dependency } = await fixture();
  const first = await installationIdentity(root, "dist");
  await readFile(join(dependency, "engine.js"));
  expect(await installationIdentity(root, "dist")).toBe(first);
});

it("catches an edit that keeps the size and modified time", async () => {
  const { root, dependency } = await fixture();
  const path = join(dependency, "engine.js");
  const first = await installationIdentity(root, "dist");
  const before = await stat(path);
  await writeFile(path, "export const engine = 2;");
  await utimes(path, before.atime, before.mtime);
  expect(await installationIdentity(root, "dist")).not.toBe(first);
});

it("catches a file replaced by one with the same content", async () => {
  const { root, dependency } = await fixture();
  const path = join(dependency, "engine.js");
  const first = await installationIdentity(root, "dist");
  await copyFile(path, `${path}.new`);
  await rename(`${path}.new`, path);
  expect(await installationIdentity(root, "dist")).not.toBe(first);
});
