import { expect, it } from "vitest";
import {
  CHECK_DEFINITIONS,
  checksWhere,
  PROFILE_CHECKS,
} from "../../../src/core/catalog/check-definitions.js";
import { CHECK_IDS } from "../../../src/core/catalog/check-ids.js";
import { TELEMETRY_CHECK_IDS } from "../../../src/features/telemetry/contract/schema.js";

it("defines every check once, in the public order", () => {
  expect(Object.keys(CHECK_DEFINITIONS)).toEqual([...CHECK_IDS]);
  expect(TELEMETRY_CHECK_IDS).toEqual(CHECK_IDS);
});

it("grows each profile from the smaller one", () => {
  expect([...PROFILE_CHECKS.fast]).toEqual([
    "formatting",
    "lint",
    "cyclomaticComplexity",
    "readabilityComplexity",
    "structuralSecurity",
    "reactCorrectness",
    "reactAccessibility",
  ]);
  expect(
    [...PROFILE_CHECKS.recommended].filter(
      (id) => !PROFILE_CHECKS.fast.has(id),
    ),
  ).toEqual(["types", "secrets"]);
  expect([...PROFILE_CHECKS.thorough]).toEqual([...CHECK_IDS]);
});

it("keeps the checks that need only one file's text explicit", () => {
  expect([...checksWhere(({ unit }) => unit === "file")]).toEqual([
    "cyclomaticComplexity",
    "readabilityComplexity",
    "structuralSecurity",
    "secrets",
  ]);
});
