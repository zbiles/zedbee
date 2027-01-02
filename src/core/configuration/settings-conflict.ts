/** Settings that are valid one by one, but not together or in this repository. */
export class SettingsConflictError extends TypeError {
  override readonly name = "SettingsConflictError";
}
