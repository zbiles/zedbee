import type { InitProposal } from "#src/features/init/contract/types.js";

export function scopeText({
  formattingScope,
  formattingScopeRoots,
}: InitProposal): string {
  const projects =
    formattingScope === "projects" ? formattingScopeRoots?.join(", ") : "";
  return projects || "whole repository";
}
