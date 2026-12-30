/** Converts source offsets to one-based lines and code-point columns. */
export class SourceLines {
  readonly #starts = [0];

  constructor(private readonly source: string) {
    for (let i = 0; i < source.length; i++)
      if (source[i] === "\n") this.#starts.push(i + 1);
  }

  lineAt(pos: number): number {
    let lo = 0,
      hi = this.#starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.#starts[mid]! <= pos) lo = mid;
      else hi = mid;
    }
    return lo + 1;
  }

  columnAt(pos: number): number {
    const start = this.#starts[this.lineAt(pos) - 1];
    return Array.from(this.source.slice(start, pos)).length + 1;
  }
}
