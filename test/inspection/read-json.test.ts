import { LIMITS } from "../../src/settings/limits.js";
import { describe, expect, it } from "vitest";
import { phaseFailure } from "../../src/scan/analysis-failure.js";
import * as readJson from "../../src/inspection/read-json.js";
import {
  canonicalizeSnapshotRoot,
  readContainedFile,
  readContainedLines,
  readContainedBytes,
} from "../../src/inspection/read-json.js";
import { captureSnapshotRegistry } from "../../src/inspection/snapshot-registry.js";
import { createInspectionFixture } from "./fixture.js";
import { rename } from "node:fs/promises";

describe("readContainedFile", () => {
  it("applies descriptor identity validation to bounded raw source acquisitions", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("value.js", "old");
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(fixture.root),
    );
    await expect(
      readContainedBytes(registry, "value.js", { maxBytes: 3 }),
    ).resolves.toEqual(Buffer.from("old"));
    await expect(
      readContainedBytes(registry, "value.js", {
        maxBytes: 3,
        beforeOpen: async ({ canonicalPath }) => {
          await rename(canonicalPath, `${canonicalPath}.old`);
          await fixture.write("value.js", "new");
        },
      }),
    ).rejects.toMatchObject({ code: "UNSAFE_SNAPSHOT_PATH" });
  });

  it("rejects a file that exceeds the requested byte limit", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("large.txt", "12345");
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(fixture.root),
    );

    await expect(
      readContainedFile(registry, "large.txt", { maxBytes: 4 }),
    ).rejects.toMatchObject({
      code: "FILE_SIZE_LIMIT_EXCEEDED",
      path: "large.txt",
      maxBytes: 4,
    });
  });

  it("reads a file whose byte size exactly matches the limit", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("exact.txt", "12345");
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(fixture.root),
    );

    await expect(
      readContainedFile(registry, "exact.txt", { maxBytes: 5 }),
    ).resolves.toBe("12345");
  });

  it("collects late requested lines without retaining oversized prefixes", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write(
      "large.txt",
      `${"x".repeat(2_000_000)}\nsecond\rthird\r\nfour\u2028five\u2029six`,
    );
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(fixture.root),
    );

    await expect(
      readContainedLines(registry, "large.txt", [2, 4, 6], {
        maxCodePoints: 501,
      }),
    ).resolves.toEqual(
      new Map([
        [2, "second"],
        [4, "four"],
        [6, "six"],
      ]),
    );
  });

  it("caps retained line code points and decodes characters split across chunks", async () => {
    const fixture = await createInspectionFixture();
    const splitLine = `${"a".repeat(65_535)}🙂`;
    await fixture.write("unicode.txt", `${splitLine}\nabcdefgh\n`);
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(fixture.root),
    );

    await expect(
      readContainedLines(registry, "unicode.txt", [1, 2], {
        maxCodePoints: 70_000,
      }),
    ).resolves.toEqual(
      new Map([
        [1, splitLine],
        [2, "abcdefgh"],
      ]),
    );
    await expect(
      readContainedLines(registry, "unicode.txt", [2], {
        maxCodePoints: 5,
      }),
    ).resolves.toEqual(new Map([[2, "abcde"]]));
  });

  it("rejects invalid requested lines and code-point limits", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("value.txt", "value\n");
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(fixture.root),
    );

    await expect(
      readContainedLines(registry, "value.txt", [0], { maxCodePoints: 10 }),
    ).rejects.toThrow(/positive safe line numbers/u);
    await expect(
      readContainedLines(registry, "value.txt", [1], { maxCodePoints: -1 }),
    ).rejects.toThrow(/non-negative safe code-point limit/u);
  });

  it("hashes only the requested source range with normalized line endings", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write(
      "value.txt",
      "first\r\nsecond\rthird\nfour\u2028fifth\n",
    );
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(fixture.root),
    );
    const digestContainedLineRange = (
      readJson as unknown as {
        digestContainedLineRange?: (
          registry: Awaited<ReturnType<typeof captureSnapshotRegistry>>,
          path: string,
          startLine: number,
          endLine: number,
        ) => Promise<string>;
      }
    ).digestContainedLineRange;

    expect(digestContainedLineRange).toBeTypeOf("function");
    if (digestContainedLineRange === undefined) return;
    await expect(
      digestContainedLineRange(registry, "value.txt", 2, 3),
    ).resolves.toBe(
      "c33ef30176f15a207411b1858b12aa706088c6e7b49f1eee977066365bdb67f6",
    );
  });
});

it("preserves UTF-8 across bounded reads and rejects descriptor growth in both APIs", async () => {
  const fixture = await createInspectionFixture();
  const text = "x".repeat(65535) + "🙂";
  await fixture.write("utf8", text);
  const registry = await captureSnapshotRegistry(
    await canonicalizeSnapshotRoot(fixture.root),
  );
  const maxBytes = Buffer.byteLength(text);
  await expect(readContainedFile(registry, "utf8", { maxBytes })).resolves.toBe(
    text,
  );
  await expect(
    readContainedBytes(registry, "utf8", { maxBytes }),
  ).resolves.toEqual(Buffer.from(text));
  for (const read of [readContainedFile, readContainedBytes]) {
    await fixture.write("utf8", text);
    await expect(
      read(registry, "utf8", {
        maxBytes,
        afterOpen: () => fixture.write("utf8", text + "a"),
      }),
    ).rejects.toMatchObject({ code: "FILE_SIZE_LIMIT_EXCEEDED" });
  }
});

describe("repository metadata size boundary", () => {
  it.each([-1, 0, 1])(
    "handles a valid manifest at the limit plus %i byte(s)",
    async (offset) => {
      const fixture = await createInspectionFixture();
      const size = LIMITS.files.repositoryDataBytes + offset;
      // JSON whitespace keeps the manifest valid at each size.
      await fixture.write("web/package.json", "{}" + " ".repeat(size - 2));
      const registry = await captureSnapshotRegistry(
        await canonicalizeSnapshotRoot(fixture.root),
      );
      const result = readJson.readJsonData(registry, "web/package.json");
      if (offset <= 0) await expect(result).resolves.toEqual({});
      else {
        let error: unknown;
        try {
          await result;
        } catch (caught) {
          error = caught;
        }
        expect(phaseFailure(error, "target-inspection", "index")).toMatchObject(
          {
            path: "web/package.json",
            message: expect.stringContaining("16 MiB"),
            remediation: expect.stringContaining("16 MiB"),
          },
        );
      }
    },
  );
});
