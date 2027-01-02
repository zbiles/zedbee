import { describe, expect, it } from "vitest";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { runFormattingCheck } from "../../../helpers/formatting-check.js";

/** The line ranges reported for a file that changes from one text to another. */
async function reportedLines(
  file: string,
  before: string,
  after: string,
  renamedTo = file,
): Promise<string[]> {
  const repository = await createGitRepository();
  await repository.write(file, before);
  await repository.commitAll("before");
  if (renamedTo !== file) await repository.git(["mv", file, renamedTo]);
  await repository.write(renamedTo, after);
  await repository.git(["add", "--all"]);
  const result = await runFormattingCheck(repository);
  expect(result.status).toBe("completed");
  return result.findings.map(
    ({ location }) => `${location!.startLine}-${location!.endLine}`,
  );
}

describe("a file that was formatted before the change", () => {
  it("reports two blank lines left by a deletion", async () => {
    expect(
      await reportedLines(
        "a.js",
        "const a = 1;\n\nconst b = 2;\n\nconst c = 3;\n",
        "const a = 1;\n\n\nconst c = 3;\n",
      ),
    ).toEqual(["3-3"]);
  });

  it("reports a call that fits on one line after a deletion", async () => {
    const long = "a".repeat(40);
    expect(
      await reportedLines(
        "a.js",
        `call(\n  "${long}",\n  "${long}",\n);\n`,
        `call(\n  "${long}",\n);\n`,
      ),
    ).toEqual(["1-3"]);
  });

  it("reports a heading added directly above a paragraph", async () => {
    expect(
      await reportedLines("a.md", "# A\n\ntext\n", "# A\n\n## New\ntext\n"),
    ).toEqual(["4-4"]);
  });

  it("reports them in a renamed file too", async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `const v${i} = ${i};`);
    expect(
      await reportedLines(
        "a.js",
        `${lines.join("\n")}\n\nconst b = 2;\n\nconst c = 3;\n`,
        `${lines.join("\n")}\n\n\nconst c = 3;\n`,
        "b.js",
      ),
    ).toEqual(["14-14"]);
  });
});

describe("a file that was not formatted before the change", () => {
  it("does not report a blank line that was already missing", async () => {
    expect(
      await reportedLines("a.md", "# Title\nteh text\n", "# Title\nthe text\n"),
    ).toEqual([]);
    expect(
      await reportedLines("a.md", "# Titel\ntext\n", "# Title\ntext\n"),
    ).toEqual([]);
  });

  it("reports a blank line that only the change made necessary", async () => {
    expect(
      await reportedLines(
        "a.md",
        "# Title\nintro\n\ntext\n",
        "# Title\nintro\n\n## New\ntext\n",
      ),
    ).toEqual(["5-5"]);
  });

  it("does not report old problems next to a deletion", async () => {
    expect(
      await reportedLines(
        "a.js",
        "const a={x:1}\nconst b = 2;\nconst c = 3;\n",
        "const a={x:1}\nconst c = 3;\n",
      ),
    ).toEqual([]);
  });

  it("still checks a file whose old version has a syntax error", async () => {
    expect(
      await reportedLines("a.js", "const = ;\nok();\n", "const a={}\nok();\n"),
    ).toEqual(["1-1"]);
  });
});

describe("a .jsonc file", () => {
  const COMMAS = '{\n  // why\n  "a": [\n    "x", // one\n  ],\n  "b": 1,\n}\n';
  const PLAIN = COMMAS.replaceAll(/,(?= \/\/ one|\n\})/gu, "");

  it.each([
    ["with trailing commas", COMMAS],
    ["without them", PLAIN],
  ])("keeps its style %s", async (_style, after) => {
    expect(
      await reportedLines("a.jsonc", after.replace("1", "2"), after),
    ).toEqual([]);
  });

  it("reports a line that does not follow the style of the file", async () => {
    expect(
      await reportedLines("a.jsonc", PLAIN, PLAIN.replace('"x"', '"x",')),
    ).toEqual(["4-4"]);
    expect(
      await reportedLines("a.jsonc", COMMAS, COMMAS.replace('"x",', '"x"')),
    ).toEqual(["4-4"]);
  });
});
