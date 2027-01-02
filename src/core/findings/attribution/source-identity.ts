import { checkDefinition } from "#src/core/catalog/check-definitions.js";
import { sha256Hex } from "#src/shared/sha256.js";
import type { Observation, ObservationEntity } from "../types.js";

/** Hash parsed names before they can become attribution or persisted metadata. */
export function sourceEntityName(name: string): string {
  return `name-${sha256Hex(JSON.stringify(["zedbee-source-name-v1", name]))}`;
}

/** Prefix shared by every canonical syntax entity identity. */
export function entityIdentityPrefix(kind: string, file: string): string {
  return `${kind}:${file}:`;
}

type NamedEntity = Pick<ObservationEntity, "kind" | "file" | "name"> & {
  readonly identity: string;
};

/** The identity without its kind and file. */
export function payload(entity: NamedEntity): string {
  return entity.identity.slice(
    entityIdentityPrefix(entity.kind, entity.file).length,
  );
}

/** What same-named siblings share: the identity without its ordinal. */
export function family(entity: NamedEntity): string {
  const member = payload(entity).replace(/^occurrence=[0-9]+\//u, "");
  return member === `${entity.kind}=${encodeURIComponent(entity.name)}`
    ? entity.name
    : member;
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

/** The identity of a problem an analyzer reports about a named thing in a file. */
export function analyzerIdentity(
  rule: string,
  file: string,
  name: string,
): string {
  return `${rule}:${file}:${name}`;
}

function assertOpaqueAnalyzerEntity(
  observation: Observation,
  entity: ObservationEntity,
): void {
  if (
    !OPAQUE_NAME.test(entity.name) ||
    observation.identity !==
      analyzerIdentity(observation.rule, entity.file, entity.name) ||
    (observation.comparisonIdentity !== undefined &&
      !(
        observation.comparisonIdentity.startsWith(`${observation.rule}:`) &&
        OPAQUE_NAME.test(observation.comparisonIdentity.split(":").at(-1)!)
      ))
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
  const kind = checkDefinition(observation.check)?.entity;
  if (kind === undefined) return;
  const entity = observation.entity;
  if (
    entity === undefined ||
    (kind === "syntax" && observation.comparisonIdentity !== undefined)
  )
    throw new TypeError("Expected source-safe entity metadata");
  if (kind === "syntax") assertSyntaxEntity(observation, entity);
  else assertOpaqueAnalyzerEntity(observation, entity);
}
