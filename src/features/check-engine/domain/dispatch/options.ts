import type { ObservationCache } from "../../../../core/checks/cache/store.js";
import type { ScanEvent } from "./events.js";

export interface DispatchOptions {
  clock?: () => number;
  onEvent?: (event: ScanEvent) => void;
  cache?: ObservationCache;
  cacheEngineIdentity?: (checkId: string) => string | undefined;
  /** Invoke adapter fix providers after staged findings receive policy filtering. */
  collectFixes?: boolean;
}
