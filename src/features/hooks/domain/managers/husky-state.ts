import { defined } from "#src/shared/defined.js";
import { join, resolve } from "node:path";
import { isStockHuskyDispatcher, isStockHuskyHelper } from "../install.js";
import { readHookData } from "#src/features/hooks/data/read-hook-data.js";
import type { ScanHookName } from "#src/features/hooks/contract/scan-hook-names.js";

export interface HuskyHook {
  readonly source?: string;
  readonly reachable: boolean;
  readonly dispatcher: boolean;
  readonly verification: "verified" | "inactive" | "custom";
}

/** Read only known Husky layouts and require Git's executable entry point. */
export async function readHuskyHook(
  owner: string,
  hookPath: string,
  name: ScanHookName,
): Promise<HuskyHook | undefined> {
  const body = resolve(owner, ".husky", name);
  const dispatcher = hookPath === resolve(owner, ".husky", "_", name);
  if (!dispatcher && hookPath !== body) return undefined;
  const [source, entry, helper] = await Promise.all([
    readHookData(body),
    readHookData(hookPath, true),
    dispatcher ? readHookData(join(owner, ".husky", "_", "h")) : undefined,
  ]);
  const verification =
    entry === undefined ||
    (dispatcher && (helper === undefined || helper.trim() === ""))
      ? "inactive"
      : dispatcher &&
          (entry.includes("\r") ||
            !isStockHuskyDispatcher(entry) ||
            !(await isStockHuskyHelper(helper)))
        ? "custom"
        : "verified";
  return {
    verification,
    ...defined({ source }),
    reachable: verification === "verified",
    dispatcher,
  };
}
