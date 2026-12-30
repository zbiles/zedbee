import { parse } from "jsonc-parser";
import { CONFIG_FILENAME } from "../configuration/selection-path.js";
import type { RepositoryInspection } from "../project/types.js";
import { initFileChange, type InitFileChange } from "../shared/file-change.js";
import { configContents, type ConfigSelection } from "./config-contents.js";
import { configureInitEslint } from "./eslint-setup.js";
import { applyFormattingScope } from "./formatting-overrides.js";
import { setJsoncValue } from "./jsonc-edit.js";
import type { CreateInitProposalOptions } from "./types.js";

type DiagnosticMessages = "contextual" | "source-free";

interface ProposedConfig {
  readonly change: InitFileChange;
  readonly eslint: ReturnType<typeof configureInitEslint>;
  readonly diagnosticMessages: DiagnosticMessages;
}

function applyDiagnosticMessages(
  source: string,
  messages: DiagnosticMessages | undefined,
): string {
  if (messages === undefined) return source;
  const after = setJsoncValue(
    source,
    ["reporting", "diagnosticMessages"],
    messages,
  );
  return messages === "source-free"
    ? setJsoncValue(after, ["reporting", "sourceExcerpts"], "never")
    : after;
}

/** Builds the proposed configuration and the policy it ends up with. */
export function proposeConfig(
  inspection: RepositoryInspection,
  options: CreateInitProposalOptions,
  selection: ConfigSelection,
): ProposedConfig {
  const before = options.configBefore ?? null;
  const scoped = applyFormattingScope(
    configContents(before, selection),
    options,
  );
  const eslint = configureInitEslint(scoped, before, inspection, options);
  const after = applyDiagnosticMessages(
    eslint.after,
    options.diagnosticMessages,
  );
  const { reporting } = parse(after) as {
    reporting?: { diagnosticMessages?: DiagnosticMessages };
  };
  return {
    change: initFileChange(CONFIG_FILENAME, before, after, 0o644),
    eslint,
    diagnosticMessages: reporting?.diagnosticMessages ?? "contextual",
  };
}
