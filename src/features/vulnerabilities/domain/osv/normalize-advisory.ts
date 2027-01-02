import { defined } from "#src/shared/defined.js";
import type { ParsedAdvisoryResponse } from "./schemas.js";
import type {
  OsvAdvisory,
  OsvRangeEvent,
} from "#src/features/vulnerabilities/contract/osv/types.js";

export function normalizeAdvisory(parsed: ParsedAdvisoryResponse): OsvAdvisory {
  return Object.freeze({
    id: parsed.id,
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
    ...defined({
      severity:
        parsed.database_specific?.severity.toLowerCase() as OsvAdvisory["severity"],
    }),
  });
}
