import {
  collectMetricEntitySpans,
  type MetricEntitySpan,
} from "../../../core/findings/attribution/entities.js";

/** A measured entity inside a class, described without its file. */
export interface ClassMember {
  readonly span: MetricEntitySpan;
  readonly payload: string;
  readonly scopes: readonly string[];
  readonly sourceKey: string;
}

export function classMembers(
  source: string,
  file: string,
): readonly ClassMember[] {
  return collectMetricEntitySpans(source, file).flatMap((span) => {
    const payload = span.entity.identity.slice(
      `${span.entity.kind}:${file}:`.length,
    );
    const segments = payload.split("/");
    const scopes = segments.flatMap((segment, index) =>
      segment.startsWith("class-scope=")
        ? [segments.slice(0, index + 1).join("/")]
        : [],
    );
    if (scopes.length === 0) return [];
    return [
      {
        span,
        payload,
        scopes,
        sourceKey: JSON.stringify([
          span.entity.kind,
          span.entity.name,
          payload
            .replace(/class-scope=[^/]+/gu, "class-scope=*")
            .replace(/field-scope=[^/]+/gu, "field-scope=*"),
          source.slice(span.startOffset, span.endOffset),
        ]),
      },
    ];
  });
}
