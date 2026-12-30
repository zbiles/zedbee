import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  unlink,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { join } from "node:path";

export type SkillAgent = "codex" | "claude";

const AGENT_DIRECTORIES: Readonly<Record<SkillAgent, string>> = {
  codex: ".agents",
  claude: ".claude",
};

export type SkillState = "missing" | "current" | "different";

async function statIfPresent(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** One repository's copy of the skill. Symbolic links are never followed. */
export class SkillInstallation {
  readonly relativePath: string;
  private readonly segments: readonly string[];

  constructor(
    private readonly repositoryRoot: string,
    agent: SkillAgent,
    private readonly contents: string,
  ) {
    this.segments = [AGENT_DIRECTORIES[agent], "skills", "zedbee"];
    this.relativePath = `${this.segments.join("/")}/SKILL.md`;
  }

  private get destination(): string {
    return join(this.repositoryRoot, this.relativePath);
  }

  async inspect(): Promise<SkillState> {
    let parent = this.repositoryRoot;
    for (const segment of this.segments) {
      parent = join(parent, segment);
      const metadata = await statIfPresent(parent);
      if (
        metadata !== undefined &&
        (metadata.isSymbolicLink() || !metadata.isDirectory())
      )
        throw new Error("Unsafe skill directory");
    }
    const existing = await statIfPresent(this.destination);
    if (existing === undefined) return "missing";
    if (existing.isSymbolicLink() || !existing.isFile())
      throw new Error("Unsafe skill file");
    return (await readFile(this.destination, "utf8")) === this.contents
      ? "current"
      : "different";
  }

  async write(): Promise<void> {
    const parent = await this.createDirectories();
    const temporary = join(parent, `.zedbee-agent-${randomUUID()}.tmp`);
    const handle = await open(temporary, "wx", 0o644);
    try {
      await handle.writeFile(this.contents, "utf8");
      await handle.sync();
      await handle.close();
      // Publish complete bytes without replacing a file created after our preview.
      await link(temporary, this.destination);
    } finally {
      await handle.close().catch(() => undefined);
      await unlink(temporary);
    }
  }

  /** Revalidates each directory as it is created. */
  private async createDirectories(): Promise<string> {
    let parent = this.repositoryRoot;
    for (const segment of this.segments) {
      parent = join(parent, segment);
      await mkdir(parent).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
      const metadata = await lstat(parent);
      if (
        metadata.isSymbolicLink() ||
        !metadata.isDirectory() ||
        (await realpath(parent)) !== parent
      )
        throw new Error("Unsafe skill directory");
    }
    return parent;
  }
}
