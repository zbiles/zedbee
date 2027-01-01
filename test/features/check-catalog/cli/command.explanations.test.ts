import { expect, it } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { ConfigFile } from "../../../../src/core/configuration/schema.js";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import {
  configuredDependencies,
  dependencies,
  terminal,
} from "./command-fixture.js";

const INSPECTED_REASON = "No supported changed source files";

async function describeChecks(
  settings: Omit<ConfigFile, "schemaVersion">,
  relevant: boolean,
) {
  const config = resolveConfig({ schemaVersion: 2, ...settings });
  const { checks } = await executeChecksCommand(
    { cwd: "/repo", format: "json", color: false },
    terminal(),
    relevant
      ? configuredDependencies(config)
      : {
          ...dependencies,
          loadConfig: () => Promise.resolve(config),
          inspectChecks: () =>
            Promise.resolve(
              new Map(
                CHECK_IDS.map((id) => [
                  id,
                  {
                    applicable: false,
                    targets: [],
                    executionClass: "lightweight",
                    reason: INSPECTED_REASON,
                  },
                ]),
              ),
            ),
        },
  );
  return new Map(checks.map((check) => [check.id, check]));
}

it("says who turned a check off", async () => {
  const checks = await describeChecks(
    { profile: "recommended", checks: { secrets: "off" } },
    false,
  );

  expect(checks.get("secrets")?.reason).toBe(
    "Turned off in the repository settings.",
  );
  expect(checks.get("duplication")?.reason).toBe(
    "Turned off in the recommended profile.",
  );
  expect(checks.get("lint")?.reason).toBe(INSPECTED_REASON);
});

it("keeps the inspected reason when an override turns a check on somewhere", async () => {
  const checks = await describeChecks(
    {
      checks: { secrets: "off" },
      overrides: [{ files: ["api/**"], checks: { secrets: "error" } }],
    },
    false,
  );

  expect(checks.get("secrets")?.reason).toBe(INSPECTED_REASON);
});

it("lists the fix command for every check that has one", async () => {
  const fixes = async (settings: Omit<ConfigFile, "schemaVersion">) =>
    [...(await describeChecks(settings, true)).values()].flatMap(
      ({ automaticFix }) => automaticFix ?? [],
    );

  expect(await fixes({})).toEqual([
    "zedbee fix formatting",
    "zedbee fix lint",
    "zedbee fix reactCorrectness",
  ]);
  expect(await fixes({ checks: { lint: { engine: "project" } } })).toEqual([
    "zedbee fix formatting",
  ]);
});
