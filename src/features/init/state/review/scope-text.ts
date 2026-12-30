import type { InitProposal } from "../../domain/types.js";

export function scopeText({
  formattingScope,
  formattingScopeRoots,
}: InitProposal): string {
  const projects =
    formattingScope === "projects" ? formattingScopeRoots?.join(", ") : "";
  return projects || "whole repository";
}
