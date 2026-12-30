import { lineAt, lineStarts } from "../../../shared/line-starts.js";

/** Converts source offsets to one-based lines and code-point columns. */
export class SourceLines {
  readonly #starts: readonly number[];

  constructor(private readonly source: string) {
    this.#starts = lineStarts(source);
  }

  lineAt(pos: number): number {
    return lineAt(this.#starts, pos);
  }

  columnAt(pos: number): number {
    const start = this.#starts[this.lineAt(pos) - 1];
    return Array.from(this.source.slice(start, pos)).length + 1;
  }
}
