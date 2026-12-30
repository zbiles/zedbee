import type { MetricEntitySpan } from "../../../core/findings/attribution/entities.js";

/** Index syntax intervals once; queries visit only possible containing spans. */
export function metricSpanLookup(
  spans: readonly MetricEntitySpan[],
  source: string,
) {
  const ordered = spans
    .map((span, ordinal) => ({
      span,
      ordinal,
      start: span.startOffset,
      end: span.endOffset,
    }))
    .sort(
      (left, right) => left.start - right.start || left.ordinal - right.ordinal,
    );
  const maxEnds: number[] = [];
  function build(node: number, start: number, end: number): number {
    if (end - start === 1) return (maxEnds[node] = ordered[start]!.end);
    const middle = (start + end) >>> 1;
    return (maxEnds[node] = Math.max(
      build(node * 2, start, middle),
      build(node * 2 + 1, middle, end),
    ));
  }
  if (ordered.length > 0) build(1, 0, ordered.length);
  return (offset: number): MetricEntitySpan | undefined => {
    let best: (typeof ordered)[number] | undefined;
    function containing(node: number, start: number, end: number): void {
      if (ordered[start]!.start > offset || maxEnds[node]! <= offset) return;
      if (end - start === 1) {
        const candidate = ordered[start]!;
        if (
          best === undefined ||
          candidate.end - candidate.start < best.end - best.start ||
          (candidate.end - candidate.start === best.end - best.start &&
            candidate.ordinal < best.ordinal)
        )
          best = candidate;
        return;
      }
      const middle = (start + end) >>> 1;
      containing(node * 2, start, middle);
      containing(node * 2 + 1, middle, end);
    }
    if (ordered.length > 0) containing(1, 0, ordered.length);
    if (best !== undefined) return best.span;
    // Declaration diagnostics can precede their function on the same line.
    let start = 0;
    let end = ordered.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (ordered[middle]!.start < offset) start = middle + 1;
      else end = middle;
    }
    const next = ordered[start];
    return next !== undefined &&
      !source.slice(offset, next.start).includes("\n")
      ? next.span
      : undefined;
  };
}
