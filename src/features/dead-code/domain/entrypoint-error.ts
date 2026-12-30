import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";

/** Stops analysis when entries cannot be inferred without running project code. */
export function unsupportedEntrypoint(path: string, reason: string): never {
  throw new CheckIncompleteError({
    code: "DEAD_CODE_ENTRYPOINT_UNSUPPORTED",
    path,
    message: `Dead-code entry discovery could not complete: ${reason}.`,
    remediation:
      "Set checks.deadCode.entryPoints to exact repository-relative source paths for custom Vite roots, library/multi-page builds, or inline/plugin-generated modules. Repair missing or unsafe entry references before retrying.",
  });
}
