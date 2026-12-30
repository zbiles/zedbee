import { GitClient } from "./client.js";

/** The top-level folder of the checkout containing `cwd`, as Git reports it. */
export async function resolveGitRepositoryRoot(cwd: string): Promise<string> {
  return (await new GitClient(cwd).run(["rev-parse", "--show-toplevel"]))
    .stdout;
}
