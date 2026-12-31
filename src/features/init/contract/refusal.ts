/** Setup stopped for a reason it can explain. The message is safe to show. */
export class InitRefusalError extends Error {}

/** Copied formatting settings would format differently than the project does. */
export class SettingsCopyError extends InitRefusalError {
  constructor(readonly limitations: readonly string[]) {
    super(
      "The settings copy has unresolved limitations and cannot be applied noninteractively.",
    );
  }
}
