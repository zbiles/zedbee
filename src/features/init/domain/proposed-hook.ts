import type {
  InitHookActivation,
  InitHookChoice,
  ResolvedHookChoice,
} from "#src/features/hooks/index.js";

/** The hook a proposal reports for the hook setup that was requested. */
export function proposedHook(requested: InitHookChoice): ResolvedHookChoice {
  if (requested === "auto") return "none";
  return requested === "tracked" || requested === "repository"
    ? "husky"
    : requested;
}

/** Activation to report when hook detection did not supply its own. */
export function defaultHookActivation(
  hook: ResolvedHookChoice,
): InitHookActivation {
  if (hook === "none") {
    return Object.freeze({
      status: "not-requested",
      message: "No commit hook integration was requested.",
    });
  }
  if (hook === "lefthook") {
    return Object.freeze({
      status: "pending",
      message:
        "Lefthook configuration will invoke Zedbee, but the Git hooks are not activated by initialization.",
      remediation:
        "After reviewing the project tooling, run lefthook install to activate both configured hooks.",
    });
  }
  if (hook === "simple-git-hooks") {
    return Object.freeze({
      status: "pending",
      message:
        "simple-git-hooks configuration will invoke Zedbee, but the Git hooks are not activated by initialization.",
      remediation:
        "After reviewing the project tooling, run npx --no-install simple-git-hooks to activate both configured hooks.",
    });
  }
  return Object.freeze({
    status: "active",
    message: `The proposed ${hook} pre-commit and pre-merge-commit hooks invoke Zedbee.`,
  });
}
