import { useEffect, useRef, useState } from "react";
import type { DOMElement } from "ink";
import { clampScrollOffset } from "../../terminal/viewport-model.js";
import {
  revealOffsetForTarget,
  type TerminalViewportMetrics,
} from "../../terminal/viewport.js";
import { enableTerminalMouse } from "../../terminal/mouse.js";
import type { InitPhase } from "./review.js";

export function useTerminalMouse(
  stdout: Parameters<typeof enableTerminalMouse>[0],
  onMouseCleanupReady: ((cleanup: () => void) => void) | undefined,
): void {
  useEffect(() => {
    const cleanup = enableTerminalMouse(stdout);
    onMouseCleanupReady?.(cleanup);
    return cleanup;
  }, [onMouseCleanupReady, stdout]);
}

/** Keep the focused setup row visible after focus or terminal size changes. */
function useSetupReveal(
  { phase, focus, columns, rows }: InitScrollPosition,
  setupOffset: number,
  setSetupOffset: (offset: number) => void,
) {
  const activeTargetRef = useRef<DOMElement>(null);
  const contentRef = useRef<DOMElement>(null);
  const setupOffsetRef = useRef(setupOffset);
  const lastSetupRevealRef = useRef<
    | Readonly<{
        columns: number;
        rows: number;
        focus: number;
      }>
    | undefined
  >(undefined);
  const pendingSetupGeometryRef = useRef(false);
  setupOffsetRef.current = setupOffset;

  useEffect(() => {
    const previous = lastSetupRevealRef.current;
    const geometryChanged =
      previous === undefined ||
      previous.columns !== columns ||
      previous.rows !== rows;
    if (phase !== "configure") {
      pendingSetupGeometryRef.current = geometryChanged;
      return;
    }
    const focusChanged = previous === undefined || previous.focus !== focus;
    const shouldReveal =
      focusChanged || geometryChanged || pendingSetupGeometryRef.current;
    pendingSetupGeometryRef.current = false;
    lastSetupRevealRef.current = { columns, rows, focus };
    if (!shouldReveal) return;
    const currentOffset = setupOffsetRef.current;
    const nextOffset = revealOffsetForTarget(
      activeTargetRef.current,
      contentRef.current,
      rows,
      currentOffset,
    );
    if (nextOffset !== undefined && nextOffset !== currentOffset) {
      setSetupOffset(nextOffset);
    }
  }, [columns, focus, phase, rows, setSetupOffset]);
  return { activeTargetRef, contentRef };
}

interface InitScrollPosition {
  readonly phase: InitPhase;
  readonly focus: number;
  readonly columns: number;
  readonly rows: number;
}

/** Each screen keeps its own scroll offset; setup also follows the focus. */
export function useInitScroll(position: InitScrollPosition) {
  const { phase, rows } = position;
  const [setupOffset, setSetupOffset] = useState(0);
  const [reviewOffset, setReviewOffset] = useState(0);
  const [viewportMetrics, setViewportMetrics] =
    useState<TerminalViewportMetrics>({
      contentHeight: 0,
      visibleHeight: rows,
    });
  const refs = useSetupReveal(position, setupOffset, setSetupOffset);
  const activeOffset = phase === "configure" ? setupOffset : reviewOffset;
  const setActiveOffset =
    phase === "configure" ? setSetupOffset : setReviewOffset;
  const scrollBy = (delta: number) => {
    setActiveOffset((current) =>
      clampScrollOffset(
        current + delta,
        viewportMetrics.contentHeight,
        viewportMetrics.visibleHeight,
      ),
    );
  };
  return {
    ...refs,
    activeOffset,
    setActiveOffset,
    viewportMetrics,
    setViewportMetrics,
    scrollBy,
  };
}
