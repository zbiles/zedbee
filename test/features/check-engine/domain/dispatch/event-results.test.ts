import type { CheckResult } from "../../../../../src/core/findings/types.js";
import { describe, expect, it } from "vitest";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import {
  createConfig,
  createContext,
  createAttributedAdapter,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("keeps its results when an observer changes the ones it was given", async () => {
    const result: CheckResult = {
      checkId: "formatting",
      status: "completed",
      durationMs: 0,
      findings: [
        {
          id: "formatting:value.ts:1",
          check: "formatting",
          rule: "prettier",
          severity: "info",
          message: "Format value.ts",
          location: { file: "value.ts", startLine: 1 },
          attribution: {
            kind: "range-overlap",
            staged: true,
            evidence: ["value.ts:1"],
          },
        },
      ],
    };
    const adapter = createAttributedAdapter(() => Promise.resolve(result));

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ formatting: "error" })),
      {
        onEvent: (event) => {
          if (event.type !== "check-completed") return;
          const finding = event.result.findings[0] as unknown as {
            message: string;
            attribution: { evidence: string[] };
          };
          finding.message = "observer mutation";
          finding.attribution.evidence.push("observer evidence");
          Object.freeze(event.result.findings);
          Object.freeze(event.result);
        },
      },
    );

    expect(results[0]?.result.findings).toMatchObject([
      { message: "Format value.ts", attribution: { evidence: ["value.ts:1"] } },
    ]);
  });
});
