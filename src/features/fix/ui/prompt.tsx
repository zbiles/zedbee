import type { FixPlan } from "../contract/types.js";
import { runAlternateScreenPrompt } from "#src/shared/ui/alternate-screen-prompt.js";
import { alternateScreenRenderOptions } from "#src/shared/ui/alternate-screen-render.js";
import type { FixPromptOptions } from "../state/prompt-options.js";
import { FixApp } from "./app.js";

/** Shows the plan and returns whether to apply it. */
export function runFixPrompt(
  plan: FixPlan,
  options: FixPromptOptions,
): Promise<boolean> {
  return runAlternateScreenPrompt<boolean>(
    false,
    options.signal,
    alternateScreenRenderOptions(),
    (handlers) => <FixApp plan={plan} {...options} {...handlers} />,
  );
}
