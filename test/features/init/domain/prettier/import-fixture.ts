import { previewPrettierSettingsImport } from "../../../../../src/features/init/domain/prettier/import.js";
import { expect } from "vitest";
import { createFilePolicyResolver } from "../../../../../src/core/configuration/file-policy.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";

export async function copiedSettings(root: string, file: string) {
  const preview = await previewPrettierSettingsImport(root);
  expect(preview.limitations).toEqual([]);
  const config = resolveConfig({
    schemaVersion: 2,
    checks: { formatting: { settings: preview.settings } },
    overrides: preview.overrides.map((o) => ({
      files: [...o.files],
      excludeFiles: [...(o.excludeFiles ?? [])],
      checks: { formatting: { settings: o.settings } },
    })),
  });
  return createFilePolicyResolver(config, {
    files: new Map(),
    isEmpty: true,
    containsAddedLine: () => false,
  })("formatting", file, "target").settings;
}
