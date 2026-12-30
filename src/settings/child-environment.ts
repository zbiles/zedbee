import { Environment } from "./environment.js";

export interface ChildEnvironmentOptions {
  /** Directory the child sees as its home and temporary folder. */
  readonly home: string;
  /** Pass the caller's language settings instead of the neutral "C" locale. */
  readonly inheritLocale?: boolean;
}

/**
 * The few variables an analyzer child needs. Tokens and other variables in the
 * caller's environment never reach project-controlled code.
 */
export function childEnvironment(
  { home, inheritLocale = false }: ChildEnvironmentOptions,
  { variables }: Environment = Environment.current,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  return {
    PATH: variables.PATH ?? "",
    LANG: (inheritLocale ? variables.LANG : undefined) ?? "C",
    LC_ALL: (inheritLocale ? variables.LC_ALL : undefined) ?? "C",
    HOME: home,
    TMPDIR: home,
    ...(platform === "win32"
      ? { SystemRoot: variables.SystemRoot, WINDIR: variables.WINDIR }
      : {}),
  };
}
