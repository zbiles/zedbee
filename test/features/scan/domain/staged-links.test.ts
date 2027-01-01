import { symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

// Creating links needs a special permission on Windows.
it.runIf(process.platform !== "win32")(
  "scans commits that add, repoint and rename links",
  async () => {
    const repository = await createGitRepository("zedbee-staged-links-");
    await repository.write("package.json", '{"name":"app","private":true}\n');
    await repository.write("AGENTS.md", "# Agents\n");
    await repository.write("README.md", "# App\n");
    await repository.write("docs/guide.md", "# Guide\n");
    await repository.commitAll("baseline");
    const link = (target: string, path: string) =>
      symlink(target, join(repository.root, path));
    const scanStaged = async () => {
      await repository.git(["add", "--all"]);
      const report = await runScan({
        repositoryRoot: repository.root,
        cache: false,
        sourceExcerpts: "exclude",
      });
      const secrets = report.checks.find(
        ({ checkId }) => checkId === "secrets",
      );
      return [report.outcome, secrets?.status];
    };

    await link("AGENTS.md", "CLAUDE.md");
    await link("docs", "manual");
    expect(await scanStaged()).toEqual(["pass", "completed"]);
    await repository.git(["commit", "--quiet", "-m", "links"]);

    await unlink(join(repository.root, "CLAUDE.md"));
    await link("README.md", "CLAUDE.md");
    await repository.git(["mv", "manual", "handbook"]);
    expect(await scanStaged()).toEqual(["pass", "completed"]);
  },
);
