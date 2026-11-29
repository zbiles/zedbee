import { createHash } from "node:crypto";
import type { Observation, ObservationEntity } from "../core/types.js";

/** Hash parsed names before they can become attribution or persisted metadata. */
export function sourceEntityName(name: string): string {
  return `name-${createHash("sha256")
    .update(JSON.stringify(["zedbee-source-name-v1", name]), "utf8")
    .digest("hex")}`;
}

/** Prefix shared by every canonical syntax entity identity. */
export function entityIdentityPrefix(kind: string, file: string): string {
  return `${kind}:${file}:`;
}

const OPAQUE_NAME = /^name-[a-f0-9]{64}$/u;
const SYNTAX_NAME =
  /^(?:name-[a-f0-9]{64}(?:@\d+(?:\.\d+)*)?|anonymous@\d+(?:\.\d+)*|default|constructor)$/u;
const OCCURRENCE_ORDINAL = /^(?:[2-9]|[1-9][0-9]+)$/u;
/** The safe name shape for each owner kind a qualified identity may contain. */
const SEGMENT_NAMES: ReadonlyMap<string, RegExp> = new Map([
  ["function", SYNTAX_NAME],
  ["method", SYNTAX_NAME],
  ["class", SYNTAX_NAME],
  ["variable", SYNTAX_NAME],
  ["class-scope", /^class@\d+$/u],
  ["object-scope", /^object@\d+(?:\.\d+)*$/u],
  ["field-scope", /^field@\d+(?:\.\d+)*$/u],
  ["member-scope", /^(?:static|instance)$/u],
  ["member-role", /^(?:method|get|set|constructor|field|property)$/u],
]);

function safeSegmentName(kind: string, name: string, index: number): boolean {
  if (kind === "occurrence")
    return index === 0 && OCCURRENCE_ORDINAL.test(name);
  return SEGMENT_NAMES.get(kind)?.test(name) ?? false;
}

function assertOpaqueAnalyzerEntity(
  observation: Observation,
  entity: ObservationEntity,
): void {
  if (
    !OPAQUE_NAME.test(entity.name) ||
    observation.identity !== `${observation.rule}:${entity.file}:${entity.name}`
  )
    throw new TypeError("Expected opaque analyzer entity metadata");
}

function assertSyntaxEntity(
  observation: Observation,
  entity: ObservationEntity,
): void {
  if (
    !["function", "method", "class"].includes(entity.kind) ||
    !SYNTAX_NAME.test(entity.name)
  )
    throw new TypeError("Expected opaque syntax entity metadata");
  const prefix = entityIdentityPrefix(entity.kind, entity.file);
  if (!observation.identity.startsWith(prefix))
    throw new TypeError("Expected canonical syntax entity identity");
  const payload = observation.identity.slice(prefix.length);
  if (payload === entity.name) return;
  const segments = payload.split("/");
  for (const [index, segment] of segments.entries()) {
    const separator = segment.indexOf("=");
    const kind = segment.slice(0, separator);
    const encoded = segment.slice(separator + 1);
    const name = decodeURIComponent(encoded);
    if (
      !safeSegmentName(kind, name, index) ||
      encoded !== encodeURIComponent(name) ||
      (index === segments.length - 1 &&
        (kind !== entity.kind || name !== entity.name))
    )
      throw new TypeError(
        "Expected source-safe canonical syntax entity identity",
      );
  }
}

/** Custom caches must obey the same source-safe representation as producers. */
export function assertSourceSafeEntityObservation(
  observation: Observation,
): void {
  const syntax =
    observation.check === "cyclomaticComplexity" ||
    observation.check === "readabilityComplexity";
  if (!syntax && observation.check !== "deadCode") return;
  const entity = observation.entity;
  if (entity === undefined || observation.comparisonIdentity !== undefined)
    throw new TypeError("Expected source-safe entity metadata");
  if (syntax) assertSyntaxEntity(observation, entity);
  else assertOpaqueAnalyzerEntity(observation, entity);
}
