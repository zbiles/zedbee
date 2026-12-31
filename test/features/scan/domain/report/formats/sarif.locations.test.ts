import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { convertTypescriptDiagnostic } from "../../../../../../src/features/types/domain/convert-diagnostic.js";
import type { SourceExcerpt } from "../../../../../../src/core/findings/types.js";
import { renderSarif } from "../../../../../../src/features/scan/domain/report/formats/sarif.js";
import {
  createFinding,
  createReport,
} from "../../../../../helpers/scan-report.js";

describe("renderSarif", () => {
  it("declares UTF-16 columns and preserves analyzer positions after a surrogate pair", () => {
    const source = ts.createSourceFile(
      "/snapshot/src/unicode.ts",
      'const face = "😀"; wrong;',
      ts.ScriptTarget.Latest,
    );
    const observation = convertTypescriptDiagnostic(
      {
        file: source,
        start: 19,
        length: 5,
        category: ts.DiagnosticCategory.Error,
        code: 2304,
        messageText: "Cannot find name 'wrong'.",
      },
      "/snapshot",
      "/repo",
    )!;
    const finding = createFinding(observation);
    const document = JSON.parse(
      renderSarif(
        createReport({
          summary: {
            passed: 0,
            warnings: 0,
            failed: 1,
            incomplete: 0,
            findings: [finding],
          },
        }),
      ),
    );

    expect(document.runs[0].columnKind).toBe("utf16CodeUnits");
    expect(document.runs[0].results[0].locations[0].physicalLocation).toEqual({
      artifactLocation: { uri: "src/unicode.ts" },
      region: { startLine: 1, startColumn: 20, endLine: 1, endColumn: 25 },
    });
  });

  it.each<{
    name: string;
    check?: string;
    sourceExcerpt?: SourceExcerpt;
    expectedExcerpt?: SourceExcerpt;
  }>([
    {
      name: "an untruncated whole line",
      sourceExcerpt: {
        line: 4,
        text: "const value = wrong;",
        redacted: false,
        truncated: false,
      },
      expectedExcerpt: {
        line: 4,
        text: "const value = wrong;",
        redacted: false,
        truncated: false,
      },
    },
    {
      name: "a truncated line",
      sourceExcerpt: {
        line: 4,
        text: "const value = wrong;…",
        redacted: false,
        truncated: true,
      },
      expectedExcerpt: {
        line: 4,
        text: "const value = wrong;…",
        redacted: false,
        truncated: true,
      },
    },
    {
      name: "a display-sanitized tab",
      sourceExcerpt: {
        line: 4,
        text: "\tconst value = wrong;",
        redacted: false,
        truncated: false,
      },
      expectedExcerpt: {
        line: 4,
        text: "  const value = wrong;",
        redacted: false,
        truncated: false,
      },
    },
    {
      name: "a display-sanitized control",
      sourceExcerpt: {
        line: 4,
        text: "const\u0000value = wrong;",
        redacted: false,
        truncated: false,
      },
      expectedExcerpt: {
        line: 4,
        text: "const�value = wrong;",
        redacted: false,
        truncated: false,
      },
    },
    {
      name: "a redacted line",
      sourceExcerpt: { line: 4, redacted: true, truncated: false },
    },
    {
      name: "an excerpt on a secret finding",
      check: "secrets",
      sourceExcerpt: {
        line: 4,
        text: "const secret = hidden;",
        redacted: false,
        truncated: false,
      },
    },
    { name: "no source excerpt" },
  ])(
    "does not treat $name as source for a narrow region",
    ({ check, sourceExcerpt, expectedExcerpt }) => {
      const finding = createFinding({
        ...(check === undefined ? {} : { check }),
        location: {
          file: "src/value.ts",
          startLine: 4,
          startColumn: 15,
          endLine: 4,
          endColumn: 20,
        },
        ...(sourceExcerpt === undefined ? {} : { sourceExcerpt }),
      });
      const document = JSON.parse(
        renderSarif(
          createReport({
            summary: {
              passed: 0,
              warnings: 0,
              failed: 1,
              incomplete: 0,
              findings: [finding],
            },
          }),
        ),
      );
      const result = document.runs[0].results[0];

      expect(result.locations[0].physicalLocation).toEqual({
        artifactLocation: { uri: "src/value.ts" },
        region: { startLine: 4, startColumn: 15, endLine: 4, endColumn: 20 },
      });
      expect(result.properties.sourceExcerptTruncated).toBe(
        expectedExcerpt?.truncated,
      );
      expect(result.properties["zedbee/sourceExcerpt"]).toEqual(
        expectedExcerpt,
      );
      if (expectedExcerpt === undefined)
        expect(JSON.stringify(result)).not.toContain("sourceExcerpt");
    },
  );

  it.each([
    {
      name: "an infinite start line",
      location: {
        file: "src/infinite.ts",
        startLine: Number.POSITIVE_INFINITY,
        startColumn: 2,
        endLine: 5,
        endColumn: 4,
      },
      expectedRegion: undefined,
    },
    {
      name: "fractional and infinite optional coordinates",
      location: {
        file: "src/fractional.ts",
        startLine: 3,
        startColumn: 2.5,
        endLine: 4.25,
        endColumn: Number.POSITIVE_INFINITY,
      },
      expectedRegion: { startLine: 3 },
    },
    {
      name: "an end line before the start line",
      location: {
        file: "src/reversed-lines.ts",
        startLine: 8,
        startColumn: 4,
        endLine: 7,
        endColumn: 10,
      },
      expectedRegion: { startLine: 8, startColumn: 4 },
    },
    {
      name: "a reversed same-line column range",
      location: {
        file: "src/reversed-columns.ts",
        startLine: 10,
        startColumn: 8,
        endLine: 10,
        endColumn: 3,
      },
      expectedRegion: { startLine: 10, startColumn: 8, endLine: 10 },
    },
  ])(
    "omits invalid SARIF coordinates for $name",
    ({ location, expectedRegion }) => {
      const finding = createFinding({ location });
      const report = createReport({
        summary: {
          passed: 0,
          warnings: 0,
          failed: 1,
          incomplete: 0,
          findings: [finding],
        },
      });

      const document = JSON.parse(renderSarif(report)) as {
        runs: Array<{
          results: Array<{
            locations: Array<{
              physicalLocation: Record<string, unknown>;
            }>;
          }>;
        }>;
      };
      const physicalLocation =
        document.runs[0]!.results[0]!.locations[0]!.physicalLocation;

      if (expectedRegion === undefined) {
        expect(Object.hasOwn(physicalLocation, "region")).toBe(false);
      } else {
        expect(physicalLocation.region).toEqual(expectedRegion);
      }
    },
  );

  it("preserves multiline coordinates without claiming the first line is the entire region", () => {
    const finding = createFinding({
      location: {
        file: "src/multiline.ts",
        startLine: 12,
        startColumn: 9,
        endLine: 14,
        endColumn: 3,
      },
      sourceExcerpt: {
        line: 12,
        text: "const value = beginCall(",
        redacted: false,
        truncated: false,
      },
    });
    const report = createReport({
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const document = JSON.parse(renderSarif(report)) as {
      runs: Array<{
        results: Array<{
          properties: Record<string, unknown>;
          locations: Array<{
            physicalLocation: Record<string, unknown>;
          }>;
        }>;
      }>;
    };

    expect(
      document.runs[0]!.results[0]!.locations[0]!.physicalLocation,
    ).toEqual({
      artifactLocation: { uri: "src/multiline.ts" },
      region: {
        startLine: 12,
        startColumn: 9,
        endLine: 14,
        endColumn: 3,
      },
    });
    expect(
      document.runs[0]!.results[0]!.properties["zedbee/sourceExcerpt"],
    ).toEqual({
      line: 12,
      text: "const value = beginCall(",
      redacted: false,
      truncated: false,
    });
  });
});
