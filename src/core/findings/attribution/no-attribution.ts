import type { Attribution } from "../types.js";

export const NO_ATTRIBUTION: Attribution = Object.freeze({
  kind: "none",
  staged: false,
  evidence: Object.freeze([]),
});
