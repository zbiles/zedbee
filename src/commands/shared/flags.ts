import { InvalidArgumentError, Option } from "commander";

/** Flags that mean the same thing on every command that takes them. */

export type OutputFormat = "auto" | "text" | "json";

export interface FormatOptions {
  readonly format: OutputFormat;
}

export interface ColorOptions {
  readonly color: boolean;
}

export interface AnimationOptions {
  readonly animations: boolean;
}

export interface ConfigOptions {
  readonly config?: string;
}

export interface TrustOptions<Permission extends string> {
  readonly trust?: readonly Permission[];
}

export function formatFlag(
  formats: readonly string[] = ["auto", "text", "json"],
): Option {
  return new Option("--format <format>", "output format")
    .choices(formats)
    .default("auto");
}

export function colorFlag(): Option {
  return new Option("--no-color", "disable color");
}

export function animationsFlag(): Option {
  return new Option("--no-animations", "disable animations");
}

export function configFlag(): Option {
  return new Option(
    "--config <path>",
    "path to a JSONC Zedbee configuration in this repository",
  );
}

export function yesFlag(description: string): Option {
  return new Option("--yes", description).default(false);
}

export function serviceFlag(): Option {
  return new Option(
    "--no-service",
    "analyze in this process tree instead of the shared local service",
  );
}

export function debugFlag(): Option {
  return new Option(
    "--debug",
    "write safe analyzer and runtime timings to stderr",
  );
}

/** Consent for this run only to execute code the project owns. */
export function trustFlag(
  permissions: readonly string[],
  description: string,
): Option {
  return new Option("--trust <permissions>", description).argParser(
    (value: string, previous: readonly string[] | undefined) => {
      const requested = value.split(",").map((item) => item.trim());
      const unknown = requested.find((item) => !permissions.includes(item));
      if (unknown !== undefined)
        throw new InvalidArgumentError(
          `Allowed permissions are ${permissions.join(", ")}.`,
        );
      return [...new Set([...(previous ?? []), ...requested])];
    },
  );
}
