import type { HookIntegration } from "./integration.js";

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
