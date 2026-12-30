import { format } from "prettier";
import { parse } from "jsonc-parser";
import { configFileSchema } from "../../../core/configuration/schema.js";
import { resolveConfig } from "../../../core/configuration/profiles.js";
import { createFilePolicyResolver } from "../../../core/configuration/file-policy.js";
import { CONFIG_FILENAME } from "../../../core/configuration/selection-path.js";
import { prettierOptions } from "../../../core/configuration/checks/formatting.js";
import { initFileChange } from "../../../shared/file-change.js";
import { setJsoncValue } from "./jsonc-edit.js";
import type { InitProposal } from "../contract/types.js";

/** Format inert setup data before binding the review, hashes, and writes. */
export async function formatInitProposal(
  proposal: InitProposal,
): Promise<InitProposal> {
  // Show the conflicting proposal for review; formatting must not rethrow the
  // same validation failure before the UI can present it.
  if ((proposal.eslintConflicts?.length ?? 0) > 0) return proposal;
  const files = await Promise.all(
    proposal.files.map(async (file) => {
      if (file.relativePath !== CONFIG_FILENAME) return file;
      const config = resolveConfig(configFileSchema.parse(parse(file.after)));
      const policy = createFilePolicyResolver(config, {
        files: new Map(),
        isEmpty: true,
        containsAddedLine: () => false,
      })("formatting", file.relativePath, "target");
      // Never load project configuration or plugins while preparing setup data.
      let source = file.after;
      if (policy.engine === "project" && policy.severity !== "off") {
        // Setup data always uses the formatter that wrote it. Project source
        // keeps native formatting, without executing project code in a preview.
        const parsed = parse(source);
        const index = Array.isArray(parsed.overrides)
          ? parsed.overrides.length
          : 0;
        source = setJsoncValue(source, ["overrides", index], {
          files: [CONFIG_FILENAME],
          checks: {
            formatting: { engine: "managed", severity: policy.severity },
          },
          generated: "prettier-engine",
        });
      }
      const after = await format(source, {
        ...prettierOptions(policy.settings),
        parser: "json",
      });
      return after === file.after
        ? file
        : initFileChange(file, file.before, after, file.mode);
    }),
  );
  return Object.freeze({ ...proposal, files: Object.freeze(files) });
}
