import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { expect, it } from "vitest";
import { sanitizeDependencyInputManifest } from "../../../../src/core/checks/cache/dependency-inputs.js";
import {
  ByteBudget,
  encodeFrame,
} from "../../../../src/features/service/contract/protocol.js";
import { ResultAssembler } from "../../../../src/features/service/contract/large-result.js";

it("rejects JSON-expanded dependency paths before they can exceed the bounded result transport", () => {
  const prefix = Array.from({ length: 22 }, () => "\u0001".repeat(100)).join(
    "/",
  );
  const probes = Array.from({ length: 13_000 }, (_, index) => ({
    kind: "missing",
    path: `packages:${prefix}/p${index}`,
  }));
  // Count each entry independently; do not allocate the oversized combined wire payload.
  const wireBytes = probes.reduce(
    (sum, probe) => sum + Buffer.byteLength(JSON.stringify(probe)) + 1,
    128,
  );
  expect(wireBytes).toBeGreaterThan(LIMITS.service.resultBytes);
  expect(() =>
    sanitizeDependencyInputManifest({
      version: 1,
      roots: "a".repeat(64),
      probes,
    }),
  ).toThrow(/metadata/u);
});

it("transports a supported dependency witness beyond one frame without relaxing result budgets", () => {
  const prefix = Array.from(
    { length: 4 },
    (_, index) => `${index}${"x".repeat(143)}`,
  ).join("/");
  const manifest = sanitizeDependencyInputManifest({
    version: 1,
    roots: "a".repeat(64),
    probes: Array.from({ length: 28_000 }, (_, index) => ({
      kind: "missing",
      path: `packages:${prefix}/p${index}`,
    })),
  });
  const bytes = Buffer.from(JSON.stringify(manifest));
  expect(bytes.length).toBeGreaterThan(LIMITS.service.frameBytes);
  expect(bytes.length).toBeLessThan(LIMITS.service.resultBytes);
  expect(() => encodeFrame(manifest)).toThrow();
  const budget = new ByteBudget(LIMITS.service.resultBytes);
  const assembler = new ResultAssembler(budget);
  let received: unknown;
  let release: (() => void) | undefined;
  const accept = (value: unknown, done: () => void) => {
    received = value;
    release = done;
  };
  assembler.accept({ type: "result-start", bytes: bytes.length }, accept);
  for (
    let offset = 0;
    offset < bytes.length;
    offset += LIMITS.service.resultChunkBytes
  ) {
    assembler.accept(
      {
        type: "result-chunk",
        data: bytes
          .subarray(offset, offset + LIMITS.service.resultChunkBytes)
          .toString("base64"),
      },
      accept,
    );
  }
  expect(received).toBeUndefined();
  expect(budget.used).toBe(bytes.length);
  assembler.accept({ type: "result-end" }, accept);
  expect(sanitizeDependencyInputManifest(received).probes).toHaveLength(28_000);
  release!();
  expect(budget.used).toBe(0);
  assembler.close();
});
