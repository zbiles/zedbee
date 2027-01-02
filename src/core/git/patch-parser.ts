import { defined } from "../../shared/defined.js";
import parseDiff from "parse-diff";
import {
  type ChangeSet,
  type ChangedFile,
  type LineRange,
  changeSetFromFiles,
  mergeLineRanges,
} from "./change-set.js";
import { invalidPatch } from "./invalid-patch.js";
import { patchNames } from "./patch-names.js";

function addedRanges(file: parseDiff.File): LineRange[] {
  if (
    file.chunks.some((chunk) =>
      chunk.changes.some((change) => change.content.includes("\0")),
    )
  ) {
    return [];
  }
  return mergeLineRanges(
    file.chunks.flatMap((chunk) =>
      chunk.changes.flatMap((change) =>
        change.type === "add" ? [{ start: change.ln, end: change.ln }] : [],
      ),
    ),
  );
}

function toChangedFile(
  file: parseDiff.File,
  [from, to]: readonly [string, string],
): ChangedFile {
  if (file.deleted === true) {
    return { path: from, status: "deleted", addedRanges: [] };
  }
  if (file.new === true) {
    return { path: to, status: "added", addedRanges: addedRanges(file) };
  }
  if (from !== to) {
    return {
      path: to,
      previousPath: from,
      status: "renamed",
      addedRanges: addedRanges(file),
    };
  }
  return { path: to, status: "modified", addedRanges: addedRanges(file) };
}

function validPatchFile(file: parseDiff.File): boolean {
  return file.chunks.every((chunk) => {
    if (
      !Number.isInteger(chunk.oldStart) ||
      !Number.isInteger(chunk.oldLines) ||
      !Number.isInteger(chunk.newStart) ||
      !Number.isInteger(chunk.newLines) ||
      chunk.oldStart < 0 ||
      chunk.oldLines < 0 ||
      chunk.newStart < 0 ||
      chunk.newLines < 0
    ) {
      return false;
    }
    const changes = chunk.changes.filter(
      (change) => change.content !== "\\ No newline at end of file",
    );
    if (
      changes.some(
        (change) => change.type === "normal" && change.content === "",
      )
    ) {
      return false;
    }
    const oldLines = changes.filter(
      (change) => change.type === "normal" || change.type === "del",
    ).length;
    const newLines = changes.filter(
      (change) => change.type === "normal" || change.type === "add",
    ).length;
    return oldLines === chunk.oldLines && newLines === chunk.newLines;
  });
}

export function changeSetFromPatch(patch: string): ChangeSet {
  if (patch === "") {
    return changeSetFromFiles([]);
  }

  let files: parseDiff.File[];
  try {
    files = parseDiff(patch);
  } catch {
    return invalidPatch();
  }
  const headers = [
    ...patch.matchAll(
      /(?<=^|\n)diff --git ([^\n]*)(?:\n(?:old mode|new mode|similarity index|dissimilarity index) [^\n]*)*(?:\nrename from ([^\n]*)\nrename to ([^\n]*))?/g,
    ),
  ];
  if (headers.length === 0 || headers.length !== files.length) {
    return invalidPatch();
  }
  const changedFiles = new Map<string, { file: ChangedFile; mode?: string }>();
  for (const [index, file] of files.entries()) {
    const header = headers[index]!;
    const changedFile = toChangedFile(
      file,
      patchNames(header[1]!, header[2], header[3]),
    );
    if (!validPatchFile(file)) return invalidPatch();
    const sectionStart = header.index! + header[0].length;
    const mode =
      /^\n(?:deleted file mode|new file mode) (100644|100755|120000|160000)(?:\n|$)/u.exec(
        patch.slice(sectionStart),
      )?.[1];
    const previous = changedFiles.get(changedFile.path);
    if (previous === undefined) {
      changedFiles.set(changedFile.path, {
        file: changedFile,
        ...defined({ mode }),
      });
      continue;
    }
    // Git represents a change between file types as two complementary
    // sections at the same path. The modes distinguish it from duplicates.
    if (
      previous.file.status !== "deleted" ||
      changedFile.status !== "added" ||
      previous.mode === undefined ||
      mode === undefined ||
      previous.mode.slice(0, 2) === mode.slice(0, 2)
    )
      return invalidPatch();
    changedFiles.set(changedFile.path, {
      file: { ...changedFile, status: "modified" },
    });
  }

  return changeSetFromFiles([...changedFiles.values()].map(({ file }) => file));
}
