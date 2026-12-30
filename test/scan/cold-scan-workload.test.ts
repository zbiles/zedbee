import { expect, it, vi } from "vitest";
import { detectColdScanWorkload } from "../../src/scan/cold-scan-workload.js";
import type { GitClient } from "../../src/git/client.js";
import type { ChangeSet } from "../../src/git/change-set.js";
import type { FilePolicyResolver } from "../../src/configuration/file-policy.js";

const policy = ((check: string) => ({
  severity: check === "types" ? "error" : "off",
})) as FilePolicyResolver;
function fixture(roots: string[], changed = "packages/a/src/file.ts") {
  const paths = roots.flatMap((root) => [
    `${root}/package.json`,
    `${root}/tsconfig.json`,
  ]);
  paths.push(changed);
  for (let i = paths.length; i < 2000; i++) paths.push(`other/f${i}.txt`);
  const stdout = paths
    .map((path) => `100644 ${"a".repeat(40)} 0\t${path}\0`)
    .join("");
  const run = vi.fn(async () => ({ stdout, stderr: "", exitCode: 0 }));
  const git = { run } as unknown as GitClient;
  const files = new Map([
    [changed, { path: changed, status: "modified" as const, addedRanges: [] }],
  ]);
  const changeSet: ChangeSet = {
    files,
    isEmpty: false,
    containsAddedLine: () => false,
  };
  return { git, changeSet, run };
}

it.each([
  ["packages/a", "packages/b"],
  ["apps/a", "apps/b", "apps/c", "apps/d"],
])(
  "recognizes a large nested multi-workspace scan with %s roots",
  async (...roots) => {
    const f = fixture(roots, `${roots[0]}/src/file.ts`);
    expect(
      await detectColdScanWorkload(
        f.git,
        f.changeSet,
        policy,
        new AbortController().signal,
      ),
    ).toBe("multi");
  },
);

it("omits an estimate when types are excluded, the staged file is deleted, or the workspace does not match", async () => {
  const f = fixture(["packages/a", "packages/b"]);
  const disabled = (() => ({ severity: "off" })) as FilePolicyResolver;
  expect(
    await detectColdScanWorkload(
      f.git,
      f.changeSet,
      disabled,
      new AbortController().signal,
    ),
  ).toBeUndefined();
  expect(f.run).not.toHaveBeenCalled();
  f.changeSet.files.get("packages/a/src/file.ts")!.status = "deleted";
  expect(
    await detectColdScanWorkload(
      f.git,
      f.changeSet,
      policy,
      new AbortController().signal,
    ),
  ).toBeUndefined();
  const other = fixture(["packages/a", "packages/b"], "outside/file.ts");
  expect(
    await detectColdScanWorkload(
      other.git,
      other.changeSet,
      policy,
      new AbortController().signal,
    ),
  ).toBeUndefined();
});

it("recognizes a workspace-local lockfile change", async () => {
  const f = fixture(
    ["packages/a", "packages/b"],
    "packages/a/package-lock.json",
  );
  expect(
    await detectColdScanWorkload(
      f.git,
      f.changeSet,
      policy,
      new AbortController().signal,
      4096,
    ),
  ).toBe("multi");
  expect(f.run).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ maxOutputBytes: 4096 }),
  );
});

it.each(["ts", "tsx", "mts", "cts"])(
  "recognizes the supported .%s suffix",
  async (suffix) => {
    const f = fixture(
      ["packages/a", "packages/b"],
      `packages/a/src/file.${suffix}`,
    );
    expect(
      await detectColdScanWorkload(
        f.git,
        f.changeSet,
        policy,
        new AbortController().signal,
      ),
    ).toBe("multi");
  },
);

it("omits a reference for symlink or sparse index entries", async () => {
  const f = fixture(["packages/a", "packages/b"]);
  f.run.mockResolvedValueOnce({
    stdout: `120000 ${"a".repeat(40)} 0\tpackages/a/src/file.ts\0`,
    stderr: "",
    exitCode: 0,
  });
  expect(
    await detectColdScanWorkload(
      f.git,
      f.changeSet,
      policy,
      new AbortController().signal,
    ),
  ).toBeUndefined();
});

it("keeps regular changed files eligible when an unrelated index entry is a symlink", async () => {
  const f = fixture(["packages/a", "packages/b"]);
  const result = await f.run();
  f.run.mockResolvedValueOnce({
    ...result,
    stdout: result.stdout + `120000 ${"a".repeat(40)} 0\tlinked\0`,
  });
  expect(
    await detectColdScanWorkload(
      f.git,
      f.changeSet,
      policy,
      new AbortController().signal,
    ),
  ).toBe("multi");
});

it("counts the root project alongside a nested project", async () => {
  const f = fixture(["packages/a"]);
  const result = await f.run();
  f.run.mockResolvedValueOnce({
    ...result,
    stdout:
      result.stdout +
      ["package.json", "tsconfig.json"]
        .map((path) => `100644 ${"a".repeat(40)} 0\t${path}\0`)
        .join(""),
  });
  expect(
    await detectColdScanWorkload(
      f.git,
      f.changeSet,
      policy,
      new AbortController().signal,
    ),
  ).toBe("multi");
});
