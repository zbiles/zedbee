import { useEffect } from "react";
import { useStdout } from "ink";
import { enableTerminalMouse } from "./mouse.js";

/** Reports the mouse while mounted, and hands out the cleanup for exits. */
export function useTerminalMouse(
  onMouseCleanupReady: ((cleanup: () => void) => void) | undefined,
): void {
  const { stdout } = useStdout();
  useEffect(() => {
    const cleanup = enableTerminalMouse(stdout);
    onMouseCleanupReady?.(cleanup);
    return cleanup;
  }, [onMouseCleanupReady, stdout]);
}
