import type {
  DetectedHookIntegration,
  HookIntegration,
} from "./integration.js";

/** What automatic setup reports when it found nowhere safe to add a hook. */
export const BLOCKED_HOOKS: DetectedHookIntegration = Object.freeze({
  hook: "none",
  activation: Object.freeze({
    status: "pending",
    message:
      "No commit hook was installed, because this repository's Git hooks folder is outside the repository or is a link.",
    remediation:
      "Check git config core.hooksPath. Unset it or point it to a folder in this repository, then rerun zedbee init. Use --hook none to go without a hook.",
  }),
});

export const noHooksIntegration: HookIntegration = {
  detects: async () => true,
  integrate: async () =>
    Object.freeze({
      hook: "none",
      activation: Object.freeze({
        status: "not-requested",
        message: "No commit hook integration was requested.",
      }),
    }),
};
