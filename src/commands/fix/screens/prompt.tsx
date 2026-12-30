import type { FixPlan } from "../../../fixes/types.js";
import { runAlternateScreenPrompt } from "../../../shared/ui/alternate-screen-prompt.js";
import { alternateScreenRenderOptions } from "../../../shared/ui/alternate-screen-render.js";
import type { FixPromptOptions } from "../../shared/ink-options.js";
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
