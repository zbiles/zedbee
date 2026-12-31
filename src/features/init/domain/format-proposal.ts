import { format } from "prettier";
import { parse } from "jsonc-parser";
import { configFileSchema } from "../../../core/configuration/schema.js";
import { resolveConfig } from "../../../core/configuration/profiles.js";
import { createFilePolicyResolver } from "../../../core/configuration/file-policy.js";
import { CONFIG_FILENAME } from "../../../core/configuration/selection-path.js";
import { prettierOptions } from "../../../core/configuration/checks/formatting.js";
import { initFileChange } from "../../../shared/file-change.js";
import { setJsoncValue } from "./jsonc-edit.js";
import type { ResolvedCheckPolicies } from "../../../core/configuration/resolved-config.js";
import type { InitProposal } from "../contract/types.js";

const MANIFEST = "package.json";

type FormattingPolicy = ResolvedCheckPolicies["formatting"];

function formattingPolicy(configSource: string, path: string) {
  const config = resolveConfig(configFileSchema.parse(parse(configSource)));
  return createFilePolicyResolver(config, {
    files: new Map(),
    isEmpty: true,
    containsAddedLine: () => false,
  })("formatting", path, "target");
}

function formatConfig(
  contents: string,
  policy: FormattingPolicy,
): Promise<string> {
  // Never load project configuration or plugins while preparing setup data.
  let source = contents;
  if (policy.engine === "project" && policy.severity !== "off") {
    // Setup data always uses the formatter that wrote it. Project source
    // keeps native formatting, without executing project code in a preview.
    const parsed = parse(source);
    const index = Array.isArray(parsed.overrides) ? parsed.overrides.length : 0;
    source = setJsoncValue(source, ["overrides", index], {
      files: [CONFIG_FILENAME],
      checks: {
        formatting: { engine: "managed", severity: policy.severity },
      },
      generated: "prettier-engine",
    });
  }
  return format(source, {
    ...prettierOptions(policy.settings),
    parser: "json",
  });
}

/**
 * Setup's own commit must pass the scan it adds, so package.json follows the
 * managed formatter where that check covers it, and otherwise its own style.
 */
async function formatManifest(
  contents: string,
  policy: FormattingPolicy,
): Promise<string> {
  if (policy.engine !== "managed" || policy.severity === "off") return contents;
  return format(contents, {
    ...prettierOptions(policy.settings),
    // The formatting check reads it as plain JSON too; Prettier would not.
    parser: "json",
  });
}

/** Format setup data before binding the review, hashes, and writes. */
export async function formatInitProposal(
  proposal: InitProposal,
): Promise<InitProposal> {
  // Show the conflicting proposal for review; formatting must not rethrow the
  // same validation failure before the UI can present it.
  if ((proposal.eslintConflicts?.length ?? 0) > 0) return proposal;
  const configSource = proposal.files.find(
    ({ relativePath }) => relativePath === CONFIG_FILENAME,
  )?.after;
  if (configSource === undefined) return proposal;
  const files = await Promise.all(
    proposal.files.map(async (file) => {
      const path = file.relativePath;
      if (path !== CONFIG_FILENAME && path !== MANIFEST) return file;
      if (path === MANIFEST && file.after === file.before) return file;
      const policy = formattingPolicy(configSource, path);
      const after =
        path === MANIFEST
          ? await formatManifest(file.after, policy)
          : await formatConfig(file.after, policy);
      return after === file.after
        ? file
        : initFileChange(file, file.before, after, file.mode);
    }),
  );
  return Object.freeze({ ...proposal, files: Object.freeze(files) });
}
