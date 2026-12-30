import { isAbsolute, relative, sep } from "node:path";
import { RepositoryInspectionError } from "./types.js";

export function unsafePath(): RepositoryInspectionError {
  return new RepositoryInspectionError(
    "UNSAFE_SNAPSHOT_PATH",
    "Zedbee refused a path outside the snapshot.",
  );
}
