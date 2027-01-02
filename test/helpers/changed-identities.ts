import type { ChangedEntity } from "../../src/core/findings/types.js";

export function identitiesOf(
  entities: readonly ChangedEntity[],
): ReadonlySet<string> {
  return new Set(entities.map(({ identity }) => identity));
}
