import { createHash } from "node:crypto";

export interface InitFileChange {
  readonly relativePath: string;
  /** Internal validated destination for Git metadata outside a linked worktree. */
  readonly absolutePath?: string;
  readonly before: string | null;
  readonly after: string;
  readonly beforeHash: string | null;
  readonly afterHash: string;
  readonly diff: string;
  readonly mode: number;
}

export function initContentHash(contents: string): string {
  return createHash("sha256").update(contents, "utf8").digest("hex");
}

function terminalSafeLine(line: string): string {
  return line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character === "\t"
      ? character
      : `\\u${character.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
}

export function exactFilePreview(
  relativePath: string,
  before: string | null,
  after: string,
): string {
  const previous = before ?? "";
  const beforeLines = previous.length === 0 ? [] : previous.split("\n");
  const afterLines = after.length === 0 ? [] : after.split("\n");
  return [
    `--- ${terminalSafeLine(relativePath)}`,
    `+++ ${terminalSafeLine(relativePath)}`,
    "@@ exact before / after @@",
    ...beforeLines.map((line) => `-${terminalSafeLine(line)}`),
    ...afterLines.map((line) => `+${terminalSafeLine(line)}`),
  ].join("\n");
}

/** A path shown to the user and, for linked Git metadata, where it really is. */
export interface FileChangeTarget {
  readonly relativePath: string;
  readonly absolutePath?: string | undefined;
}

export function initFileChange(
  target: string | FileChangeTarget,
  before: string | null,
  after: string,
  mode: number,
): InitFileChange {
  const { relativePath, absolutePath }: FileChangeTarget =
    typeof target === "string" ? { relativePath: target } : target;
  return Object.freeze({
    relativePath,
    ...(absolutePath === undefined ? {} : { absolutePath }),
    before,
    after,
    beforeHash: before === null ? null : initContentHash(before),
    afterHash: initContentHash(after),
    diff: exactFilePreview(relativePath, before, after),
    mode,
  });
}
