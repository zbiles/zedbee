import type { InitProposal } from "../../../setup/types.js";
import { runAlternateScreenPrompt } from "../../../terminal/alternate-screen-prompt.js";
import { alternateScreenRenderOptions } from "../../../terminal/alternate-screen-render.js";
import type { InitPromptOptions } from "../../shared/ink-options.js";
import type { InitPromptCallbacks } from "../run.js";
import { InitApp } from "./app.js";

/** Shows setup and returns the reviewed proposal, or false when canceled. */
export function runInitPrompt(
  proposal: InitProposal,
  options: InitPromptOptions,
  {
    proposalForSelection,
    evaluateExecutableImport,
    prepareReview,
  }: InitPromptCallbacks,
): Promise<false | InitProposal> {
  return runAlternateScreenPrompt<false | InitProposal>(
    false,
    options.signal,
    alternateScreenRenderOptions(),
    (handlers) => (
      <InitApp
        proposal={proposal}
        proposalForSelection={proposalForSelection}
        {...(evaluateExecutableImport === undefined
          ? {}
          : { evaluateExecutableImport })}
        {...options}
        {...(prepareReview === undefined ? {} : { prepareReview })}
        {...handlers}
      />
    ),
  );
}
