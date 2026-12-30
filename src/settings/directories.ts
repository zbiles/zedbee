import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Environment } from "./environment.js";

const APPLICATION = "zedbee";

function absolute(value: string | undefined): string | undefined {
  return value !== undefined && isAbsolute(value) ? value : undefined;
}

/** Where Swarm keeps per-user files. Every location is decided here. */
export class UserDirectories {
  constructor(
    private readonly environment: Environment = Environment.current,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly home: string = homedir(),
  ) {}

  /** Files that can be deleted at any time. */
  get cache(): string {
    const { variables } = this.environment;
    const root =
      absolute(variables.XDG_CACHE_HOME) ??
      (this.platform === "win32"
        ? absolute(variables.LOCALAPPDATA)
        : undefined) ??
      (this.platform === "darwin"
        ? join(this.home, "Library", "Caches")
        : join(this.home, ".cache"));
    return join(root, APPLICATION);
  }

  /** Files that hold a user's choices or unsent data. */
  get state(): string {
    const root =
      absolute(this.environment.variables.XDG_STATE_HOME) ??
      join(this.home, ".local", "state");
    return join(root, APPLICATION);
  }

  get observationCache(): string {
    return join(this.cache, "observations");
  }

  get compiledCode(): string {
    return join(this.cache, "compiled");
  }

  get updateCache(): string {
    return join(this.cache, "update.json");
  }

  get telemetry(): string {
    return join(this.state, "telemetry");
  }
}
