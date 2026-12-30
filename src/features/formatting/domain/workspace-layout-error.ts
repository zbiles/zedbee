/** Layouts the mirror cannot reproduce faithfully fail instead of guessing. */
export class ProjectWorkspaceLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectWorkspaceLayoutError";
  }
}
