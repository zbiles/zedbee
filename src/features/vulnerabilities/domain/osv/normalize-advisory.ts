import { defined } from "../../../../shared/defined.js";
import type { ParsedAdvisoryResponse } from "./schemas.js";
import type { OsvAdvisory, OsvRangeEvent } from "../../contract/osv/types.js";

export function normalizeAdvisory(parsed: ParsedAdvisoryResponse): OsvAdvisory {
  return Object.freeze({
    id: parsed.id,
    aliases: Object.freeze([...(parsed.aliases ?? [])]),
    affected: Object.freeze(
      parsed.affected.map((affected) =>
        Object.freeze({
          package: Object.freeze({ ...affected.package }),
          ranges: Object.freeze(
            (affected.ranges ?? []).map((range) =>
              Object.freeze({
                type: range.type,
                events: Object.freeze(
                  range.events.map((event) => {
                    const normalized: OsvRangeEvent = Object.freeze({
                      ...defined({
                        introduced: event.introduced,
                        fixed: event.fixed,
                        lastAffected: event.last_affected,
                        limit: event.limit,
                      }),
                    });
                    return normalized;
                  }),
                ),
              }),
            ),
          ),
          versions: Object.freeze([...(affected.versions ?? [])]),
        }),
      ),
    ),
    severity: Object.freeze(
      (parsed.severity ?? []).map((severity) => Object.freeze({ ...severity })),
    ),
    references: Object.freeze(
      (parsed.references ?? []).map((reference) =>
        Object.freeze({ ...reference }),
      ),
    ),
  });
}
